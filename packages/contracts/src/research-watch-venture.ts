import { z } from 'zod'

// ---------------------------------------------------------------- Schema & Route Constants

export const RESEARCH_BUNDLE_SCHEMA = 'lares.research_bundle.v1' as const
export const OPPORTUNITY_MATRIX_SCHEMA = 'lares.opportunity_matrix.v1' as const
export const WATCH_RULE_SCHEMA = 'lares.watch_rule.v1' as const
export const WATCH_CHECK_RECEIPT_SCHEMA = 'lares.watch_check_receipt.v1' as const
export const VENTURE_LAUNCH_PREVIEW_SCHEMA = 'lares.venture_launch_preview.v1' as const
export const VENTURE_LAUNCH_RECEIPT_SCHEMA = 'lares.venture_launch_receipt.v1' as const

export const MAX_BATCH_RESEARCH_URLS = 20 as const
export const DEFAULT_RESEARCH_CONCURRENCY = 4 as const

export const RESEARCH_API = {
  batchIngest: '/v1/research/batch-ingest',
  opportunityMatrix: '/v1/research/opportunity-matrix',
  matrices: '/v1/research/matrices',
  matrixDetail: (matrixRef: string) => `/v1/research/matrices/${encodeURIComponent(matrixRef)}`,
} as const

export const WATCHERS_API = {
  list: '/v1/watchers',
  detail: (watchRef: string) => `/v1/watchers/${encodeURIComponent(watchRef)}`,
  check: (watchRef: string) => `/v1/watchers/${encodeURIComponent(watchRef)}/check`,
  toggle: (watchRef: string) => `/v1/watchers/${encodeURIComponent(watchRef)}/toggle`,
  receipts: (watchRef: string) => `/v1/watchers/${encodeURIComponent(watchRef)}/receipts`,
} as const

export const VENTURES_API = {
  list: '/v1/ventures',
  preview: '/v1/ventures/preview',
  launch: '/v1/ventures/launch',
} as const

// ---------------------------------------------------------------- Pillar A: Research Ingestion

export const RESEARCH_SOURCE_KINDS = ['github_repo', 'web_page', 'rss_feed', 'dataset'] as const
export const ResearchSourceKindSchema = z.enum(RESEARCH_SOURCE_KINDS)
export type ResearchSourceKind = z.infer<typeof ResearchSourceKindSchema>

export const RESEARCH_SOURCE_STATUSES = [
  'ok',
  'auth_or_challenge_required',
  'rate_limited',
  'blocked_ssrf',
  'failed',
] as const
export const ResearchSourceStatusSchema = z.enum(RESEARCH_SOURCE_STATUSES)
export type ResearchSourceStatus = z.infer<typeof ResearchSourceStatusSchema>

export const GitHubRepoMetaSchema = z.object({
  full_name: z.string().min(1),
  description: z.string().nullable().optional(),
  stars: z.number().int().nonnegative(),
  forks: z.number().int().nonnegative(),
  open_issues: z.number().int().nonnegative().optional(),
  language: z.string().nullable().optional(),
  license: z.string().nullable().optional(),
  topics: z.array(z.string()).default([]),
  pushed_at: z.string().nullable().optional(),
  latest_release: z
    .object({
      tag_name: z.string().min(1),
      published_at: z.string().optional(),
      name: z.string().optional(),
    })
    .nullable()
    .optional(),
})
export type GitHubRepoMeta = z.infer<typeof GitHubRepoMetaSchema>

export const ResearchSourceItemSchema = z.object({
  source_id: z.string().min(1),
  url: z.string().min(1),
  canonical_url: z.string().min(1),
  kind: ResearchSourceKindSchema,
  status: ResearchSourceStatusSchema,
  title: z.string().min(1),
  summary: z.string(),
  excerpt: z.string().optional(),
  github_meta: GitHubRepoMetaSchema.optional(),
  rss_items_count: z.number().int().nonnegative().optional(),
  deep_notes: z.string().optional(),
  error_code: z.string().optional(),
  guidance: z.string().optional(),
  fetched_at: z.string().min(1),
})
export type ResearchSourceItem = z.infer<typeof ResearchSourceItemSchema>

export const ResearchBatchIngestRequestSchema = z
  .object({
    raw_text: z.string().min(1).max(32_000).optional(),
    urls: z.array(z.string().min(1)).max(MAX_BATCH_RESEARCH_URLS).optional(),
    title: z.string().min(1).max(160).optional(),
    deep_mode: z.boolean().default(false).optional(),
    concurrency: z.number().int().min(1).max(6).default(DEFAULT_RESEARCH_CONCURRENCY).optional(),
    bot_ref: z.string().min(1).optional(),
    team_ref: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.raw_text?.trim() || (v.urls && v.urls.length > 0)), {
    message: 'raw_text or urls must be provided',
  })
export type ResearchBatchIngestRequest = z.infer<typeof ResearchBatchIngestRequestSchema>

export const ResearchBundleSchema = z.object({
  schema: z.literal(RESEARCH_BUNDLE_SCHEMA),
  bundle_ref: z.string().min(1),
  owner_ref: z.string().min(1),
  title: z.string().min(1),
  deep_mode_used: z.boolean(),
  total_urls: z.number().int().nonnegative(),
  ok_count: z.number().int().nonnegative(),
  blocked_or_failed_count: z.number().int().nonnegative(),
  items: z.array(ResearchSourceItemSchema),
  artifact_ref: z.string().min(1).optional(),
  created_at: z.string().min(1),
})
export type ResearchBundle = z.infer<typeof ResearchBundleSchema>

// ---------------------------------------------------------------- Pillar C: Zero-LLM Change Watchdogs (declared before Pillar B for suggestion reuse)

export const WATCH_RULE_KINDS = ['url_diff', 'github_release', 'rss_feed', 'json_threshold'] as const
export const WatchRuleKindSchema = z.enum(WATCH_RULE_KINDS)
export type WatchRuleKind = z.infer<typeof WatchRuleKindSchema>

export const WATCH_OPERATORS = ['changed', 'lt', 'lte', 'gt', 'gte', 'eq', 'contains'] as const
export const WatchOperatorSchema = z.enum(WATCH_OPERATORS)
export type WatchOperator = z.infer<typeof WatchOperatorSchema>

export const WatchConditionSchema = z.object({
  operator: WatchOperatorSchema.default('changed'),
  json_path: z.string().min(1).max(160).optional(),
  threshold: z.union([z.number(), z.string()]).optional(),
  keyword: z.string().min(1).max(120).optional(),
})
export type WatchCondition = z.infer<typeof WatchConditionSchema>

export const WatchOnChangeActionSchema = z.object({
  notify_channels: z.array(z.string().min(1)).default([]),
  wake_bot_ref: z.string().min(1).optional(),
  wake_team_ref: z.string().min(1).optional(),
  outbound_webhook_url: z.string().url().optional(),
  semantic_filter_prompt: z.string().min(1).max(400).optional(),
  semantic_min_prob: z.number().min(0.5).max(0.99).default(0.75).optional(),
})
export type WatchOnChangeAction = z.infer<typeof WatchOnChangeActionSchema>

export const WatchRuleCreateInputSchema = z.object({
  display_name: z.string().min(1).max(140),
  kind: WatchRuleKindSchema,
  url: z.string().url(),
  interval_minutes: z.number().int().min(5).max(10_080).default(60),
  cooldown_minutes: z.number().int().min(1).max(1440).default(30).optional(),
  max_checks_per_hour: z.number().int().min(1).max(12).default(6).optional(),
  condition: WatchConditionSchema.default({ operator: 'changed' }),
  on_change: WatchOnChangeActionSchema.default({ notify_channels: [] }),
  tags: z.array(z.string().min(1)).max(8).default([]).optional(),
})
export type WatchRuleCreateInput = z.infer<typeof WatchRuleCreateInputSchema>

export const WatchCheckReceiptSchema = z.object({
  schema: z.literal(WATCH_CHECK_RECEIPT_SCHEMA),
  check_ref: z.string().min(1),
  watch_ref: z.string().min(1),
  status: z.enum([
    'unchanged',
    'changed_triggered',
    'changed_filtered_out',
    'changed_cooldown',
    'auth_or_challenge_required',
    'blocked_ssrf',
    'failed',
    'unknown',
  ]),
  llm_tokens_used: z.number().int().nonnegative(),
  semantic_prob: z.number().min(0).max(1).optional(),
  observed_hash: z.string().optional(),
  observed_value: z.union([z.string(), z.number()]).nullable().optional(),
  diff_summary: z.string().optional(),
  actions_dispatched: z.array(z.string()).default([]),
  error_code: z.string().optional(),
  checked_at: z.string().min(1),
})
export type WatchCheckReceipt = z.infer<typeof WatchCheckReceiptSchema>

export const WatchRuleSchema = z.object({
  schema: z.literal(WATCH_RULE_SCHEMA),
  watch_ref: z.string().min(1),
  owner_ref: z.string().min(1),
  display_name: z.string().min(1),
  kind: WatchRuleKindSchema,
  url: z.string().min(1),
  state: z.enum(['active', 'paused']),
  interval_minutes: z.number().int().positive(),
  cooldown_minutes: z.number().int().positive(),
  max_checks_per_hour: z.number().int().positive(),
  condition: WatchConditionSchema,
  on_change: WatchOnChangeActionSchema,
  tags: z.array(z.string()).default([]),
  zero_llm_unchanged_count: z.number().int().nonnegative(),
  trigger_count: z.number().int().nonnegative(),
  last_etag: z.string().nullable().optional(),
  last_hash: z.string().nullable().optional(),
  last_value: z.union([z.string(), z.number()]).nullable().optional(),
  last_checked_at: z.string().nullable().optional(),
  last_triggered_at: z.string().nullable().optional(),
  next_check_at: z.string().nullable().optional(),
  last_receipt: WatchCheckReceiptSchema.nullable().optional(),
  revision: z.number().int().positive(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
})
export type WatchRule = z.infer<typeof WatchRuleSchema>

export const WatchRuleListResponseSchema = z.object({
  items: z.array(WatchRuleSchema),
  total: z.number().int().nonnegative(),
})
export type WatchRuleListResponse = z.infer<typeof WatchRuleListResponseSchema>

export const WatchReceiptListResponseSchema = z.object({
  items: z.array(WatchCheckReceiptSchema),
  total: z.number().int().nonnegative(),
})
export type WatchReceiptListResponse = z.infer<typeof WatchReceiptListResponseSchema>

// ---------------------------------------------------------------- Pillar B: Opportunity Decision Matrix

export const OpportunityDimensionSchema = z.object({
  key: z.string().min(1).max(48),
  label: z.string().min(1).max(64),
  weight: z.number().min(0).max(100),
  higher_is_better: z.boolean().default(true),
  description: z.string().max(240).optional(),
})
export type OpportunityDimension = z.infer<typeof OpportunityDimensionSchema>

export const DEFAULT_OPPORTUNITY_DIMENSIONS: readonly OpportunityDimension[] = [
  {
    key: 'startup_cost',
    label: '启动成本优势',
    weight: 25,
    higher_is_better: true,
    description: '越接近零启动成本、零硬件投入、个人即可试跑得分越高（5=极低成本）',
  },
  {
    key: 'tech_barrier',
    label: '上手门槛友好度',
    weight: 25,
    higher_is_better: true,
    description: '技术复杂度与部署运维难度越低得分越高（5=普通人可快速上手）',
  },
  {
    key: 'monetization_ease',
    label: '变现路径清晰度',
    weight: 30,
    higher_is_better: true,
    description: '付费需求明确、回款周期短、有成熟变现模板得分越高（5=直接可卖）',
  },
  {
    key: 'personal_fit',
    label: '个人画像匹配度',
    weight: 20,
    higher_is_better: true,
    description: '结合 user_core 技能栈、时间与偏好评估的个人契合度（5=高度契合）',
  },
] as const

export const VentureMilestoneSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  acceptance_criteria: z.string().min(1),
})
export type VentureMilestone = z.infer<typeof VentureMilestoneSchema>

export const OpportunityExecutionPlanSchema = z.object({
  goal_title: z.string().min(1),
  goal_criteria: z.string().min(1),
  suggested_bot_name: z.string().min(1),
  suggested_bot_role: z.string().min(1),
  suggested_team_name: z.string().min(1).optional(),
  suggested_pack_id: z.string().min(1).optional(),
  milestones: z.array(VentureMilestoneSchema).min(1).max(8),
  suggested_watch: WatchRuleCreateInputSchema.optional(),
  routine_cron: z.string().min(1).optional(),
})
export type OpportunityExecutionPlan = z.infer<typeof OpportunityExecutionPlanSchema>

export const OpportunityCandidateSchema = z.object({
  candidate_id: z.string().min(1),
  rank: z.number().int().positive(),
  title: z.string().min(1),
  tagline: z.string().min(1),
  category: z.string().min(1),
  scores: z.record(z.string(), z.number().min(1).max(5)),
  weighted_score: z.number().min(0).max(5),
  confidence: z.number().min(0).max(1),
  recommended_for_solo: z.boolean(),
  rationale: z.string().min(1),
  risks: z.array(z.string()).default([]),
  source_urls: z.array(z.string().min(1)).min(1),
  github_stars: z.number().int().nonnegative().optional(),
  execution_plan: OpportunityExecutionPlanSchema,
})
export type OpportunityCandidate = z.infer<typeof OpportunityCandidateSchema>

export const OpportunityMatrixRequestSchema = z
  .object({
    bundle_ref: z.string().min(1).optional(),
    raw_text: z.string().min(1).max(32_000).optional(),
    urls: z.array(z.string().min(1)).max(MAX_BATCH_RESEARCH_URLS).optional(),
    prompt: z.string().min(1).max(2000).optional(),
    title: z.string().min(1).max(160).optional(),
    top_k: z.number().int().min(1).max(10).default(3).optional(),
    deep_mode: z.boolean().default(false).optional(),
    incognito: z.boolean().default(false).optional(),
    dimensions: z.array(OpportunityDimensionSchema).min(1).max(8).optional(),
    bot_ref: z.string().min(1).optional(),
    team_ref: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.bundle_ref || v.raw_text?.trim() || (v.urls && v.urls.length > 0)), {
    message: 'bundle_ref, raw_text, or urls must be provided',
  })
export type OpportunityMatrixRequest = z.infer<typeof OpportunityMatrixRequestSchema>

export const OpportunityMatrixSchema = z.object({
  schema: z.literal(OPPORTUNITY_MATRIX_SCHEMA),
  matrix_ref: z.string().min(1),
  owner_ref: z.string().min(1),
  bundle_ref: z.string().min(1),
  title: z.string().min(1),
  prompt: z.string(),
  scoring_engine: z.enum(['gemini_decision_1', 'byok_llm_json', 'heuristic_fallback']),
  personalized_with_memory: z.boolean(),
  deep_mode_used: z.boolean(),
  dimensions: z.array(OpportunityDimensionSchema).min(1),
  candidates: z.array(OpportunityCandidateSchema),
  top_pick_ids: z.array(z.string().min(1)),
  artifact_ref: z.string().min(1).optional(),
  estimated_input_tokens: z.number().int().nonnegative(),
  estimated_output_tokens: z.number().int().nonnegative(),
  created_at: z.string().min(1),
})
export type OpportunityMatrix = z.infer<typeof OpportunityMatrixSchema>

export const OpportunityMatrixListResponseSchema = z.object({
  items: z.array(OpportunityMatrixSchema),
  total: z.number().int().nonnegative(),
})
export type OpportunityMatrixListResponse = z.infer<typeof OpportunityMatrixListResponseSchema>

// ---------------------------------------------------------------- Pillar D: One-Click Venture Launch

export const VentureLaunchPreviewRequestSchema = z.object({
  matrix_ref: z.string().min(1),
  candidate_id: z.string().min(1),
  create_team: z.boolean().default(true).optional(),
  create_watch: z.boolean().default(true).optional(),
  notify_channels: z.array(z.string().min(1)).default([]).optional(),
})
export type VentureLaunchPreviewRequest = z.infer<typeof VentureLaunchPreviewRequestSchema>

export const VentureLaunchPreviewSchema = z.object({
  schema: z.literal(VENTURE_LAUNCH_PREVIEW_SCHEMA),
  matrix_ref: z.string().min(1),
  candidate_id: z.string().min(1),
  candidate_title: z.string().min(1),
  approval_digest: z.string().min(1),
  goal_title: z.string().min(1),
  goal_criteria: z.string().min(1),
  task_titles: z.array(z.string().min(1)),
  bot_name: z.string().min(1),
  team_name: z.string().min(1).optional(),
  watch_preview: z
    .object({
      display_name: z.string().min(1),
      kind: WatchRuleKindSchema,
      url: z.string().min(1),
      interval_minutes: z.number().int().positive(),
    })
    .optional(),
  routine_cron: z.string().optional(),
  summary: z.string().min(1),
})
export type VentureLaunchPreview = z.infer<typeof VentureLaunchPreviewSchema>

export const VentureLaunchRequestSchema = VentureLaunchPreviewRequestSchema.extend({
  confirmed: z.boolean(),
  approval_digest: z.string().min(1).optional(),
})
export type VentureLaunchRequest = z.infer<typeof VentureLaunchRequestSchema>

export const VentureLaunchReceiptSchema = z.object({
  schema: z.literal(VENTURE_LAUNCH_RECEIPT_SCHEMA),
  venture_ref: z.string().min(1),
  owner_ref: z.string().min(1),
  matrix_ref: z.string().min(1),
  candidate_id: z.string().min(1),
  candidate_title: z.string().min(1),
  idempotency_key: z.string().min(1),
  goal_ref: z.string().min(1),
  todo_refs: z.array(z.string().min(1)),
  bot_ref: z.string().min(1),
  team_ref: z.string().min(1).optional(),
  watch_refs: z.array(z.string().min(1)).default([]),
  routine_refs: z.array(z.string().min(1)).default([]),
  artifact_ref: z.string().min(1),
  launched_at: z.string().min(1),
})
export type VentureLaunchReceipt = z.infer<typeof VentureLaunchReceiptSchema>

export const VentureListResponseSchema = z.object({
  items: z.array(VentureLaunchReceiptSchema),
  total: z.number().int().nonnegative(),
})
export type VentureListResponse = z.infer<typeof VentureListResponseSchema>

// ---------------------------------------------------------------- Pure Shared Helpers (DOM-free)

/** Compute weighted score (0..5) for a candidate given arbitrary dimension weights. */
export function computeWeightedOpportunityScore(
  scores: Record<string, number>,
  dimensions: readonly Pick<OpportunityDimension, 'key' | 'weight'>[],
): number {
  let weightSum = 0
  let weighted = 0
  for (const dim of dimensions) {
    const w = Number.isFinite(dim.weight) && dim.weight > 0 ? dim.weight : 0
    if (w <= 0) continue
    const raw = scores[dim.key]
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    weightSum += w
    weighted += Math.max(0, Math.min(5, raw)) * w
  }
  if (weightSum <= 0) return 0
  return Number((weighted / weightSum).toFixed(2))
}
