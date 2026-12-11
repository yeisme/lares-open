/**
 * lares.hiring_candidate.v1 / lares.trial_receipt.v1 / lares.org_chart.v1 /
 * lares.bot_performance.v1 / lares.chief_of_staff_plan.v1 / lares.byoa_adapter.v1
 *
 * 招聘（Agent Hiring）、组织治理（Org Chart & Chief of Staff）与 BYOA 外部员工适配器的共享契约。
 *
 * 不变量：
 * - 所有新列表端点统一使用 `{ items: T[]; total: number }` 信封，不破坏既有 `/v1/bots` 与 `/v1/agent-teams`。
 * - `manager_bot_ref` 严格保留三态语义：`undefined`（未配置）、`null`（直属人类 Owner / Board 顶层）、非空字符串（上级员工），拒绝空字符串。
 * - `session_ended` 不等于目标完成：`BotPerformanceProjection` 显式区分 `verified_completions` 与 `session_ended_only`。
 * - 未知结果禁止自动重跑：试跑断连标记 `reconcile_required`，BYOA 不可达 fail-closed 返回 `unreachable` / `misconfigured`。
 * - Chief of Staff 目标拆解只产出待 Board 审批的意图契约草案（`requires_board_approval: true`），批准前不产生副作用。
 */

import { z } from 'zod'

// ---------------------------------------------------------------- Schema & Capability 常量

export const HIRING_ROLE_TEMPLATE_SCHEMA = 'lares.hiring_role_template.v1' as const
export const HIRING_CANDIDATE_SCHEMA = 'lares.hiring_candidate.v1' as const
export const TRIAL_RECEIPT_SCHEMA = 'lares.trial_receipt.v1' as const
export const ORG_CHART_SCHEMA = 'lares.org_chart.v1' as const
export const BOT_PERFORMANCE_SCHEMA = 'lares.bot_performance.v1' as const
export const CHIEF_OF_STAFF_PLAN_SCHEMA = 'lares.chief_of_staff_plan.v1' as const
export const BYOA_ADAPTER_SCHEMA = 'lares.byoa_adapter.v1' as const

/** 能力位（`features.*`，缺省按 false fail-closed；`LARES_HIRING_ORG_ENABLED=false` 为总闸） */
export const HIRING_CAPABILITY_FLAGS = ['hiring_org_v1', 'byoa_adapters_v1'] as const
export type HiringCapabilityFlag = (typeof HIRING_CAPABILITY_FLAGS)[number]

export const HIRING_ORG_ENV_FLAG = 'LARES_HIRING_ORG_ENABLED' as const

export const HIRING_ERROR_CODES = [
  'invalid_argument',
  'not_found',
  'idempotency_key_required',
  'idempotency_conflict',
  'invalid_candidate_state',
  'candidate_already_hired',
  'budget_limit_invalid',
  'budget_exceeded',
  'org_cycle_detected',
  'invalid_manager_ref',
  'reconcile_required',
  'adapter_unreachable',
  'adapter_misconfigured',
  'approval_required',
  'approval_digest_mismatch',
] as const
export type HiringErrorCode = (typeof HIRING_ERROR_CODES)[number]

// ---------------------------------------------------------------- 基础通用 Schema

const NonEmptyTrimmedString = z
  .string()
  .refine((value) => value.trim().length > 0, { message: 'must be a non-empty string' })

/**
 * 严格三态汇报上级引用：
 * - `undefined`：未配置汇报关系
 * - `null`：显式直属人类 Owner（Board 顶层）
 * - 非空字符串：指向同 owner 下另一名有效员工
 * - 空字符串或纯空白字符串：显式拒绝
 */
export const ManagerBotRefSchema = z
  .union([
    z.null(),
    z.string().refine((value) => value.trim().length > 0, {
      message: 'manager_bot_ref must be a non-empty string, null, or undefined',
    }),
  ])
  .optional()
export type ManagerBotRef = z.infer<typeof ManagerBotRefSchema>

/** 预算提案/上限（禁止任何负值，warn_ratio 位于 (0, 1]） */
export const ProposedBudgetSchema = z
  .object({
    runs_per_hour: z.number().int().nonnegative().optional(),
    runs_per_day: z.number().int().nonnegative().optional(),
    tokens_per_day: z.number().int().nonnegative().optional(),
    max_cost_usd: z.number().finite().nonnegative().optional(),
    warn_ratio: z.number().finite().gt(0).lte(1).optional(),
  })
  .strict()
export type ProposedBudget = z.infer<typeof ProposedBudgetSchema>

/** 统一列表响应信封 `{ items, total }` */
export interface HiringListEnvelope<T> {
  items: T[]
  total: number
}

export function createHiringListEnvelopeSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    total: z.number().int().nonnegative(),
  })
}

// ---------------------------------------------------------------- BYOA 外部员工适配器

export const BYOA_ADAPTER_KINDS = [
  'claude_code',
  'codex',
  'openclaw',
  'hermes',
  'ollama',
  'custom_stdio',
] as const
export const ByoaAdapterKindSchema = z.enum(BYOA_ADAPTER_KINDS)
export type ByoaAdapterKind = z.infer<typeof ByoaAdapterKindSchema>

export const BYOA_PROBE_STATUSES = ['ready', 'unreachable', 'misconfigured'] as const
export const ByoaProbeStatusSchema = z.enum(BYOA_PROBE_STATUSES)
export type ByoaProbeStatus = z.infer<typeof ByoaProbeStatusSchema>

export const ByoaAdapterCapabilitiesSchema = z.object({
  supports_cancel_escalation: z.boolean(),
  supports_heartbeat: z.boolean(),
  supports_readonly_sandbox: z.boolean(),
  supports_token_reporting: z.boolean(),
})
export type ByoaAdapterCapabilities = z.infer<typeof ByoaAdapterCapabilitiesSchema>

export const ByoaAdapterViewSchema = z.object({
  schema: z.literal(BYOA_ADAPTER_SCHEMA),
  adapter_ref: NonEmptyTrimmedString,
  kind: ByoaAdapterKindSchema,
  display_name: NonEmptyTrimmedString,
  command_hint: NonEmptyTrimmedString.optional(),
  status: ByoaProbeStatusSchema,
  capabilities: ByoaAdapterCapabilitiesSchema,
  env_scrub_enforced: z.literal(true),
  last_probed_at: NonEmptyTrimmedString.optional(),
  status_reason: z.string().optional(),
})
export type ByoaAdapterView = z.infer<typeof ByoaAdapterViewSchema>

export const ByoaProbeResultSchema = z.object({
  adapter_ref: NonEmptyTrimmedString,
  kind: ByoaAdapterKindSchema,
  status: ByoaProbeStatusSchema,
  reason: z.string().optional(),
  latency_ms: z.number().int().nonnegative().optional(),
  version: NonEmptyTrimmedString.optional(),
  probed_at: NonEmptyTrimmedString,
})
export type ByoaProbeResult = z.infer<typeof ByoaProbeResultSchema>

export const ByoaAdapterListSchema = createHiringListEnvelopeSchema(ByoaAdapterViewSchema)
export type ByoaAdapterList = z.infer<typeof ByoaAdapterListSchema>

// ---------------------------------------------------------------- 岗位模板 & 候选人生命周期

export const CANDIDATE_STATUSES = [
  'candidate',
  'trialing',
  'trial_passed',
  'trial_failed',
  'hired',
  'rejected',
] as const
export const CandidateStatusSchema = z.enum(CANDIDATE_STATUSES)
export type CandidateStatus = z.infer<typeof CandidateStatusSchema>

export const EMPLOYEE_STATUSES = ['active', 'paused', 'archived'] as const
export const EmployeeStatusSchema = z.enum(EMPLOYEE_STATUSES)
export type EmployeeStatus = z.infer<typeof EmployeeStatusSchema>

export const RoleTemplateSchema = z.object({
  schema: z.literal(HIRING_ROLE_TEMPLATE_SCHEMA).optional(),
  role_id: NonEmptyTrimmedString,
  display_name: NonEmptyTrimmedString,
  title: NonEmptyTrimmedString,
  summary: NonEmptyTrimmedString,
  job_description: NonEmptyTrimmedString,
  source: z.enum(['builtin', 'community']),
  recommended_adapter_kind: ByoaAdapterKindSchema.optional(),
  default_budget: ProposedBudgetSchema.optional(),
  sample_trial_prompt: NonEmptyTrimmedString.optional(),
  tags: z.array(NonEmptyTrimmedString).optional(),
})
export type RoleTemplate = z.infer<typeof RoleTemplateSchema>

export const RoleTemplateListSchema = createHiringListEnvelopeSchema(RoleTemplateSchema)
export type RoleTemplateList = z.infer<typeof RoleTemplateListSchema>

// ---------------------------------------------------------------- 面试试跑（Trial Run）

export const TRIAL_RECEIPT_STATUSES = [
  'passed',
  'failed',
  'blocked',
  'reconcile_required',
] as const
export const TrialReceiptStatusSchema = z.enum(TRIAL_RECEIPT_STATUSES)
export type TrialReceiptStatus = z.infer<typeof TrialReceiptStatusSchema>

export const TrialRunRequestSchema = z
  .object({
    prompt: NonEmptyTrimmedString,
    sandbox_mode: z.enum(['readonly', 'sandbox']).default('readonly'),
    timeout_ms: z.number().int().positive().optional(),
    max_tokens: z.number().int().nonnegative().optional(),
    max_cost_usd: z.number().finite().nonnegative().optional(),
  })
  .strict()
export type TrialRunRequest = z.infer<typeof TrialRunRequestSchema>

export const TrialEstimatedCostSchema = z.object({
  tokens_known: z.number().int().nonnegative().optional(),
  unknown_calls: z.number().int().nonnegative().optional(),
  estimated_usd: z.number().finite().nonnegative().optional(),
  currency: NonEmptyTrimmedString.optional(),
})
export type TrialEstimatedCost = z.infer<typeof TrialEstimatedCostSchema>

export const TrialReceiptSchema = z.object({
  schema: z.literal(TRIAL_RECEIPT_SCHEMA),
  receipt_ref: NonEmptyTrimmedString,
  candidate_ref: NonEmptyTrimmedString,
  run_ref: NonEmptyTrimmedString.optional(),
  status: TrialReceiptStatusSchema,
  output_summary: z.string(),
  duration_ms: z.number().int().nonnegative(),
  estimated_cost: TrialEstimatedCostSchema,
  risk_flags: z.array(NonEmptyTrimmedString),
  created_at: NonEmptyTrimmedString,
})
export type TrialReceipt = z.infer<typeof TrialReceiptSchema>

// ---------------------------------------------------------------- 候选人创建 & 视图

export const CandidateCreateInputSchema = z
  .object({
    role_id: NonEmptyTrimmedString,
    display_name: NonEmptyTrimmedString,
    job_description: NonEmptyTrimmedString,
    runtime_adapter_ref: NonEmptyTrimmedString.optional(),
    proposed_budget: ProposedBudgetSchema.optional(),
    manager_bot_ref: ManagerBotRefSchema,
  })
  .strict()
export type CandidateCreateInput = z.infer<typeof CandidateCreateInputSchema>

export const CandidateViewSchema = z.object({
  schema: z.literal(HIRING_CANDIDATE_SCHEMA),
  candidate_ref: NonEmptyTrimmedString,
  owner_ref: NonEmptyTrimmedString.optional(),
  role_id: NonEmptyTrimmedString,
  display_name: NonEmptyTrimmedString,
  job_description: NonEmptyTrimmedString,
  status: CandidateStatusSchema,
  runtime_adapter_ref: NonEmptyTrimmedString.optional(),
  proposed_budget: ProposedBudgetSchema.optional(),
  manager_bot_ref: ManagerBotRefSchema,
  hired_bot_ref: NonEmptyTrimmedString.optional(),
  employee_status: EmployeeStatusSchema.optional(),
  last_trial_receipt: TrialReceiptSchema.optional(),
  revision: z.number().int().positive(),
  created_at: NonEmptyTrimmedString,
  updated_at: NonEmptyTrimmedString,
})
export type CandidateView = z.infer<typeof CandidateViewSchema>

export const CandidateListSchema = createHiringListEnvelopeSchema(CandidateViewSchema)
export type CandidateList = z.infer<typeof CandidateListSchema>

// ---------------------------------------------------------------- 录用 & 组织治理（Org Chart）

export const HireRequestSchema = z
  .object({
    display_name: NonEmptyTrimmedString.optional(),
    manager_bot_ref: ManagerBotRefSchema,
    budget: ProposedBudgetSchema.optional(),
    runtime_adapter_ref: NonEmptyTrimmedString.optional(),
    team_ref: NonEmptyTrimmedString.optional(),
  })
  .strict()
export type HireRequest = z.infer<typeof HireRequestSchema>

export const EmployeeStatusUpdateSchema = z
  .object({
    status: EmployeeStatusSchema,
    reason: z.string().optional(),
  })
  .strict()
export type EmployeeStatusUpdate = z.infer<typeof EmployeeStatusUpdateSchema>

export const OrgReportingUpdateSchema = z
  .object({
    manager_bot_ref: ManagerBotRefSchema,
  })
  .strict()
export type OrgReportingUpdate = z.infer<typeof OrgReportingUpdateSchema>

export interface OrgNode {
  bot_ref: string
  display_name: string
  role_id?: string
  role_summary?: string
  employee_status: EmployeeStatus
  manager_bot_ref?: string | null
  runtime_adapter_ref?: string
  /** 历史脏数据成环时，投影层截断环边并附加此诊断标记 */
  org_cycle?: boolean
  cycle_truncated_manager_ref?: string
  direct_reports: OrgNode[]
}

export const OrgNodeSchema: z.ZodType<OrgNode> = z.lazy(() =>
  z.object({
    bot_ref: NonEmptyTrimmedString,
    display_name: NonEmptyTrimmedString,
    role_id: NonEmptyTrimmedString.optional(),
    role_summary: z.string().optional(),
    employee_status: EmployeeStatusSchema,
    manager_bot_ref: ManagerBotRefSchema,
    runtime_adapter_ref: NonEmptyTrimmedString.optional(),
    org_cycle: z.boolean().optional(),
    cycle_truncated_manager_ref: NonEmptyTrimmedString.optional(),
    direct_reports: z.array(OrgNodeSchema),
  }),
)

export const OrgNodeListSchema = createHiringListEnvelopeSchema(OrgNodeSchema)
export type OrgNodeList = z.infer<typeof OrgNodeListSchema>

export const OrgChartViewSchema = z.object({
  schema: z.literal(ORG_CHART_SCHEMA),
  roots: z.array(OrgNodeSchema),
  total: z.number().int().nonnegative(),
  has_cycles: z.boolean(),
  generated_at: NonEmptyTrimmedString,
})
export type OrgChartView = z.infer<typeof OrgChartViewSchema>

// ---------------------------------------------------------------- 员工绩效投影（只读聚合）

export const BotPerformanceProjectionSchema = z.object({
  schema: z.literal(BOT_PERFORMANCE_SCHEMA),
  bot_ref: NonEmptyTrimmedString,
  window_start: NonEmptyTrimmedString,
  window_end: NonEmptyTrimmedString,
  total_runs: z.number().int().nonnegative(),
  /** 附带 CompletionEvidence 的已验证完工数 */
  verified_completions: z.number().int().nonnegative(),
  /** 仅达到 session_ended 但无 CompletionEvidence 的会话数（不计入 verified_completions） */
  session_ended_only: z.number().int().nonnegative(),
  failed_runs: z.number().int().nonnegative(),
  unknown_runs: z.number().int().nonnegative(),
  approval_rejections: z.number().int().nonnegative(),
  avg_duration_ms: z.number().finite().nonnegative().nullable(),
  budget_utilization_ratio: z.number().finite().nonnegative().nullable(),
  tokens_known: z.number().int().nonnegative(),
  unknown_token_calls: z.number().int().nonnegative(),
})
export type BotPerformanceProjection = z.infer<typeof BotPerformanceProjectionSchema>

// ---------------------------------------------------------------- Chief of Staff 目标拆解（意图契约草案）

export const CHIEF_OF_STAFF_PLAN_STATUSES = [
  'pending_board_approval',
  'approved',
  'rejected',
  'expired',
] as const
export const ChiefOfStaffPlanStatusSchema = z.enum(CHIEF_OF_STAFF_PLAN_STATUSES)
export type ChiefOfStaffPlanStatus = z.infer<typeof ChiefOfStaffPlanStatusSchema>

export const ChiefOfStaffPlanRequestSchema = z
  .object({
    objective: NonEmptyTrimmedString,
    context: z.string().optional(),
    preferred_team_ref: NonEmptyTrimmedString.optional(),
    max_budget: ProposedBudgetSchema.optional(),
    deadline_at: NonEmptyTrimmedString.optional(),
  })
  .strict()
export type ChiefOfStaffPlanRequest = z.infer<typeof ChiefOfStaffPlanRequestSchema>

export const ProposedRoutineDraftSchema = z.object({
  display_name: NonEmptyTrimmedString,
  prompt: NonEmptyTrimmedString,
  target_kind: z.enum(['bot', 'team']),
  target_ref: NonEmptyTrimmedString.optional(),
  suggested_role_id: NonEmptyTrimmedString.optional(),
  schedule_hint: NonEmptyTrimmedString,
})
export type ProposedRoutineDraft = z.infer<typeof ProposedRoutineDraftSchema>

export const ProposedPlaybookStageDraftSchema = z.object({
  stage_id: NonEmptyTrimmedString,
  title: NonEmptyTrimmedString,
  role: NonEmptyTrimmedString,
  order: z.number().int().nonnegative(),
  suggested_bot_ref: NonEmptyTrimmedString.optional(),
  requires_gate: z.boolean().optional(),
})
export type ProposedPlaybookStageDraft = z.infer<typeof ProposedPlaybookStageDraftSchema>

export const ProposedPlaybookDraftSchema = z.object({
  playbook_id: NonEmptyTrimmedString,
  title: NonEmptyTrimmedString,
  stages: z.array(ProposedPlaybookStageDraftSchema).min(1),
})
export type ProposedPlaybookDraft = z.infer<typeof ProposedPlaybookDraftSchema>

export const SuggestedAssigneeSchema = z.object({
  bot_ref: NonEmptyTrimmedString.optional(),
  role_id: NonEmptyTrimmedString,
  rationale: NonEmptyTrimmedString,
})
export type SuggestedAssignee = z.infer<typeof SuggestedAssigneeSchema>

export const ChiefOfStaffPlanDraftSchema = z.object({
  schema: z.literal(CHIEF_OF_STAFF_PLAN_SCHEMA),
  plan_ref: NonEmptyTrimmedString,
  objective: NonEmptyTrimmedString,
  status: ChiefOfStaffPlanStatusSchema,
  approval_digest: NonEmptyTrimmedString,
  proposed_routines: z.array(ProposedRoutineDraftSchema),
  proposed_playbooks: z.array(ProposedPlaybookDraftSchema),
  suggested_assignees: z.array(SuggestedAssigneeSchema),
  estimated_budget: ProposedBudgetSchema,
  requires_board_approval: z.literal(true),
  created_at: NonEmptyTrimmedString,
  expires_at: NonEmptyTrimmedString.optional(),
})
export type ChiefOfStaffPlanDraft = z.infer<typeof ChiefOfStaffPlanDraftSchema>

// ---------------------------------------------------------------- 接口清单

export const HIRING_API = {
  roles: {
    list: 'GET /v1/hiring/roles',
  },
  candidates: {
    list: 'GET /v1/hiring/candidates',
    create: 'POST /v1/hiring/candidates (Idempotency-Key)',
    get: 'GET /v1/hiring/candidates/:ref',
    trial: 'POST /v1/hiring/candidates/:ref/trial',
    hire: 'POST /v1/hiring/candidates/:ref/hire',
    reject: 'POST /v1/hiring/candidates/:ref/reject',
  },
  org: {
    chart: 'GET /v1/org/chart',
    reporting: 'PATCH /v1/org/bots/:ref/reporting',
    performance: 'GET /v1/org/bots/:ref/performance',
    employeeStatus: 'PATCH /v1/org/bots/:ref/status',
    chiefOfStaffPlan: 'POST /v1/org/chief-of-staff/plan',
  },
  byoa: {
    list: 'GET /v1/byoa/adapters',
    probe: 'POST /v1/byoa/adapters/:ref/probe',
  },
} as const

// ---------------------------------------------------------------- 轻量运行时守卫 & 状态机辅助

export function isCandidateStatus(v: unknown): v is CandidateStatus {
  return typeof v === 'string' && (CANDIDATE_STATUSES as readonly string[]).includes(v)
}

export function isEmployeeStatus(v: unknown): v is EmployeeStatus {
  return typeof v === 'string' && (EMPLOYEE_STATUSES as readonly string[]).includes(v)
}

export function isByoaAdapterKind(v: unknown): v is ByoaAdapterKind {
  return typeof v === 'string' && (BYOA_ADAPTER_KINDS as readonly string[]).includes(v)
}

export function isByoaProbeStatus(v: unknown): v is ByoaProbeStatus {
  return typeof v === 'string' && (BYOA_PROBE_STATUSES as readonly string[]).includes(v)
}

const CANDIDATE_TRANSITIONS: Record<CandidateStatus, readonly CandidateStatus[]> = {
  candidate: ['trialing', 'rejected'],
  trialing: ['trial_passed', 'trial_failed'],
  trial_passed: ['hired', 'rejected', 'trialing'],
  trial_failed: ['trialing', 'rejected'],
  hired: [],
  rejected: [],
}

export function isValidCandidateTransition(from: CandidateStatus, to: CandidateStatus): boolean {
  return CANDIDATE_TRANSITIONS[from].includes(to)
}

const EMPLOYEE_TRANSITIONS: Record<EmployeeStatus, readonly EmployeeStatus[]> = {
  active: ['paused', 'archived'],
  paused: ['active', 'archived'],
  archived: [],
}

export function isValidEmployeeTransition(from: EmployeeStatus, to: EmployeeStatus): boolean {
  return EMPLOYEE_TRANSITIONS[from].includes(to)
}
