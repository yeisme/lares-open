/**
 * lares.routine.v1 / lares.staged_run.v1 / lares.run_budget.v1 / lares.bot_template.v1
 * 例行任务、分阶段剧本执行、运行预算、收件箱扩展与 Bot 模板的共享契约（纯类型 + 常量，P0 冻结）。
 *
 * 不变量：
 * - Routines 是唯一会启动 Run 的系统；`session_ended` 不等于目标完成，不写 CompletionEvidence。
 * - 未知不归零：`unknown_calls_day` 单列，`tokens_known_day` 只统计网关已上报的 token。
 * - `unknown` 的 Run 只能对账，不得重发；`start_failed` 不逐 tick 重试。
 *
 * 列表响应信封约定（取自现有控制面）：
 * - `/v1/inbox` 返回 `{ items, unread, by_kind, total }`；`/v1/teams/playbooks` 返回 `{ playbooks }`；
 *   `/v1/agent-teams` 目前返回裸数组（历史形状，受 bots-teams-split 快照约束，不改）。
 * - 本契约内所有新列表端点统一用 `{ items: T[]; total: number }`（见 `RoutineList` 等），不返回裸数组。
 */

export const ROUTINE_SCHEMA = 'lares.routine.v1' as const
export const ROUTINE_FIRING_SCHEMA = 'lares.routine_firing.v1' as const
export const STAGED_RUN_SCHEMA = 'lares.staged_run.v1' as const
export const RUN_BUDGET_SCHEMA = 'lares.run_budget.v1' as const
export const BOT_TEMPLATE_SCHEMA = 'lares.bot_template.v1' as const

/** 能力位（`features.*`，缺省按 false fail-closed；`LARES_ROUTINES_ENABLED=false` 为总闸） */
export const ROUTINE_CAPABILITY_FLAGS = ['routines_v1', 'staged_playbook_v1', 'run_budgets_v1'] as const
export type RoutineCapabilityFlag = (typeof ROUTINE_CAPABILITY_FLAGS)[number]

// ---------------------------------------------------------------- 触发器 / Routine

export const ROUTINE_TRIGGER_KINDS = ['cron', 'once', 'webhook', 'event'] as const
export type RoutineTriggerKind = (typeof ROUTINE_TRIGGER_KINDS)[number]

export type RoutineTrigger =
  | { kind: 'cron'; expr: string; timezone: string }
  | { kind: 'once'; at: string }
  | { kind: 'webhook'; token_hint: string }
  | { kind: 'event'; event_type: string; match?: Record<string, string> }

export type RoutineState = 'active' | 'paused'
export type RoutineOverlap = 'skip' | 'queue'
export type RoutineMissed = 'catch_up_once' | 'skip'
/** `resident` = 由 `bot.resident` 投影的只读虚拟例行任务 */
export type RoutineSource = 'routine' | 'resident'

export interface RoutineTarget {
  kind: 'bot' | 'team'
  ref: string
  playbook_id?: string
  /** 仅 team 目标有意义；服务端默认 false */
  staged?: boolean
}

export const ROUTINE_FIRING_DECISIONS = [
  'fired',
  'skipped_overlap',
  'pending',
  'capped',
  'missed_skipped',
  'budget_paused',
  'deduped',
  'start_failed',
] as const
export type RoutineFiringDecision = (typeof ROUTINE_FIRING_DECISIONS)[number]

/** 仅描述会话事实；`session_ended` 不是「成功」 */
export type RoutineFiringOutcome = 'running' | 'session_ended' | 'failed' | 'unknown'

export interface RoutineFiring {
  firing_ref: string
  routine_ref: string
  trigger_kind: RoutineTriggerKind | 'manual'
  /** 幂等键：`(owner_ref, routine_ref, slot_key)` 唯一 */
  slot_key: string
  decision: RoutineFiringDecision
  outcome?: RoutineFiringOutcome
  run_ref?: string
  staged_run_ref?: string
  reason?: string
  fired_at: string
  finished_at?: string
}

export interface Routine {
  schema: typeof ROUTINE_SCHEMA
  routine_ref: string
  owner_ref?: string
  display_name: string
  prompt: string
  target: RoutineTarget
  triggers: RoutineTrigger[]
  state: RoutineState
  overlap: RoutineOverlap
  missed: RoutineMissed
  max_fires_per_hour: number
  source: RoutineSource
  next_fire_at?: string
  last_firing?: RoutineFiring
  revision: number
  created_at: string
  updated_at: string
}

/** POST /v1/routines */
export interface RoutineInput {
  display_name: string
  prompt: string
  target: RoutineTarget
  triggers: RoutineTrigger[]
  state?: RoutineState
  overlap?: RoutineOverlap
  missed?: RoutineMissed
  max_fires_per_hour?: number
  /** 仅创建时有意义：bot 目标且该 Bot 开着旧式常驻时，同一次调用里关掉 `bot.resident.enabled`（保留 prompt），杜绝双触发 */
  replace_resident?: boolean
}

/** PATCH /v1/routines/:ref（If-Match: revision） */
export type RoutinePatch = Partial<RoutineInput>

export interface RoutinePreview {
  next_fires: string[]
  error?: string
}

export interface RoutineFireResponse {
  firing_ref: string
  decision: RoutineFiringDecision
  run_ref?: string
}

/** POST /v1/routines/:ref/rotate-token；token 只在此响应出现一次，服务端仅存 sha256 */
export interface RoutineRotateTokenResponse {
  token: string
}

export interface RoutineList {
  items: Routine[]
  total: number
}
export interface RoutineFiringList {
  items: RoutineFiring[]
  total: number
}

// ---------------------------------------------------------------- 分阶段剧本执行

export type StageState = 'pending' | 'running' | 'waiting_gate' | 'needs_reconcile' | 'failed' | 'ended' | 'skipped' | 'cancelled'
export type StagedRunState = 'running' | 'waiting_gate' | 'needs_reconcile' | 'failed' | 'ended' | 'cancelled'

export interface StageGate {
  reason: string
  decided_by?: string
  decision?: 'approve' | 'reject'
  decided_at?: string
}

export interface StagedRunStage {
  stage_id: string
  title: string
  role: string
  order: number
  state: StageState
  run_ref?: string
  member_ref?: string
  handoff_ref?: string
  /** Isolation the playbook declares for this stage, and the lease the stage run actually got. */
  worktree_mode?: 'none' | 'isolated_worktree' | 'inherit_readonly'
  worktree_ref?: string
  gate?: StageGate
  reason?: string
  started_at?: string
  ended_at?: string
}

export interface StagedRun {
  schema: typeof STAGED_RUN_SCHEMA
  staged_run_ref: string
  team_ref: string
  root_run_ref: string
  playbook_id: string
  state: StagedRunState
  current_stage_id?: string
  stages: StagedRunStage[]
  revision: number
  created_at: string
  updated_at: string
}

export interface StagedRunList {
  items: StagedRun[]
  total: number
}

/** POST /v1/staged-runs/:ref/stages/:stage/gate */
export interface StageGateInput {
  decision: 'approve' | 'reject'
  feedback?: string
}

/** POST /v1/agent-teams/from-playbook */
export interface TeamFromPlaybookInput {
  playbook_id: string
  display_name: string
  lead_bot_ref?: string
  member_bot_refs?: string[]
}

/** dispatchToTeam 请求体新增字段（服务端默认 false） */
export interface DispatchToTeamStagedExtension {
  staged?: boolean
}

// ---------------------------------------------------------------- 预算

export type RunBudgetScopeKind = 'bot' | 'team'
export interface RunBudgetScope {
  kind: RunBudgetScopeKind
  ref: string
}

export interface RunBudget {
  schema: typeof RUN_BUDGET_SCHEMA
  scope: RunBudgetScope
  runs_per_hour?: number
  runs_per_day?: number
  tokens_per_day?: number
  /** 默认 0.8：达到即提醒一次 */
  warn_ratio: number
  /** 100% 暂停自动化（不杀进行中 run，不拦用户直接对话），返回 409 budget_exceeded */
  on_exceed: 'pause'
  paused_at?: string
  revision: number
}

export interface RunBudgetUsage {
  runs_hour: number
  runs_day: number
  /** 仅统计网关已上报的 token；不等于总用量 */
  tokens_known_day: number
  /** 未上报用量的调用数；单列，不折算为 0 */
  unknown_calls_day: number
}

export interface RunBudgetStatus {
  budget: RunBudget
  usage: RunBudgetUsage
  state: 'ok' | 'warning' | 'paused'
}

/** PUT /v1/budgets/:kind/:ref */
export type RunBudgetInput = Partial<Pick<RunBudget, 'runs_per_hour' | 'runs_per_day' | 'tokens_per_day' | 'warn_ratio'>>

// ---------------------------------------------------------------- Bot 模板

export interface BotTemplate {
  template_id: string
  display_name: string
  job: string
  role_summary: string
  prompt?: string
  resident_suggestion?: { trigger: RoutineTrigger; prompt?: string }
}

export interface BotTemplateList {
  items: BotTemplate[]
  total: number
}

// ---------------------------------------------------------------- 收件箱扩展

/** 在既有 `run_result | artifact | approval | todo_review` 之上新增的类型 */
export const INBOX_EXTRA_KINDS = ['stage_gate', 'check_failed', 'budget'] as const
export type InboxExtraKind = (typeof INBOX_EXTRA_KINDS)[number]

/**
 * 收件箱条目的兼容扩展字段（既有 `InboxItem` 位于 `@pa/api-client` 的 `inbox-api.ts`，
 * 已合入同名可选字段；此处作为服务端与测试可引用的权威声明）。
 */
export interface InboxItemRoutineExtension {
  team_ref?: string
  routine_ref?: string
  staged_run_ref?: string
}

// ---------------------------------------------------------------- 接口清单

export const ROUTINE_API = {
  routines: { list: 'GET /v1/routines', create: 'POST /v1/routines' },
  routine: {
    get: 'GET /v1/routines/:ref',
    patch: 'PATCH /v1/routines/:ref (If-Match)',
    delete: 'DELETE /v1/routines/:ref',
    run: 'POST /v1/routines/:ref/run',
    pause: 'POST /v1/routines/:ref/pause',
    resume: 'POST /v1/routines/:ref/resume',
    rotateToken: 'POST /v1/routines/:ref/rotate-token',
    firings: 'GET /v1/routines/:ref/firings',
    preview: 'POST /v1/routines/preview',
    fire: 'POST /v1/routines/:ref/fire (Bearer token, loopback-only unless LARES_ROUTINE_FIRE_REMOTE=true)',
  },
  stagedRuns: {
    listByTeam: 'GET /v1/agent-teams/:ref/staged-runs',
    get: 'GET /v1/staged-runs/:ref',
    gate: 'POST /v1/staged-runs/:ref/stages/:stage/gate',
    retry: 'POST /v1/staged-runs/:ref/stages/:stage/retry',
    cancel: 'POST /v1/staged-runs/:ref/cancel',
  },
  budgets: {
    get: 'GET /v1/budgets/:kind/:ref',
    put: 'PUT /v1/budgets/:kind/:ref',
    delete: 'DELETE /v1/budgets/:kind/:ref',
    resume: 'POST /v1/budgets/:kind/:ref/resume',
  },
  teams: { fromPlaybook: 'POST /v1/agent-teams/from-playbook' },
  botTemplates: { list: 'GET /v1/bot-templates' },
} as const

// ---------------------------------------------------------------- 轻量运行时守卫

export function isRoutineFiringDecision(v: unknown): v is RoutineFiringDecision {
  return typeof v === 'string' && (ROUTINE_FIRING_DECISIONS as readonly string[]).includes(v)
}

/** 预算状态：按已知用量计算；上限缺省的维度不参与；未知调用不折算为 0 也不触发暂停 */
export function deriveRunBudgetState(budget: RunBudget, usage: RunBudgetUsage): RunBudgetStatus['state'] {
  if (budget.paused_at) return 'paused'
  const ratios: number[] = []
  if (budget.runs_per_hour) ratios.push(usage.runs_hour / budget.runs_per_hour)
  if (budget.runs_per_day) ratios.push(usage.runs_day / budget.runs_per_day)
  if (budget.tokens_per_day) ratios.push(usage.tokens_known_day / budget.tokens_per_day)
  const max = ratios.length ? Math.max(...ratios) : 0
  if (max >= 1) return 'paused'
  return max >= budget.warn_ratio ? 'warning' : 'ok'
}
