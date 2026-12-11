import { useSyncExternalStore } from 'react'
import {
  AGENT_RUNTIME_IDS,
  BtwEphemeralResponseSchema,
  ContextXRaySchema,
  ExclusiveSwarmBoardSchema,
  SubagentNodeSchema,
  supportsNativeSwarm,
  type AgentRuntimeId,
  type BtwEphemeralResponse,
  type ContextXRay,
  type ExclusiveSwarmBoard,
  type SubagentNode,
} from '@pa/contracts'
import {
  apiRequest,
  isExplicitMockMode,
  toApiErrorView,
  type ApiErrorView,
} from '../../app/api-transport'

export const MAX_SUBAGENT_DEPTH = 2
export const SWARM_UNSUPPORTED_COPY = '该运行时不具备原生群集能力'

export type RoleLaneId = 'lead' | 'worker' | 'reviewer' | 'research'

export const ROLE_LANE_ORDER: readonly RoleLaneId[] = [
  'lead',
  'worker',
  'reviewer',
  'research',
] as const

export type ExtendedSubagentStatus =
  | SubagentNode['status']
  | 'unknown'
  | 'stale'
  | 'lost'

export interface OrchestrationSubagent
  extends Omit<SubagentNode, 'status'> {
  status: ExtendedSubagentStatus
  parent_node_id?: string
  previous_id?: string
  previous_model?: string
  swap_reason?: string
  steer_notes?: string[]
  updated_at?: string
}

export interface MainTranscriptEntry {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  source: 'main' | 'btw_insert'
  created_at: string
}

export interface SwarmValidationView {
  runtime: string
  supported: boolean
  reason?: string
  message: string
  recommended_alternative?: 'subagent_tree'
}

export interface QueuedPrompt {
  id: string
  text: string
  priority: 'normal' | 'high'
  created_at: string
}

/** Subagent Tree status filter buckets (`failed` folds into `working` for triage purposes). */
export const TREE_STATUS_FILTERS = ['all', 'working', 'needs_you', 'done', 'unknown'] as const
export type TreeStatusFilter = (typeof TREE_STATUS_FILTERS)[number]

export function matchesTreeStatusFilter(status: ExtendedSubagentStatus, filter: TreeStatusFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'working') return status === 'working' || status === 'failed'
  if (filter === 'needs_you') return status === 'needs_you'
  if (filter === 'done') return status === 'done'
  return isReconcileOnlyStatus(status)
}

/** Case-insensitive tree search across id / brief / role / runtime / model / worktree branch. */
export function matchesTreeSearch(node: OrchestrationSubagent, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return [
    node.id,
    node.brief,
    node.role,
    node.runtime,
    node.model,
    node.worktree_branch ?? '',
    ...(node.steer_notes ?? []),
  ]
    .join('\n')
    .toLowerCase()
    .includes(needle)
}

/** One entry of a subagent's tool trace (derived locally from node data; no extra contract). */
export interface ToolTraceEntry {
  seq: number
  tool: string
  summary: string
  elapsed_ms?: number
}

/**
 * Derives a readable tool-trace from a node's `tools_summary` + timing + diff stat.
 * Pure and deterministic so it can be unit-tested.
 */
export function buildToolTrace(node: OrchestrationSubagent): ToolTraceEntry[] {
  const entries: ToolTraceEntry[] = node.tools_summary.map((tool, idx) => ({
    seq: idx + 1,
    tool,
    summary: tool === node.tools_summary[0] ? node.brief : `调用 ${tool}`,
  }))
  let seq = entries.length
  if (node.diff_stat) {
    seq += 1
    entries.push({ seq, tool: 'diff', summary: `改动统计 ${node.diff_stat}` })
  }
  if (node.result_summary) {
    seq += 1
    entries.push({ seq, tool: 'result', summary: node.result_summary })
  }
  for (const note of node.steer_notes ?? []) {
    seq += 1
    entries.push({ seq, tool: 'steer', summary: note })
  }
  if (typeof node.elapsed_ms === 'number' && node.elapsed_ms > 0) {
    seq += 1
    entries.push({ seq, tool: 'elapsed', summary: `累计耗时 ${(node.elapsed_ms / 1000).toFixed(1)}s`, elapsed_ms: node.elapsed_ms })
  }
  return entries
}

/** /btw ephemeral ring size: only the last N Q&As are kept in session memory. */
export const BTW_RING_SIZE = 5

/** Newest-first bounded ring: keeps at most BTW_RING_SIZE ephemeral Q&As. */
export function pushBtwRing(
  history: readonly BtwEphemeralResponse[],
  next: BtwEphemeralResponse,
): BtwEphemeralResponse[] {
  return [next, ...history].slice(0, BTW_RING_SIZE)
}

/** Swarm board message filter buckets: every message, only @mentions, or only worker traffic. */
export const SWARM_MESSAGE_FILTERS = ['all', 'mention', 'worker'] as const
export type SwarmMessageFilterKind = (typeof SWARM_MESSAGE_FILTERS)[number]

export function matchesSwarmMessageFilter(
  msg: { from: string; to: string; text: string },
  filter: SwarmMessageFilterKind,
): boolean {
  if (filter === 'all') return true
  if (filter === 'mention') return /@[a-z0-9_-]+/i.test(msg.text) || msg.to.startsWith('@')
  // worker: anything a non-lead member sent or that targets a non-lead member.
  return msg.from !== 'lead' || msg.to !== 'lead'
}

/**
 * /compact token-savings preview. Transcript + tool-output segments are compactable; system
 * and spec context is always retained. A compact summary is estimated to keep ~15% of the
 * compacted material. Pure and deterministic so it can be unit-tested.
 */
export function estimateCompactSavings(xray: {
  total_tokens: number
  segments: readonly { label: string; tokens: number }[]
}): { reclaimable_tokens: number; kept_tokens: number; reclaimable_pct: number } {
  const COMPACTABLE = /转录|工具输出|transcript|tool/i
  let compactable = 0
  for (const seg of xray.segments) {
    if (COMPACTABLE.test(seg.label)) compactable += seg.tokens
  }
  const reclaimable = Math.round(compactable * 0.85)
  const kept = Math.max(0, xray.total_tokens - reclaimable)
  const pct =
    xray.total_tokens > 0 ? Math.min(100, Math.round((reclaimable / xray.total_tokens) * 100)) : 0
  return { reclaimable_tokens: reclaimable, kept_tokens: kept, reclaimable_pct: pct }
}

export interface HandoffRecord {
  id: string
  from_runtime: AgentRuntimeId
  to_runtime: AgentRuntimeId
  session_id: string
  summary: string
  native_swarm: boolean
  decisions: string[]
  open_questions: string[]
  redacted: boolean
  created_at: string
}

export interface CheckpointItem {
  checkpoint_ref: string
  run_ref: string
  label: string
  branch: string
  created_at: string
  files_changed: number
}

export interface RewindRecord {
  id: string
  action: 'rewind' | 'fork'
  checkpoint_ref: string
  run_ref: string
  resulting_ref?: string
  created_at: string
}

export interface OrchestrationState {
  sessionId: string
  activeRuntime: AgentRuntimeId
  nodes: readonly OrchestrationSubagent[]
  selectedNodeId: string | null
  loading: boolean
  error: ApiErrorView | null
  reconcileReason: string | null
  validationError: string | null
  mainTranscript: readonly MainTranscriptEntry[]
  contextXRay: ContextXRay
  btwOpen: boolean
  btwLoading: boolean
  btwHistory: readonly BtwEphemeralResponse[]
  btwError: ApiErrorView | null
  swarmBoard: ExclusiveSwarmBoard | null
  swarmValidation: SwarmValidationView | null
  swarmLoading: boolean
  swarmError: ApiErrorView | null
  promptQueue: readonly QueuedPrompt[]
  handoffs: readonly HandoffRecord[]
  handoffLoading: boolean
  handoffError: ApiErrorView | null
  checkpoints: readonly CheckpointItem[]
  rewindHistory: readonly RewindRecord[]
  rewindLoading: boolean
  rewindError: ApiErrorView | null
  /** Subagent Tree live search query. */
  treeSearchQuery: string
  /** Subagent Tree status filter pill. */
  treeStatusFilter: TreeStatusFilter
  /** Lanes (by RoleLaneId) currently collapsed by the user; `collapsedAll` is the bulk toggle. */
  collapsedLanes: readonly RoleLaneId[]
  lanesExpandedOverride: boolean | null
  /** Tool-trace detail panel open for the selected node. */
  toolTraceOpen: boolean
  /** Swarm board live message filter. */
  swarmMessageFilter: 'all' | 'mention' | 'worker'
  /** /btw ring has been cleared at least once this session (UI hint). */
  btwRingCleared: boolean
}

export interface SpawnSubagentInput {
  parent_session_id?: string
  parent_node_id?: string
  depth: number
  role: string
  runtime: AgentRuntimeId
  model: string
  brief: string
  workspace_mode?: 'inherit' | 'worktree' | 'branch'
  worktree_branch?: string
}

export interface HandoffInput {
  from_runtime: AgentRuntimeId
  to_runtime: AgentRuntimeId
  summary: string
  decisions?: string[]
  open_questions?: string[]
  native_swarm?: boolean
}

export function resolveRoleLane(role: string): RoleLaneId {
  const normalized = role.trim().toLowerCase()
  if (
    normalized === 'lead' ||
    normalized.includes('lead') ||
    normalized.includes('coord') ||
    normalized.includes('architect') ||
    normalized.includes('planner')
  ) {
    return 'lead'
  }
  if (
    normalized === 'reviewer' ||
    normalized.includes('review') ||
    normalized.includes('qa') ||
    normalized.includes('audit') ||
    normalized.includes('verify')
  ) {
    return 'reviewer'
  }
  if (
    normalized === 'research' ||
    normalized.includes('research') ||
    normalized.includes('explor') ||
    normalized.includes('analyst') ||
    normalized.includes('scout')
  ) {
    return 'research'
  }
  return 'worker'
}

export function isReconcileOnlyStatus(status: ExtendedSubagentStatus): boolean {
  return status === 'unknown' || status === 'stale' || status === 'lost'
}

export function validateSubagentDepth(depth: number): {
  ok: true
} | {
  ok: false
  message: string
} {
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_SUBAGENT_DEPTH) {
    return {
      ok: false,
      message: `子代理深度仅允许 1..${MAX_SUBAGENT_DEPTH}（已拒绝 depth=${String(depth)}）`,
    }
  }
  return { ok: true }
}

const DEFAULT_CONTEXT_XRAY: ContextXRay = {
  total_tokens: 0,
  max_tokens: 200000,
  segments: [],
}

function createInitialState(): OrchestrationState {
  return {
    sessionId: 'sess-main',
    activeRuntime: 'agy',
    nodes: [],
    selectedNodeId: null,
    loading: false,
    error: null,
    reconcileReason: null,
    validationError: null,
    mainTranscript: [],
    contextXRay: DEFAULT_CONTEXT_XRAY,
    btwOpen: false,
    btwLoading: false,
    btwHistory: [],
    btwError: null,
    swarmBoard: null,
    swarmValidation: null,
    swarmLoading: false,
    swarmError: null,
    promptQueue: [],
    handoffs: [],
    handoffLoading: false,
    handoffError: null,
    checkpoints: [],
    rewindHistory: [],
    rewindLoading: false,
    rewindError: null,
    treeSearchQuery: '',
    treeStatusFilter: 'all',
    collapsedLanes: [],
    lanesExpandedOverride: null,
    toolTraceOpen: false,
    swarmMessageFilter: 'all',
    btwRingCleared: false,
  }
}

function createMockNodes(sessionId: string): OrchestrationSubagent[] {
  const now = new Date().toISOString()
  return [
    {
      id: 'sub-lead-1',
      parent_session_id: sessionId,
      depth: 1,
      role: 'lead',
      runtime: 'agy',
      model: 'gemini-3-pro',
      workspace_mode: 'inherit',
      status: 'working',
      brief: '协调 M4 编排模块的任务拆分与接口对齐',
      tools_summary: ['read_file', 'run_command'],
      elapsed_ms: 14200,
      tokens_used: 8420,
      updated_at: now,
    },
    {
      id: 'sub-worker-1',
      parent_session_id: sessionId,
      parent_node_id: 'sub-lead-1',
      depth: 2,
      role: 'worker',
      runtime: 'codex',
      model: 'gpt-5-codex',
      workspace_mode: 'worktree',
      worktree_branch: 'feat/m4-orch-worker',
      status: 'needs_you',
      brief: '等待确认是否迁移旧版事件游标格式',
      tools_summary: ['edit_file', 'bun test'],
      elapsed_ms: 9100,
      tokens_used: 5310,
      updated_at: now,
    },
    {
      id: 'sub-reviewer-1',
      parent_session_id: sessionId,
      depth: 1,
      role: 'reviewer',
      runtime: 'claude_code',
      model: 'claude-sonnet-4',
      workspace_mode: 'inherit',
      status: 'done',
      brief: '审阅语义令牌与无硬编码 hex 门禁',
      tools_summary: ['read_file'],
      result_summary: '全部组件使用语义令牌，0 硬编码 hex',
      diff_stat: '+412 -18',
      elapsed_ms: 6800,
      tokens_used: 3920,
      updated_at: now,
    },
    {
      id: 'sub-research-1',
      parent_session_id: sessionId,
      depth: 1,
      role: 'research',
      runtime: 'gemini',
      model: 'gemini-3-flash',
      workspace_mode: 'inherit',
      status: 'unknown',
      brief: '对账远端节点心跳超时状态',
      tools_summary: ['search_files'],
      elapsed_ms: 21000,
      tokens_used: 2140,
      updated_at: now,
    },
  ]
}

function createMockCheckpoints(): CheckpointItem[] {
  return [
    {
      checkpoint_ref: 'ckpt-m4-001',
      run_ref: 'run-m4-01',
      label: 'M4 Store 契约对齐完成',
      branch: 'feat/reboot-m4-orch',
      created_at: new Date(Date.now() - 18 * 60_000).toISOString(),
      files_changed: 3,
    },
    {
      checkpoint_ref: 'ckpt-m4-002',
      run_ref: 'run-m4-01',
      label: '角色泳道与能力矩阵初版',
      branch: 'feat/reboot-m4-orch',
      created_at: new Date(Date.now() - 6 * 60_000).toISOString(),
      files_changed: 5,
    },
  ]
}

function createMockContextXRay(): ContextXRay {
  return {
    total_tokens: 46200,
    max_tokens: 200000,
    segments: [
      { label: '系统与规范上下文', tokens: 12400 },
      { label: '主会话转录', tokens: 18600 },
      { label: '工作区代码片段', tokens: 11800 },
      { label: '工具输出摘要', tokens: 3400 },
    ],
  }
}

function normalizeServerNode(raw: unknown): OrchestrationSubagent | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const statusRaw = typeof obj.status === 'string' ? obj.status : 'unknown'
  const extendedStatus: ExtendedSubagentStatus =
    statusRaw === 'working' ||
    statusRaw === 'needs_you' ||
    statusRaw === 'done' ||
    statusRaw === 'failed' ||
    statusRaw === 'unknown' ||
    statusRaw === 'stale' ||
    statusRaw === 'lost'
      ? statusRaw
      : 'unknown'

  const candidate = {
    ...obj,
    status: isReconcileOnlyStatus(extendedStatus) ? 'working' : extendedStatus,
  }
  const parsed = SubagentNodeSchema.safeParse(candidate)
  if (!parsed.success) return null

  return {
    ...parsed.data,
    status: extendedStatus,
    parent_node_id:
      typeof obj.parent_node_id === 'string' ? obj.parent_node_id : undefined,
    previous_id:
      typeof obj.previous_id === 'string' ? obj.previous_id : undefined,
    previous_model:
      typeof obj.previous_model === 'string' ? obj.previous_model : undefined,
    swap_reason:
      typeof obj.swap_reason === 'string' ? obj.swap_reason : undefined,
    updated_at:
      typeof obj.updated_at === 'string' ? obj.updated_at : undefined,
  }
}

type Listener = () => void

class SubagentStore {
  private state: OrchestrationState = createInitialState()
  private listeners = new Set<Listener>()
  private fetchImpl?: typeof fetch

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): OrchestrationState => this.state

  private setState(updater: (prev: OrchestrationState) => OrchestrationState): void {
    const next = updater(this.state)
    if (next === this.state) return
    this.state = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  setFetchImplForTests(
    fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  ): void {
    this.fetchImpl = fetchImpl as typeof fetch | undefined
  }

  resetForTests(): void {
    this.fetchImpl = undefined
    this.state = createInitialState()
    for (const listener of this.listeners) {
      listener()
    }
  }

  seedForTests(patch: Partial<OrchestrationState>): void {
    this.setState((prev) => ({ ...prev, ...patch }))
  }

  setSessionId(sessionId: string): void {
    this.setState((prev) => ({ ...prev, sessionId }))
  }

  setActiveRuntime(runtime: AgentRuntimeId): void {
    const supported = supportsNativeSwarm(runtime)
    this.setState((prev) => ({
      ...prev,
      activeRuntime: runtime,
      swarmError: null,
      swarmValidation: {
        runtime,
        supported,
        message: supported
          ? `${runtime} 原生支持 Exclusive Swarm 协作面板。`
          : SWARM_UNSUPPORTED_COPY,
        recommended_alternative: supported ? undefined : 'subagent_tree',
      },
      swarmBoard: supported ? prev.swarmBoard : null,
    }))
  }

  selectNode(nodeId: string | null): void {
    this.setState((prev) => ({ ...prev, selectedNodeId: nodeId }))
  }

  setTreeSearchQuery(query: string): void {
    this.setState((prev) =>
      prev.treeSearchQuery === query ? prev : { ...prev, treeSearchQuery: query },
    )
  }

  setTreeStatusFilter(filter: TreeStatusFilter): void {
    this.setState((prev) =>
      prev.treeStatusFilter === filter ? prev : { ...prev, treeStatusFilter: filter },
    )
  }

  toggleLaneCollapsed(lane: RoleLaneId): void {
    this.setState((prev) => {
      const collapsed = prev.collapsedLanes.includes(lane)
        ? prev.collapsedLanes.filter((l) => l !== lane)
        : [...prev.collapsedLanes, lane]
      return { ...prev, collapsedLanes: collapsed, lanesExpandedOverride: null }
    })
  }

  /** Bulk expand/collapse every lane. */
  setAllLanesCollapsed(collapsed: boolean): void {
    this.setState((prev) => ({
      ...prev,
      collapsedLanes: collapsed ? [...ROLE_LANE_ORDER] : [],
      lanesExpandedOverride: collapsed ? false : true,
    }))
  }

  openToolTrace(open: boolean): void {
    this.setState((prev) => ({ ...prev, toolTraceOpen: open }))
  }

  setSwarmMessageFilter(filter: OrchestrationState['swarmMessageFilter']): void {
    this.setState((prev) =>
      prev.swarmMessageFilter === filter ? prev : { ...prev, swarmMessageFilter: filter },
    )
  }

  clearBtwHistory(): void {
    this.setState((prev) => ({ ...prev, btwHistory: [], btwRingCleared: true }))
  }

  clearValidationError(): void {
    this.setState((prev) => ({ ...prev, validationError: null }))
  }

  setBtwOpen(open: boolean): void {
    this.setState((prev) => ({ ...prev, btwOpen: open, btwError: open ? prev.btwError : null }))
  }

  toggleBtwOpen(): void {
    this.setState((prev) => ({
      ...prev,
      btwOpen: !prev.btwOpen,
      btwError: !prev.btwOpen ? prev.btwError : null,
    }))
  }

  async loadSubagents(sessionId = this.state.sessionId): Promise<void> {
    if (isExplicitMockMode()) {
      this.setState((prev) => ({
        ...prev,
        sessionId,
        loading: false,
        error: null,
        reconcileReason: null,
        nodes: prev.nodes.length > 0 ? prev.nodes : createMockNodes(sessionId),
        checkpoints: prev.checkpoints.length > 0 ? prev.checkpoints : createMockCheckpoints(),
        contextXRay:
          prev.contextXRay.segments.length > 0
            ? prev.contextXRay
            : createMockContextXRay(),
      }))
      return
    }

    this.setState((prev) => ({ ...prev, sessionId, loading: true, error: null }))
    const res = await apiRequest<{ items?: unknown[]; context_xray?: unknown }>(
      `/api/v1/mira/subagents?parent_session_id=${encodeURIComponent(sessionId)}`,
      { fetchImpl: this.fetchImpl },
    )

    if (!res.ok) {
      this.setState((prev) => ({
        ...prev,
        loading: false,
        error: res.error,
        reconcileReason:
          res.error.status === 410 || res.error.code === 'events_lost'
            ? res.error.message
            : prev.reconcileReason,
      }))
      return
    }

    const rawItems = Array.isArray(res.data.items) ? res.data.items : []
    const parsedNodes = rawItems
      .map(normalizeServerNode)
      .filter((n): n is OrchestrationSubagent => n !== null)

    const parsedXRay = res.data.context_xray
      ? ContextXRaySchema.safeParse(res.data.context_xray)
      : null

    this.setState((prev) => ({
      ...prev,
      loading: false,
      error: null,
      reconcileReason: null,
      nodes: parsedNodes,
      contextXRay: parsedXRay?.success ? parsedXRay.data : prev.contextXRay,
    }))
  }

  async reconcileSubagent(nodeId: string): Promise<void> {
    const target = this.state.nodes.find((n) => n.id === nodeId)
    if (!target) return

    if (isExplicitMockMode()) {
      this.setState((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                status: 'needs_you',
                brief: `${node.brief}（已对账：等待人工确认）`,
                updated_at: new Date().toISOString(),
              }
            : node,
        ),
      }))
      return
    }

    // Fail-Closed: reconcile via read-only GET, never blindly retry unknown/stale/lost.
    await this.loadSubagents(this.state.sessionId)
  }

  async spawnSubagent(
    input: SpawnSubagentInput,
  ): Promise<{ ok: true; node: OrchestrationSubagent } | { ok: false; message: string }> {
    const depthCheck = validateSubagentDepth(input.depth)
    if (!depthCheck.ok) {
      this.setState((prev) => ({ ...prev, validationError: depthCheck.message }))
      return { ok: false, message: depthCheck.message }
    }

    if (input.parent_node_id) {
      const parent = this.state.nodes.find((n) => n.id === input.parent_node_id)
      if (parent && parent.depth >= MAX_SUBAGENT_DEPTH) {
        const message = `子代理深度仅允许 1..${MAX_SUBAGENT_DEPTH}（父节点已达 depth=${parent.depth}，已拒绝 depth=3）`
        this.setState((prev) => ({ ...prev, validationError: message }))
        return { ok: false, message }
      }
    }

    const brief = input.brief.trim()
    if (!brief) {
      const message = '子代理任务说明不能为空'
      this.setState((prev) => ({ ...prev, validationError: message }))
      return { ok: false, message }
    }

    this.setState((prev) => ({ ...prev, validationError: null, error: null }))
    const parentSessionId = input.parent_session_id ?? this.state.sessionId

    if (isExplicitMockMode()) {
      const node: OrchestrationSubagent = {
        id: `sub-${Date.now().toString(36)}`,
        parent_session_id: parentSessionId,
        parent_node_id: input.parent_node_id,
        depth: input.depth as 1 | 2,
        role: input.role || 'worker',
        runtime: input.runtime,
        model: input.model || 'auto',
        workspace_mode: input.workspace_mode ?? 'inherit',
        worktree_branch: input.worktree_branch,
        status: 'working',
        brief,
        tools_summary: [],
        elapsed_ms: 0,
        tokens_used: 0,
        updated_at: new Date().toISOString(),
      }
      this.setState((prev) => ({
        ...prev,
        nodes: [...prev.nodes, node],
        selectedNodeId: node.id,
      }))
      return { ok: true, node }
    }

    const res = await apiRequest<{ node?: unknown }>('/api/v1/mira/subagents', {
      method: 'POST',
      body: {
        action: 'spawn',
        parent_session_id: parentSessionId,
        depth: input.depth,
        role: input.role,
        runtime: input.runtime,
        model: input.model,
        brief,
        workspace_mode: input.workspace_mode ?? 'inherit',
        ...(input.worktree_branch ? { worktree_branch: input.worktree_branch } : {}),
      },
      fetchImpl: this.fetchImpl,
    })

    if (!res.ok) {
      this.setState((prev) => ({ ...prev, error: res.error }))
      return { ok: false, message: res.error.message }
    }

    const normalized = normalizeServerNode(res.data.node)
    if (!normalized) {
      const err = toApiErrorView({
        status: 502,
        payload: { code: 'invalid_subagent_node', message: '返回的子代理节点不符合契约' },
      })
      this.setState((prev) => ({ ...prev, error: err }))
      return { ok: false, message: err.message }
    }

    const withParent: OrchestrationSubagent = {
      ...normalized,
      parent_node_id: input.parent_node_id ?? normalized.parent_node_id,
    }
    this.setState((prev) => ({
      ...prev,
      nodes: [...prev.nodes, withParent],
      selectedNodeId: withParent.id,
    }))
    return { ok: true, node: withParent }
  }

  async steerSubagent(id: string, text: string): Promise<boolean> {
    const trimmed = text.trim()
    if (!trimmed) return false
    const target = this.state.nodes.find((n) => n.id === id)
    if (!target || isReconcileOnlyStatus(target.status)) return false

    if (isExplicitMockMode()) {
      this.setState((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === id
            ? {
                ...node,
                status: 'working',
                steer_notes: [...(node.steer_notes ?? []), trimmed],
                updated_at: new Date().toISOString(),
              }
            : node,
        ),
      }))
      return true
    }

    const res = await apiRequest<{ node?: unknown }>('/api/v1/mira/subagents', {
      method: 'POST',
      body: { action: 'steer', id, text: trimmed },
      fetchImpl: this.fetchImpl,
    })
    if (!res.ok) {
      this.setState((prev) => ({ ...prev, error: res.error }))
      return false
    }
    const updated = normalizeServerNode(res.data.node)
    this.setState((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) =>
        node.id === id
          ? {
              ...(updated ?? node),
              steer_notes: [...(node.steer_notes ?? []), trimmed],
            }
          : node,
      ),
    }))
    return true
  }

  async resumeSubagent(id: string): Promise<boolean> {
    const target = this.state.nodes.find((n) => n.id === id)
    if (!target || isReconcileOnlyStatus(target.status)) return false

    if (isExplicitMockMode()) {
      this.setState((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === id
            ? { ...node, status: 'working', updated_at: new Date().toISOString() }
            : node,
        ),
      }))
      return true
    }

    const res = await apiRequest<{ node?: unknown }>('/api/v1/mira/subagents', {
      method: 'POST',
      body: { action: 'resume', id },
      fetchImpl: this.fetchImpl,
    })
    if (!res.ok) {
      this.setState((prev) => ({ ...prev, error: res.error }))
      return false
    }
    const updated = normalizeServerNode(res.data.node)
    if (updated) {
      this.setState((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) => (node.id === id ? { ...node, ...updated } : node)),
      }))
    }
    return true
  }

  async modelSwapSubagent(
    id: string,
    nextModel: string,
    reason = 'model-swap',
  ): Promise<OrchestrationSubagent | null> {
    const target = this.state.nodes.find((n) => n.id === id)
    if (!target || isReconcileOnlyStatus(target.status)) {
      return null
    }
    const model = nextModel.trim() || target.model

    if (isExplicitMockMode()) {
      const nextNode: OrchestrationSubagent = {
        ...target,
        id: `${target.id}-swap-${Date.now().toString(36)}`,
        model,
        status: 'working',
        previous_id: target.id,
        previous_model: target.model,
        swap_reason: reason,
        updated_at: new Date().toISOString(),
      }
      this.setState((prev) => ({
        ...prev,
        nodes: [...prev.nodes, nextNode],
        selectedNodeId: nextNode.id,
      }))
      return nextNode
    }

    const res = await apiRequest<{ previous?: unknown; node?: unknown }>(
      '/api/v1/mira/subagents',
      {
        method: 'POST',
        body: { action: 'model_swap', id, model, reason },
        fetchImpl: this.fetchImpl,
      },
    )
    if (!res.ok) {
      this.setState((prev) => ({ ...prev, error: res.error }))
      return null
    }

    const nextNode = normalizeServerNode(res.data.node)
    if (!nextNode) return null
    const lineageNode: OrchestrationSubagent = {
      ...nextNode,
      previous_id: target.id,
      previous_model: target.model,
      swap_reason: reason,
    }
    this.setState((prev) => ({
      ...prev,
      nodes: [...prev.nodes, lineageNode],
      selectedNodeId: lineageNode.id,
    }))
    return lineageNode
  }

  async rerunFailedSubagent(id: string): Promise<OrchestrationSubagent | null> {
    const target = this.state.nodes.find((n) => n.id === id)
    // Strict invariant: NEVER retry unknown/stale/lost; only rerun failed nodes.
    if (!target || target.status !== 'failed') {
      return null
    }
    return this.modelSwapSubagent(id, target.model, 'rerun_failed')
  }

  /** Monotonic counter making mock ids unique even for same-millisecond calls. */
  private btwMockSeq = 0

  async askBtw(
    question: string,
    fastModel = 'auto_fast',
  ): Promise<BtwEphemeralResponse | null> {
    const trimmed = question.trim()
    if (!trimmed) return null

    this.setState((prev) => ({ ...prev, btwLoading: true, btwError: null }))

    if (isExplicitMockMode()) {
      this.btwMockSeq += 1
      const response: BtwEphemeralResponse = {
        schema: 'lares.btw_ephemeral.v1',
        btw_id: `btw-${Date.now().toString(36)}-${this.btwMockSeq.toString(36)}`,
        session_id: this.state.sessionId,
        question: trimmed,
        answer: `[Mock Fast Answer] 针对「${trimmed}」的旁路速答：不影响主会话上下文。`,
        model_used: fastModel === 'auto_fast' ? 'gemini-3-flash' : fastModel,
        latency_ms: 148,
        pollutes_main_context: false,
        created_at: new Date().toISOString(),
      }
      // Strict invariant: do NOT mutate mainTranscript or contextXRay.
      this.setState((prev) => ({
        ...prev,
        btwLoading: false,
        btwHistory: pushBtwRing(prev.btwHistory, response),
      }))
      return response
    }

    const res = await apiRequest<BtwEphemeralResponse>('/api/v1/mira/btw', {
      method: 'POST',
      body: {
        session_id: this.state.sessionId,
        question: trimmed,
        fast_model: fastModel,
        include_context_snapshot: true,
      },
      schema: BtwEphemeralResponseSchema,
      fetchImpl: this.fetchImpl,
    })

    if (!res.ok) {
      this.setState((prev) => ({ ...prev, btwLoading: false, btwError: res.error }))
      return null
    }

    // Strict invariant: zero main-context pollution.
    this.setState((prev) => ({
      ...prev,
      btwLoading: false,
      btwError: null,
      btwHistory: pushBtwRing(prev.btwHistory, res.data),
    }))
    return res.data
  }

  insertBtwIntoMainSession(btwId: string): void {
    const item = this.state.btwHistory.find((entry) => entry.btw_id === btwId)
    if (!item) return
    const entry: MainTranscriptEntry = {
      id: `main-from-${item.btw_id}`,
      role: 'assistant',
      text: `[/btw 插入] ${item.question}\n${item.answer}`,
      source: 'btw_insert',
      created_at: new Date().toISOString(),
    }
    this.setState((prev) => ({
      ...prev,
      mainTranscript: [...prev.mainTranscript, entry],
    }))
  }

  async promoteBtwToSubagent(btwId: string): Promise<boolean> {
    const item = this.state.btwHistory.find((entry) => entry.btw_id === btwId)
    if (!item) return false
    const result = await this.spawnSubagent({
      depth: 1,
      role: 'research',
      runtime: this.state.activeRuntime,
      model: item.model_used,
      brief: `升级自 /btw：${item.question}`,
      workspace_mode: 'inherit',
    })
    return result.ok
  }

  async validateSwarm(runtime: AgentRuntimeId): Promise<SwarmValidationView> {
    if (!supportsNativeSwarm(runtime)) {
      const verdict: SwarmValidationView = {
        runtime,
        supported: false,
        reason: 'unsupported_runtime',
        message: SWARM_UNSUPPORTED_COPY,
        recommended_alternative: 'subagent_tree',
      }
      this.setState((prev) => ({ ...prev, swarmValidation: verdict, swarmBoard: null }))
      return verdict
    }

    if (isExplicitMockMode()) {
      const verdict: SwarmValidationView = {
        runtime,
        supported: true,
        message: `${runtime} 原生群集校验通过。`,
      }
      this.setState((prev) => ({ ...prev, swarmValidation: verdict }))
      return verdict
    }

    this.setState((prev) => ({ ...prev, swarmLoading: true, swarmError: null }))
    const res = await apiRequest<{ supported?: boolean; ok?: boolean; message?: string }>(
      '/api/v1/mira/swarm/validate',
      {
        method: 'POST',
        body: { runtime },
        fetchImpl: this.fetchImpl,
      },
    )

    if (!res.ok) {
      this.setState((prev) => ({ ...prev, swarmLoading: false, swarmError: res.error }))
      return {
        runtime,
        supported: false,
        message: res.error.message,
        recommended_alternative: 'subagent_tree',
      }
    }

    const supported = Boolean(res.data.supported ?? res.data.ok ?? true)
    const verdict: SwarmValidationView = {
      runtime,
      supported,
      message: supported
        ? `${runtime} 原生群集校验通过。`
        : SWARM_UNSUPPORTED_COPY,
      recommended_alternative: supported ? undefined : 'subagent_tree',
    }
    this.setState((prev) => ({ ...prev, swarmLoading: false, swarmValidation: verdict }))
    return verdict
  }

  async launchSwarm(runtime: AgentRuntimeId, title: string): Promise<boolean> {
    if (!supportsNativeSwarm(runtime)) {
      this.setState((prev) => ({
        ...prev,
        swarmBoard: null,
        swarmValidation: {
          runtime,
          supported: false,
          reason: 'unsupported_runtime',
          message: SWARM_UNSUPPORTED_COPY,
          recommended_alternative: 'subagent_tree',
        },
      }))
      return false
    }

    const cleanTitle = title.trim() || `${runtime.toUpperCase()} Native Swarm`

    if (isExplicitMockMode()) {
      const board: ExclusiveSwarmBoard = {
        schema: 'lares.exclusive_swarm.v1',
        runtime,
        title: cleanTitle,
        members: [
          {
            name: 'lead',
            model: runtime === 'agy' ? 'gemini-3-pro' : 'kimi-k2',
            workspace_mode: 'inherit',
            state: 'working',
            last_summary: '协调群集任务分配',
          },
          {
            name: 'worker-1',
            model: runtime === 'agy' ? 'gemini-3-flash' : 'kimi-k2',
            workspace_mode: 'share',
            worktree_label: 'share/swarm-w1',
            state: 'waiting',
            last_summary: '就绪，等待任务分发',
          },
        ],
        messages: [
          {
            seq: 1,
            from: 'lead',
            to: 'worker-1',
            text: `已启动 ${cleanTitle} 原生群集通道`,
            created_at: new Date().toISOString(),
          },
        ],
      }
      this.setState((prev) => ({ ...prev, swarmBoard: board, swarmError: null }))
      return true
    }

    this.setState((prev) => ({ ...prev, swarmLoading: true, swarmError: null }))
    const res = await apiRequest<{ board?: unknown }>('/api/v1/mira/swarm/validate', {
      method: 'POST',
      body: {
        runtime,
        launch: true,
        title: cleanTitle,
        members: [
          { name: 'lead', model: 'auto', workspace_mode: 'inherit' },
        ],
      },
      fetchImpl: this.fetchImpl,
    })

    if (!res.ok) {
      this.setState((prev) => ({ ...prev, swarmLoading: false, swarmError: res.error }))
      return false
    }

    const parsed = ExclusiveSwarmBoardSchema.safeParse(res.data.board ?? res.data)
    this.setState((prev) => ({
      ...prev,
      swarmLoading: false,
      swarmBoard: parsed.success ? parsed.data : prev.swarmBoard,
    }))
    return parsed.success
  }

  enqueuePrompt(text: string, priority: 'normal' | 'high' = 'normal'): void {
    const trimmed = text.trim()
    if (!trimmed) return
    const item: QueuedPrompt = {
      id: `pq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      text: trimmed,
      priority,
      created_at: new Date().toISOString(),
    }
    this.setState((prev) => ({
      ...prev,
      promptQueue: [...prev.promptQueue, item],
    }))
  }

  /** Flips a queued prompt between normal/high priority in place (no re-order). */
  toggleQueuedPromptPriority(id: string): void {
    this.setState((prev) => ({
      ...prev,
      promptQueue: prev.promptQueue.map((item) =>
        item.id === id
          ? { ...item, priority: item.priority === 'high' ? 'normal' : 'high' }
          : item,
      ),
    }))
  }

  /**
   * Posts a message onto the active Exclusive Swarm board. Strictly guarded: returns false
   * without touching the board when the active runtime is not AGY/Kimi or no board is live,
   * so this stays disabled on all other runtimes in both mock and live mode.
   */
  async postSwarmMessage(
    text: string,
    to = 'all',
  ): Promise<
    | { ok: true; seq: number }
    | { ok: false; reason: 'unsupported_runtime' | 'no_active_board' | 'empty_text' }
  > {
    const trimmed = text.trim()
    if (!trimmed) return { ok: false, reason: 'empty_text' }

    const runtime = this.state.activeRuntime
    if (!supportsNativeSwarm(runtime)) {
      this.setState((prev) => ({
        ...prev,
        swarmValidation: {
          runtime,
          supported: false,
          reason: 'unsupported_runtime',
          message: SWARM_UNSUPPORTED_COPY,
          recommended_alternative: 'subagent_tree',
        },
      }))
      return { ok: false, reason: 'unsupported_runtime' }
    }

    const board = this.state.swarmBoard
    if (!board || board.runtime !== runtime) {
      return { ok: false, reason: 'no_active_board' }
    }

    if (isExplicitMockMode()) {
      const nextSeq = board.messages.reduce((max, m) => Math.max(max, m.seq), 0) + 1
      this.setState((prev) => ({
        ...prev,
        swarmBoard: prev.swarmBoard
          ? {
              ...prev.swarmBoard,
              messages: [
                ...prev.swarmBoard.messages,
                {
                  seq: nextSeq,
                  from: 'owner',
                  to,
                  text: trimmed,
                  created_at: new Date().toISOString(),
                },
              ],
            }
          : prev.swarmBoard,
      }))
      return { ok: true, seq: nextSeq }
    }

    const res = await apiRequest<{ board?: unknown; seq?: number }>(
      '/api/v1/mira/swarm/messages',
      {
        method: 'POST',
        body: { runtime, to, text: trimmed },
        fetchImpl: this.fetchImpl,
      },
    )
    if (!res.ok) {
      this.setState((prev) => ({ ...prev, swarmError: res.error }))
      return { ok: false, reason: 'no_active_board' }
    }
    const parsed = ExclusiveSwarmBoardSchema.safeParse(res.data.board ?? res.data)
    if (parsed.success) {
      this.setState((prev) => ({ ...prev, swarmBoard: parsed.data, swarmError: null }))
    }
    return { ok: true, seq: typeof res.data.seq === 'number' ? res.data.seq : 0 }
  }

  removeQueuedPrompt(id: string): void {
    this.setState((prev) => ({
      ...prev,
      promptQueue: prev.promptQueue.filter((item) => item.id !== id),
    }))
  }

  moveQueuedPrompt(id: string, direction: 'up' | 'down'): void {
    this.setState((prev) => {
      const idx = prev.promptQueue.findIndex((item) => item.id === id)
      if (idx < 0) return prev
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1
      if (swapIdx < 0 || swapIdx >= prev.promptQueue.length) return prev
      const next = [...prev.promptQueue]
      const [moved] = next.splice(idx, 1)
      next.splice(swapIdx, 0, moved)
      return { ...prev, promptQueue: next }
    })
  }

  dispatchNextPrompt(): QueuedPrompt | null {
    const [head, ...rest] = this.state.promptQueue
    if (!head) return null
    const entry: MainTranscriptEntry = {
      id: `main-pq-${head.id}`,
      role: 'user',
      text: head.text,
      source: 'main',
      created_at: new Date().toISOString(),
    }
    this.setState((prev) => ({
      ...prev,
      promptQueue: rest,
      mainTranscript: [...prev.mainTranscript, entry],
    }))
    return head
  }

  async createHandoff(input: HandoffInput): Promise<HandoffRecord | null> {
    const summary = input.summary.trim()
    if (!summary) return null

    const safeSwarm = Boolean(input.native_swarm) && supportsNativeSwarm(input.to_runtime)
    this.setState((prev) => ({ ...prev, handoffLoading: true, handoffError: null }))

    if (isExplicitMockMode()) {
      const record: HandoffRecord = {
        id: `ho-${Date.now().toString(36)}`,
        from_runtime: input.from_runtime,
        to_runtime: input.to_runtime,
        session_id: this.state.sessionId,
        summary,
        native_swarm: safeSwarm,
        decisions: input.decisions ?? [],
        open_questions: input.open_questions ?? [],
        redacted: true,
        created_at: new Date().toISOString(),
      }
      this.setState((prev) => ({
        ...prev,
        handoffLoading: false,
        handoffs: [record, ...prev.handoffs],
      }))
      return record
    }

    const res = await apiRequest<Record<string, unknown>>('/api/v1/mira/handoff', {
      method: 'POST',
      body: {
        from_runtime: input.from_runtime,
        to_runtime: input.to_runtime,
        session_id: this.state.sessionId,
        summary,
        decisions: input.decisions ?? [],
        open_questions: input.open_questions ?? [],
        native_swarm: safeSwarm,
      },
      fetchImpl: this.fetchImpl,
    })

    if (!res.ok) {
      this.setState((prev) => ({
        ...prev,
        handoffLoading: false,
        handoffError: res.error,
      }))
      return null
    }

    const record: HandoffRecord = {
      id:
        typeof res.data.handoff_id === 'string'
          ? res.data.handoff_id
          : `ho-${Date.now().toString(36)}`,
      from_runtime: input.from_runtime,
      to_runtime: input.to_runtime,
      session_id: this.state.sessionId,
      summary: typeof res.data.summary === 'string' ? res.data.summary : summary,
      native_swarm: safeSwarm,
      decisions: input.decisions ?? [],
      open_questions: input.open_questions ?? [],
      redacted: true,
      created_at: new Date().toISOString(),
    }
    this.setState((prev) => ({
      ...prev,
      handoffLoading: false,
      handoffs: [record, ...prev.handoffs],
    }))
    return record
  }

  async executeCheckpointAction(
    checkpoint: CheckpointItem,
    action: 'rewind' | 'fork',
  ): Promise<RewindRecord | null> {
    this.setState((prev) => ({ ...prev, rewindLoading: true, rewindError: null }))

    if (isExplicitMockMode()) {
      const record: RewindRecord = {
        id: `rw-${Date.now().toString(36)}`,
        action,
        checkpoint_ref: checkpoint.checkpoint_ref,
        run_ref: checkpoint.run_ref,
        resulting_ref:
          action === 'fork'
            ? `${checkpoint.branch}-fork-${Date.now().toString(36).slice(-4)}`
            : checkpoint.checkpoint_ref,
        created_at: new Date().toISOString(),
      }
      this.setState((prev) => ({
        ...prev,
        rewindLoading: false,
        rewindHistory: [record, ...prev.rewindHistory],
      }))
      return record
    }

    const res = await apiRequest<Record<string, unknown>>('/api/v1/mira/rewind', {
      method: 'POST',
      body: {
        run_ref: checkpoint.run_ref,
        checkpoint_ref: checkpoint.checkpoint_ref,
        action,
      },
      fetchImpl: this.fetchImpl,
    })

    if (!res.ok) {
      this.setState((prev) => ({
        ...prev,
        rewindLoading: false,
        rewindError: res.error,
      }))
      return null
    }

    const record: RewindRecord = {
      id: `rw-${Date.now().toString(36)}`,
      action,
      checkpoint_ref: checkpoint.checkpoint_ref,
      run_ref: checkpoint.run_ref,
      resulting_ref:
        typeof res.data.fork_ref === 'string'
          ? res.data.fork_ref
          : checkpoint.checkpoint_ref,
      created_at: new Date().toISOString(),
    }
    this.setState((prev) => ({
      ...prev,
      rewindLoading: false,
      rewindHistory: [record, ...prev.rewindHistory],
    }))
    return record
  }
}

export const subagentStore = new SubagentStore()

export function useOrchestrationState<T>(
  selector: (state: OrchestrationState) => T,
): T {
  return useSyncExternalStore(
    subagentStore.subscribe,
    () => selector(subagentStore.getSnapshot()),
    () => selector(subagentStore.getSnapshot()),
  )
}

export const RUNTIME_DISPLAY_NAMES: Record<AgentRuntimeId, string> = {
  agy: 'Antigravity (AGY)',
  kimi: 'Kimi Code',
  claude_code: 'Claude Code',
  codex: 'Codex CLI',
  pi: 'Pi Agent',
  gemini: 'Gemini CLI',
  ollama: 'Ollama Local',
}

export { AGENT_RUNTIME_IDS }
