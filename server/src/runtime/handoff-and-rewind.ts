/**
 * Cross-agent handoff (`/handoff`) + checkpoint rewind/fork (Mira v7).
 *
 * Two responsibilities, both thin wrappers that never duplicate worktree state:
 *   1. `packageHandoff` — turns a finished/active session into a self-contained, redacted
 *      brief another runtime can resume from. Capability-honest: it records what the
 *      receiving runtime can and cannot do (e.g. only agy/kimi can continue a native swarm).
 *   2. `rewindToFork` — wraps the existing WorktreeManager checkpoints so a session can
 *      rewind to a checkpoint or fork a new line from one, with the busy/dirty guards
 *      the manager already enforces.
 */
import type { AgentRuntimeId } from '../../../packages/contracts/src/mira-orchestration.js'
import { supportsNativeSwarm } from '../../../packages/contracts/src/mira-orchestration.js'

export const HANDOFF_SCHEMA = 'lares.handoff.v1' as const
export const MAX_HANDOFF_CHARS = 12_000

export type HandoffSource = {
  runtime: AgentRuntimeId
  session_id: string
  model?: string
  cwd?: string
  branch?: string
  worktree_ref?: string
  checkpoint_ref?: string
  summary: string
  decisions?: string[]
  open_questions?: string[]
  files_touched?: string[]
  commands_run?: string[]
  diff_summary?: string
  native_swarm?: boolean
}

export type HandoffPackage = {
  schema: typeof HANDOFF_SCHEMA
  handoff_id: string
  from: { runtime: AgentRuntimeId; session_id: string; model?: string }
  to: { runtime: AgentRuntimeId; can_continue_native_swarm: boolean; recommended_mode: 'subagent' | 'swarm' }
  title: string
  brief: string
  context: { cwd?: string; branch?: string; worktree_ref?: string; checkpoint_ref?: string; files_touched: string[]; commands_run: string[]; diff_summary?: string }
  decisions: string[]
  open_questions: string[]
  /** True when content was truncated to stay within MAX_HANDOFF_CHARS. */
  truncated: boolean
  created_at: string
}

const clip = (s: string | undefined, n: number) => (s ? String(s).slice(0, n) : undefined)

/** Redacts obvious secrets so a handoff packet can be pasted between agents safely. */
const SECRET_RES = [
  [/(sk-[A-Za-z0-9_-]{8,})/g, 'sk-[redacted]'],
  [/(ghp_[A-Za-z0-9]{8,})/g, 'ghp_[redacted]'],
  [/(xox[baprs]-[A-Za-z0-9-]{8,})/g, 'xox[redacted]'],
  [/(AKIA[0-9A-Z]{12,})/g, 'AKIA[redacted]'],
  [/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)(\S+)/gi, '$1[redacted]'],
]
export function redactHandoffSecrets(text: string): string {
  let out = text
  for (const [re, rep] of SECRET_RES as Array<[RegExp, string]>) out = out.replace(re, rep as string)
  return out
}

export function packageHandoff(src: HandoffSource, to: AgentRuntimeId, deps: { now?: () => string; id?: () => string } = {}): HandoffPackage {
  if (!src.session_id) throw new Error('handoff: session_id is required')
  if (!String(src.summary ?? '').trim()) throw new Error('handoff: summary is required')
  const canSwarm = supportsNativeSwarm(to) && Boolean(src.native_swarm)
  const files = [...new Set((src.files_touched ?? []).map((f) => String(f).slice(0, 300)))].slice(0, 200)
  const commands = (src.commands_run ?? []).map((c) => redactHandoffSecrets(String(c).slice(0, 400))).slice(0, 100)
  const decisions = (src.decisions ?? []).map((d) => redactHandoffSecrets(String(d).slice(0, 500))).slice(0, 50)
  const questions = (src.open_questions ?? []).map((q) => redactHandoffSecrets(String(q).slice(0, 500))).slice(0, 50)
  let truncated = false
  const clipMark = (s: string | undefined, n: number): string | undefined => { if (s !== undefined && s.length > n) truncated = true; return clip(s, n) }
  const summary = clipMark(src.summary, 6000)
  let brief = buildBrief({ ...src, summary: summary ?? '' }, to, canSwarm)
  if (brief.length > MAX_HANDOFF_CHARS) { brief = brief.slice(0, MAX_HANDOFF_CHARS); truncated = true }
  if ((src.files_touched?.length ?? 0) > 200 || (src.commands_run?.length ?? 0) > 100 || (src.decisions?.length ?? 0) > 50 || (src.open_questions?.length ?? 0) > 50) truncated = true
  if ((src.files_touched ?? []).some((f) => String(f).length > 300) || (src.commands_run ?? []).some((c) => String(c).length > 400) || (src.decisions ?? []).some((d) => String(d).length > 500) || (src.open_questions ?? []).some((q) => String(q).length > 500)) truncated = true
  if (src.diff_summary && src.diff_summary.length > 8000) truncated = true
  return {
    schema: HANDOFF_SCHEMA,
    handoff_id: (deps.id ?? (() => `ho_${crypto.randomUUID().replaceAll('-', '')}`))(),
    from: { runtime: src.runtime, session_id: src.session_id, ...(src.model ? { model: src.model } : {}) },
    to: { runtime: to, can_continue_native_swarm: canSwarm, recommended_mode: canSwarm ? 'swarm' : 'subagent' },
    title: `${label(src.runtime)} → ${label(to)}: ${firstLine(src.summary).slice(0, 100)}`,
    brief,
    context: {
      ...(src.cwd ? { cwd: src.cwd } : {}),
      ...(src.branch ? { branch: src.branch } : {}),
      ...(src.worktree_ref ? { worktree_ref: src.worktree_ref } : {}),
      ...(src.checkpoint_ref ? { checkpoint_ref: src.checkpoint_ref } : {}),
      files_touched: files,
      commands_run: commands,
      ...(src.diff_summary ? { diff_summary: clip(redactHandoffSecrets(src.diff_summary), 8000) } : {}),
    },
    decisions,
    open_questions: questions,
    truncated,
    created_at: (deps.now ?? (() => new Date().toISOString()))(),
  }
}

function firstLine(s: string): string { return String(s).split('\n')[0]?.trim() ?? '' }
function label(r: string): string { return r === 'claude_code' ? 'Claude Code' : r === 'codex' ? 'Codex' : r === 'gemini' ? 'Gemini' : r === 'pi' ? 'Pi' : r === 'ollama' ? 'Ollama' : r === 'kimi' ? 'Kimi' : r === 'agy' ? 'Antigravity' : r }

function buildBrief(src: HandoffSource, to: AgentRuntimeId, canSwarm: boolean): string {
  const lines: string[] = []
  lines.push(`# Handoff: ${label(src.runtime)} → ${label(to)}`)
  lines.push('')
  lines.push('## Where things stand')
  lines.push(redactHandoffSecrets(clip(src.summary, 6000) ?? ''))
  if (src.cwd || src.branch) lines.push('', `Working in \`${src.cwd ?? '?'}\` on branch \`${src.branch ?? '?'}\`.`)
  if (src.decisions?.length) lines.push('', '## Decisions already made (do not relitigate)', ...src.decisions.map((d) => `- ${redactHandoffSecrets(d)}`))
  if (src.open_questions?.length) lines.push('', '## Open questions', ...src.open_questions.map((q) => `- ${redactHandoffSecrets(q)}`))
  if (src.files_touched?.length) lines.push('', '## Files touched', ...src.files_touched.map((f) => `- \`${f}\``))
  if (src.commands_run?.length) lines.push('', '## Commands run', ...src.commands_run.map((c) => `- ${redactHandoffSecrets(c)}`))
  if (src.diff_summary) lines.push('', '## Diff summary', '```', redactHandoffSecrets(clip(src.diff_summary, 4000) ?? ''), '```')
  lines.push('', '## How to continue')
  if (src.native_swarm && !canSwarm) {
    lines.push(`The source session used a native swarm. ${label(to)} does not provide native Swarm (exclusive to agy and kimi); continue with the subagent execution-tree mode (depth ≤ 2).`)
  } else if (canSwarm) {
    lines.push('Native swarm may continue on this runtime, or switch to subagents for tighter control.')
  } else {
    lines.push(`Use the subagent execution-tree mode (depth ≤ 2). ${label(to)} has no native Swarm.`)
  }
  if (src.checkpoint_ref) lines.push(`Checkpoint to rewind to if needed: \`${src.checkpoint_ref}\`.`)
  return lines.join('\n')
}

/** Narrow port over WorktreeManager so this wrapper stays unit-testable. */
export type CheckpointPort = {
  listCheckpointsForRun(owner: string, runRef: string): Array<{ checkpoint_ref: string; seq: number; created_at: string; git_ref: string; label: string }>
  restoreCheckpoint(owner: string, checkpointRef: string): { checkpoint: { checkpoint_ref: string; run_ref: string; worktree_ref: string }; worktree: { worktree_ref: string } }
  createCheckpoint(owner: string, runRef: string, worktreeRef: string, input?: { label?: string; changed_files?: string[]; insertions?: number; deletions?: number }): { checkpoint_ref: string; seq: number; git_ref: string }
  acquireWorktree(owner: string, input: { workspace_ref?: string; branch?: string; base_branch?: string; writer_run_ref?: string; readonly_run_ref?: string }): { worktree_ref: string; branch: string }
  releaseWorktree(owner: string, worktreeRef: string, options?: { force?: boolean; run_ref?: string }): unknown
}

export type RewindResult = {
  ok: true
  action: 'rewind' | 'fork'
  checkpoint_ref: string
  run_ref: string
  worktree_ref: string
  /** For fork: the new run/line created from the checkpoint. */
  forked_run_ref?: string
  forked_worktree_ref?: string
  restored_at: string
}

export type RewindInput = {
  owner: string
  run_ref: string
  checkpoint_ref: string
  /** fork = restore the checkpoint on a NEW worktree/branch, leaving the current line intact. */
  action: 'rewind' | 'fork'
  fork?: { branch?: string; base_branch?: string; workspace_ref?: string }
}

/**
 * Rewinds a run's worktree to a checkpoint (in place) or forks a new line from it.
 * Delegates all git safety (busy writer, dirty tree, hidden refs) to WorktreeManager.
 */
export function rewindToFork(port: CheckpointPort, input: RewindInput, deps: { now?: () => string; id?: () => string } = {}): RewindResult {
  const { owner, run_ref: runRef, checkpoint_ref: checkpointRef, action } = input
  if (action !== 'rewind' && action !== 'fork') throw new Error('rewind: action must be rewind or fork')
  const owned = port.listCheckpointsForRun(owner, runRef).find((c) => c.checkpoint_ref === checkpointRef)
  if (!owned) throw new Error(`rewind: checkpoint ${checkpointRef} does not belong to run ${runRef}`)
  if (action === 'rewind') {
    const r = port.restoreCheckpoint(owner, checkpointRef)
    return { ok: true, action: 'rewind', checkpoint_ref: checkpointRef, run_ref: r.checkpoint.run_ref, worktree_ref: r.worktree.worktree_ref, restored_at: (deps.now ?? (() => new Date().toISOString()))() }
  }
  // Fork: restore on the source worktree to materialise the tree, then copy the line to a new worktree.
  const restored = port.restoreCheckpoint(owner, checkpointRef)
  const newRun = (deps.id ?? (() => `run_${crypto.randomUUID().replaceAll('-', '')}`))()
  const lease = port.acquireWorktree(owner, {
    workspace_ref: input.fork?.workspace_ref, base_branch: input.fork?.base_branch ?? restored.worktree.worktree_ref,
    branch: input.fork?.branch ?? `${newRun.slice(0, 12)}`, writer_run_ref: newRun,
  })
  const cp = port.createCheckpoint(owner, newRun, lease.worktree_ref, { label: `Forked from ${checkpointRef}` })
  port.releaseWorktree(owner, lease.worktree_ref, { run_ref: newRun })
  return { ok: true, action: 'fork', checkpoint_ref: checkpointRef, run_ref: runRef, worktree_ref: restored.worktree.worktree_ref, forked_run_ref: newRun, forked_worktree_ref: lease.worktree_ref, restored_at: (deps.now ?? (() => new Date().toISOString()))(), ...(cp ? { forked_checkpoint_ref: cp.checkpoint_ref } : {}) } as RewindResult
}
