import { z } from 'zod'

export const AGENT_PLAN_CAPABILITY_FLAGS = ['agent_plan_v1'] as const
export const WORK_SUBMENU_CAPABILITY_FLAGS = ['work_submenu_v1'] as const
export const FREEFORM_PANES_CAPABILITY_FLAGS = ['freeform_panes_v1'] as const

export const AGENT_PLAN_ROUTES = {
  list: '/v1/plans', create: '/v1/plans', get: '/v1/plans/:ref', decisions: '/v1/plans/:ref/decisions',
  approve: '/v1/plans/:ref/approve', revise: '/v1/plans/:ref/revise', cancel: '/v1/plans/:ref/cancel',
} as const
export const AGENT_PLAN_STATUSES = ['drafting', 'awaiting_decision', 'proposed', 'executing', 'completed', 'cancelled', 'reconciling'] as const
export const AGENT_PLAN_MODES = ['autonomous', 'guided'] as const
export const AGENT_PLAN_EXECUTION_POLICIES = ['approve_then_auto', 'full_auto'] as const
export const CLI_PLAN_SUPPORT_LEVELS = ['native', 'mcp_guided', 'orchestrated'] as const
export const AGENT_PLAN_TOOL_ACTIONS = ['enter', 'ask_decisions', 'propose', 'execute', 'update_step'] as const
export const AGENT_PLAN_STEP_STATUSES = ['pending', 'running', 'completed', 'failed', 'blocked', 'skipped', 'unknown', 'reconciling'] as const

export type AgentPlanStatus = (typeof AGENT_PLAN_STATUSES)[number]
export type AgentPlanMode = (typeof AGENT_PLAN_MODES)[number]
export type AgentPlanExecutionPolicy = (typeof AGENT_PLAN_EXECUTION_POLICIES)[number]
export type CliPlanSupportLevel = (typeof CLI_PLAN_SUPPORT_LEVELS)[number]
export type AgentPlanToolAction = (typeof AGENT_PLAN_TOOL_ACTIONS)[number]
export type AgentPlanStepStatus = (typeof AGENT_PLAN_STEP_STATUSES)[number]

const id = z.string().trim().min(1).max(128)
const text = z.string().trim().min(1).max(20_000)
const shortText = z.string().trim().min(1).max(512)
const isoDate = z.string().datetime({ offset: true })

/** Host paths must never cross the plan contract boundary. */
const containsPlanHostAbsolutePath = (value: string): boolean =>
  /(?:^|[\s"'(=])(?:\/(?:Users|home|root|private|tmp|var|etc|opt|usr|workspace)(?:[\\/]|$)|[A-Za-z]:[\\/]|\\\\[^\s]+)/i.test(value)
const safeText = text.refine((value) => !containsPlanHostAbsolutePath(value), 'host absolute paths are not allowed')
const safeShortText = shortText.refine((value) => !containsPlanHostAbsolutePath(value), 'host absolute paths are not allowed')

export const AgentPlanDecisionOptionSchema = z.object({ id, label: safeShortText, recommended: z.boolean().optional(), detail: safeText.optional() })
export const AgentPlanDecisionAnswerSchema = z.object({ selected_ids: z.array(id).min(1).max(32), note: safeText.optional(), answered_at: isoDate })
export const AgentPlanDecisionSchema = z.object({ decision_id: id, question: safeText, multi_select: z.boolean(), options: z.array(AgentPlanDecisionOptionSchema).min(1).max(32), answer: AgentPlanDecisionAnswerSchema.optional() })
export const AgentPlanStepSchema = z.object({ step_id: id, title: safeShortText, detail: safeText.optional(), depends_on: z.array(id).max(32).optional(), target_runtime: safeShortText.optional(), status: z.enum(AGENT_PLAN_STEP_STATUSES), run_ref: id.optional(), evidence_summary: safeText.optional() })
export const AgentPlanCliAdapterInfoSchema = z.object({ runtime_ref: safeShortText, kind: safeShortText, plan_support: z.enum(CLI_PLAN_SUPPORT_LEVELS), read_only: z.boolean().optional(), fallback_note: safeText.optional() })
export const AgentPlanRecordSchema = z.object({
  schema: z.literal('assistant.agent_plan.v1'), plan_ref: id, thread_key: safeShortText, owner_ref: safeShortText, goal_ref: safeShortText.optional(), title: safeShortText,
  status: z.enum(AGENT_PLAN_STATUSES), mode: z.enum(AGENT_PLAN_MODES), execution_policy: z.enum(AGENT_PLAN_EXECUTION_POLICIES), cli_adapter: AgentPlanCliAdapterInfoSchema,
  decisions: z.array(AgentPlanDecisionSchema).max(64), steps: z.array(AgentPlanStepSchema).max(256), markdown: safeText, revision: z.number().int().positive(), etag: safeShortText, created_at: isoDate, updated_at: isoDate,
})
export const AgentPlanCreateInputSchema = z.object({ thread_key: safeShortText, owner_ref: safeShortText, goal_ref: safeShortText.optional(), title: safeShortText, mode: z.enum(AGENT_PLAN_MODES).default('autonomous'), execution_policy: z.enum(AGENT_PLAN_EXECUTION_POLICIES).default('approve_then_auto'), cli_adapter: AgentPlanCliAdapterInfoSchema, markdown: safeText.default('Plan'), decisions: z.array(AgentPlanDecisionSchema).max(64).default([]), steps: z.array(AgentPlanStepSchema).max(256).default([]) })
export const AgentPlanDecisionSubmitInputSchema = z.object({ decisions: z.array(z.object({ decision_id: id, selected_ids: z.array(id).min(1).max(32), note: safeText.optional() })).min(1).max(64), if_match: safeShortText.optional() })
export const AgentPlanApproveInputSchema = z.object({ execution_policy: z.enum(AGENT_PLAN_EXECUTION_POLICIES).optional(), if_match: safeShortText.optional() })
export const AgentPlanReviseInputSchema = z.object({ feedback: safeText, markdown: safeText.optional(), if_match: safeShortText.optional() })
export const AgentPlanToolInputSchema = z.object({ action: z.enum(AGENT_PLAN_TOOL_ACTIONS), plan_ref: id.optional(), thread_key: safeShortText.optional(), reason: safeText.optional(), mode: z.enum(AGENT_PLAN_MODES).optional(), execution_policy: z.enum(AGENT_PLAN_EXECUTION_POLICIES).optional(), decision: AgentPlanDecisionSchema.optional(), title: safeShortText.optional(), markdown: safeText.optional(), steps: z.array(AgentPlanStepSchema).max(256).optional(), step_id: id.optional(), status: z.enum(AGENT_PLAN_STEP_STATUSES).optional(), evidence_summary: safeText.optional() })

export type AgentPlanDecisionOption = z.infer<typeof AgentPlanDecisionOptionSchema>
export type AgentPlanDecision = z.infer<typeof AgentPlanDecisionSchema>
export type AgentPlanStep = z.infer<typeof AgentPlanStepSchema>
export type AgentPlanCliAdapterInfo = z.infer<typeof AgentPlanCliAdapterInfoSchema>
export type AgentPlanRecord = z.infer<typeof AgentPlanRecordSchema>
export type AgentPlanCreateInput = z.infer<typeof AgentPlanCreateInputSchema>
export type AgentPlanDecisionSubmitInput = z.infer<typeof AgentPlanDecisionSubmitInputSchema>
export type AgentPlanApproveInput = z.infer<typeof AgentPlanApproveInputSchema>
export type AgentPlanReviseInput = z.infer<typeof AgentPlanReviseInputSchema>
export type AgentPlanToolInput = z.infer<typeof AgentPlanToolInputSchema>
export function parseAgentPlanRecord(value: unknown): AgentPlanRecord { return AgentPlanRecordSchema.parse(value) }
export function safeParseAgentPlanRecord(value: unknown) { return AgentPlanRecordSchema.safeParse(value) }
export function formatPlanEtag(planRef: string, revision: number): string {
  if (!id.safeParse(planRef).success || !Number.isInteger(revision) || revision < 1) throw new Error('Invalid plan ETag input')
  return 'plan-' + encodeURIComponent(planRef) + '-r' + revision
}
export function parsePlanIfMatch(value: unknown): { plan_ref?: string; revision: number } | null {
  if (typeof value !== 'string') return null
  const raw = value.trim().replace(/^W\//, '').replace(/^"|"$/g, '')
  const match = /^plan-([^\s"]+)-r([1-9]\d*)$/.exec(raw)
  if (!match) return null
  let planRef: string
  try { planRef = decodeURIComponent(match[1]) } catch { return null }
  if (!id.safeParse(planRef).success || containsPlanHostAbsolutePath(planRef)) return null
  return { plan_ref: planRef, revision: Number(match[2]) }
}
