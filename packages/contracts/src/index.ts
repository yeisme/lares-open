import { z } from 'zod'
import { botPromptConfigSchema, type BotPromptConfig } from './bot-builder'
import { normalizeTodo, parseCommandStatus, RUNTIME_KINDS, type CommandStatus, type RuntimeKind, type TodoItem } from './runtime-todo'
export * from './runtime-todo'
import { parseAppearance, type BotAppearance } from './appearance'
export * from './appearance'
import { normalizeCheckpoint, normalizeTriageItem, normalizeWorktree, type CheckpointItemView, type InboxTriageItem, type WorktreeLeaseItem } from './sessions'
import { normalizeDispatcher, normalizeProposal, normalizeRunApproval, type ProposalItem, type RunApprovalItem, type RunDispatcher } from './agents-audit'
import {
  normalizeAgentQuestion,
  normalizeInteractiveArtifactMeta,
  normalizeMemory,
  normalizePairedCompanion,
  normalizePromptApp,
  normalizePlugin,
  normalizeRealtimeSession,
  type AgentQuestionPrompt,
  type InteractiveArtifactMeta,
  type MemoryItem,
  type PairedCompanionItem,
  type PluginItem,
  type PromptAppItem,
  type RealtimeSessionTicket,
} from './office-evolution'
export * from './sessions'
export * from './agents-audit'
export * from './usage'
export * from './tooling'
export * from './office-evolution'
export * from './import'
export * from './ecosystem-job'
import {
  LARES_ARCHETYPE_DOMAIN,
  LARES_BOT_ARCHETYPE_IDS,
  LARES_BOT_DOMAINS,
  hasForbiddenManifestKeyDeep,
  parseLaresMechanisms,
  parseLaresPersona,
  parsePersonaFeeling,
  type LaresBotArchetypeId,
  type LaresBotDomain,
  type LaresBotMechanisms,
  type LaresPersonaFeelingView,
  type LaresPersonaSpec,
} from './lares-bot'
import { looksSecret } from './social-workos'
import { normalizeAssetLibraryFields, normalizeArtifactThumbPath, normalizeDominantHsl, type DominantHsl } from './asset-uri'
export * from './asset-library'
export * from './asset-boards'
export * from './agent-plan'
export * from './agent-events'
export * from './fleet-attention'
export { normalizeRuntimeRef } from './lares-bot'
export * from './aigora-onboarding'
export * from './swarm-blackboard'
export * from './git-management'
export * from './ide-workbench'
export * from './richtext-and-media'
export * from './mira-orchestration'
export * from './pinyin.js'

export const SPEC_VERSION_V01 = 'personal-assistant.v0.1' as const
export const ASSISTANT_CONTRACT_VERSION = 'assistant.surfaces.v3' as const

export const STABLE_ERROR_CODES = [
  'invalid_argument',
  'authentication_required',
  'device_not_registered',
  'device_not_trusted',
  'device_locked',
  'request_replay_rejected',
  'idempotency_conflict',
  'revision_conflict',
  'approval_required',
  'approval_expired',
  'approval_digest_mismatch',
  'tier3_disabled',
  'writer_unavailable',
  'provider_unknown',
  'reconcile_required',
  'grounding_unavailable',
  'rate_limited',
  'resource_terminal',
  'session_expired',
  'cursor_expired',
  'policy_unavailable',
  'internal_error',
  'permission_denied',
  'unsupported_entry_point',
  'target_busy',
  'not_found',
  'idempotency_key_required',
  'team_paused',
  'team_capacity_exceeded',
  'team_budget_exhausted',
  'approval_tier_exceeded',
  'team_member_limit',
  'lead_required',
  'subagent_depth_exceeded',
  'parent_run_not_active',
  'bot_limit_reached',
  'plugin_permission_denied',
  'plugin_sandbox_fault',
  'pairing_expired',
  'realtime_unavailable',
  'character_anchor_unfrozen',
  'quota_exceeded',
  'invalid_model_ref',
  'not_implemented',
  'thread_changed',
  'not_latest_user_message',
  'message_already_dispatched',
  'run_active',
  'no_prompt',
  'unsupported_thread_kind',
  'runtime_unavailable',
  'goal_closed',
  'batch_conflict',
  'group_changed',
  'pile_invariant',
  'name_taken',
  'precondition_required',
] as const

export type StableErrorCode = (typeof STABLE_ERROR_CODES)[number]

export interface LocalizedErrorMeta {
  title: string
  description: string
  recoveryLabel: string
  retryable: boolean
}

export const ERROR_LOCALIZATION_ZH: Record<StableErrorCode, LocalizedErrorMeta> = {
  invalid_argument: { title: '请求参数无效', description: '请检查输入字段格式后再提交。', recoveryLabel: '修正输入', retryable: false },
  authentication_required: { title: '需要身份认证', description: '当前会话尚未认证或凭证已失效。', recoveryLabel: '重新认证', retryable: false },
  device_not_registered: { title: '设备未注册', description: '请先在受控客户端注册当前设备。', recoveryLabel: '查看设备状态', retryable: false },
  device_not_trusted: { title: '设备未授信', description: '当前设备信任级别不足以发起该操作。', recoveryLabel: '核对设备信任', retryable: false },
  device_locked: { title: '设备处于锁屏保护态', description: '敏感正文与高风险确认要求先完成设备解锁。', recoveryLabel: '解锁设备后继续', retryable: false },
  request_replay_rejected: { title: '请求重放被拒绝', description: '时间戳超出防重放窗口，请重新生成签名请求。', recoveryLabel: '刷新请求', retryable: false },
  idempotency_conflict: { title: '幂等摘要冲突', description: '同一 Idempotency-Key 绑定了不同的请求负载摘要，已阻止执行。', recoveryLabel: '核对原请求回执', retryable: false },
  revision_conflict: { title: '资源版本冲突', description: '资源已被其他终端或后台更新，请先拉取最新版本再操作。', recoveryLabel: '刷新最新版本', retryable: true },
  approval_required: { title: '需要预览确认', description: '该动作属于 Tier 2 风险，必须核对预览并完成认证确认。', recoveryLabel: '打开审批预览', retryable: false },
  approval_expired: { title: '审批窗口已过期', description: '原预览有效期已过，请重新获取最新预览。', recoveryLabel: '重新生成预览', retryable: false },
  approval_digest_mismatch: { title: '审批摘要不匹配', description: '预览期间负载摘要或版本已变化，原批准被安全拦截。', recoveryLabel: '重新核对最新预览', retryable: false },
  tier3_disabled: { title: 'Tier 3 动作默认禁用', description: 'V1 默认关闭删除外部数据、付费、凭据与不可逆操作。', recoveryLabel: '查看安全手动路径', retryable: false },
  writer_unavailable: { title: '外部写入通道未就绪', description: 'Action Bridge 或用户级身份尚未授权，仅保留草稿或只读预览。', recoveryLabel: '保持草稿等待就绪', retryable: true },
  provider_unknown: { title: '外部结果未知（禁止盲重试）', description: '调用超时或连接中断，尚未证明是否写入成功，请先发起对账。', recoveryLabel: '发起 Owner 对账', retryable: false },
  reconcile_required: { title: '必须先完成对账', description: '在确认前序未知操作结果前，禁止重复提交或更改协议。', recoveryLabel: '执行单步对账', retryable: false },
  grounding_unavailable: { title: 'Pinax 可信上下文暂不可用', description: '当前无法拉取有界知识包，已显式降级为无来源模式。', recoveryLabel: '按无来源模式继续或稍后重试', retryable: true },
  rate_limited: { title: '触发速率限制', description: '请求过于频繁，请按冷却窗口稍后再试。', recoveryLabel: '稍后重试', retryable: true },
  resource_terminal: { title: '资源已处于终态', description: '已完成或已取消的资源不支持隐式修改。', recoveryLabel: '发起显式重开流程', retryable: false },
  session_expired: { title: '助理会话已过期', description: '当前会话生命周期已结束，请新建会话。', recoveryLabel: '新建会话', retryable: false },
  cursor_expired: { title: '事件游标已过期', description: '本地增量游标落后于保留窗口，正在重新拉取完整快照。', recoveryLabel: '重同步快照', retryable: false },
  policy_unavailable: { title: '风险策略引擎不可用', description: '确定性风险策略未就绪，所有写入已安全阻断。', recoveryLabel: '等待控制面恢复', retryable: false },
  internal_error: { title: '控制面内部错误', description: '请记录关联 correlation_id 排障，切勿盲目重发变更。', recoveryLabel: '复制诊断引用', retryable: false },
  permission_denied: { title: '会话所有权或权限被拒绝', description: '外部拥有的会话（如原生 Bot Chat / CLI）禁止通过 /v1/runs 强行接管。', recoveryLabel: '查看会话权威说明', retryable: false },
  unsupported_entry_point: { title: '入口元数据不受支持', description: '服务端拒绝未知 entry_point 枚举并已 fail-closed 拦截。', recoveryLabel: '核对客户端契约版本', retryable: false },
  target_busy: { title: '目标智能体正忙', description: '目标会话已有活跃控制者，当前请求保持等待避免竞争。', recoveryLabel: '等待当前轮次收敛', retryable: true },
  not_found: { title: '对象不存在', description: '目标对象已不存在或不属于当前用户。', recoveryLabel: '刷新快照', retryable: false },
  idempotency_key_required: { title: '缺少幂等键', description: '写入请求必须携带 Idempotency-Key。', recoveryLabel: '重新发起', retryable: false },
  team_paused: { title: '编队已暂停', description: '暂停中的编队不接受新派发，已在运行的 Run 不受影响。', recoveryLabel: '恢复编队', retryable: false },
  team_capacity_exceeded: { title: '编队并发已满', description: '活跃 Run（含未知状态）已达到并发上限。', recoveryLabel: '等待或停止 Run', retryable: false },
  bot_limit_reached: { title: 'Bot 数量已到上限', description: '控制面限制了 Bot 总数，先整理不用的 Bot。', recoveryLabel: '查看 Bot 列表', retryable: false },
  team_budget_exhausted: { title: '编队预算耗尽', description: '编队预算单位已用完，需调整策略后再派发。', recoveryLabel: '调整预算', retryable: false },
  approval_tier_exceeded: { title: '超出审批等级上限', description: '请求的审批等级高于编队策略允许的上限。', recoveryLabel: '降低等级', retryable: false },
  team_member_limit: { title: '编队成员已满', description: '编队成员数已达到控制面声明的上限。', recoveryLabel: '移出成员', retryable: false },
  lead_required: { title: '编队必须保留 lead', description: '不能移除当前 lead，请先指定新的 lead Bot。', recoveryLabel: '更换 lead', retryable: false },
  subagent_depth_exceeded: { title: '超出 subagent 深度', description: '控制面只允许派生一层 subagent。', recoveryLabel: '从顶层 Run 派生', retryable: false },
  parent_run_not_active: { title: '父 Run 未在运行', description: '只能为运行中或等待审批的 Run 派生 subagent。', recoveryLabel: '选择活跃 Run', retryable: false },
  plugin_permission_denied: { title: '插件越权调用被拦截', description: '插件请求的权限或外部域名不在 manifest 白名单内。', recoveryLabel: '审查插件权限', retryable: false },
  plugin_sandbox_fault: { title: '插件沙箱已熔断隔离', description: '插件执行超时或异常退出，已自动隔离且不影响主控运行。', recoveryLabel: '禁用或重载插件', retryable: true },
  pairing_expired: { title: '设备配对码已过期', description: '一次性配对票据已超时或被撤销，请重新生成配对二维码。', recoveryLabel: '重新生成配对码', retryable: true },
  realtime_unavailable: { title: '云端实时多模态暂不可用', description: '实时语音或视觉通道未配置或连接中断，已安全降级为文字交互。', recoveryLabel: '切换文字输入或重连', retryable: true },
  character_anchor_unfrozen: { title: '主角锚点尚未冻结', description: '批量生成分镜视频前必须先冻结全部主角三视图锚点，防止后续镜头人物漂移。', recoveryLabel: '先冻结主角锚点', retryable: false },
  quota_exceeded: { title: '当前档位配额已满', description: '活跃站点或算力额度已达当前订阅上限，可归档旧资源或切换 BYOK。', recoveryLabel: '整理配额或切换档位', retryable: false },
  invalid_model_ref: { title: '模型标识格式不受支持', description: '请使用 provider/model 斜杠格式（如 openai/gpt-image-2.5-sunburst）。', recoveryLabel: '使用规范模型标识', retryable: false },
  not_implemented: { title: '功能尚未接入', description: '该能力只在契约里占位，控制面还没有接入执行通道，开关不会生效。', recoveryLabel: '移除未接入项', retryable: false },
  thread_changed: { title: '会话有新消息', description: '改写前会话里又来了新消息，先看一眼最新内容再改。', recoveryLabel: '刷新会话', retryable: true },
  not_latest_user_message: { title: '只能改最后一条', description: '只有你最后发的那条消息还能改写。', recoveryLabel: '改为补充一条', retryable: false },
  message_already_dispatched: { title: '消息已经开始处理', description: 'Bot 已经拿到这条消息，不能再改写；可以接着补充一条。', recoveryLabel: '补充一条消息', retryable: false },
  run_active: { title: '这一轮还没结束', description: '等当前回复或 Run 结束后再重答。', recoveryLabel: '稍后再试', retryable: true },
  no_prompt: { title: '没有可重答的问题', description: '这条回复前面没有你的消息，无法重新回答。', recoveryLabel: '直接发一条新消息', retryable: false },
  unsupported_thread_kind: { title: '这类会话不支持分叉', description: '目前只有 Bot 单聊可以分叉，编队群聊还不行。', recoveryLabel: '在 Bot 单聊里分叉', retryable: false },
  runtime_unavailable: { title: '没有可用的对话运行时', description: '当前没有就绪的运行时来回答，没有伪造答复。', recoveryLabel: '检查运行时后重试', retryable: true },
  goal_closed: { title: '目标已结束', description: '已完成或已取消的目标不能暂停或继续。', recoveryLabel: '新建目标', retryable: false },
  batch_conflict: { title: '批量操作存在冲突', description: '部分资产已被其他终端更新，请重新预览后再提交。', recoveryLabel: '拉取最新版本', retryable: true },
  group_changed: { title: '重复组已变化', description: '重复组成员已变化，请重新拉取后再提交清理提案。', recoveryLabel: '刷新重复组', retryable: true },
  pile_invariant: { title: '叠放封面不符合约束', description: '每个叠放必须恰好有一个封面。', recoveryLabel: '重新整理叠放', retryable: false },
  name_taken: { title: '画板名称已存在', description: '请使用其他画板名称。', recoveryLabel: '修改名称', retryable: false },
  precondition_required: { title: '缺少版本前置条件', description: '写入画板前必须提供 If-Match 版本。', recoveryLabel: '刷新后重试', retryable: false },
}

export interface ApiErrorPayload {
  code: StableErrorCode | 'network_unavailable' | 'unsupported_contract'
  message: string
  /** HTTP status from the owner response, when one was received. */
  status?: number
  retryable: boolean
  recovery: string
  correlation_id: string
  details?: Record<string, unknown>
}

export const GOAL_STATUSES = [
  'draft',
  'active',
  'waiting',
  'due',
  'running',
  'waiting_approval',
  'blocked',
  'completed',
  'cancelled',
] as const
export type KnownGoalStatus = (typeof GOAL_STATUSES)[number]
export type GoalStatus = KnownGoalStatus | 'unsupported'

export const RUN_STATUSES = [
  'accepted',
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
  'unknown',
  'reconcile_required',
  'permission_denied',
] as const
export type KnownRunStatus = (typeof RUN_STATUSES)[number]
export type RunStatus = KnownRunStatus | 'unsupported'

export const ACTION_INTENT_STATUSES = [
  'proposed',
  'awaiting_approval',
  'approved',
  'executing',
  'succeeded',
  'failed',
  'unknown',
  'reconcile_required',
  'cancelled',
  'tier3_disabled',
] as const
export type KnownActionIntentStatus = (typeof ACTION_INTENT_STATUSES)[number]
export type ActionIntentStatus = KnownActionIntentStatus | 'unsupported'

export const COMMITMENT_STATUSES = [
  'active',
  'due',
  'at_risk',
  'completed',
  'rescheduled',
  'cancelled',
  'unknown',
] as const
export type KnownCommitmentStatus = (typeof COMMITMENT_STATUSES)[number]
export type CommitmentStatus = KnownCommitmentStatus | 'unsupported'

export const GROUNDING_STATES = [
  'grounded',
  'partially_grounded',
  'ungrounded',
  'grounding_unavailable',
] as const
export type KnownGroundingState = (typeof GROUNDING_STATES)[number]
export type GroundingState = KnownGroundingState | 'unsupported'

export type RiskTier = 0 | 1 | 2 | 3 | 'unsupported'

export type ReconcileOutcome =
  | 'confirmed_succeeded'
  | 'confirmed_not_applied'
  | 'still_unknown'
  | 'manual_resolution_required'

export const SENSITIVITY_LEVELS = ['public', 'personal', 'sensitive', 'private', 'secret'] as const
export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number]

export const ENTRY_SURFACES = ['web', 'windows', 'android', 'feishu', 'ios'] as const
export const ENTRY_MECHANISMS = [
  'local_wake',
  'global_hotkey',
  'tray',
  'app_button',
  'quick_settings',
  'launcher_shortcut',
  'widget',
  'lock_screen_notification',
  'notification_action',
  'headset_button',
  'shortcut',
  'remote_chat',
  'unspecified',
] as const
export const ENTRY_INTERACTIONS = ['voice', 'typed', 'button', 'notification'] as const

export interface EntryPointMetadata {
  surface: (typeof ENTRY_SURFACES)[number]
  mechanism: (typeof ENTRY_MECHANISMS)[number]
  interaction: (typeof ENTRY_INTERACTIONS)[number]
  client_instance_ref: string
}

/**
 * 未知枚举值统一映射为 'unsupported'（fail-closed），绝不静默降级为低风险或可写状态。
 */
export function parseKnownStatus<T extends string>(allowed: readonly T[], raw: unknown): T | 'unsupported' {
  if (typeof raw === 'string' && (allowed as readonly string[]).includes(raw)) {
    return raw as T
  }
  return 'unsupported'
}

export function parseRiskTier(raw: unknown): RiskTier {
  if (raw === 0 || raw === 1 || raw === 2 || raw === 3) {
    return raw
  }
  return 'unsupported'
}

export function parseGroundingState(raw: unknown): GroundingState {
  if (raw === 'unavailable') return 'grounding_unavailable'
  return parseKnownStatus(GROUNDING_STATES, raw)
}

export function parseSensitivity(raw: unknown): SensitivityLevel {
  if (typeof raw === 'string' && (SENSITIVITY_LEVELS as readonly string[]).includes(raw)) {
    return raw as SensitivityLevel
  }
  // 未知敏感度按最高机密 fail-closed 处理，避免锁屏意外泄漏正文
  return 'secret'
}

export function validateEntryPoint(raw: unknown): { ok: true; value: EntryPointMetadata } | { ok: false; code: 'unsupported_entry_point' } {
  const schema = z.object({
    surface: z.enum(ENTRY_SURFACES),
    mechanism: z.enum(ENTRY_MECHANISMS),
    interaction: z.enum(ENTRY_INTERACTIONS),
    client_instance_ref: z.string().min(1),
  })
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, code: 'unsupported_entry_point' }
  }
  return { ok: true, value: parsed.data }
}

export interface GoalItem {
  ref: string
  owner_ref: string
  revision: number
  digest?: string
  title: string
  success_criteria: string
  status: GoalStatus
  raw_status?: string
  next_check_at: string
  cooldown_until?: string
  budget_remaining?: number
  /** assistant.goal_control.v1：暂停时间；有值表示已暂停 */
  paused_at?: string
  created_at: string
  updated_at: string
}

export interface ObservationItem {
  ref: string
  owner_ref: string
  goal_ref: string
  source_event_id: string
  kind: string
  summary: string
  status: 'new' | 'consumed' | 'unsupported'
  created_at: string
}

export interface ActionIntentItem {
  resource_id: string
  assistant_session_id: string
  goal_ref?: string
  revision: number
  status: ActionIntentStatus
  raw_status?: string
  origin: string
  effect: string
  explicitness: 'explicit' | 'inferred'
  target_owner: string
  risk_tier: RiskTier
  sensitivity: SensitivityLevel
  payload_digest: string
  preview_title: string
  preview_summary: string
  redacted_preview: string
  /** 改文字类动作的修改前 / 修改后正文（可选；没有就不画差异） */
  preview_before?: string
  preview_after?: string
  approved_at?: string
  /** 执行失败时的机读错误码；界面给一句短话，码放 title */
  execution_error_code?: string
  safe_manual_alternative?: string
  required_authentication: 'none' | 'session_authenticated' | 'device_unlock'
  approval_expires_at?: string
  grounding_state: GroundingState
  source_refs: string[]
  idempotency_key: string
  correlation_id: string
  reconcile_outcome?: ReconcileOutcome
  receipt_ref?: string
  created_at: string
  updated_at: string
}

export type CommitmentActionKind = 'complete' | 'reschedule' | 'snooze' | 'cancel' | 'reconcile'

export interface CommitmentLoopItem {
  loop_id: string
  goal_ref?: string
  owner_ref: string
  target_owner: string
  revision: number
  status: CommitmentStatus
  title: string
  objective_summary: string
  redacted_preview: string
  sensitivity: SensitivityLevel
  due_at: string
  at_risk_reasons: string[]
  last_receipt_ref?: string
  reconcile_outcome?: ReconcileOutcome
  source_refs: string[]
  updated_at: string
}

export const RUN_QUEUE_STATES = ['queued', 'claimed', 'paused', 'unknown', 'completed', 'failed', 'cancelled'] as const
export type RunQueueState = (typeof RUN_QUEUE_STATES)[number]

/** Owner admission receipt retained verbatim by the frontend transport. */
export interface AsyncAdmissionResponse {
  admission_status: 'queued' | 'claimed'
  run_ref: string
  queue_state: RunQueueState
  accepted_at: string
  receipt_ref: string
  poll_url: string
  events_url: string
  retry_after_ms: number
}

export interface ProductRunItem {
  ref: string
  owner_ref: string
  goal_ref: string
  role: 'lead' | 'researcher' | string
  status: RunStatus
  raw_status?: string
  trigger: string
  session_authority: 'personal_assistant_api_session' | 'external_denied'
  hermes_run_id?: string
  idempotency_key: string
  summary?: string
  revision: number
  correlation_id?: string
  reconcile_outcome?: ReconcileOutcome
  /** Async admission projection retained from the owner response. */
  admission?: AsyncAdmissionResponse
  queue_state?: RunQueueState
  /** assistant.agent_team.v1 增量：编队与控制面派生 subagent 关系（均可选） */
  team_ref?: string
  parent_run_ref?: string
  depth?: number
  spawned_by?: 'control_plane' | 'team_dispatch' | 'todo_dispatch' | 'unsupported'
  /** assistant.agents_audit.v1 增量（run_attribution）：执行 Bot、运行时与调度者；缺省 = 来源未知 */
  bot_ref?: string
  runtime_ref?: string
  runtime_kind?: RuntimeKind
  template_name?: string
  dispatched_by?: RunDispatcher
  /** assistant.run_artifacts.v1 增量：当前步骤摘要（安全摘要，可选） */
  step_summary?: StepSummaryItem
  /** herdr/worktree 增量：关联的工作树、Herdr 终端与回合序号（均可选） */
  worktree_ref?: string
  herdr_terminal_id?: string
  turn_seq?: number
  created_at: string
  updated_at: string
}

export const AGENT_TEAM_STATES = ['active', 'paused', 'archived'] as const
export type AgentTeamState = (typeof AGENT_TEAM_STATES)[number] | 'unsupported'
export const AGENT_TEAM_MEMBER_ROLES = ['lead', 'member', 'reviewer'] as const
export type AgentTeamMemberRole = (typeof AGENT_TEAM_MEMBER_ROLES)[number] | 'unsupported'

export interface AgentTeamMember {
  member_ref: string
  kind: 'bot' | 'herdr_agent' | 'unsupported'
  role: AgentTeamMemberRole
  /** Absent = legacy/unavailable; null = explicitly unavailable; [] = available with no entries. */
  capabilities?: string[] | null
  /** Absent = legacy/unavailable; null = explicitly unavailable. */
  max_concurrent_runs?: number | null
  joined_at: string
}

export interface AgentTeamDependency {
  /** Member waiting for the blocking member. */
  waiting_member_ref: string
  /** Member whose work must be available first. */
  blocking_member_ref: string
}

export const AGENT_TEAM_HANDOFF_STATUSES = ['pending', 'accepted', 'declined', 'completed', 'failed'] as const
export type AgentTeamHandoffStatus = (typeof AGENT_TEAM_HANDOFF_STATUSES)[number]

export interface AgentTeamHandoff {
  handoff_ref: string
  from_member_ref: string
  to_member_ref: string
  handed_at: string
  status: AgentTeamHandoffStatus
}

export interface AgentTeamPolicy {
  max_concurrent_runs: number
  approval_tier_ceiling: RiskTier
  budget_units: number
  escalation: 'notify' | 'ask_approval'
}

export const TEAM_COLLABORATION_MODES = ['sequential', 'parallel', 'review_loop'] as const
export type TeamCollaborationMode = (typeof TEAM_COLLABORATION_MODES)[number]

export interface AgentTeamItem {
  schema: 'assistant.agent_team.v1'
  team_ref: string
  display_name: string
  purpose: string
  state: AgentTeamState
  goal_ref?: string
  lead_bot_ref: string
  members: AgentTeamMember[]
  policy: AgentTeamPolicy
  /** Absent = legacy/unavailable; null = explicitly unavailable; [] = available with no entries. */
  dependencies?: AgentTeamDependency[] | null
  /** Absent = legacy/unavailable; null = explicitly unavailable; [] = available with no entries. */
  handoffs?: AgentTeamHandoff[] | null
  /** assistant.team_playbook_mode.v1：派活缺省剧本与协作方式 */
  playbook_id?: string
  collaboration_mode?: TeamCollaborationMode
  /** Optional bridge to a Social OrgSpace GroupThread for unified orchestration rulings. */
  group_ref?: string
  usage: { active_runs: number; budget_used: number }
  revision: number
  created_at: string
  updated_at: string
}

export const BOT_MODEL_TIERS = ['router_chat', 'fast_daily', 'balanced_work', 'deep_reasoning'] as const
export type BotModelTier = (typeof BOT_MODEL_TIERS)[number]

export const BOT_FALLBACK_ERROR_KINDS = ['rate_limit', 'timeout', 'auth', 'unavailable', 'any'] as const
export type BotFallbackErrorKind = (typeof BOT_FALLBACK_ERROR_KINDS)[number]

export interface BotFallbackStep {
  kind: 'model' | 'runtime'
  runtime_ref?: string
  provider_id?: string
  model?: string
  model_tier?: BotModelTier
  on_error?: BotFallbackErrorKind[]
}

export interface BotFallbackPolicy {
  max_hops?: number
  fail_closed_on_exhausted?: boolean
  notify_in_chat?: boolean
}

export interface BotProfileItem {
  prompt_config?: BotPromptConfig
  bot_ref: string
  display_name: string
  role_summary: string
  authority: 'hermes_bot_mode' | 'gateway_ws_attach' | 'product_run_facade'
  canonical_chat_ref: string
  live_owner_state: 'idle' | 'active_gateway' | 'busy' | 'offline'
  delivery_state: 'queued' | 'delivered' | 'completed' | 'unknown' | 'permission_denied'
  last_delivery_ref?: string
  status_note: string
  updated_at: string
  /** assistant.bot_hub.v1 增量（均可选；旧控制面没有） */
  job?: BotJob
  avatar_hue?: number
  /** assistant.bot_appearance.v1 增量：角色外观与动作（旧控制面没有，客户端用 defaultAppearance） */
  appearance?: BotAppearance
  revision?: number
  editable?: boolean
  /** assistant.conversation_control.v1：从哪个 Bot 的哪条消息分叉出来 */
  forked_from?: { bot_ref: string; message_ref: string; at: string }
  last_message?: { author_kind: ChatAuthorKind; preview: string; at: string }
  /** assistant.runtime.v1 增量：这个 Bot 的对话交给哪个运行时 */
  runtime_ref?: string
  /** assistant.memory.v1 增量：无痕对话开关（开启后不检索、不写入记忆） */
  incognito?: boolean
  /** bot model / fallback 增量（均可选） */
  model_tier?: BotModelTier
  model_override?: { provider_id?: string; model: string }
  fallback_chain?: BotFallbackStep[]
  fallback_policy?: BotFallbackPolicy
  /** lares.bot.v1 增量（均可选） */
  archetype_id?: LaresBotArchetypeId | 'custom'
  domain?: LaresBotDomain
  persona?: LaresPersonaSpec
  mechanisms?: LaresBotMechanisms
  feeling?: LaresPersonaFeelingView
  manifest_digest?: string
}

export const BOT_JOBS = ['chief_of_staff', 'inbox', 'research', 'archivist', 'expenses', 'scheduler', 'custom'] as const
export type BotJob = (typeof BOT_JOBS)[number]
export type ChatAuthorKind = 'user' | 'bot' | 'system' | 'external' | 'unsupported'

export const CHAT_EVENT_TYPES = [
  'renamed',
  'job_changed',
  'memory_updated',
  'memory_forgotten',
  'handoff',
  'run_started',
  'run_finished',
  'approval_requested',
  'subagent_spawned',
  'dispatched',
  'member_added',
  'member_removed',
  'paused',
  'resumed',
] as const
export type ChatEventType = (typeof CHAT_EVENT_TYPES)[number] | 'unsupported'

export interface ChatBubbleProjection {
  bubble_id: string
  text: string
  delay_ms: number
  web_delay_ms: number
  retract_after_ms?: number
  replacement_text?: string
}

/** assistant.chat_message.v1：Bot 会话与编队群聊共用；由控制面产生，客户端只投影。 */
export interface ChatMessageItem {
  schema: 'assistant.chat_message.v1'
  message_ref: string
  seq: number
  thread: { kind: 'bot' | 'team' | 'connector' | 'unsupported'; ref: string }
  author: { kind: ChatAuthorKind; ref?: string }
  kind: 'text' | 'event' | 'command' | 'unsupported'
  /** assistant.runtime.v1 增量：kind=command 的执行结果；unknown 只能对账 */
  command?: { name: string; args?: string; status: CommandStatus; run_ref?: string }
  body: string
  event?: {
    type: ChatEventType
    raw_type: string
    refs: { run_ref?: string; approval_ref?: string; bot_ref?: string; team_ref?: string; goal_ref?: string }
  }
  delivery_state?: 'queued' | 'delivered' | 'unknown' | 'permission_denied' | 'unsupported'
  /** assistant.run_artifacts.v1 增量：附带的成果 ref */
  attachments?: string[]
  /** Alma 风格结构化提问：在会话中直接渲染为可点按选项 */
  question?: AgentQuestionPrompt
  /** lares.bot.v1 多气泡、撤回重说、口语化审批、运行胶囊与记忆烙印投影（均可选） */
  bubbles?: ChatBubbleProjection[]
  retracted?: { original_preview?: string; replaced_at: string }
  /** assistant.conversation_control.v1：这条是改写哪条消息得来的 */
  edited_from?: string
  humanized_approval?: {
    approval_ref: string
    voice_prompt: string
    impact_summary: string
    payload_digest: string
    risk_tier: RiskTier
  }
  run_pill?: {
    run_ref: string
    status: 'running' | 'needs_you' | 'completed' | 'failed' | 'unknown'
    quiet_label: string
    colloquial_handoff?: string
  }
  memory_imprint?: {
    action: 'remembered' | 'forgotten_forever'
    summary: string
    tombstone_ref?: string
  }
  created_at: string
}

export interface HerdrAgentProjectionItem {
  pane_ref: string
  workspace_ref: string
  agent_ref: string
  agent_session_ref: string
  state: 'idle' | 'working' | 'blocked' | 'unknown' | 'disconnected' | 'events_lost' | 'unsupported'
  state_seq: number
  source: 'personal-assistant' | string
  resume_capability: 'available' | 'unavailable' | 'blocked'
  controller_owner?: string
  events_lost?: boolean
  last_seen_at: string
  /** Herdr 终端 id；与 Run.herdr_terminal_id 相等即挂在那个 Agent 上（assistant.agents_audit.v1） */
  terminal_id?: string
  /** Three-state hierarchy: absent = not integrated, null = explicit top-level, string = parent agent_ref. */
  parent_agent_ref?: string | null
  /** 控制面已知的所属 Run */
  run_ref?: string
  /** 是否提供结构化对话流与真实终端一键翻转 */
  transcript_available?: boolean
  pty_available?: boolean
  /** 当前等待用户点按回答的提问卡 */
  pending_question?: AgentQuestionPrompt
  /** 控制面 HerdrAgentProjection 已有、原生会话视图消费的字段（均可选；缺省 = 未知） */
  template_name?: string
  machine_ref?: string
  worktree_ref?: string
  branch?: string
  turn_seq?: number
  labels?: Record<string, string>
  observability_state?: HerdrObservabilityState
  attention?: HerdrPaneAttention
}

export const HERDR_OBSERVABILITY_STATES = ['connected', 'observability_disconnected', 'events_lost'] as const
export type HerdrObservabilityState = (typeof HERDR_OBSERVABILITY_STATES)[number] | 'unsupported'

/** 控制面 triage 给 pane 算出的「要不要你处理」；reason 只透传，不在客户端推导 */
export interface HerdrPaneAttention {
  needs_you: boolean
  reason?: string
  settled_at?: string
  snoozed_until?: string
  turn_seq?: number
}

function normalizeHerdrPaneAttention(raw: unknown): HerdrPaneAttention | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const a = raw as Record<string, unknown>
  if (typeof a.needs_you !== 'boolean') return undefined
  return {
    needs_you: a.needs_you,
    ...(typeof a.reason === 'string' && a.reason ? { reason: a.reason } : {}),
    ...(typeof a.settled_at === 'string' ? { settled_at: a.settled_at } : {}),
    ...(typeof a.snoozed_until === 'string' ? { snoozed_until: a.snoozed_until } : {}),
    ...(typeof a.turn_seq === 'number' && Number.isFinite(a.turn_seq) ? { turn_seq: a.turn_seq } : {}),
  }
}

function normalizeHerdrLabels(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string') out[k] = v
  return Object.keys(out).length > 0 ? out : undefined
}

export interface NotificationActionSpec {
  action_id: string
  label: string
  kind: 'snooze' | 'reminder_complete' | 'open_preview' | 'reconcile'
  risk_tier: RiskTier
  authentication_requirement: 'none' | 'device_unlock'
  lock_screen_safe: boolean
  expires_at: string
}

export interface NotificationEnvelopeItem {
  notification_id: string
  category: 'commitment_due' | 'approval_pending' | 'reconcile_alert' | 'quiet_hours_deferred'
  sensitivity: SensitivityLevel
  title: string
  full_summary: string
  redacted_preview: string
  commitment_loop_id?: string
  action_intent_id?: string
  quiet_hours_deferred_until?: string
  superseded_by_device?: string
  allowed_actions: NotificationActionSpec[]
  revision: number
  updated_at: string
}

export interface TranscriptArchiveItem {
  transcript_id: string
  assistant_session_id: string
  sensitivity: SensitivityLevel
  title: string
  summary: string
  redacted_preview: string
  grounding_state: GroundingState
  source_refs: string[]
  receipt_refs: string[]
  status: 'active' | 'tombstoned'
  created_at: string
  tombstone?: {
    deleted_at: string
    reason_code: string
    digest: string
  }
}

export interface DeviceRegistrationItem {
  device_id: string
  surface: 'windows' | 'android' | 'ios' | 'web'
  device_label: string
  trust_tier: 'trusted_primary' | 'companion_verified' | 'readonly_browser'
  status: 'online' | 'locked' | 'paused_permission' | 'offline'
  capabilities: string[]
  revision: number
  last_seen_at: string
}

export interface WakeArbitrationRecord {
  wake_claim_id: string
  assistant_session_id: string
  winning_device_id: string | null
  decision: 'granted' | 'suppressed' | 'no_grant' | 'paused_locked' | 'paused_permission' | 'offline_local_only'
  reason_code: string
  suppressed_devices: string[]
  detected_at: string
}

export interface KillSwitchState {
  wake: boolean
  runtime: boolean
  writer: boolean
  notification: boolean
  surface: boolean
}

const extensionFeatureKeys = [
  'dev_host_git',
  'dev_host_worktree',
  'vertical_commerce',
  'vertical_media',
  'vertical_scenarios',
  'visual_office_3d',
  'visual_gallery_spatial',
] as const

export interface CapabilitiesSummary {
  schema: string
  contract_version: string
  spec_version: string
  web_entry_enabled: boolean
  features: Partial<Record<(typeof extensionFeatureKeys)[number], boolean>> & {
    goals: boolean
    observations: boolean
    runs: boolean
    approvals: boolean
    commitments: boolean
    archive: boolean
    herdr_projection: boolean
    events: boolean
    agent_teams: boolean
    subagents: boolean
    bot_chat_history: boolean
    bot_create: boolean
    /** assistant.bot_appearance.v1：可以 PATCH 外观与动作 */
    bot_appearance: boolean
    run_steps: boolean
    artifacts: boolean
    runtimes: boolean
    slash_commands: boolean
    todos: boolean
    connectors: boolean
    /** assistant.asset_upload.v1：POST /v1/artifacts 上传原始字节 */
    artifact_upload: boolean
    /** 发消息可以带 attachments（自己的 artifact_ref，最多 12 条） */
    chat_attachments: boolean
    /** 外观可以引用 kind=model 的 GLB 成果（model_ref） */
    bot_model_asset: boolean
    /** herdr / worktree / checkpoint / triage：缺省一律 false（fail-closed） */
    herdr_core: boolean
    worktrees: boolean
    checkpoints: boolean
    attention_triage: boolean
    /** assistant.agents_audit.v1：缺省一律 false（fail-closed） */
    run_attribution: boolean
    proposals: boolean
    audit_log: boolean
    todo_tags: boolean
    /** assistant.todo_project.v1 任务管理 v2：项目/分区、子任务、开始日期、自定义属性、助手拆解；缺省 false */
    todo_projects: boolean
    todo_subtasks: boolean
    todo_schedule: boolean
    todo_props: boolean
    todo_breakdown: boolean
    /** 「用一句话描述视图」走助手；缺省 false 时客户端只按关键词本机理解 */
    todo_view_describe: boolean
    fleet_terminal_v2?: boolean
    presets?: boolean
    artifact_links?: boolean
    /** assistant.usage_routing.v1：用量账本与路由规则；缺省 false */
    usage_ledger: boolean
    route_policies: boolean
    /** assistant.tooling.v1：统计汇总、Skills、MCP、Bot 工具策略、连接器接入；缺省 false */
    stats_rollup: boolean
    skills_registry: boolean
    mcp_servers: boolean
    bot_tools: boolean
    connector_setup: boolean
    /** assistant.surfaces.v2 办公演进能力：未严格声明 true 一律按 false（fail-closed） */
    native_harness: boolean
    memory_vault: boolean
    prompt_apps: boolean
    plugins_v1: boolean
    chrome_relay: boolean
    realtime_multimodal: boolean
    mobile_pairing: boolean
    interactive_artifacts: boolean
    /** lares.bot.v1 演进能力：未严格声明 true 一律按 false（fail-closed） */
    lares_bot_v1: boolean
    multi_bubble_delivery: boolean
    memory_tombstones: boolean
    /** 日常闭环与 Lares v4 多模态/自适应画布能力（缺省 false fail-closed） */
    steward_readiness_v1?: boolean
    resident_inbox_v1?: boolean
    agent_panes_v1?: boolean
    queue_lanes_v1?: boolean
    proactive_drafts_v1?: boolean
    playbook_skillify_v1?: boolean
    multimodal_media_v1?: boolean
    scenario_crews_v1?: boolean
    adaptive_pane_deck_v1?: boolean
    /** assistant.ecosystem_job.v1: owner-scoped Sonora job read/stream surface */
    ecosystem_jobs_v1?: boolean
    /** lares.routine.v1 / staged playbook / run budgets（缺省 false fail-closed） */
    routines_v1?: boolean
    staged_playbook_v1?: boolean
    run_budgets_v1?: boolean
    commerce_entitlements_v1?: boolean
    /** 多通道通知与飞书出站能力：未严格声明 true 一律按 false（fail-closed） */
    notification_channels?: boolean
    feishu_outbound?: boolean
    /** assistant.conversation_control.v1：改写 / 重答 / 分叉 / 旁问 / 目标控制 / 编队模式 */
    message_edit_v1?: boolean
    message_regenerate_v1?: boolean
    thread_fork_v1?: boolean
    side_chat_v1?: boolean
    goal_control_v1?: boolean
    team_playbook_mode_v1?: boolean
    /** lares-spatial-asset-canvas-v1：空间资产画布、Agent 不透明 URI 与重型预览插件槽位（缺省 false fail-closed） */
    spatial_canvas_v1?: boolean
    agent_asset_uri_v1?: boolean
    asset_preview_plugins_v1?: boolean
    /** lares.asset-library.v2：口袋、批量整理、评分与撤销（缺省 false fail-closed） */
    asset_library_v2?: boolean
    asset_library_v2_piles?: boolean
    asset_library_v2_dedupe?: boolean
    asset_library_v2_boards?: boolean
    agent_plan_v1?: boolean
    work_submenu_v1?: boolean
    freeform_panes_v1?: boolean
    onboarding_wizard_v1?: boolean
    aigora_native_v1?: boolean
  }
  limits: {
    max_subagent_depth: number
    max_team_members: number
    max_bots: number
    max_message_chars: number
    max_artifact_bytes: number
    /** 一条会话消息最多带几份成果引用（chat_attachments） */
    max_message_attachments?: number
    max_asset_batch_ops?: number
  }
  kill_switches: KillSwitchState
}

export interface UiSnapshot {
  schema: 'assistant.ui_snapshot.v1'
  cursor: string
  generated_at: string
  device_locked: boolean
  grounding_overview: {
    state: GroundingState
    active_source_count: number
    filtered_invalid_count: number
    note: string
  }
  goals: GoalItem[]
  observations: ObservationItem[]
  action_intents: ActionIntentItem[]
  commitment_loops: CommitmentLoopItem[]
  runs: ProductRunItem[]
  bots: BotProfileItem[]
  herdr_panes: HerdrAgentProjectionItem[]
  agent_teams: AgentTeamItem[]
  notifications: NotificationEnvelopeItem[]
  transcripts: TranscriptArchiveItem[]
  devices: DeviceRegistrationItem[]
  wake_records: WakeArbitrationRecord[]
  /** assistant.run_artifacts.v1 增量：最近成果摘要（最多 50 条） */
  artifacts_recent: ArtifactItem[]
  /** assistant.todo.v1 增量：未结束的全部 + 最近 50 条已结束 */
  todos: TodoItem[]
  /** worktree_lease.v1 / checkpoint.v1 / triage_item.v1 增量 */
  worktrees: WorktreeLeaseItem[]
  checkpoints_recent: CheckpointItemView[]
  inbox_triage: InboxTriageItem[]
  /** assistant.agents_audit.v1 增量：待决策的 Run 审批与方案（未声明能力时为空） */
  approvals: RunApprovalItem[]
  proposals: ProposalItem[]
  /** assistant.surfaces.v2 增量：记忆摘要、Prompt Apps、已装插件、配对伴侣端与活跃实时多模态会话 */
  memories_recent: MemoryItem[]
  prompt_apps: PromptAppItem[]
  plugins: PluginItem[]
  paired_devices: PairedCompanionItem[]
  realtime_sessions: RealtimeSessionTicket[]
  /** Present when fetched via `GET /v1/ui/snapshot?sections=...` to denote loaded collection keys. */
  loaded_sections?: UiSnapshotSectionKey[]
  /** Present when fetched via `GET /v1/ui/snapshot?include=capabilities`. */
  capabilities?: CapabilitiesSummary
}

export const UI_SNAPSHOT_SECTION_KEYS = [
  'goals',
  'observations',
  'action_intents',
  'commitment_loops',
  'runs',
  'bots',
  'herdr_panes',
  'agent_teams',
  'notifications',
  'transcripts',
  'devices',
  'wake_records',
  'artifacts_recent',
  'todos',
  'worktrees',
  'checkpoints_recent',
  'inbox_triage',
  'approvals',
  'proposals',
  'memories_recent',
  'prompt_apps',
  'plugins',
  'paired_devices',
  'realtime_sessions',
] as const

export type UiSnapshotSectionKey = (typeof UI_SNAPSHOT_SECTION_KEYS)[number]

/**
 * Sliced snapshot representation where unloaded collections MUST remain `undefined`
 * (never coerced to `[]`, preserving Fail-Closed semantics).
 */
export type PartialUiSnapshot = Omit<UiSnapshot, UiSnapshotSectionKey> &
  Partial<Pick<UiSnapshot, UiSnapshotSectionKey>>

export interface AssistantEvent {
  schema: 'assistant.event.v1'
  event_id: string
  seq?: number
  event_type: string
  aggregate_ref: string
  aggregate_revision: number
  source: 'product' | 'pa_native' | 'hermes' | 'herdr' | 'plugin' | 'connector'
  occurred_at: string
  cursor?: string
  correlation: Record<string, string>
  data: Record<string, unknown>
}

const rawSnapshotSchema = z.object({
  schema: z.string().default('assistant.ui_snapshot.v1'),
  cursor: z.string().default('0'),
  generated_at: z.string().optional(),
  device_locked: z.boolean().optional(),
  grounding_overview: z
    .object({
      state: z.unknown(),
      active_source_count: z.number().default(0),
      filtered_invalid_count: z.number().default(0),
      note: z.string().default(''),
    })
    .optional(),
  goals: z.array(z.record(z.string(), z.unknown())).default([]),
  observations: z.array(z.record(z.string(), z.unknown())).default([]),
  action_intents: z.array(z.record(z.string(), z.unknown())).default([]),
  commitment_loops: z.array(z.record(z.string(), z.unknown())).default([]),
  runs: z.array(z.record(z.string(), z.unknown())).default([]),
  bots: z.array(z.record(z.string(), z.unknown())).default([]),
  herdr_panes: z.array(z.record(z.string(), z.unknown())).default([]),
  agent_teams: z.array(z.record(z.string(), z.unknown())).default([]),
  notifications: z.array(z.record(z.string(), z.unknown())).default([]),
  transcripts: z.array(z.record(z.string(), z.unknown())).default([]),
  devices: z.array(z.record(z.string(), z.unknown())).default([]),
  wake_records: z.array(z.record(z.string(), z.unknown())).default([]),
  artifacts_recent: z.array(z.record(z.string(), z.unknown())).default([]),
  todos: z.array(z.record(z.string(), z.unknown())).default([]),
  worktrees: z.array(z.record(z.string(), z.unknown())).default([]),
  checkpoints_recent: z.array(z.record(z.string(), z.unknown())).default([]),
  inbox_triage: z.array(z.record(z.string(), z.unknown())).default([]),
  approvals: z.array(z.record(z.string(), z.unknown())).default([]),
  proposals: z.array(z.record(z.string(), z.unknown())).default([]),
  memories_recent: z.array(z.record(z.string(), z.unknown())).default([]),
  prompt_apps: z.array(z.record(z.string(), z.unknown())).default([]),
  plugins: z.array(z.record(z.string(), z.unknown())).default([]),
  paired_devices: z.array(z.record(z.string(), z.unknown())).default([]),
  realtime_sessions: z.array(z.record(z.string(), z.unknown())).default([]),
})

/**
 * 将服务端快照规范化为前端安全投影对象；未知枚举一律映射为 unsupported / secret fail-closed。
 */
export function normalizeUiSnapshot(raw: unknown): UiSnapshot {
  const parsed = rawSnapshotSchema.parse(raw)
  const nowIso = new Date().toISOString()

  const goals: GoalItem[] = parsed.goals.map((g) => ({
    ref: String(g.ref ?? ''),
    owner_ref: String(g.owner_ref ?? 'owner_redacted'),
    revision: Number(g.revision ?? 1),
    digest: typeof g.digest === 'string' ? g.digest : undefined,
    title: String(g.title ?? ''),
    success_criteria: String(g.success_criteria ?? ''),
    status: parseKnownStatus(GOAL_STATUSES, g.status),
    raw_status: typeof g.status === 'string' ? g.status : undefined,
    next_check_at: String(g.next_check_at ?? nowIso),
    cooldown_until: typeof g.cooldown_until === 'string' ? g.cooldown_until : undefined,
    budget_remaining: typeof g.budget_remaining === 'number' ? g.budget_remaining : undefined,
    ...(typeof g.paused_at === 'string' && g.paused_at ? { paused_at: g.paused_at } : {}),
    created_at: String(g.created_at ?? nowIso),
    updated_at: String(g.updated_at ?? nowIso),
  }))

  const observations: ObservationItem[] = parsed.observations.map((o) => ({
    ref: String(o.ref ?? ''),
    owner_ref: String(o.owner_ref ?? 'owner_redacted'),
    goal_ref: String(o.goal_ref ?? ''),
    source_event_id: String(o.source_event_id ?? ''),
    kind: String(o.kind ?? 'note'),
    summary: String(o.summary ?? ''),
    status: parseKnownStatus(['new', 'consumed'] as const, o.status),
    created_at: String(o.created_at ?? nowIso),
  }))

  const action_intents: ActionIntentItem[] = parsed.action_intents.map((a) => ({
    resource_id: String(a.resource_id ?? ''),
    assistant_session_id: String(a.assistant_session_id ?? ''),
    goal_ref: typeof a.goal_ref === 'string' ? a.goal_ref : undefined,
    revision: Number(a.revision ?? 1),
    status: parseKnownStatus(ACTION_INTENT_STATUSES, a.status),
    raw_status: typeof a.status === 'string' ? a.status : undefined,
    origin: String(a.origin ?? 'typed_explicit'),
    effect: String(a.effect ?? 'unknown.effect'),
    explicitness: a.explicitness === 'inferred' ? 'inferred' : 'explicit',
    target_owner: String(a.target_owner ?? 'unknown'),
    risk_tier: parseRiskTier(a.risk_tier),
    sensitivity: parseSensitivity(a.sensitivity),
    payload_digest: String(a.payload_digest ?? ''),
    preview_title: String(a.preview_title ?? ''),
    preview_summary: String(a.preview_summary ?? ''),
    redacted_preview: String(a.redacted_preview ?? '敏感预览已隐藏，解锁设备后可核对'),
    ...(typeof a.preview_before === 'string' ? { preview_before: a.preview_before } : {}),
    ...(typeof a.preview_after === 'string' ? { preview_after: a.preview_after } : {}),
    ...(typeof a.approved_at === 'string' ? { approved_at: a.approved_at } : {}),
    ...(typeof a.execution_error_code === 'string' ? { execution_error_code: a.execution_error_code } : {}),
    safe_manual_alternative: typeof a.safe_manual_alternative === 'string' ? a.safe_manual_alternative : undefined,
    required_authentication:
      a.required_authentication === 'none' || a.required_authentication === 'session_authenticated'
        ? a.required_authentication
        : 'device_unlock',
    approval_expires_at: typeof a.approval_expires_at === 'string' ? a.approval_expires_at : undefined,
    grounding_state: parseGroundingState(a.grounding_state),
    source_refs: Array.isArray(a.source_refs) ? a.source_refs.map(String) : [],
    idempotency_key: String(a.idempotency_key ?? ''),
    correlation_id: String(a.correlation_id ?? ''),
    reconcile_outcome: a.reconcile_outcome as ReconcileOutcome | undefined,
    receipt_ref: typeof a.receipt_ref === 'string' ? a.receipt_ref : undefined,
    created_at: String(a.created_at ?? nowIso),
    updated_at: String(a.updated_at ?? nowIso),
  }))

  const commitment_loops: CommitmentLoopItem[] = parsed.commitment_loops.map((c) => ({
    loop_id: String(c.loop_id ?? ''),
    goal_ref: typeof c.goal_ref === 'string' ? c.goal_ref : undefined,
    owner_ref: String(c.owner_ref ?? ''),
    target_owner: String(c.target_owner ?? 'lark.task'),
    revision: Number(c.revision ?? 1),
    status: parseKnownStatus(COMMITMENT_STATUSES, c.status),
    title: String(c.title ?? ''),
    objective_summary: String(c.objective_summary ?? ''),
    redacted_preview: String(c.redacted_preview ?? '个人承诺提醒（锁屏保护中）'),
    sensitivity: parseSensitivity(c.sensitivity),
    due_at: String(c.due_at ?? nowIso),
    at_risk_reasons: Array.isArray(c.at_risk_reasons) ? c.at_risk_reasons.map(String) : [],
    last_receipt_ref: typeof c.last_receipt_ref === 'string' ? c.last_receipt_ref : undefined,
    reconcile_outcome: c.reconcile_outcome as ReconcileOutcome | undefined,
    source_refs: Array.isArray(c.source_refs) ? c.source_refs.map(String) : [],
    updated_at: String(c.updated_at ?? nowIso),
  }))

  const runs: ProductRunItem[] = parsed.runs.map((r) => ({
    ref: String(r.ref ?? ''),
    owner_ref: String(r.owner_ref ?? 'owner_redacted'),
    goal_ref: String(r.goal_ref ?? ''),
    role: String(r.role ?? 'lead'),
    status: parseKnownStatus(RUN_STATUSES, r.status),
    raw_status: typeof r.status === 'string' ? r.status : undefined,
    trigger: String(r.trigger ?? 'schedule'),
    session_authority: r.session_authority === 'external_denied' ? 'external_denied' : 'personal_assistant_api_session',
    hermes_run_id: typeof r.hermes_run_id === 'string' ? r.hermes_run_id : undefined,
    idempotency_key: String(r.idempotency_key ?? ''),
    summary: typeof r.summary === 'string' ? r.summary : undefined,
    revision: Number(r.revision ?? 1),
    correlation_id: typeof r.correlation_id === 'string' ? r.correlation_id : undefined,
    reconcile_outcome: r.reconcile_outcome as ReconcileOutcome | undefined,
    admission: normalizeAsyncAdmission(r.admission ?? r),
    queue_state: r.queue_state === undefined ? undefined : normalizeRunQueueState(r.queue_state),
    team_ref: typeof r.team_ref === 'string' ? r.team_ref : undefined,
    parent_run_ref: typeof r.parent_run_ref === 'string' ? r.parent_run_ref : undefined,
    depth: typeof r.depth === 'number' ? r.depth : undefined,
    spawned_by:
      r.spawned_by === undefined
        ? undefined
        : r.spawned_by === 'control_plane' || r.spawned_by === 'team_dispatch' || r.spawned_by === 'todo_dispatch'
          ? r.spawned_by
          : 'unsupported',
    bot_ref: typeof r.bot_ref === 'string' && r.bot_ref ? r.bot_ref : undefined,
    runtime_ref: typeof r.runtime_ref === 'string' && r.runtime_ref ? r.runtime_ref : undefined,
    runtime_kind:
      r.runtime_kind === undefined ? undefined : (RUNTIME_KINDS as readonly string[]).includes(String(r.runtime_kind)) ? (r.runtime_kind as RuntimeKind) : 'unsupported',
    template_name: typeof r.template_name === 'string' && r.template_name ? r.template_name.slice(0, 60) : undefined,
    dispatched_by: normalizeDispatcher(r.dispatched_by),
    step_summary: normalizeStepSummary(r.step_summary),
    worktree_ref: typeof r.worktree_ref === 'string' ? r.worktree_ref : undefined,
    herdr_terminal_id: typeof r.herdr_terminal_id === 'string' ? r.herdr_terminal_id : undefined,
    turn_seq: typeof r.turn_seq === 'number' ? r.turn_seq : undefined,
    created_at: String(r.created_at ?? nowIso),
    updated_at: String(r.updated_at ?? nowIso),
  }))

  const bots: BotProfileItem[] = parsed.bots.map((b) => ({
    bot_ref: String(b.bot_ref ?? ''),
    display_name: String(b.display_name ?? ''),
    role_summary: String(b.role_summary ?? ''),
    authority:
      b.authority === 'gateway_ws_attach' || b.authority === 'product_run_facade'
        ? b.authority
        : 'hermes_bot_mode',
    canonical_chat_ref: String(b.canonical_chat_ref ?? ''),
    live_owner_state:
      b.live_owner_state === 'active_gateway' || b.live_owner_state === 'busy' || b.live_owner_state === 'offline'
        ? b.live_owner_state
        : 'idle',
    delivery_state:
      b.delivery_state === 'queued' ||
      b.delivery_state === 'delivered' ||
      b.delivery_state === 'completed' ||
      b.delivery_state === 'permission_denied'
        ? b.delivery_state
        : 'unknown',
    last_delivery_ref: typeof b.last_delivery_ref === 'string' ? b.last_delivery_ref : undefined,
    status_note: String(b.status_note ?? ''),
    updated_at: String(b.updated_at ?? nowIso),
    ...normalizeBotHubFields(b, Boolean(parsed.device_locked)),
  }))

  const herdr_panes: HerdrAgentProjectionItem[] = parsed.herdr_panes.map((p) => ({
    pane_ref: String(p.pane_ref ?? ''),
    workspace_ref: String(p.workspace_ref ?? ''),
    agent_ref: String(p.agent_ref ?? ''),
    agent_session_ref: String(p.agent_session_ref ?? ''),
    state: parseKnownStatus(
      ['idle', 'working', 'blocked', 'unknown', 'disconnected', 'events_lost'] as const,
      p.state,
    ),
    state_seq: Number(p.state_seq ?? 0),
    source: String(p.source ?? 'personal-assistant'),
    resume_capability:
      p.resume_capability === 'available' || p.resume_capability === 'blocked'
        ? p.resume_capability
        : 'unavailable',
    controller_owner: typeof p.controller_owner === 'string' ? p.controller_owner : undefined,
    events_lost: Boolean(p.events_lost),
    ...(typeof p.terminal_id === 'string' && p.terminal_id ? { terminal_id: p.terminal_id } : {}),
    ...(p.parent_agent_ref === null
      ? { parent_agent_ref: null }
      : typeof p.parent_agent_ref === 'string' && p.parent_agent_ref
        ? { parent_agent_ref: p.parent_agent_ref }
        : {}),
    ...(typeof p.run_ref === 'string' && p.run_ref ? { run_ref: p.run_ref } : {}),
    ...(typeof p.transcript_available === 'boolean' ? { transcript_available: p.transcript_available } : {}),
    ...(typeof p.pty_available === 'boolean' ? { pty_available: p.pty_available } : {}),
    ...(normalizeAgentQuestion(p.pending_question) ? { pending_question: normalizeAgentQuestion(p.pending_question) } : {}),
    ...(typeof p.template_name === 'string' && p.template_name ? { template_name: p.template_name.slice(0, 60) } : {}),
    ...(typeof p.machine_ref === 'string' && p.machine_ref ? { machine_ref: p.machine_ref } : {}),
    ...(typeof p.worktree_ref === 'string' && p.worktree_ref ? { worktree_ref: p.worktree_ref } : {}),
    ...(typeof p.branch === 'string' && p.branch ? { branch: p.branch } : {}),
    ...(typeof p.turn_seq === 'number' && Number.isFinite(p.turn_seq) ? { turn_seq: p.turn_seq } : {}),
    ...(normalizeHerdrLabels(p.labels) ? { labels: normalizeHerdrLabels(p.labels) } : {}),
    ...(p.observability_state === undefined ? {} : { observability_state: parseKnownStatus(HERDR_OBSERVABILITY_STATES, p.observability_state) }),
    ...(normalizeHerdrPaneAttention(p.attention) ? { attention: normalizeHerdrPaneAttention(p.attention) } : {}),
    last_seen_at: String(p.last_seen_at ?? nowIso),
  }))

  const agent_teams: AgentTeamItem[] = parsed.agent_teams.map(normalizeAgentTeam)

  const notifications: NotificationEnvelopeItem[] = parsed.notifications.map((n) => ({
    notification_id: String(n.notification_id ?? ''),
    category:
      n.category === 'approval_pending' || n.category === 'reconcile_alert' || n.category === 'quiet_hours_deferred'
        ? n.category
        : 'commitment_due',
    sensitivity: parseSensitivity(n.sensitivity),
    title: String(n.title ?? ''),
    full_summary: String(n.full_summary ?? ''),
    redacted_preview: String(n.redacted_preview ?? '有待处理的个人事项，解锁后查看详情'),
    commitment_loop_id: typeof n.commitment_loop_id === 'string' ? n.commitment_loop_id : undefined,
    action_intent_id: typeof n.action_intent_id === 'string' ? n.action_intent_id : undefined,
    quiet_hours_deferred_until: typeof n.quiet_hours_deferred_until === 'string' ? n.quiet_hours_deferred_until : undefined,
    superseded_by_device: typeof n.superseded_by_device === 'string' ? n.superseded_by_device : undefined,
    allowed_actions: Array.isArray(n.allowed_actions)
      ? (n.allowed_actions as Record<string, unknown>[]).map((act) => ({
          action_id: String(act.action_id ?? ''),
          label: String(act.label ?? ''),
          kind:
            act.kind === 'reminder_complete' || act.kind === 'open_preview' || act.kind === 'reconcile'
              ? act.kind
              : 'snooze',
          risk_tier: parseRiskTier(act.risk_tier),
          authentication_requirement: act.authentication_requirement === 'none' ? 'none' : 'device_unlock',
          lock_screen_safe: Boolean(act.lock_screen_safe),
          expires_at: String(act.expires_at ?? nowIso),
        }))
      : [],
    revision: Number(n.revision ?? 1),
    updated_at: String(n.updated_at ?? nowIso),
  }))

  const transcripts: TranscriptArchiveItem[] = parsed.transcripts.map((t) => {
    const tomb = t.tombstone as Record<string, unknown> | undefined
    return {
      transcript_id: String(t.transcript_id ?? ''),
      assistant_session_id: String(t.assistant_session_id ?? ''),
      sensitivity: parseSensitivity(t.sensitivity),
      title: String(t.title ?? ''),
      summary: String(t.summary ?? ''),
      redacted_preview: String(t.redacted_preview ?? '加密归档会话（已遮蔽正文）'),
      grounding_state: parseGroundingState(t.grounding_state),
      source_refs: Array.isArray(t.source_refs) ? t.source_refs.map(String) : [],
      receipt_refs: Array.isArray(t.receipt_refs) ? t.receipt_refs.map(String) : [],
      status: t.status === 'tombstoned' ? 'tombstoned' : 'active',
      created_at: String(t.created_at ?? nowIso),
      tombstone: tomb
        ? {
            deleted_at: String(tomb.deleted_at ?? nowIso),
            reason_code: String(tomb.reason_code ?? 'user_requested_delete'),
            digest: String(tomb.digest ?? ''),
          }
        : undefined,
    }
  })

  const devices: DeviceRegistrationItem[] = parsed.devices.map((d) => ({
    device_id: String(d.device_id ?? ''),
    surface:
      d.surface === 'windows' || d.surface === 'android' || d.surface === 'ios' ? d.surface : 'web',
    device_label: String(d.device_label ?? ''),
    trust_tier:
      d.trust_tier === 'trusted_primary' || d.trust_tier === 'companion_verified'
        ? d.trust_tier
        : 'readonly_browser',
    status:
      d.status === 'locked' || d.status === 'paused_permission' || d.status === 'offline'
        ? d.status
        : 'online',
    capabilities: Array.isArray(d.capabilities) ? d.capabilities.map(String) : [],
    revision: Number(d.revision ?? 1),
    last_seen_at: String(d.last_seen_at ?? nowIso),
  }))

  const wake_records: WakeArbitrationRecord[] = parsed.wake_records.map((w) => ({
    wake_claim_id: String(w.wake_claim_id ?? ''),
    assistant_session_id: String(w.assistant_session_id ?? ''),
    winning_device_id: typeof w.winning_device_id === 'string' ? w.winning_device_id : null,
    decision:
      w.decision === 'suppressed' ||
      w.decision === 'no_grant' ||
      w.decision === 'paused_locked' ||
      w.decision === 'paused_permission' ||
      w.decision === 'offline_local_only'
        ? w.decision
        : 'granted',
    reason_code: String(w.reason_code ?? ''),
    suppressed_devices: Array.isArray(w.suppressed_devices) ? w.suppressed_devices.map(String) : [],
    detected_at: String(w.detected_at ?? nowIso),
  }))

  return {
    schema: 'assistant.ui_snapshot.v1',
    cursor: parsed.cursor,
    generated_at: parsed.generated_at ?? nowIso,
    device_locked: Boolean(parsed.device_locked),
    grounding_overview: parsed.grounding_overview
      ? {
          state: parseGroundingState(parsed.grounding_overview.state),
          active_source_count: parsed.grounding_overview.active_source_count,
          filtered_invalid_count: parsed.grounding_overview.filtered_invalid_count,
          note: parsed.grounding_overview.note,
        }
      : {
          state: 'grounding_unavailable',
          active_source_count: 0,
          filtered_invalid_count: 0,
          note: '控制面尚未返回 Pinax Grounding 聚合摘要。',
        },
    goals,
    observations,
    action_intents,
    commitment_loops,
    runs,
    bots,
    herdr_panes,
    agent_teams,
    notifications,
    transcripts,
    devices,
    wake_records,
    artifacts_recent: parsed.artifacts_recent.map(normalizeArtifact).filter((a) => a.artifact_ref),
    todos: parsed.todos.map(normalizeTodo).filter((t) => t.todo_ref),
    worktrees: parsed.worktrees.map(normalizeWorktree).filter((w) => w.worktree_ref),
    checkpoints_recent: parsed.checkpoints_recent.map(normalizeCheckpoint).filter((c) => c.checkpoint_ref),
    inbox_triage: parsed.inbox_triage.map(normalizeTriageItem).filter((t): t is InboxTriageItem => Boolean(t)),
    approvals: parsed.approvals.map(normalizeRunApproval).filter((a): a is RunApprovalItem => Boolean(a)),
    proposals: parsed.proposals.map(normalizeProposal).filter((p): p is ProposalItem => Boolean(p)),
    memories_recent: parsed.memories_recent
      .map((m) => normalizeMemory(m, Boolean(parsed.device_locked)))
      .filter((m): m is MemoryItem => Boolean(m)),
    prompt_apps: parsed.prompt_apps.map(normalizePromptApp).filter((a): a is PromptAppItem => Boolean(a)),
    plugins: parsed.plugins.map(normalizePlugin).filter((p): p is PluginItem => Boolean(p)),
    paired_devices: parsed.paired_devices.map(normalizePairedCompanion).filter((d): d is PairedCompanionItem => Boolean(d)),
    realtime_sessions: parsed.realtime_sessions
      .map((s) => normalizeRealtimeSession(s, Boolean(parsed.device_locked)))
      .filter((s): s is RealtimeSessionTicket => Boolean(s)),
    ...(Array.isArray((raw as Record<string, unknown> | null)?.loaded_sections)
      ? {
          loaded_sections: ((raw as Record<string, unknown>).loaded_sections as unknown[]).filter(
            (s): s is UiSnapshotSectionKey =>
              typeof s === 'string' && (UI_SNAPSHOT_SECTION_KEYS as readonly string[]).includes(s),
          ),
        }
      : {}),
    ...((raw as Record<string, unknown> | null)?.capabilities &&
    typeof (raw as Record<string, unknown>).capabilities === 'object'
      ? { capabilities: normalizeCapabilities((raw as Record<string, unknown>).capabilities) }
      : {}),
  }
}

/**
 * Normalizes a sliced `GET /v1/ui/snapshot?sections=...` response while keeping
 * unloaded sections strictly `undefined` (never coercing them to `[]`).
 */
export function normalizeUiSnapshotSlice(raw: unknown): PartialUiSnapshot {
  const input = asRecord(raw)
  const full = normalizeUiSnapshot(raw)
  const out: PartialUiSnapshot = {
    schema: full.schema,
    cursor: full.cursor,
    generated_at: full.generated_at,
    device_locked: full.device_locked,
    grounding_overview: full.grounding_overview,
    ...(full.loaded_sections ? { loaded_sections: full.loaded_sections } : {}),
    ...(full.capabilities ? { capabilities: full.capabilities } : {}),
  }
  const hasExplicitSlice = Array.isArray(input.loaded_sections)
  const loadedSet = hasExplicitSlice
    ? new Set(
        (input.loaded_sections as unknown[]).filter(
          (s): s is UiSnapshotSectionKey =>
            typeof s === 'string' && (UI_SNAPSHOT_SECTION_KEYS as readonly string[]).includes(s),
        ),
      )
    : null
  for (const key of UI_SNAPSHOT_SECTION_KEYS) {
    if (key in input && input[key] !== undefined && (!loadedSet || loadedSet.has(key))) {
      ;(out as Record<string, unknown>)[key] = full[key]
    }
  }
  return out
}

function applyLaresBotProfileFields(b: Record<string, unknown>, out: Partial<BotProfileItem>, locked: boolean): void {
  if (typeof b.archetype_id === 'string' && b.archetype_id.trim()) {
    const knownArch = (LARES_BOT_ARCHETYPE_IDS as readonly string[]).includes(b.archetype_id)
    out.archetype_id = knownArch ? (b.archetype_id as LaresBotArchetypeId) : 'custom'
  }
  if (typeof b.domain === 'string' && b.domain.trim()) {
    const fallbackDomain: LaresBotDomain =
      out.archetype_id && out.archetype_id !== 'custom' ? LARES_ARCHETYPE_DOMAIN[out.archetype_id] : 'steward_ops'
    const knownDomain = (LARES_BOT_DOMAINS as readonly string[]).includes(b.domain)
    out.domain = knownDomain ? (b.domain as LaresBotDomain) : fallbackDomain
  }
  if (typeof b.persona === 'object' && b.persona !== null && !Array.isArray(b.persona)) {
    out.persona = parseLaresPersona(b.persona)
  }
  if (typeof b.mechanisms === 'object' && b.mechanisms !== null && !Array.isArray(b.mechanisms)) {
    out.mechanisms = parseLaresMechanisms(b.mechanisms, out.persona?.realism_tier ?? 'honest_partner')
  }
  const feeling = parsePersonaFeeling(b.feeling, locked)
  if (feeling) out.feeling = feeling
  if (typeof b.manifest_digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(b.manifest_digest)) {
    out.manifest_digest = b.manifest_digest
  }
}

function normalizeBotModelTier(raw: unknown): BotModelTier | undefined {
  return typeof raw === 'string' && (BOT_MODEL_TIERS as readonly string[]).includes(raw) ? (raw as BotModelTier) : undefined
}

function normalizeBotModelOverride(raw: unknown): BotProfileItem['model_override'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const model = typeof o.model === 'string' ? o.model.trim().slice(0, 120) : ''
  if (!model || looksSecret(model)) return undefined
  const providerId = typeof o.provider_id === 'string' ? o.provider_id.trim().slice(0, 64) : ''
  return {
    ...(providerId ? { provider_id: providerId } : {}),
    model,
  }
}

function normalizeBotFallbackChain(raw: unknown): BotFallbackStep[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: BotFallbackStep[] = []
  for (const item of raw.slice(0, 10)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const s = item as Record<string, unknown>
    if (s.kind !== 'model' && s.kind !== 'runtime') continue
    const step: BotFallbackStep = { kind: s.kind }
    if (typeof s.runtime_ref === 'string' && s.runtime_ref.trim()) step.runtime_ref = s.runtime_ref.trim().slice(0, 64)
    if (typeof s.provider_id === 'string' && s.provider_id.trim()) step.provider_id = s.provider_id.trim().slice(0, 64)
    if (typeof s.model === 'string' && s.model.trim() && !looksSecret(s.model)) step.model = s.model.trim().slice(0, 120)
    const tier = normalizeBotModelTier(s.model_tier)
    if (tier) step.model_tier = tier
    if (Array.isArray(s.on_error)) {
      const kinds = s.on_error.filter(
        (k): k is BotFallbackErrorKind => typeof k === 'string' && (BOT_FALLBACK_ERROR_KINDS as readonly string[]).includes(k),
      )
      if (kinds.length > 0) step.on_error = [...new Set(kinds)]
    }
    if (step.kind === 'runtime' && !step.runtime_ref) continue
    if (step.kind === 'model' && !step.model && !step.model_tier && !step.provider_id) continue
    out.push(step)
  }
  return out.length > 0 ? out : undefined
}

function normalizeBotFallbackPolicy(raw: unknown): BotFallbackPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const p = raw as Record<string, unknown>
  const out: BotFallbackPolicy = {}
  if (typeof p.max_hops === 'number' && Number.isFinite(p.max_hops) && p.max_hops >= 0) {
    out.max_hops = Math.min(10, Math.max(0, Math.round(p.max_hops)))
  }
  if (typeof p.fail_closed_on_exhausted === 'boolean') {
    out.fail_closed_on_exhausted = p.fail_closed_on_exhausted
  }
  if (typeof p.notify_in_chat === 'boolean') {
    out.notify_in_chat = p.notify_in_chat
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function normalizeBotHubFields(b: Record<string, unknown>, locked = false): Partial<BotProfileItem> {
  const out: Partial<BotProfileItem> = {}
  const { prompt_config, ...manifest } = b
  const tainted = Boolean(hasForbiddenManifestKeyDeep(manifest))
  if (!locked && prompt_config !== undefined) {
    const config = botPromptConfigSchema.safeParse(prompt_config)
    if (config.success) out.prompt_config = config.data
  }
  if (typeof b.job === 'string') out.job = (BOT_JOBS as readonly string[]).includes(b.job) ? (b.job as BotJob) : 'custom'
  if (typeof b.avatar_hue === 'number' && Number.isFinite(b.avatar_hue)) out.avatar_hue = ((Math.round(b.avatar_hue) % 360) + 360) % 360
  if (!tainted) {
    const look = parseAppearance(b.appearance, out.avatar_hue)
    if (look) out.appearance = look
    applyLaresBotProfileFields(b, out, locked)
  }
  if (typeof b.revision === 'number') out.revision = b.revision
  if (typeof b.editable === 'boolean') out.editable = b.editable
  if (typeof b.runtime_ref === 'string' && b.runtime_ref) out.runtime_ref = b.runtime_ref
  if (typeof b.incognito === 'boolean') out.incognito = b.incognito
  const modelTier = normalizeBotModelTier(b.model_tier)
  if (modelTier) out.model_tier = modelTier
  const modelOverride = normalizeBotModelOverride(b.model_override)
  if (modelOverride) out.model_override = modelOverride
  const fallbackChain = normalizeBotFallbackChain(b.fallback_chain)
  if (fallbackChain) out.fallback_chain = fallbackChain
  const fallbackPolicy = normalizeBotFallbackPolicy(b.fallback_policy)
  if (fallbackPolicy) out.fallback_policy = fallbackPolicy
  const fork = asRecord(b.forked_from)
  if (typeof fork.bot_ref === 'string' && typeof fork.message_ref === 'string') {
    out.forked_from = { bot_ref: fork.bot_ref, message_ref: fork.message_ref, at: String(fork.at ?? '') }
  }
  const lm = asRecord(b.last_message)
  if (typeof lm.preview === 'string') {
    out.last_message = { author_kind: parseAuthorKind(lm.author_kind), preview: lm.preview, at: String(lm.at ?? '') }
  }
  return out
}

function cleanChatStr(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  if (!t || looksSecret(t)) return undefined
  return t.slice(0, max)
}

function clampChatMs(raw: unknown, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.min(max, Math.max(0, Math.round(raw)))
}

function normalizeChatBubbles(raw: unknown): ChatBubbleProjection[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: ChatBubbleProjection[] = []
  for (const item of raw.slice(0, 8)) {
    const b = asRecord(item)
    const bubbleId = cleanChatStr(b.bubble_id, 80)
    const text = cleanChatStr(b.text, 1000)
    if (!bubbleId || !text) continue
    const retractAfter =
      typeof b.retract_after_ms === 'number' && Number.isFinite(b.retract_after_ms) && b.retract_after_ms > 0
        ? Math.min(300_000, Math.round(b.retract_after_ms))
        : undefined
    const replacement = cleanChatStr(b.replacement_text, 1000)
    out.push({
      bubble_id: bubbleId,
      text,
      delay_ms: clampChatMs(b.delay_ms, 60_000, 0),
      web_delay_ms: clampChatMs(b.web_delay_ms, 60_000, 0),
      ...(retractAfter !== undefined ? { retract_after_ms: retractAfter } : {}),
      ...(replacement ? { replacement_text: replacement } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

function normalizeChatRetracted(raw: unknown): ChatMessageItem['retracted'] | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = asRecord(raw)
  const replacedAt = cleanChatStr(r.replaced_at, 64)
  if (!replacedAt) return undefined
  const orig = cleanChatStr(r.original_preview, 240)
  return {
    ...(orig ? { original_preview: orig } : {}),
    replaced_at: replacedAt,
  }
}

function normalizeHumanizedApproval(raw: unknown): ChatMessageItem['humanized_approval'] | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = asRecord(raw)
  const approvalRef = cleanChatStr(r.approval_ref, 80)
  const payloadDigest = cleanChatStr(r.payload_digest, 160)
  if (!approvalRef || !payloadDigest) return undefined
  return {
    approval_ref: approvalRef,
    voice_prompt: cleanChatStr(r.voice_prompt, 400) ?? '',
    impact_summary: cleanChatStr(r.impact_summary, 400) ?? '',
    payload_digest: payloadDigest,
    risk_tier: parseRiskTier(r.risk_tier),
  }
}

const RUN_PILL_STATUSES = ['running', 'needs_you', 'completed', 'failed', 'unknown'] as const

function normalizeRunPill(raw: unknown): ChatMessageItem['run_pill'] | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = asRecord(raw)
  const runRef = cleanChatStr(r.run_ref, 80)
  if (!runRef) return undefined
  const parsedStatus = parseKnownStatus(RUN_PILL_STATUSES, r.status)
  const status = parsedStatus === 'unsupported' ? 'unknown' : parsedStatus
  const handoff = cleanChatStr(r.colloquial_handoff, 240)
  return {
    run_ref: runRef,
    status,
    quiet_label: cleanChatStr(r.quiet_label, 160) ?? '',
    ...(handoff ? { colloquial_handoff: handoff } : {}),
  }
}

function normalizeMemoryImprint(raw: unknown): ChatMessageItem['memory_imprint'] | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = asRecord(raw)
  if (r.action !== 'remembered' && r.action !== 'forgotten_forever') return undefined
  const tombRef = cleanChatStr(r.tombstone_ref, 80)
  const out: NonNullable<ChatMessageItem['memory_imprint']> = {
    action: r.action,
    summary: cleanChatStr(r.summary, 240) ?? '',
  }
  if (tombRef) out.tombstone_ref = tombRef
  return out
}

function normalizeChatExtraProjections(m: Record<string, unknown>): Partial<ChatMessageItem> {
  const out: Partial<ChatMessageItem> = {}
  const q = normalizeAgentQuestion(m.question)
  if (q) out.question = q
  const bubbles = normalizeChatBubbles(m.bubbles)
  if (bubbles) out.bubbles = bubbles
  const retracted = normalizeChatRetracted(m.retracted)
  if (retracted) out.retracted = retracted
  if (typeof m.edited_from === 'string' && m.edited_from) out.edited_from = m.edited_from
  const approval = normalizeHumanizedApproval(m.humanized_approval)
  if (approval) out.humanized_approval = approval
  const pill = normalizeRunPill(m.run_pill)
  if (pill) out.run_pill = pill
  const imprint = normalizeMemoryImprint(m.memory_imprint)
  if (imprint) out.memory_imprint = imprint
  return out
}

function parseAuthorKind(raw: unknown): ChatAuthorKind {
  return raw === 'user' || raw === 'bot' || raw === 'system' || raw === 'external' ? raw : 'unsupported'
}

export function normalizeChatMessage(raw: unknown): ChatMessageItem {
  const m = asRecord(raw)
  const thread = asRecord(m.thread)
  const author = asRecord(m.author)
  const ev = m.event === undefined || m.event === null ? null : asRecord(m.event)
  const refs = ev ? asRecord(ev.refs) : {}
  const pick = (k: string) => (typeof refs[k] === 'string' ? (refs[k] as string) : undefined)
  const ds = m.delivery_state
  return {
    schema: 'assistant.chat_message.v1',
    message_ref: String(m.message_ref ?? ''),
    seq: Number(m.seq ?? 0),
    thread: {
      kind: thread.kind === 'bot' || thread.kind === 'team' || thread.kind === 'connector' ? thread.kind : 'unsupported',
      ref: String(thread.ref ?? ''),
    },
    author: { kind: parseAuthorKind(author.kind), ref: typeof author.ref === 'string' ? author.ref : undefined },
    kind: m.kind === 'text' || m.kind === 'event' || m.kind === 'command' ? m.kind : 'unsupported',
    body: String(m.body ?? ''),
    command:
      m.kind === 'command' && m.command
        ? {
            name: String(asRecord(m.command).name ?? ''),
            args: typeof asRecord(m.command).args === 'string' ? String(asRecord(m.command).args) : undefined,
            status: parseCommandStatus(asRecord(m.command).status),
            run_ref: typeof asRecord(m.command).run_ref === 'string' ? String(asRecord(m.command).run_ref) : undefined,
          }
        : undefined,
    event: ev
      ? {
          type: parseKnownStatus(CHAT_EVENT_TYPES, ev.type),
          raw_type: String(ev.type ?? ''),
          refs: {
            run_ref: pick('run_ref'),
            approval_ref: pick('approval_ref'),
            bot_ref: pick('bot_ref'),
            team_ref: pick('team_ref'),
            goal_ref: pick('goal_ref'),
          },
        }
      : undefined,
    delivery_state:
      ds === undefined
        ? undefined
        : ds === 'queued' || ds === 'delivered' || ds === 'unknown' || ds === 'permission_denied'
          ? ds
          : 'unsupported',
    attachments: Array.isArray(m.attachments) ? m.attachments.filter((x): x is string => typeof x === 'string').slice(0, 12) : undefined,
    ...normalizeChatExtraProjections(m),
    created_at: String(m.created_at ?? ''),
  }
}

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
}

export function normalizeRunQueueState(raw: unknown): RunQueueState {
  const state = parseKnownStatus(RUN_QUEUE_STATES, raw)
  return state === 'unsupported' ? 'unknown' : state
}

export function normalizeAsyncAdmission(raw: unknown): AsyncAdmissionResponse | undefined {
  const a = asRecord(raw)
  if ((a.admission_status !== 'queued' && a.admission_status !== 'claimed') ||
      typeof a.run_ref !== 'string' || typeof a.receipt_ref !== 'string' || typeof a.accepted_at !== 'string' ||
      typeof a.poll_url !== 'string' || typeof a.events_url !== 'string' ||
      typeof a.retry_after_ms !== 'number' || !Number.isFinite(a.retry_after_ms)) return undefined
  return {
    admission_status: a.admission_status,
    run_ref: a.run_ref,
    queue_state: normalizeRunQueueState(a.queue_state),
    accepted_at: a.accepted_at,
    receipt_ref: a.receipt_ref,
    poll_url: a.poll_url,
    events_url: a.events_url,
    retry_after_ms: a.retry_after_ms,
  }
}

/** 编队投影规范化：未知枚举 fail-closed 为 unsupported，数值缺失按 0 处理。 */
export function normalizeAgentTeam(raw: unknown): AgentTeamItem {
  const t = asRecord(raw)
  const policy = asRecord(t.policy)
  const usage = asRecord(t.usage)
  const nowIso = new Date().toISOString()
  return {
    schema: 'assistant.agent_team.v1',
    team_ref: String(t.team_ref ?? ''),
    display_name: String(t.display_name ?? ''),
    purpose: String(t.purpose ?? ''),
    state: parseKnownStatus(AGENT_TEAM_STATES, t.state),
    goal_ref: typeof t.goal_ref === 'string' ? t.goal_ref : undefined,
    ...(typeof t.playbook_id === 'string' && t.playbook_id ? { playbook_id: t.playbook_id } : {}),
    ...((TEAM_COLLABORATION_MODES as readonly unknown[]).includes(t.collaboration_mode) ? { collaboration_mode: t.collaboration_mode as TeamCollaborationMode } : {}),
    ...(typeof t.group_ref === 'string' && t.group_ref ? { group_ref: t.group_ref } : {}),
    lead_bot_ref: String(t.lead_bot_ref ?? ''),
    members: Array.isArray(t.members)
      ? t.members.map((m) => {
          const mm = asRecord(m)
          return {
            member_ref: String(mm.member_ref ?? ''),
            kind: mm.kind === 'bot' || mm.kind === 'herdr_agent' ? mm.kind : 'unsupported',
            role: parseKnownStatus(AGENT_TEAM_MEMBER_ROLES, mm.role),
            ...(mm.capabilities === null
              ? { capabilities: null }
              : Array.isArray(mm.capabilities)
                ? { capabilities: mm.capabilities.filter((capability): capability is string => typeof capability === 'string') }
                : {}),
            ...(mm.max_concurrent_runs === null
              ? { max_concurrent_runs: null }
              : typeof mm.max_concurrent_runs === 'number' && Number.isFinite(mm.max_concurrent_runs)
                ? { max_concurrent_runs: mm.max_concurrent_runs }
                : {}),
            joined_at: String(mm.joined_at ?? nowIso),
          }
        })
      : [],
    policy: {
      max_concurrent_runs: Number(policy.max_concurrent_runs ?? 0),
      approval_tier_ceiling: parseRiskTier(policy.approval_tier_ceiling),
      budget_units: Number(policy.budget_units ?? 0),
      escalation: policy.escalation === 'notify' ? 'notify' : 'ask_approval',
    },
    ...(t.dependencies === null
      ? { dependencies: null }
      : Array.isArray(t.dependencies)
        ? {
            dependencies: t.dependencies.flatMap((dependency): AgentTeamDependency[] => {
              const d = asRecord(dependency)
              return typeof d.waiting_member_ref === 'string' && typeof d.blocking_member_ref === 'string'
                ? [{ waiting_member_ref: d.waiting_member_ref, blocking_member_ref: d.blocking_member_ref }]
                : []
            }),
          }
        : {}),
    ...(t.handoffs === null
      ? { handoffs: null }
      : Array.isArray(t.handoffs)
        ? {
            handoffs: t.handoffs.flatMap((handoff): AgentTeamHandoff[] => {
              const h = asRecord(handoff)
              return typeof h.handoff_ref === 'string' &&
                typeof h.from_member_ref === 'string' &&
                typeof h.to_member_ref === 'string' &&
                typeof h.handed_at === 'string' &&
                (AGENT_TEAM_HANDOFF_STATUSES as readonly unknown[]).includes(h.status)
                ? [{
                    handoff_ref: h.handoff_ref,
                    from_member_ref: h.from_member_ref,
                    to_member_ref: h.to_member_ref,
                    handed_at: h.handed_at,
                    status: h.status as AgentTeamHandoffStatus,
                  }]
                : []
            }),
          }
        : {}),
    usage: {
      active_runs: Number(usage.active_runs ?? 0),
      budget_used: Number(usage.budget_used ?? 0),
    },
    revision: Number(t.revision ?? 1),
    created_at: String(t.created_at ?? nowIso),
    updated_at: String(t.updated_at ?? nowIso),
  }
}

export function normalizeCapabilities(raw: unknown): CapabilitiesSummary {
  const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const features = typeof obj.features === 'object' && obj.features !== null ? (obj.features as Record<string, unknown>) : {}
  const ks = typeof obj.kill_switches === 'object' && obj.kill_switches !== null ? (obj.kill_switches as Record<string, unknown>) : {}
  const batchLimit = asRecord(obj.limits).max_asset_batch_ops
  return {
    schema: typeof obj.schema === 'string' ? obj.schema : 'assistant.capabilities.v1',
    contract_version: typeof obj.contract_version === 'string' ? obj.contract_version : ASSISTANT_CONTRACT_VERSION,
    spec_version: typeof obj.spec_version === 'string' ? obj.spec_version : SPEC_VERSION_V01,
    web_entry_enabled: Boolean(obj.web_entry_enabled),
    features: {
      // An absent flag lets clients apply the fallback for older servers.
      ...Object.fromEntries(extensionFeatureKeys.filter(key => typeof features[key] === 'boolean').map(key => [key, features[key]])),
      goals: Boolean(features.goals),
      observations: Boolean(features.observations),
      runs: Boolean(features.runs),
      approvals: Boolean(features.approvals),
      commitments: Boolean(features.commitments),
      archive: Boolean(features.archive),
      herdr_projection: Boolean(features.herdr_projection),
      events: Boolean(features.events),
      agent_teams: features.agent_teams === true,
      subagents: features.subagents === true,
      bot_chat_history: features.bot_chat_history === true,
      bot_create: features.bot_create === true,
      bot_appearance: features.bot_appearance === true,
      run_steps: features.run_steps === true,
      artifacts: features.artifacts === true,
      runtimes: features.runtimes === true,
      slash_commands: features.slash_commands === true,
      todos: features.todos === true,
      connectors: features.connectors === true,
      artifact_upload: features.artifact_upload === true,
      chat_attachments: features.chat_attachments === true,
      bot_model_asset: features.bot_model_asset === true,
      herdr_core: features.herdr_core === true,
      worktrees: features.worktrees === true,
      checkpoints: features.checkpoints === true,
      attention_triage: features.attention_triage === true,
      run_attribution: features.run_attribution === true,
      proposals: features.proposals === true,
      audit_log: features.audit_log === true,
      todo_tags: features.todo_tags === true,
      todo_projects: features.todo_projects === true,
      todo_subtasks: features.todo_subtasks === true,
      todo_schedule: features.todo_schedule === true,
      todo_props: features.todo_props === true,
      todo_breakdown: features.todo_breakdown === true,
      todo_view_describe: features.todo_view_describe === true,
      fleet_terminal_v2: features.fleet_terminal_v2 === true,
      presets: features.presets === true,
      artifact_links: features.artifact_links === true,
      usage_ledger: features.usage_ledger === true,
      route_policies: features.route_policies === true,
      stats_rollup: features.stats_rollup === true,
      skills_registry: features.skills_registry === true,
      mcp_servers: features.mcp_servers === true,
      bot_tools: features.bot_tools === true,
      connector_setup: features.connector_setup === true,
      native_harness: features.native_harness === true,
      memory_vault: features.memory_vault === true,
      prompt_apps: features.prompt_apps === true,
      plugins_v1: features.plugins_v1 === true,
      chrome_relay: features.chrome_relay === true,
      realtime_multimodal: features.realtime_multimodal === true,
      mobile_pairing: features.mobile_pairing === true,
      interactive_artifacts: features.interactive_artifacts === true,
      lares_bot_v1: features.lares_bot_v1 === true,
      multi_bubble_delivery: features.multi_bubble_delivery === true,
      memory_tombstones: features.memory_tombstones === true,
      steward_readiness_v1: features.steward_readiness_v1 === true,
      resident_inbox_v1: features.resident_inbox_v1 === true,
      agent_panes_v1: features.agent_panes_v1 === true,
      queue_lanes_v1: features.queue_lanes_v1 === true,
      proactive_drafts_v1: features.proactive_drafts_v1 === true,
      playbook_skillify_v1: features.playbook_skillify_v1 === true,
      multimodal_media_v1: features.multimodal_media_v1 === true,
      scenario_crews_v1: features.scenario_crews_v1 === true,
      adaptive_pane_deck_v1: features.adaptive_pane_deck_v1 === true,
      ecosystem_jobs_v1: features.ecosystem_jobs_v1 === true,
      routines_v1: features.routines_v1 === true,
      staged_playbook_v1: features.staged_playbook_v1 === true,
      run_budgets_v1: features.run_budgets_v1 === true,
      commerce_entitlements_v1: features.commerce_entitlements_v1 === true,
      notification_channels: features.notification_channels === true,
      feishu_outbound: features.feishu_outbound === true,
      message_edit_v1: features.message_edit_v1 === true,
      message_regenerate_v1: features.message_regenerate_v1 === true,
      thread_fork_v1: features.thread_fork_v1 === true,
      side_chat_v1: features.side_chat_v1 === true,
      goal_control_v1: features.goal_control_v1 === true,
      team_playbook_mode_v1: features.team_playbook_mode_v1 === true,
      spatial_canvas_v1: features.spatial_canvas_v1 === true,
      agent_asset_uri_v1: features.agent_asset_uri_v1 === true,
      asset_preview_plugins_v1: features.asset_preview_plugins_v1 === true,
      asset_library_v2: features.asset_library_v2 === true,
      asset_library_v2_piles: features.asset_library_v2_piles === true,
      asset_library_v2_dedupe: features.asset_library_v2_dedupe === true,
      asset_library_v2_boards: features.asset_library_v2_boards === true,
      agent_plan_v1: features.agent_plan_v1 === true,
      work_submenu_v1: features.work_submenu_v1 === true,
      freeform_panes_v1: features.freeform_panes_v1 === true,
      onboarding_wizard_v1: features.onboarding_wizard_v1 === true,
      aigora_native_v1: features.aigora_native_v1 === true,
    },
    limits: {
      max_subagent_depth: Number(asRecord(obj.limits).max_subagent_depth ?? 0),
      max_team_members: Number(asRecord(obj.limits).max_team_members ?? 0),
      max_bots: Number(asRecord(obj.limits).max_bots ?? 0),
      max_message_chars: Number(asRecord(obj.limits).max_message_chars ?? 0),
      max_artifact_bytes: Number(asRecord(obj.limits).max_artifact_bytes ?? 0),
      max_message_attachments: Number(asRecord(obj.limits).max_message_attachments ?? 0),
      ...(typeof batchLimit === 'number' && Number.isInteger(batchLimit) && batchLimit > 0 && batchLimit <= 500 ? { max_asset_batch_ops: batchLimit } : {}),
    },
    kill_switches: {
      wake: Boolean(ks.wake),
      runtime: Boolean(ks.runtime),
      writer: Boolean(ks.writer),
      notification: Boolean(ks.notification),
      surface: Boolean(ks.surface),
    },
  }
}

export const parseCapabilities = normalizeCapabilities

// ---------- assistant.run_artifacts.v1：Run 步骤与成果 ----------

export const RUN_STEP_KINDS = ['plan', 'think', 'search', 'read', 'tool_call', 'write', 'approval_wait', 'handoff', 'subagent', 'output'] as const
export type RunStepKind = (typeof RUN_STEP_KINDS)[number] | 'unsupported'
export const RUN_STEP_STATUSES = ['running', 'done', 'failed', 'skipped', 'unknown'] as const
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number] | 'unsupported'
export type RunStepSource = 'pa_native' | 'hermes' | 'control_plane_synth' | 'unsupported'
export const ARTIFACT_KINDS = [
  'image',
  'audio',
  'video',
  'document',
  'markdown',
  'code',
  'table',
  'web_link',
  'file',
  'model',
  'html',
  'react',
  'mermaid',
  'svg',
  'office_doc',
  'diff',
] as const
/** 上传白名单（与控制面一致）；model 只收单文件 GLB */
export const UPLOAD_MIME_KIND: Record<string, (typeof ARTIFACT_KINDS)[number]> = {
  'model/gltf-binary': 'model',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'image/svg+xml': 'svg',
  'audio/mpeg': 'audio',
  'audio/wav': 'audio',
  'audio/ogg': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
  'text/markdown': 'markdown',
  'text/plain': 'document',
  'text/csv': 'table',
  'text/html': 'html',
}
const EXT_MIME: Record<string, string> = { glb: 'model/gltf-binary', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', html: 'text/html' }
/** 浏览器给的 File.type 常为空或不准（.glb、.md）：按扩展名兜底；不在白名单返回 undefined */
export function uploadMimeOf(name: string, type?: string): string | undefined {
  if (type && UPLOAD_MIME_KIND[type]) return type
  const ext = name.toLowerCase().split('.').pop() ?? ''
  return EXT_MIME[ext]
}
/**
 * 上传前本地预检（与控制面 sniff 同一组魔数规则）：返回给人看的拒绝原因，通过返回 undefined。
 * 只是提前给出原因，最终以控制面判定为准。
 */
export function sniffUpload(mime: string, b: Uint8Array): string | undefined {
  const ascii = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n))
  const u32 = (at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true)
  const has = (n: number) => b.byteLength >= n
  switch (mime) {
    case 'model/gltf-binary':
      if (!has(20) || ascii(0, 4) !== 'glTF') return '不是 GLB 文件（缺少 glTF 文件头）'
      if (u32(4) !== 2) return '只支持 glTF 2.0 二进制（.glb）'
      if (u32(8) !== b.byteLength) return 'GLB 长度字段与文件大小不符，文件可能不完整'
      if (ascii(16, 4) !== 'JSON') return 'GLB 第一个数据块必须是 JSON'
      return undefined
    case 'image/png':
      return has(8) && b[0] === 0x89 && ascii(1, 3) === 'PNG' ? undefined : '内容不是 PNG 图片'
    case 'image/jpeg':
      return has(3) && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? undefined : '内容不是 JPEG 图片'
    case 'image/webp':
      return has(12) && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' ? undefined : '内容不是 WebP 图片'
    case 'image/gif':
      return has(6) && ascii(0, 4) === 'GIF8' ? undefined : '内容不是 GIF 图片'
    case 'audio/mpeg':
      return has(3) && (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) ? undefined : '内容不是 MP3 音频'
    case 'audio/wav':
      return has(12) && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE' ? undefined : '内容不是 WAV 音频'
    case 'audio/ogg':
      return has(4) && ascii(0, 4) === 'OggS' ? undefined : '内容不是 Ogg 音频'
    case 'video/mp4':
      return has(8) && ascii(4, 4) === 'ftyp' ? undefined : '内容不是 MP4 视频'
    case 'video/webm':
      return has(4) && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 ? undefined : '内容不是 WebM 视频'
    default:
      if (!UPLOAD_MIME_KIND[mime]) return '不支持这种文件类型'
      if (b.includes(0)) return '文本文件里混有二进制数据'
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(b)
        return undefined
      } catch {
        return '文本文件不是 UTF-8 编码'
      }
  }
}
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number] | 'unsupported'

/** 步骤标题是控制面给的安全摘要；步骤全部完成不等于 Run 成功，更不等于 Goal 完成。 */
export interface RunStepItem {
  schema: 'assistant.run_step.v1'
  step_ref: string
  run_ref: string
  seq: number
  kind: RunStepKind
  raw_kind: string
  title: string
  status: RunStepStatus
  started_at: string
  ended_at?: string
  tool_name?: string
  artifact_refs: string[]
  source: RunStepSource
  /** 工具输出 / 思考摘要（已脱敏，约 2KB 封顶） */
  detail?: string
  /** 运行时自报的原始状态（pending / in_progress / completed / failed 等），不参与 Run 终态判定 */
  status_raw?: string
  /** 只读 diff 条目（每条约 8KB 封顶） */
  diff?: RunStepDiffEntry[]
  /** plan 步骤的清单 */
  entries?: RunStepPlanEntry[]
}

export interface RunStepDiffEntry {
  path: string
  old_text?: string
  new_text: string
}

export interface RunStepPlanEntry {
  content: string
  status: string
  priority?: string
}

export interface StepSummaryItem {
  current_kind?: RunStepKind
  current_title?: string
  done: number
  total?: number
  source: RunStepSource
}

export interface ArtifactPreview {
  width?: number
  height?: number
  duration_ms?: number
  /** 0–1 的峰值，最多 64 个；锁屏时 private 成果不返回 */
  peaks?: number[]
  excerpt?: string
  language?: string
  row_count?: number
  site?: string
  /** 只有 web_link 才有，且只接受 http(s) */
  url?: string
  /** 视频封面：另一个 image 成果的 artifact_ref */
  poster_ref?: string
  /** 字幕轨：每条指向一个 text/vtt 成果 */
  captions?: Array<{ artifact_ref: string; label: string; srclang?: string; default?: boolean }>
  /** 主色 HSL 元组 [0..360, 0..100, 0..100]，供 Overview LOD 语义底色渲染（零硬编码颜色） */
  dominant_hsl?: DominantHsl
  /** 轻量缩略图相对 API 路径（必须以 /v1/artifacts/ 开头） */
  thumb_path?: string
}

export interface ArtifactItem {
  schema: 'assistant.artifact.v1'
  artifact_ref: string
  kind: ArtifactKind
  title: string
  mime: string
  size_bytes: number
  created_at: string
  run_ref?: string
  step_ref?: string
  bot_ref?: string
  team_ref?: string
  goal_ref?: string
  thread_ref?: string
  todo_ref?: string
  tags?: string[]
  collection?: string
  note?: string
  revision?: number
  rating?: 1 | 2 | 3 | 4 | 5
  trashed_at?: string
  seen_at?: string
  palette_hsl?: DominantHsl[]
  palette_weights?: number[]
  dup_group?: string
  pile_ref?: string
  pile_cover?: boolean
  pile_order?: number
  /** 未知取值按 private 处理（fail-closed） */
  sensitivity: 'public' | 'private'
  preview: ArtifactPreview
  /** 分屏 Office Canvas 与交互式成果扩展元数据 */
  interactive?: InteractiveArtifactMeta
  content_path: string
}

const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

function parseStepSource(raw: unknown): RunStepSource {
  return raw === 'pa_native' || raw === 'hermes' || raw === 'control_plane_synth' ? raw : 'unsupported'
}

export function normalizeStepSummary(raw: unknown): StepSummaryItem | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const s = raw as Record<string, unknown>
  return {
    current_kind: s.current_kind === undefined ? undefined : parseKnownStatus(RUN_STEP_KINDS, s.current_kind),
    current_title: optStr(s.current_title)?.slice(0, 120),
    done: optNum(s.done) ?? 0,
    total: optNum(s.total),
    source: parseStepSource(s.source),
  }
}

export function normalizeRunStep(raw: unknown): RunStepItem {
  const s = asRecord(raw)
  return {
    schema: 'assistant.run_step.v1',
    step_ref: String(s.step_ref ?? ''),
    run_ref: String(s.run_ref ?? ''),
    seq: Number(s.seq ?? 0),
    kind: parseKnownStatus(RUN_STEP_KINDS, s.kind),
    raw_kind: String(s.kind ?? ''),
    title: String(s.title ?? '').slice(0, 120),
    status: parseKnownStatus(RUN_STEP_STATUSES, s.status),
    started_at: String(s.started_at ?? ''),
    ended_at: optStr(s.ended_at),
    tool_name: optStr(s.tool_name),
    artifact_refs: Array.isArray(s.artifact_refs) ? s.artifact_refs.filter((x): x is string => typeof x === 'string') : [],
    source: parseStepSource(s.source),
    ...normalizeRunStepExtras(s),
  }
}

function normalizeRunStepExtras(s: Record<string, unknown>): Partial<RunStepItem> {
  const out: Partial<RunStepItem> = {}
  if (typeof s.detail === 'string' && s.detail) out.detail = s.detail.slice(0, 4096)
  if (typeof s.status_raw === 'string' && s.status_raw) out.status_raw = s.status_raw.slice(0, 40)
  if (Array.isArray(s.diff)) {
    const diff = s.diff
      .map((d) => asRecord(d))
      .filter((d) => typeof d.path === 'string' && d.path && typeof d.new_text === 'string')
      .slice(0, 20)
      .map((d) => ({
        path: String(d.path).slice(0, 300),
        ...(typeof d.old_text === 'string' ? { old_text: d.old_text.slice(0, 16384) } : {}),
        new_text: String(d.new_text).slice(0, 16384),
      }))
    if (diff.length) out.diff = diff
  }
  if (Array.isArray(s.entries)) {
    const entries = s.entries
      .map((e) => asRecord(e))
      .filter((e) => typeof e.content === 'string' && e.content)
      .slice(0, 50)
      .map((e) => ({
        content: String(e.content).slice(0, 300),
        status: typeof e.status === 'string' ? e.status : 'pending',
        ...(typeof e.priority === 'string' ? { priority: e.priority } : {}),
      }))
    if (entries.length) out.entries = entries
  }
  return out
}

function normalizeCaptions(raw: unknown): ArtifactPreview['captions'] {
  if (!Array.isArray(raw)) return undefined
  const out = raw
    .map((x) => asRecord(x))
    .filter((x) => typeof x.artifact_ref === 'string' && x.artifact_ref)
    .slice(0, 6)
    .map((x) => ({ artifact_ref: String(x.artifact_ref), label: String(x.label ?? '字幕').slice(0, 40), srclang: optStr(x.srclang), default: x.default === true ? true : undefined }))
  return out.length ? out : undefined
}

export function normalizeArtifact(raw: unknown): ArtifactItem {
  const a = asRecord(raw)
  const p = asRecord(a.preview)
  const kind = parseKnownStatus(ARTIFACT_KINDS, a.kind)
  const peaks = Array.isArray(p.peaks)
    ? p.peaks
        .filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
        .slice(0, 64)
        .map((x) => Math.min(1, Math.max(0, x)))
    : undefined
  const url = kind === 'web_link' && typeof p.url === 'string' && /^https?:\/\//i.test(p.url) ? p.url : undefined
  const ref = String(a.artifact_ref ?? '')
  const path = typeof a.content_path === 'string' && a.content_path.startsWith('/v1/artifacts/') ? a.content_path : `/v1/artifacts/${encodeURIComponent(ref)}/content`
  const dominantHsl = normalizeDominantHsl(p.dominant_hsl)
  const thumbPath = normalizeArtifactThumbPath(p.thumb_path)
  return {
    schema: 'assistant.artifact.v1',
    artifact_ref: ref,
    kind,
    title: String(a.title ?? '').slice(0, 120),
    mime: String(a.mime ?? 'application/octet-stream'),
    size_bytes: optNum(a.size_bytes) ?? 0,
    created_at: String(a.created_at ?? ''),
    run_ref: optStr(a.run_ref),
    step_ref: optStr(a.step_ref),
    bot_ref: optStr(a.bot_ref),
    team_ref: optStr(a.team_ref),
    goal_ref: optStr(a.goal_ref),
    thread_ref: optStr(a.thread_ref),
    todo_ref: optStr(a.todo_ref),
    tags: Array.isArray(a.tags) ? a.tags.filter((x): x is string => typeof x === 'string').slice(0, 8) : undefined,
    collection: optStr(a.collection),
    note: optStr(a.note),
    revision: optNum(a.revision) ?? 1,
    ...normalizeAssetLibraryFields(a),
    ...(typeof a.pile_ref === 'string' && /^pile_[A-Za-z0-9_-]{8,40}$/.test(a.pile_ref) ? { pile_ref: a.pile_ref } : {}),
    ...(typeof a.pile_cover === 'boolean' ? { pile_cover: a.pile_cover } : {}),
    ...(typeof a.pile_order === 'number' && Number.isInteger(a.pile_order) && a.pile_order >= 0 && a.pile_order <= 9999 ? { pile_order: a.pile_order } : {}),
    sensitivity: a.sensitivity === 'public' ? 'public' : 'private',
    preview: {
      width: optNum(p.width),
      height: optNum(p.height),
      duration_ms: optNum(p.duration_ms),
      peaks: peaks && peaks.length ? peaks : undefined,
      excerpt: optStr(p.excerpt)?.slice(0, 280),
      language: optStr(p.language),
      row_count: optNum(p.row_count),
      site: optStr(p.site),
      url,
      poster_ref: optStr(p.poster_ref),
      captions: normalizeCaptions(p.captions),
      ...(dominantHsl ? { dominant_hsl: dominantHsl } : {}),
      ...(thumbPath ? { thumb_path: thumbPath } : {}),
    },
    ...(normalizeInteractiveArtifactMeta(a.interactive)
      ? { interactive: normalizeInteractiveArtifactMeta(a.interactive) }
      : {}),
    content_path: path,
  }
}

export function selectArtifactDisplay(
  item: ArtifactItem,
  locked: boolean,
): { title: string; excerpt?: string; peaks?: number[]; isRedacted: boolean; allowInteractivePreview: boolean } {
  if (locked && item.sensitivity !== 'public') {
    return {
      title: item.interactive?.redacted_preview ?? '受保护成果（锁屏已遮蔽）',
      excerpt: undefined,
      peaks: undefined,
      isRedacted: true,
      allowInteractivePreview: false,
    }
  }
  return {
    title: item.title,
    excerpt: item.preview.excerpt,
    peaks: item.preview.peaks,
    isRedacted: false,
    allowInteractivePreview: item.kind !== 'unsupported',
  }
}
export * from './social-workos'
export * from './ecosystem'
export * from './social-v3'
export * from './fleet'
export * from './lares-bot'
export * from './lares-catalog'
export * from './lares-v4'
export * from './channels'
export * from './bot-builder'
export * from './bot-continuity'
export * from './routines'
export * from './hiring'
export * from './assets-hub'
export * from './asset-uri'
export * from './asset-registry'
export * from './packs'
export * from './fleet-direct'
export * from './connectors-inbox'
export * from './connectors-v2'
export * from './bot-dnd'
export type { ProposalDecision } from './agents-audit'
export type { ProposalDecision as CleanupProposalDecision } from './assets-hub'

/** assistant.side_chat.v1：旁问答案，不写进主对话 */
export interface SideChatAnswer {
  side_ref: string
  question: string
  answer: string
  status: 'done' | 'unknown' | 'rejected'
  source: 'runtime' | 'fake' | 'mock'
  created_at: string
}

export function normalizeSideChatAnswer(raw: unknown): SideChatAnswer {
  const r = asRecord(raw)
  return {
    side_ref: String(r.side_ref ?? ''),
    question: String(r.question ?? ''),
    answer: String(r.answer ?? ''),
    status: r.status === 'done' || r.status === 'rejected' ? r.status : 'unknown',
    source: r.source === 'runtime' || r.source === 'fake' || r.source === 'mock' ? r.source : 'runtime',
    created_at: String(r.created_at ?? ''),
  }
}
export * from './runtime-config'
export * from './run-kernel'

export * from './workspace-rbac'
export * from './budget-audit'
export * from './dag-triage.js'
export * from './gemini-decisions'
export * from './research-watch-venture'
export * from './commercial-growth'
