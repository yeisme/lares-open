/**
 * lares.asset_record.v1 / lares.asset_summary.v1 / lares.asset_subscription.v1
 * lares.steward_brief.v1 / lares.cleanup_proposal.v1 / lares.desktop_onboarding.v1
 *
 * Personal Asset Hub & Steward Patrol v1 共享契约（Zod v4 运行时校验 + TypeScript 类型 + 路由/能力常量）。
 *
 * 核心不变量：
 * - 所有内置 AssetCollector 仅以只读方式采集，所有读写路由强制 owner_ref 隔离。
 * - 敏感路径（.ssh/、.env*、*.pem、*.key 等）在节点与本地桥边界硬阻断，不写入总账，仅递增 redacted_skipped_count。
 * - 所有列表响应统一使用 `{ items: T[]; total: number }` 信封。
 * - CleanupProposal 必须携带 proposal_digest 与 irreversible_note，未经 Owner 携带匹配 proposal_digest 显式批准不得执行；
 *   执行中断进入 `unknown` 时仅允许对账，禁止自动重试。
 * - 本机工作目录授权仅暴露 opaque token，禁止暴露宿主绝对文件路径。
 */

import { z } from 'zod'

// ---------------------------------------------------------------- Schema & 能力位常量

export const ASSET_RECORD_SCHEMA = 'lares.asset_record.v1' as const
export const ASSET_SUMMARY_SCHEMA = 'lares.asset_summary.v1' as const
export const ASSET_SUBSCRIPTION_SCHEMA = 'lares.asset_subscription.v1' as const
export const STEWARD_BRIEF_SCHEMA = 'lares.steward_brief.v1' as const
export const CLEANUP_PROPOSAL_SCHEMA = 'lares.cleanup_proposal.v1' as const
export const DESKTOP_ONBOARDING_SCHEMA = 'lares.desktop_onboarding.v1' as const

/** 能力位（`features.*`，缺省按 false fail-closed；`LARES_ASSET_HUB_ENABLED=false` 为总闸） */
export const ASSET_HUB_CAPABILITY_FLAGS = ['asset_hub_v1', 'steward_patrol_v1'] as const
export type AssetHubCapabilityFlag = (typeof ASSET_HUB_CAPABILITY_FLAGS)[number]

export const ASSET_HUB_ERROR_CODES = [
  'invalid_argument',
  'not_found',
  'permission_denied',
  'device_locked',
  'approval_required',
  'approval_expired',
  'approval_digest_mismatch',
  'reconcile_required',
  'resource_terminal',
  'sensitive_path_blocked',
] as const
export type AssetHubErrorCode = (typeof ASSET_HUB_ERROR_CODES)[number]

// ---------------------------------------------------------------- 敏感路径阻断常量

/** 节点与本地桥默认阻断的敏感路径模式（不可绕过） */
export const DEFAULT_SENSITIVE_PATH_DENYLIST = ['.ssh/', '.env*', '*.pem', '*.key'] as const
export type DefaultSensitivePathPattern = (typeof DEFAULT_SENSITIVE_PATH_DENYLIST)[number]

/** 扩展系统凭据与钥匙串阻断模式 */
export const EXTENDED_SENSITIVE_PATH_DENYLIST = [
  '.gnupg/',
  '.aws/credentials',
  '.kube/config',
  'Keychains/',
  'id_rsa',
  'id_ed25519',
] as const

export const ALL_SENSITIVE_PATH_DENYLIST = [
  ...DEFAULT_SENSITIVE_PATH_DENYLIST,
  ...EXTENDED_SENSITIVE_PATH_DENYLIST,
] as const

function matchPatternSegment(normalizedPath: string, segments: string[], pattern: string): boolean {
  const lowerPattern = pattern.toLowerCase()
  const lowerPath = normalizedPath.toLowerCase()

  if (lowerPattern.endsWith('/')) {
    const dirName = lowerPattern.slice(0, -1)
    return segments.some((seg) => seg.toLowerCase() === dirName)
  }
  if (lowerPattern.includes('/')) {
    return lowerPath === lowerPattern || lowerPath.endsWith(`/${lowerPattern}`) || lowerPath.includes(`/${lowerPattern}/`)
  }
  if (lowerPattern.startsWith('*') && lowerPattern.endsWith('*') && lowerPattern.length > 2) {
    const mid = lowerPattern.slice(1, -1)
    return segments.some((seg) => seg.toLowerCase().includes(mid))
  }
  if (lowerPattern.startsWith('*')) {
    const suffix = lowerPattern.slice(1)
    return segments.some((seg) => seg.toLowerCase().endsWith(suffix))
  }
  if (lowerPattern.endsWith('*')) {
    const prefix = lowerPattern.slice(0, -1)
    return segments.some((seg) => seg.toLowerCase().startsWith(prefix))
  }
  return segments.some((seg) => seg.toLowerCase() === lowerPattern)
}

/** 判断相对路径是否命中默认或扩展敏感路径阻断列表 */
export function isSensitivePathDenied(
  relativePath: string,
  patterns: readonly string[] = ALL_SENSITIVE_PATH_DENYLIST,
): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
  if (!normalized) return false
  const segments = normalized.split('/').filter(Boolean)
  return patterns.some((pattern) => matchPatternSegment(normalized, segments, pattern))
}

// ---------------------------------------------------------------- 日期/货币/通用校验原语

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/
const ISO_CURRENCY_RE = /^[A-Z]{3}$/
const HOST_ABS_PATH_RE = /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)/

export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

export function isValidIsoDateTime(value: string): boolean {
  const m = ISO_DATETIME_RE.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  if (hour > 23 || minute > 59 || second > 59) return false
  const tz = m[8]!
  if (tz !== 'Z') {
    const tzHour = Number(tz.slice(1, 3))
    const tzMin = Number(tz.slice(4, 6))
    if (tzHour > 23 || tzMin > 59) return false
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day))
  if (checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() !== month - 1 || checkDate.getUTCDate() !== day) {
    return false
  }
  return !Number.isNaN(Date.parse(value))
}

const nonEmptyText = z.string().trim().min(1)
const nonNegInt = z.number().int().nonnegative()

export const isoDateTimeSchema = z
  .string()
  .trim()
  .refine(isValidIsoDateTime, { message: 'must be a valid ISO 8601 datetime with timezone (e.g. 2026-12-01T00:00:00Z)' })

export const isoDateOrDateTimeSchema = z
  .string()
  .trim()
  .refine((v) => isValidIsoDate(v) || isValidIsoDateTime(v), {
    message: 'must be a valid ISO 8601 date (YYYY-MM-DD) or datetime with timezone',
  })

export const isoCurrencySchema = z
  .string()
  .trim()
  .refine((v) => ISO_CURRENCY_RE.test(v), {
    message: 'must be a valid 3-letter uppercase ISO 4217 currency code (e.g. USD, CNY)',
  })

export const opaqueGrantTokenSchema = nonEmptyText.refine((v) => !HOST_ABS_PATH_RE.test(v), {
  message: 'workspace grant must be an opaque token, not a host absolute path',
})

/** 统一 `{ items, total }` 列表响应信封工厂 */
export function createListEnvelopeSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    total: nonNegInt,
  })
}

export interface AssetHubValidationIssue {
  fieldPath: string
  message: string
}

export type AssetHubParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'invalid_argument'; reason: string; issues: AssetHubValidationIssue[] }

function parseWithSchema<T>(schema: z.ZodType<T>, raw: unknown): AssetHubParseResult<T> {
  const parsed = schema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, value: parsed.data }
  }
  const issues: AssetHubValidationIssue[] = parsed.error.issues.map((issue) => ({
    fieldPath: issue.path.join('.') || '$',
    message: issue.message,
  }))
  return {
    ok: false,
    code: 'invalid_argument',
    reason: issues.map((issue) => `${issue.fieldPath}: ${issue.message}`).join('; '),
    issues,
  }
}

// ---------------------------------------------------------------- 资产域与资产总账 (asset-registry)

export const ASSET_DOMAINS = [
  'file_workspace',
  'artifact_knowledge',
  'compute_node',
  'model_quota',
  'subscription_custom',
] as const
export type AssetDomain = (typeof ASSET_DOMAINS)[number]
export const assetDomainSchema = z.enum(ASSET_DOMAINS)

export const ASSET_HEALTH_STATES = ['healthy', 'warning', 'critical', 'unknown'] as const
export type AssetHealthState = (typeof ASSET_HEALTH_STATES)[number]
export const assetHealthStateSchema = z.enum(ASSET_HEALTH_STATES)

export const assetRecordSchema = z.object({
  schema: z.literal(ASSET_RECORD_SCHEMA).default(ASSET_RECORD_SCHEMA),
  asset_ref: nonEmptyText,
  owner_ref: nonEmptyText,
  domain: assetDomainSchema,
  collector_id: nonEmptyText,
  /** 幂等同步键：`(owner_ref, domain, external_key)` 唯一 */
  external_key: nonEmptyText,
  display_name: nonEmptyText,
  health_state: assetHealthStateSchema,
  summary: z.string().trim().min(1).optional(),
  /** 本机目录/文件的 opaque 引用；禁止写入宿主绝对路径 */
  opaque_ref: opaqueGrantTokenSchema.optional(),
  /** 已知大小（字节）；未知时必须省略，不得归零 */
  size_bytes: z.number().finite().nonnegative().optional(),
  tags: z.array(nonEmptyText).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  observed_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
})
export type AssetRecord = z.infer<typeof assetRecordSchema>

export const assetRecordListSchema = createListEnvelopeSchema(assetRecordSchema)
export type AssetRecordList = z.infer<typeof assetRecordListSchema>

export const assetDomainSummarySchema = z.object({
  domain: assetDomainSchema,
  total: nonNegInt,
  healthy: nonNegInt,
  warning: nonNegInt,
  critical: nonNegInt,
  unknown: nonNegInt,
  last_observed_at: isoDateTimeSchema.optional(),
})
export type AssetDomainSummary = z.infer<typeof assetDomainSummarySchema>

export const assetSummarySchema = z.object({
  schema: z.literal(ASSET_SUMMARY_SCHEMA).default(ASSET_SUMMARY_SCHEMA),
  observed_at: isoDateTimeSchema,
  total_assets: nonNegInt,
  by_health: z.object({
    healthy: nonNegInt,
    warning: nonNegInt,
    critical: nonNegInt,
    unknown: nonNegInt,
  }),
  domains: z.array(assetDomainSummarySchema),
  redacted_skipped_total: nonNegInt.default(0),
  pending_proposals_count: nonNegInt.default(0),
})
export type AssetSummary = z.infer<typeof assetSummarySchema>

export const ASSET_COLLECTOR_STATUSES = ['idle', 'syncing', 'ok', 'degraded', 'unavailable'] as const
export type AssetCollectorStatus = (typeof ASSET_COLLECTOR_STATUSES)[number]

export const assetCollectorViewSchema = z.object({
  collector_id: nonEmptyText,
  display_name: nonEmptyText,
  domain: assetDomainSchema,
  /** 所有内置采集器必须为只读 */
  mode: z.literal('readonly'),
  enabled: z.boolean(),
  status: z.enum(ASSET_COLLECTOR_STATUSES),
  last_sync_at: isoDateTimeSchema.optional(),
  last_error_code: nonEmptyText.optional(),
  asset_count: nonNegInt,
  redacted_skipped_count: nonNegInt,
})
export type AssetCollectorView = z.infer<typeof assetCollectorViewSchema>

export const assetCollectorListSchema = createListEnvelopeSchema(assetCollectorViewSchema)
export type AssetCollectorList = z.infer<typeof assetCollectorListSchema>

export const assetSyncResultSchema = z.object({
  collector_id: nonEmptyText,
  domain: assetDomainSchema,
  synced_at: isoDateTimeSchema,
  upserted_count: nonNegInt,
  unchanged_count: nonNegInt,
  removed_count: nonNegInt,
  redacted_skipped_count: nonNegInt,
  warnings: z.array(nonEmptyText).optional(),
})
export type AssetSyncResult = z.infer<typeof assetSyncResultSchema>

export const assetSyncResultListSchema = createListEnvelopeSchema(assetSyncResultSchema)
export type AssetSyncResultList = z.infer<typeof assetSyncResultListSchema>

// ---------------------------------------------------------------- 自定义订阅与到期账本

export const SUBSCRIPTION_CATEGORIES = [
  'domain',
  'server',
  'saas',
  'ai_subscription',
  'api_key',
  'other',
] as const
export type SubscriptionCategory = (typeof SUBSCRIPTION_CATEGORIES)[number]
export const subscriptionCategorySchema = z.enum(SUBSCRIPTION_CATEGORIES)

export const SUBSCRIPTION_BILLING_CYCLES = [
  'monthly',
  'quarterly',
  'yearly',
  'one_time',
  'custom',
] as const
export type SubscriptionBillingCycle = (typeof SUBSCRIPTION_BILLING_CYCLES)[number]
export const subscriptionBillingCycleSchema = z.enum(SUBSCRIPTION_BILLING_CYCLES)

export const SUBSCRIPTION_STATUSES = ['active', 'expiring_soon', 'expired', 'cancelled'] as const
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number]
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES)

export const DEFAULT_SUBSCRIPTION_REMIND_DAYS = 7 as const

export const subscriptionCreateInputSchema = z.object({
  name: nonEmptyText.max(200),
  category: subscriptionCategorySchema.default('other'),
  provider: nonEmptyText.max(120).optional(),
  /** 非负周期费用；严格拒绝负数、NaN 与 Infinity */
  cost_amount: z.number().finite().nonnegative(),
  currency: isoCurrencySchema,
  billing_cycle: subscriptionBillingCycleSchema,
  expires_at: isoDateOrDateTimeSchema,
  renew_at: isoDateOrDateTimeSchema.optional(),
  remind_days_before: z.number().int().min(0).max(365).default(DEFAULT_SUBSCRIPTION_REMIND_DAYS),
  auto_renew: z.boolean().default(false),
  notes: z.string().max(1000).optional(),
  external_key: nonEmptyText.optional(),
})
export type SubscriptionCreateInput = z.input<typeof subscriptionCreateInputSchema>
export type SubscriptionCreateParsed = z.output<typeof subscriptionCreateInputSchema>

export const subscriptionItemSchema = subscriptionCreateInputSchema.extend({
  schema: z.literal(ASSET_SUBSCRIPTION_SCHEMA).default(ASSET_SUBSCRIPTION_SCHEMA),
  subscription_ref: nonEmptyText,
  owner_ref: nonEmptyText,
  status: subscriptionStatusSchema,
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
})
export type SubscriptionItem = z.infer<typeof subscriptionItemSchema>

export const subscriptionListSchema = createListEnvelopeSchema(subscriptionItemSchema)
export type SubscriptionList = z.infer<typeof subscriptionListSchema>

// ---------------------------------------------------------------- Steward 巡检简报与受控整理提案 (steward-patrol)

export const STEWARD_PATROL_CADENCES = ['daily', 'weekly', 'manual', 'onboarding'] as const
export type StewardPatrolCadence = (typeof STEWARD_PATROL_CADENCES)[number]

export const STEWARD_ANOMALY_SEVERITIES = ['info', 'warning', 'critical'] as const
export type StewardAnomalySeverity = (typeof STEWARD_ANOMALY_SEVERITIES)[number]

export const STEWARD_ANOMALY_KINDS = [
  'disk_high',
  'budget_high',
  'subscription_expiring',
  'stale_cache',
  'idle_port',
  'zombie_task',
  'collector_degraded',
  'other',
] as const
export type StewardAnomalyKind = (typeof STEWARD_ANOMALY_KINDS)[number]

export const stewardAnomalySchema = z.object({
  anomaly_id: nonEmptyText,
  kind: z.enum(STEWARD_ANOMALY_KINDS),
  severity: z.enum(STEWARD_ANOMALY_SEVERITIES),
  domain: assetDomainSchema,
  title: nonEmptyText,
  detail: nonEmptyText,
  asset_refs: z.array(nonEmptyText),
  cooldown_key: nonEmptyText.optional(),
  suggested_proposal_ref: nonEmptyText.optional(),
})
export type StewardAnomaly = z.infer<typeof stewardAnomalySchema>

export const stewardBriefSchema = z.object({
  schema: z.literal(STEWARD_BRIEF_SCHEMA).default(STEWARD_BRIEF_SCHEMA),
  brief_ref: nonEmptyText,
  owner_ref: nonEmptyText,
  routine_ref: nonEmptyText.optional(),
  firing_ref: nonEmptyText.optional(),
  cadence: z.enum(STEWARD_PATROL_CADENCES),
  observed_at: isoDateTimeSchema,
  headline: nonEmptyText,
  domain_summaries: z.array(assetDomainSummarySchema),
  anomalies: z.array(stewardAnomalySchema),
  asset_refs: z.array(nonEmptyText),
  proposal_refs: z.array(nonEmptyText).optional(),
  created_at: isoDateTimeSchema,
})
export type StewardBrief = z.infer<typeof stewardBriefSchema>

export const stewardBriefListSchema = createListEnvelopeSchema(stewardBriefSchema)
export type StewardBriefList = z.infer<typeof stewardBriefListSchema>

export const CLEANUP_PROPOSAL_STATUSES = [
  'pending_approval',
  'approved',
  'rejected',
  'expired',
  'executed',
  'unknown',
] as const
export type CleanupProposalStatus = (typeof CLEANUP_PROPOSAL_STATUSES)[number]
export const cleanupProposalStatusSchema = z.enum(CLEANUP_PROPOSAL_STATUSES)

export const CLEANUP_ACTION_KINDS = [
  'delete_cache',
  'archive_artifact',
  'stop_idle_port',
  'cancel_zombie_task',
  'review_subscription',
  'custom',
] as const
export type CleanupActionKind = (typeof CLEANUP_ACTION_KINDS)[number]

export const affectedAssetSchema = z.object({
  asset_ref: nonEmptyText,
  domain: assetDomainSchema,
  display_name: nonEmptyText,
  opaque_ref: opaqueGrantTokenSchema.optional(),
})
export type AffectedAsset = z.infer<typeof affectedAssetSchema>

export const cleanupProposalSchema = z.object({
  schema: z.literal(CLEANUP_PROPOSAL_SCHEMA).default(CLEANUP_PROPOSAL_SCHEMA),
  proposal_ref: nonEmptyText,
  owner_ref: nonEmptyText,
  brief_ref: nonEmptyText.optional(),
  /** 绑定的 Proactive Hard-Stop 检查点 ID */
  checkpoint_id: nonEmptyText.optional(),
  status: cleanupProposalStatusSchema,
  action_kind: z.enum(CLEANUP_ACTION_KINDS),
  title: nonEmptyText,
  summary: nonEmptyText,
  /** 审批摘要：Owner 决定时必须携带匹配值 */
  proposal_digest: nonEmptyText,
  /** 风险评分（0-100） */
  risk_score: z.number().finite().min(0).max(100),
  affected_assets: z.array(affectedAssetSchema).min(1),
  estimated_reclaim_bytes: nonNegInt.optional(),
  estimated_savings_summary: nonEmptyText.optional(),
  /** 必填不可逆影响说明 */
  irreversible_note: nonEmptyText,
  expires_at: isoDateTimeSchema,
  run_ref: nonEmptyText.optional(),
  receipt_ref: nonEmptyText.optional(),
  reconcile_required: z.boolean().optional(),
  decided_at: isoDateTimeSchema.optional(),
  decided_by: nonEmptyText.optional(),
  decision_note: z.string().max(1000).optional(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
})
export type CleanupProposal = z.infer<typeof cleanupProposalSchema>

export const cleanupProposalListSchema = createListEnvelopeSchema(cleanupProposalSchema)
export type CleanupProposalList = z.infer<typeof cleanupProposalListSchema>

export const PROPOSAL_DECISIONS = ['approve', 'reject'] as const
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number]

export const proposalDecisionInputSchema = z.object({
  decision: z.enum(PROPOSAL_DECISIONS),
  /** 必须与目标提案的 proposal_digest 完全一致 */
  proposal_digest: nonEmptyText,
  note: z.string().max(1000).optional(),
})
export type ProposalDecisionInput = z.infer<typeof proposalDecisionInputSchema>

/** 校验提案审批决策是否满足状态、有效期与 proposal_digest 匹配要求 */
export function verifyProposalDecision(
  proposal: Pick<CleanupProposal, 'status' | 'proposal_digest' | 'expires_at'>,
  input: ProposalDecisionInput,
  nowIso: string = new Date().toISOString(),
): { ok: true } | { ok: false; code: 'reconcile_required' | 'resource_terminal' | 'approval_expired' | 'approval_digest_mismatch' } {
  if (proposal.status === 'unknown') {
    return { ok: false, code: 'reconcile_required' }
  }
  if (proposal.status !== 'pending_approval') {
    return { ok: false, code: 'resource_terminal' }
  }
  const nowMs = Date.parse(nowIso)
  const expMs = Date.parse(proposal.expires_at)
  if (!Number.isNaN(nowMs) && !Number.isNaN(expMs) && nowMs >= expMs) {
    return { ok: false, code: 'approval_expired' }
  }
  if (input.proposal_digest !== proposal.proposal_digest) {
    return { ok: false, code: 'approval_digest_mismatch' }
  }
  return { ok: true }
}

// ---------------------------------------------------------------- 桌面端 3 分钟首次启动引导 (desktop-asset-onboarding)

export const ONBOARDING_HOST_ENVIRONMENTS = ['desktop_mygo', 'web_browser'] as const
export type OnboardingHostEnvironment = (typeof ONBOARDING_HOST_ENVIRONMENTS)[number]

export const RUNTIME_PROBE_KINDS = ['local_ollama', 'api_key', 'byoa', 'remote_node'] as const
export type RuntimeProbeKind = (typeof RUNTIME_PROBE_KINDS)[number]

export const RUNTIME_PROBE_STATUSES = ['available', 'unavailable', 'unconfigured', 'locked', 'unknown'] as const
export type RuntimeProbeStatus = (typeof RUNTIME_PROBE_STATUSES)[number]

export const runtimeProbeResultSchema = z.object({
  provider_id: nonEmptyText,
  display_name: nonEmptyText,
  kind: z.enum(RUNTIME_PROBE_KINDS),
  status: z.enum(RUNTIME_PROBE_STATUSES),
  models: z.array(nonEmptyText).default([]),
  probed_at: isoDateTimeSchema,
  error_code: nonEmptyText.optional(),
})
export type RuntimeProbeResult = z.infer<typeof runtimeProbeResultSchema>

export const opaqueWorkspaceGrantSchema = z.object({
  /** desktop/localbridge 返回的 opaque token，禁止宿主绝对路径 */
  grant_token: opaqueGrantTokenSchema,
  display_label: nonEmptyText.max(120),
  access_mode: z.literal('readonly'),
  granted_at: isoDateTimeSchema,
  revoked_at: isoDateTimeSchema.optional(),
})
export type OpaqueWorkspaceGrant = z.infer<typeof opaqueWorkspaceGrantSchema>

export const desktopOnboardingStateSchema = z.object({
  schema: z.literal(DESKTOP_ONBOARDING_SCHEMA).default(DESKTOP_ONBOARDING_SCHEMA),
  host_environment: z.enum(ONBOARDING_HOST_ENVIRONMENTS),
  device_locked: z.boolean(),
  completed: z.boolean(),
  skipped: z.boolean(),
  runtime_probes: z.array(runtimeProbeResultSchema),
  workspace_grants: z.array(opaqueWorkspaceGrantSchema),
  starter_team_initialized: z.boolean(),
  starter_team_ref: nonEmptyText.optional(),
  steward_routine_ref: nonEmptyText.optional(),
  initial_brief_ref: nonEmptyText.optional(),
  updated_at: isoDateTimeSchema,
})
export type DesktopOnboardingState = z.infer<typeof desktopOnboardingStateSchema>

// ---------------------------------------------------------------- 接口清单

export const ASSET_HUB_API = {
  assets: {
    summary: 'GET /v1/assets/summary',
    records: 'GET /v1/assets/records',
    collectors: 'GET /v1/assets/collectors',
    sync: 'POST /v1/assets/sync',
  },
  subscriptions: {
    list: 'GET /v1/assets/subscriptions',
    create: 'POST /v1/assets/subscriptions',
    get: 'GET /v1/assets/subscriptions/:ref',
    patch: 'PATCH /v1/assets/subscriptions/:ref',
    delete: 'DELETE /v1/assets/subscriptions/:ref',
  },
  steward: {
    briefs: 'GET /v1/steward/briefs',
    brief: 'GET /v1/steward/briefs/:ref',
    proposals: 'GET /v1/steward/proposals',
    proposal: 'GET /v1/steward/proposals/:ref',
    decideProposal: 'POST /v1/steward/proposals/:ref/decision',
  },
  onboarding: {
    state: 'GET /v1/onboarding/assets',
    bootstrap: 'POST /v1/onboarding/assets/bootstrap',
  },
} as const

// ---------------------------------------------------------------- 运行时守卫与解析器

export function isAssetDomain(v: unknown): v is AssetDomain {
  return typeof v === 'string' && (ASSET_DOMAINS as readonly string[]).includes(v)
}

export function isAssetHealthState(v: unknown): v is AssetHealthState {
  return typeof v === 'string' && (ASSET_HEALTH_STATES as readonly string[]).includes(v)
}

export function isCleanupProposalStatus(v: unknown): v is CleanupProposalStatus {
  return typeof v === 'string' && (CLEANUP_PROPOSAL_STATUSES as readonly string[]).includes(v)
}

export function parseAssetRecord(raw: unknown): AssetHubParseResult<AssetRecord> {
  return parseWithSchema(assetRecordSchema, raw)
}

export function parseAssetSummary(raw: unknown): AssetHubParseResult<AssetSummary> {
  return parseWithSchema(assetSummarySchema, raw)
}

export function parseAssetCollectorView(raw: unknown): AssetHubParseResult<AssetCollectorView> {
  return parseWithSchema(assetCollectorViewSchema, raw)
}

export function parseAssetSyncResult(raw: unknown): AssetHubParseResult<AssetSyncResult> {
  return parseWithSchema(assetSyncResultSchema, raw)
}

export function parseSubscriptionCreateInput(raw: unknown): AssetHubParseResult<SubscriptionCreateParsed> {
  return parseWithSchema(subscriptionCreateInputSchema, raw)
}

export function parseSubscriptionItem(raw: unknown): AssetHubParseResult<SubscriptionItem> {
  return parseWithSchema(subscriptionItemSchema, raw)
}

export function parseStewardBrief(raw: unknown): AssetHubParseResult<StewardBrief> {
  return parseWithSchema(stewardBriefSchema, raw)
}

export function parseCleanupProposal(raw: unknown): AssetHubParseResult<CleanupProposal> {
  return parseWithSchema(cleanupProposalSchema, raw)
}

export function parseProposalDecisionInput(raw: unknown): AssetHubParseResult<ProposalDecisionInput> {
  return parseWithSchema(proposalDecisionInputSchema, raw)
}

export function parseDesktopOnboardingState(raw: unknown): AssetHubParseResult<DesktopOnboardingState> {
  return parseWithSchema(desktopOnboardingStateSchema, raw)
}
