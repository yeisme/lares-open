/**
 * Subagent execution-tree manager (Mira v7).
 *
 * Capability-honest model: every runtime in AGENT_RUNTIME_IDS uses Subagent execution
 * trees (native Swarm is exclusive to agy/kimi — see exclusive-swarm-bridge.ts).
 *
 * Invariants:
 *   - depth is bounded: MAX_SUBAGENT_DEPTH = 2 (a child of a depth-2 node is refused).
 *   - every node belongs to exactly one parent session and records its runtime + model.
 *   - a node's lifecycle is: working -> done | failed | needs_you; cancel is terminal.
 *   - model-swap rerun creates a NEW node (same parent, same brief, new model) and
 *     marks the old node `failed` with a reason; history is never rewritten.
 *   - worktree diff summaries are read-only projections; this manager never writes to a repo.
 */
import { SubagentNodeSchema, AGENT_RUNTIME_IDS, type AgentRuntimeId, type SubagentNode } from '../../../packages/contracts/src/mira-orchestration.js'

export const MAX_SUBAGENT_DEPTH = 2 as const
export const MAX_SUBAGENTS_PER_SESSION = 32
export const MAX_ACTIVE_PER_SESSION = 8

export const SUBAGENT_RUNTIMES = AGENT_RUNTIME_IDS as readonly AgentRuntimeId[]

/** Every supported runtime uses the subagent mode; kept as an explicit list for the UI. */
export const SUBAGENT_CAPABLE_RUNTIMES: readonly AgentRuntimeId[] = ['claude_code', 'codex', 'pi', 'gemini', 'ollama', 'agy', 'kimi']

export type SubagentStatus = SubagentNode['status']

/** Internal record: the contract node plus bookkeeping the UI does not need. */
export type SubagentRecord = SubagentNode & {
  /** Sequence within the parent session; stable ordering for the tree view. */
  seq: number
  /** Set when this node was superseded by a model-swap rerun. */
  superseded_by?: string
  cancel_reason?: string
  /** Messages steered into the node after spawn (brief additions). */
  steers: Array<{ at: string; text: string }>
  /** The brief originally supplied (immutable); `brief` on the node may include steers. */
  original_brief: string
  /** Epoch ms when the node started (internal; drives elapsed_ms for working nodes). */
  started_at: number
}

/** Port over the existing WorktreeManager (server/src/runtime/worktree.ts). Read-only here. */
export type WorktreeDiffPort = {
  /** Returns "N file(s) changed (+A -B)" plus the file list for a worktree lease, or undefined when none is bound. */
  diffSummaryFor?(owner: string, worktreeRef: string): { changed_files: string[]; insertions: number; deletions: number; summary_text: string } | undefined
}

export type SpawnInput = {
  parent_session_id: string
  owner?: string
  depth?: number
  /** Defaults to 'worker'. */
  role?: string
  runtime: string
  model: string
  brief: string
  workspace_mode?: SubagentNode['workspace_mode']
  worktree_branch?: string
  worktree_ref?: string
}

export type SteerInput = { id: string; text: string }

export class SubagentDepthError extends Error {
  readonly code = 'SUBAGENT_DEPTH_EXCEEDED'
  constructor(public readonly requested: number, public readonly max: number) {
    super(`Subagent depth ${requested} exceeds the maximum of ${max}.`)
  }
}
export class SubagentLimitError extends Error {
  readonly code = 'SUBAGENT_LIMIT_REACHED'
  constructor(public readonly kind: 'per_session' | 'active') { super(`Subagent ${kind === 'active' ? 'concurrency' : 'count'} limit reached.`) }
}
export class SubagentNotFoundError extends Error {
  readonly code = 'SUBAGENT_NOT_FOUND'
  constructor(public readonly id: string) { super(`Subagent ${id} not found.`) }
}
export class SubagentStateError extends Error {
  readonly code = 'SUBAGENT_STATE_INVALID'
  constructor(public readonly id: string, message: string) { super(message) }
}

const id = (p: string) => `${p}_${crypto.randomUUID().replaceAll('-', '')}`

export class SubagentManager {
  private readonly nodes = new Map<string, SubagentRecord>()
  private readonly bySession = new Map<string, string[]>()
  constructor(private readonly deps: { now?: () => number; worktrees?: WorktreeDiffPort; id?: () => string } = {}) {}

  private now(): number { return (this.deps.now ?? Date.now)() }
  private newId(p: string) { return (this.deps.id ?? id)(p) }

  /** Every parent session that has at least one node, in first-spawn order; read-only. */
  sessions(): string[] { return [...this.bySession.keys()] }

  /** Lists nodes for a session, parents first then by spawn order. */
  list(parentSessionId: string): SubagentNode[] {
    return (this.bySession.get(parentSessionId) ?? []).map((id) => this.project(this.nodes.get(id)!))
  }

  get(id: string): SubagentNode {
    return this.project(this.require(id))
  }

  tree(parentSessionId: string): Array<{ node: SubagentNode; children: SubagentNode[] }> {
    const all = (this.bySession.get(parentSessionId) ?? []).map((id) => this.nodes.get(id)!)
    // A node's parent inside the tree is the most recent node at depth-1 spawned before it.
    const out: Array<{ node: SubagentNode; children: SubagentNode[] }> = []
    const lastAtDepth = new Map<number, SubagentRecord>()
    const childrenOf = new Map<string, SubagentNode[]>()
    for (const n of all) {
      const parent = n.depth > 1 ? lastAtDepth.get(n.depth - 1) : undefined
      const projected = this.project(n)
      if (parent) {
        const arr = childrenOf.get(parent.id) ?? []
        arr.push(projected)
        childrenOf.set(parent.id, arr)
      } else {
        out.push({ node: projected, children: [] })
      }
      lastAtDepth.set(n.depth, n)
    }
    for (const root of out) root.children = childrenOf.get(root.node.id) ?? []
    return out
  }

  /**
   * Spawns a node. `depth` defaults to 1 for a direct child of the session. Depth is
   * validated against MAX_SUBAGENT_DEPTH BEFORE anything is recorded.
   */
  spawn(input: SpawnInput): SubagentNode {
    // Validate all inputs BEFORE any capacity check so a bad request never
    // masquerades as a limit error.
    const depth = input.depth ?? 1
    if (!Number.isInteger(depth) || depth < 1 || depth > MAX_SUBAGENT_DEPTH) throw new SubagentDepthError(depth, MAX_SUBAGENT_DEPTH)
    if (!this.isRuntime(input.runtime)) throw new SubagentStateError('', `Unknown runtime "${input.runtime}". Known: ${SUBAGENT_RUNTIMES.join(', ')}`)
    const parent = String(input.parent_session_id ?? '').trim()
    if (!parent) throw new SubagentStateError('', 'parent_session_id is required')
    const brief = String(input.brief ?? '').trim()
    if (!brief) throw new SubagentStateError('', 'brief is required')
    const siblings = this.bySession.get(parent) ?? []
    if (siblings.length >= MAX_SUBAGENTS_PER_SESSION) throw new SubagentLimitError('per_session')
    if (siblings.filter((id) => this.nodes.get(id)?.status === 'working').length >= MAX_ACTIVE_PER_SESSION) throw new SubagentLimitError('active')
    if (depth > 1) {
      // A depth-2 node needs an existing depth-1 node to hang off.
      if (!siblings.some((id) => this.nodes.get(id)?.depth === depth - 1)) throw new SubagentStateError('', `A depth-${depth} subagent requires an existing depth-${depth - 1} parent node.`)
    }
    const t = this.now()
    const rec: SubagentRecord = {
      id: this.newId('sub'),
      parent_session_id: parent,
      seq: siblings.length + 1,
      depth,
      role: String(input.role ?? 'worker').trim().slice(0, 80) || 'worker',
      runtime: input.runtime as AgentRuntimeId,
      model: String(input.model ?? '').trim().slice(0, 120) || 'auto',
      workspace_mode: input.workspace_mode ?? 'inherit',
      ...(input.worktree_branch ? { worktree_branch: input.worktree_branch } : {}),
      status: 'working',
      brief,
      original_brief: brief,
      tools_summary: [],
      elapsed_ms: 0,
      tokens_used: 0,
      steers: [],
      started_at: t,
    }
    this.nodes.set(rec.id, rec)
    this.bySession.set(parent, [...siblings, rec.id])
    return this.project(rec)
  }

  /** Sends a steering message to a working node. Non-working nodes refuse steers. */
  steer(idOrInput: string | SteerInput, text?: string): SubagentNode {
    const id = typeof idOrInput === 'string' ? idOrInput : idOrInput.id
    const msg = String(typeof idOrInput === 'string' ? text : idOrInput.text ?? '').trim()
    const n = this.require(id)
    if (n.status !== 'working') throw new SubagentStateError(id, `Cannot steer a ${n.status} subagent.`)
    if (!msg) throw new SubagentStateError(id, 'Steer text is required.')
    const at = new Date(this.now()).toISOString()
    n.steers.push({ at, text: msg.slice(0, 4000) })
    n.brief = `${n.original_brief}\n\n[steer ${n.steers.length} @ ${at}] ${msg.slice(0, 4000)}`
    return this.project(n)
  }

  /** Alias with the contract verb. */
  message(id: string, text: string): SubagentNode { return this.steer(id, text) }

  /**
   * Model-swap rerun: the old node is closed as `failed` (reason recorded) and a new node
   * with the same parent / brief / depth / role is spawned with the new model.
   */
  rerunWithModel(id: string, model: string, reason = 'model_swap'): { previous: SubagentNode; next: SubagentNode } {
    const prev = this.require(id)
    const nextModel = String(model ?? '').trim().slice(0, 120)
    if (!nextModel) throw new SubagentStateError(id, 'model is required for a rerun')
    if (prev.status !== 'failed' && prev.status !== 'working' && prev.status !== 'needs_you') throw new SubagentStateError(id, `Cannot rerun a ${prev.status} subagent.`)
    prev.status = 'failed'
    prev.superseded_by = '' // filled after the replacement exists
    prev.result_summary = `Superseded by model swap (${reason}).`
    const next = this.spawn({
      parent_session_id: prev.parent_session_id, depth: prev.depth, role: prev.role, runtime: prev.runtime, model: nextModel,
      brief: prev.original_brief, workspace_mode: prev.workspace_mode, worktree_branch: prev.worktree_branch,
    })
    prev.superseded_by = next.id
    return { previous: this.project(prev), next }
  }

  /** Cancels a node. Terminal; further steer/complete calls are refused. */
  cancel(id: string, reason = 'cancelled'): SubagentNode {
    const n = this.require(id)
    if (n.status === 'done' || n.status === 'failed') throw new SubagentStateError(id, `Subagent is already ${n.status}.`)
    n.status = 'failed'
    n.cancel_reason = reason.slice(0, 200)
    n.result_summary = `Cancelled: ${n.cancel_reason}`
    n.elapsed_ms = this.elapsed(n)
    return this.project(n)
  }

  /** Marks a node as needing the owner (e.g. an approval). It leaves the working set. */
  needsYou(id: string, summary: string): SubagentNode {
    const n = this.require(id)
    if (n.status !== 'working') throw new SubagentStateError(id, `Cannot mark a ${n.status} subagent as needs_you.`)
    n.status = 'needs_you'
    n.result_summary = summary.slice(0, 2000)
    return this.project(n)
  }

  /** Resumes a needs_you node after the owner answered. */
  resume(id: string): SubagentNode {
    const n = this.require(id)
    if (n.status !== 'needs_you') throw new SubagentStateError(id, `Only needs_you subagents can resume; this one is ${n.status}.`)
    n.status = 'working'
    return this.project(n)
  }

  /** Completes a node with a result summary, token usage and (optionally) a worktree diff. */
  complete(id: string, result: { summary: string; tokens_used?: number; tools_summary?: string[]; worktree_ref?: string; owner?: string }): SubagentNode {
    const n = this.require(id)
    if (n.status !== 'working' && n.status !== 'needs_you') throw new SubagentStateError(id, `Cannot complete a ${n.status} subagent.`)
    n.status = 'done'
    n.result_summary = String(result.summary ?? '').slice(0, 4000)
    n.tokens_used = Math.max(0, Math.floor(result.tokens_used ?? 0))
    if (result.tools_summary?.length) n.tools_summary = result.tools_summary.map((t) => String(t).slice(0, 80)).slice(0, 40)
    n.elapsed_ms = this.elapsed(n)
    if (result.worktree_ref) this.attachDiff(n, result.worktree_ref, result.owner ?? '')
    return this.project(n)
  }

  fail(id: string, reason: string): SubagentNode {
    const n = this.require(id)
    if (n.status !== 'working' && n.status !== 'needs_you') throw new SubagentStateError(id, `Cannot fail a ${n.status} subagent.`)
    n.status = 'failed'
    n.result_summary = reason.slice(0, 2000)
    n.elapsed_ms = this.elapsed(n)
    return this.project(n)
  }

  /** (Re)reads the diff summary for a bound worktree without touching the repository. */
  attachDiff(n: SubagentRecord | string, worktreeRef: string, owner = ''): SubagentNode {
    const rec = typeof n === 'string' ? this.require(n) : n
    const diff = this.deps.worktrees?.diffSummaryFor?.(owner, worktreeRef)
    if (diff) rec.diff_stat = diff.summary_text.slice(0, 500)
    return this.project(rec)
  }

  /** Counts working nodes per runtime; the dashboard uses this to show honest load. */
  runtimeLoad(): Record<AgentRuntimeId, { working: number; total: number }> {
    const out = Object.fromEntries(SUBAGENT_RUNTIMES.map((r) => [r, { working: 0, total: 0 }])) as Record<AgentRuntimeId, { working: number; total: number }>
    for (const n of this.nodes.values()) {
      if (!this.isRuntime(n.runtime)) continue
      out[n.runtime].total++
      if (n.status === 'working') out[n.runtime].working++
    }
    return out
  }

  private isRuntime(r: string): r is AgentRuntimeId { return (SUBAGENT_RUNTIMES as readonly string[]).includes(r) }

  private require(id: string): SubagentRecord {
    const n = this.nodes.get(id)
    if (!n) throw new SubagentNotFoundError(id)
    return n
  }

  private elapsed(n: SubagentRecord): number {
    return n.started_at ? Math.max(0, this.now() - n.started_at) : 0
  }

  private project(n: SubagentRecord): SubagentNode {
    // Only contract fields leave the manager; internal bookkeeping stays private.
    return SubagentNodeSchema.parse({
      id: n.id, parent_session_id: n.parent_session_id, depth: n.depth, role: n.role, runtime: n.runtime, model: n.model,
      workspace_mode: n.workspace_mode, ...(n.worktree_branch ? { worktree_branch: n.worktree_branch } : {}),
      status: n.status, brief: n.brief, tools_summary: n.tools_summary, ...(n.result_summary ? { result_summary: n.result_summary } : {}),
      ...(n.diff_stat ? { diff_stat: n.diff_stat } : {}), elapsed_ms: n.status === 'working' ? this.elapsed(n) : n.elapsed_ms, tokens_used: n.tokens_used,
    })
  }
}

/** Singleton per process; routes and tests may construct their own instance instead. */
let defaultManager: SubagentManager | undefined
export function subagentManager(deps?: ConstructorParameters<typeof SubagentManager>[0]): SubagentManager {
  if (deps) return new SubagentManager(deps)
  defaultManager ??= new SubagentManager()
  return defaultManager
}
