/**
 * Exclusive native Swarm bridge (Mira v7).
 *
 * INVARIANT: native Swarm is strictly exclusive to `agy` (Antigravity) and `kimi` (Kimi Code).
 * Every other runtime (claude_code, codex, pi, gemini, ollama) MUST receive a structured
 * rejection recommending the `subagent` execution-tree mode instead. There is no
 * "try anyway" path and no per-runtime feature flag that widens this set: the set is
 * the contract (packages/contracts/src/mira-orchestration.ts SWARM_CAPABLE_RUNTIMES).
 */
import {
  AGENT_RUNTIME_IDS,
  ExclusiveSwarmBoardSchema,
  supportsNativeSwarm,
  type AgentRuntimeId,
  type ExclusiveSwarmBoard,
  type ExclusiveSwarmMember,
  type SwarmCapableRuntimeId,
} from '../../../packages/contracts/src/mira-orchestration.js'

/** Runtimes that can host a native swarm. Single source of truth = the frozen contract. */
export const NATIVE_SWARM_RUNTIMES = ['agy', 'kimi'] as const satisfies readonly SwarmCapableRuntimeId[]

export type SwarmRuntimeRejection = {
  ok: false
  error: 'SWARM_RUNTIME_UNSUPPORTED'
  runtime: AgentRuntimeId
  message: string
  supported_runtimes: readonly SwarmCapableRuntimeId[]
  recommended_mode: 'subagent'
  /** Drop-in alternative the caller can switch to without re-planning. */
  alternative: { mode: 'subagent'; max_depth: 2; reason: string }
}

export type SwarmLaunchAccept = {
  ok: true
  runtime: SwarmCapableRuntimeId
  board: ExclusiveSwarmBoard
}

export type SwarmLaunchResult = SwarmLaunchAccept | SwarmRuntimeRejection

export const MAX_SWARM_MEMBERS = 8

export type SwarmLaunchInput = {
  runtime: string
  title: string
  members?: Array<Omit<ExclusiveSwarmMember, 'state' | 'last_summary'>>
}

const id = (p: string) => `${p}_${crypto.randomUUID().replaceAll('-', '')}`

export function isSwarmRuntime(runtime: string): runtime is SwarmCapableRuntimeId {
  return supportsNativeSwarm(runtime)
}

/** Rejects unknown runtimes with a distinct reason so typos never masquerade as "unsupported". */
export function assertKnownRuntime(runtime: string): AgentRuntimeId | undefined {
  return (AGENT_RUNTIME_IDS as readonly string[]).includes(runtime) ? (runtime as AgentRuntimeId) : undefined
}

/**
 * Validates (and when supported, materialises) a native swarm launch. This function is
 * pure: it never spawns processes. `ok: false` is a first-class, expected outcome.
 */
export function launchNativeSwarm(input: SwarmLaunchInput): SwarmLaunchResult {
  const known = assertKnownRuntime(input.runtime)
  if (!known) {
    return {
      ok: false,
      error: 'SWARM_RUNTIME_UNSUPPORTED',
      runtime: input.runtime as AgentRuntimeId,
      message: `Unknown agent runtime "${input.runtime}". Known runtimes: ${AGENT_RUNTIME_IDS.join(', ')}.`,
      supported_runtimes: NATIVE_SWARM_RUNTIMES,
      recommended_mode: 'subagent',
      alternative: { mode: 'subagent', max_depth: 2, reason: 'unknown_runtime' },
    }
  }
  if (!isSwarmRuntime(known)) {
    return {
      ok: false,
      error: 'SWARM_RUNTIME_UNSUPPORTED',
      runtime: known,
      message: `${known} does not provide a native Swarm. Native Swarm is exclusive to ${NATIVE_SWARM_RUNTIMES.join(' and ')}; use the subagent execution-tree mode for ${known}.`,
      supported_runtimes: NATIVE_SWARM_RUNTIMES,
      recommended_mode: 'subagent',
      alternative: { mode: 'subagent', max_depth: 2, reason: 'runtime_lacks_native_swarm' },
    }
  }
  const members = (input.members ?? []).slice(0, MAX_SWARM_MEMBERS)
  if (members.length === 0) {
    return {
      ok: false,
      error: 'SWARM_RUNTIME_UNSUPPORTED',
      runtime: known,
      message: 'A native swarm needs at least one member.',
      supported_runtimes: NATIVE_SWARM_RUNTIMES,
      recommended_mode: 'subagent',
      alternative: { mode: 'subagent', max_depth: 2, reason: 'no_members' },
    }
  }
  const board = ExclusiveSwarmBoardSchema.parse({
    schema: 'lares.exclusive_swarm.v1',
    runtime: known,
    title: input.title.trim().slice(0, 140) || 'Untitled swarm',
    members: members.map((m) => ({ ...m, state: 'working' as const, last_summary: '' })),
    messages: [],
  })
  return { ok: true, runtime: known, board }
}

/** `POST /api/v1/mira/swarm/validate` shape: a dry-run verdict without building a board. */
export function validateSwarmRuntime(runtime: string): { ok: boolean; runtime: string; supports_native_swarm: boolean; supported_runtimes: readonly SwarmCapableRuntimeId[]; recommended_mode: 'swarm' | 'subagent'; rejection?: SwarmRuntimeRejection } {
  const res = launchNativeSwarm({ runtime, title: 'validate', members: [{ name: 'probe', model: 'probe', workspace_mode: 'inherit' }] })
  if (res.ok) return { ok: true, runtime, supports_native_swarm: true, supported_runtimes: NATIVE_SWARM_RUNTIMES, recommended_mode: 'swarm' }
  const supports = supportsNativeSwarm(runtime)
  return {
    ok: supports,
    runtime,
    supports_native_swarm: supports,
    supported_runtimes: NATIVE_SWARM_RUNTIMES,
    recommended_mode: 'subagent',
    ...(supports ? {} : { rejection: res }),
  }
}

/** Member state transitions a swarm driver may report; unknown transitions are ignored. */
export function transitionMember(board: ExclusiveSwarmBoard, name: string, state: ExclusiveSwarmMember['state'], summary?: string): ExclusiveSwarmBoard {
  const member = board.members.find((m) => m.name === name)
  if (!member || member.state === state) return board
  return ExclusiveSwarmBoardSchema.parse({
    ...board,
    members: board.members.map((m) => (m.name === name ? { ...m, state, last_summary: summary ?? m.last_summary } : m)),
    messages: summary ? [...board.messages, { seq: board.messages.length + 1, from: name, to: 'lead', text: summary.slice(0, 2000), created_at: new Date().toISOString() }] : board.messages,
  })
}

/** Convenience for routes/tests: a new member object with a stable id-free shape. */
export function makeSwarmMember(input: Omit<ExclusiveSwarmMember, 'state' | 'last_summary'>): Omit<ExclusiveSwarmMember, 'state' | 'last_summary'> {
  return { name: input.name.slice(0, 80), model: input.model.slice(0, 80), workspace_mode: input.workspace_mode, ...(input.worktree_label ? { worktree_label: input.worktree_label.slice(0, 200) } : {}) }
}

export { id as swarmId }
