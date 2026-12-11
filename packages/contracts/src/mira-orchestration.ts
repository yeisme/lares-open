import { z } from 'zod'

/**
 * Capability-honest agent runtime registry:
 * - Native Swarm is strictly exclusive to 'agy' (Antigravity) and 'kimi' (Kimi Code).
 * - All other runtimes default to Subagent execution trees (depth <= 2).
 * - Every runtime supports /btw ephemeral side-questions (zero main-context pollution).
 */
export const AGENT_RUNTIME_IDS = ['agy', 'kimi', 'claude_code', 'codex', 'pi', 'gemini', 'ollama'] as const
export type AgentRuntimeId = (typeof AGENT_RUNTIME_IDS)[number]

export const SWARM_CAPABLE_RUNTIMES = ['agy', 'kimi'] as const
export type SwarmCapableRuntimeId = (typeof SWARM_CAPABLE_RUNTIMES)[number]

export function supportsNativeSwarm(runtime: string): runtime is SwarmCapableRuntimeId {
  return runtime === 'agy' || runtime === 'kimi'
}

export const HerdrTriageStateSchema = z.enum(['needs_you', 'working', 'settled'])
export type HerdrTriageState = z.infer<typeof HerdrTriageStateSchema>

export const TranscriptStepDisclosureSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  detail: z.string(),
  elapsed_ms: z.number().int().nonnegative().optional(),
})
export type TranscriptStepDisclosure = z.infer<typeof TranscriptStepDisclosureSchema>

export const InteractiveCliPromptSchema = z.object({
  prompt_id: z.string().min(1),
  pane_ref: z.string().min(1),
  title: z.string().min(1),
  kind: z.string().default('Bash command'),
  command: z.string().optional(),
  description: z.string().optional(),
  options: z.array(z.string().min(1)).min(1),
  default_index: z.number().int().nonnegative().default(0),
})
export type InteractiveCliPrompt = z.infer<typeof InteractiveCliPromptSchema>

export const SubagentNodeSchema = z.object({
  id: z.string().min(1),
  parent_session_id: z.string().min(1),
  depth: z.number().int().min(1).max(2),
  role: z.string().min(1),
  runtime: z.enum(AGENT_RUNTIME_IDS),
  model: z.string().min(1),
  workspace_mode: z.enum(['inherit', 'worktree', 'branch']).default('inherit'),
  worktree_branch: z.string().optional(),
  status: z.enum(['working', 'needs_you', 'done', 'failed']),
  brief: z.string().min(1),
  tools_summary: z.array(z.string()).default([]),
  result_summary: z.string().optional(),
  diff_stat: z.string().optional(),
  elapsed_ms: z.number().int().nonnegative().default(0),
  tokens_used: z.number().int().nonnegative().default(0),
})
export type SubagentNode = z.infer<typeof SubagentNodeSchema>

export const BtwEphemeralRequestSchema = z.object({
  session_id: z.string().min(1),
  question: z.string().min(1).max(4000),
  fast_model: z.string().default('auto_fast'),
  include_context_snapshot: z.boolean().default(true),
})
export type BtwEphemeralRequest = z.infer<typeof BtwEphemeralRequestSchema>

export const BtwEphemeralResponseSchema = z.object({
  schema: z.literal('lares.btw_ephemeral.v1'),
  btw_id: z.string().min(1),
  session_id: z.string().min(1),
  question: z.string(),
  answer: z.string(),
  model_used: z.string(),
  latency_ms: z.number().int().nonnegative(),
  pollutes_main_context: z.literal(false),
  created_at: z.string(),
})
export type BtwEphemeralResponse = z.infer<typeof BtwEphemeralResponseSchema>

export const ExclusiveSwarmMemberSchema = z.object({
  name: z.string().min(1),
  model: z.string().min(1),
  workspace_mode: z.enum(['inherit', 'share', 'branch']),
  worktree_label: z.string().optional(),
  state: z.enum(['working', 'waiting', 'stopped', 'killed']),
  last_summary: z.string().default(''),
})
export type ExclusiveSwarmMember = z.infer<typeof ExclusiveSwarmMemberSchema>

export const ExclusiveSwarmBoardSchema = z.object({
  schema: z.literal('lares.exclusive_swarm.v1'),
  runtime: z.enum(SWARM_CAPABLE_RUNTIMES),
  title: z.string().min(1),
  members: z.array(ExclusiveSwarmMemberSchema),
  messages: z.array(z.object({
    seq: z.number().int().positive(),
    from: z.string().min(1),
    to: z.string().min(1),
    text: z.string(),
    created_at: z.string(),
  })),
})
export type ExclusiveSwarmBoard = z.infer<typeof ExclusiveSwarmBoardSchema>

/**
 * Whether `primary_used_pct` reflects a real reading. `unknown` MUST be rendered as
 * "未知" (never as `0%` / "未使用"): the field is additive and defaults to `unknown` so a
 * payload that predates it is treated as unmeasured rather than silently trusted.
 */
export const QuotaMeasurementStateSchema = z.enum(['measured', 'estimated', 'unknown'])
export type QuotaMeasurementState = z.infer<typeof QuotaMeasurementStateSchema>

/** Pure per-agent native quota snapshot (zero external gateway coupling). */
export const NativeAgentQuotaItemSchema = z.object({
  runtime: z.enum(AGENT_RUNTIME_IDS),
  display_name: z.string().min(1),
  machine_ref: z.string().min(1),
  account_label: z.string(),
  supports_swarm: z.boolean(),
  primary_window_label: z.string(),
  /** Kept as a required number for backward compatibility; read it through `measurement_state`. */
  primary_used_pct: z.number().min(0).max(100),
  measurement_state: QuotaMeasurementStateSchema.default('unknown'),
  resets_at: z.string().optional(),
  secondary_summary: z.string().default(''),
  today_tokens: z.number().int().nonnegative().default(0),
  source: z.enum(['native_probe', 'session_counter', 'local_runtime']).default('native_probe'),
})
export type NativeAgentQuotaItem = z.infer<typeof NativeAgentQuotaItemSchema>

export const NativeAgentQuotaSnapshotSchema = z.object({
  schema: z.literal('lares.agent_quota.v1'),
  generated_at: z.string(),
  items: z.array(NativeAgentQuotaItemSchema),
})
export type NativeAgentQuotaSnapshot = z.infer<typeof NativeAgentQuotaSnapshotSchema>

export const RemoteMachineWakeRequestSchema = z.object({
  machine_ref: z.string().min(1),
  method: z.enum(['wol', 'cloud_vm', 'ssh_probe']),
  mac_address: z.string().optional(),
  via_relay_machine: z.string().optional(),
  auto_attach_herdr: z.boolean().default(true),
})
export type RemoteMachineWakeRequest = z.infer<typeof RemoteMachineWakeRequestSchema>

export const ContextXRaySchema = z.object({
  total_tokens: z.number().int().nonnegative(),
  max_tokens: z.number().int().positive(),
  segments: z.array(z.object({
    label: z.string().min(1),
    tokens: z.number().int().nonnegative(),
  })),
})
export type ContextXRay = z.infer<typeof ContextXRaySchema>
