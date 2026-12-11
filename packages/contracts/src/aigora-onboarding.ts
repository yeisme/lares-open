import { z } from 'zod'

export const AIGORA_AUTH_MODES = ['api_key', 'oauth2_pkce'] as const
export type AigoraAuthMode = (typeof AIGORA_AUTH_MODES)[number]

export const AigoraOAuthConfigSchema = z.object({
  client_id: z.string().min(1),
  authorize_url: z.string().url(),
  token_url: z.string().url().optional(),
  redirect_uri: z.string().url().optional(),
  scopes: z.array(z.string().min(1)).default(['openid', 'profile', 'models:read', 'inference:invoke']),
  pkce_method: z.literal('S256').default('S256'),
})
export type AigoraOAuthConfig = z.infer<typeof AigoraOAuthConfigSchema>

export const AigoraOAuthStatusSchema = z.object({
  connected: z.boolean(),
  auth_mode: z.enum(AIGORA_AUTH_MODES).nullable(),
  base_url: z.string(),
  oauth_configured: z.boolean(),
  key_hint: z.string().nullable(),
  expires_at: z.string().optional(),
  scopes: z.array(z.string()).optional(),
})
export type AigoraOAuthStatus = z.infer<typeof AigoraOAuthStatusSchema>

export const AigoraOAuthStartResultSchema = z.object({
  authorize_url: z.string().url(),
  state: z.string().min(1),
  code_challenge: z.string().min(1),
  code_challenge_method: z.literal('S256'),
  scopes: z.array(z.string()),
  expires_at: z.string(),
})
export type AigoraOAuthStartResult = z.infer<typeof AigoraOAuthStartResultSchema>

export const AigoraOAuthNotConfiguredSchema = z.object({
  code: z.literal('oauth_not_configured'),
  message: z.string(),
  fallback: z.literal('api_key'),
})
export type AigoraOAuthNotConfigured = z.infer<typeof AigoraOAuthNotConfiguredSchema>

export const AIGORA_MEDIA_MODALITIES = ['llm', 'vision', 'image', 'video', 'audio_tts', 'audio_stt'] as const
export type AigoraMediaModality = (typeof AIGORA_MEDIA_MODALITIES)[number]

export const AigoraMediaModelSchema = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1),
  modality: z.enum(AIGORA_MEDIA_MODALITIES),
  provider: z.string().min(1),
  capabilities: z.array(z.string()).default([]),
  context_window: z.number().int().positive().optional(),
  unit_label: z.string().optional(),
  recommended: z.boolean().optional(),
  description: z.string().optional(),
})
export type AigoraMediaModel = z.infer<typeof AigoraMediaModelSchema>

export const AigoraMediaCatalogSchema = z.object({
  schema: z.literal('aigora.media_catalog.v1'),
  base_url: z.string(),
  models: z.array(AigoraMediaModelSchema),
  updated_at: z.string(),
})
export type AigoraMediaCatalog = z.infer<typeof AigoraMediaCatalogSchema>

export const ONBOARDING_CLI_RUNTIME_IDS = ['claude', 'codex', 'opencode', 'gemini', 'dsh', 'ollama'] as const
export type OnboardingCliRuntimeId = (typeof ONBOARDING_CLI_RUNTIME_IDS)[number]

export const OnboardingCliRuntimeProbeSchema = z.object({
  id: z.enum(ONBOARDING_CLI_RUNTIME_IDS),
  display_name: z.string().min(1),
  installed: z.boolean(),
  ready: z.boolean(),
  binary_path: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  detail: z.string(),
})
export type OnboardingCliRuntimeProbe = z.infer<typeof OnboardingCliRuntimeProbeSchema>

export const OnboardingHerdrProbeSchema = z.object({
  available: z.boolean(),
  socket_detected: z.boolean(),
  protocol: z.enum(['herdr_workspace', 'herdr_core_hc', 'none']),
  socket_path: z.string().optional(),
  detail: z.string(),
})
export type OnboardingHerdrProbe = z.infer<typeof OnboardingHerdrProbeSchema>

export const OnboardingLocalHubProbeSchema = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
  fix_hint: z.string().optional(),
})
export type OnboardingLocalHubProbe = z.infer<typeof OnboardingLocalHubProbeSchema>

export const ONBOARDING_USAGE_MODES = ['simple', 'power'] as const
export type OnboardingUsageMode = (typeof ONBOARDING_USAGE_MODES)[number]

export const ONBOARDING_PROVIDER_KINDS = ['aigora', 'local_cli', 'local_herdr', 'byok', 'ollama'] as const
export type OnboardingProviderKind = (typeof ONBOARDING_PROVIDER_KINDS)[number]

export const OnboardingProbeSnapshotSchema = z.object({
  schema: z.literal('assistant.onboarding_probes.v1').default('assistant.onboarding_probes.v1'),
  probed_at: z.string(),
  cli_runtimes: z.array(OnboardingCliRuntimeProbeSchema),
  herdr: OnboardingHerdrProbeSchema,
  local_hub: OnboardingLocalHubProbeSchema,
  aigora: AigoraOAuthStatusSchema,
  byok_configured: z.boolean(),
  recommended_provider: z.enum(ONBOARDING_PROVIDER_KINDS).optional(),
})
export type OnboardingProbeSnapshot = z.infer<typeof OnboardingProbeSnapshotSchema>

export const OnboardingApplyInputSchema = z.object({
  usage_mode: z.enum(ONBOARDING_USAGE_MODES),
  show_herdr_layer: z.boolean(),
  provider_kind: z.enum(ONBOARDING_PROVIDER_KINDS),
  base_url: z.string().url().optional(),
  api_key: z.string().min(1).max(512).optional(),
  default_model: z.string().min(1).max(160).optional(),
  default_runtime_ref: z.string().min(1).max(120).optional(),
  reuse_local_herdr: z.boolean().optional(),
})
export type OnboardingApplyInput = z.infer<typeof OnboardingApplyInputSchema>

export const OnboardingApplyResultSchema = z.object({
  schema: z.literal('assistant.onboarding_apply.v1'),
  applied: z.boolean(),
  usage_mode: z.enum(ONBOARDING_USAGE_MODES),
  show_herdr_layer: z.boolean(),
  provider_kind: z.enum(ONBOARDING_PROVIDER_KINDS),
  default_runtime_ref: z.string().nullable(),
  default_model: z.string().nullable(),
  reuse_local_herdr: z.boolean(),
  aigora: AigoraOAuthStatusSchema,
  applied_at: z.string(),
})
export type OnboardingApplyResult = z.infer<typeof OnboardingApplyResultSchema>

/**
 * M3 提前冻结的任务完成统计契约（`assistant.task_stats.v1`）。
 * 原则：未知费用一律用 `null` 表达，绝不伪造 0；`has_completion_evidence` 必须显式给出。
 */
export const TaskModelUsageEntrySchema = z.object({
  model: z.string().min(1),
  provider: z.string().optional(),
  modality: z.enum(AIGORA_MEDIA_MODALITIES).default('llm'),
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  total_tokens: z.number().int().nonnegative().optional(),
  media_units: z.number().nonnegative().optional(),
  media_unit_label: z.string().optional(),
  /** Nullable cost in USD: `null` means unknown/unpriced, never fabricate 0. */
  cost_usd: z.number().nonnegative().nullable(),
  cost_known: z.boolean().optional(),
})
export type TaskModelUsageEntry = z.infer<typeof TaskModelUsageEntrySchema>

export const TaskCompletionStatsSchema = z.object({
  schema: z.literal('assistant.task_stats.v1'),
  task_ref: z.string().min(1),
  run_ref: z.string().min(1).optional(),
  goal_ref: z.string().min(1).optional(),
  completed_at: z.string(),
  duration: z.object({
    total_ms: z.number().nonnegative(),
    llm_ms: z.number().nonnegative(),
    tool_ms: z.number().nonnegative(),
    approval_wait_ms: z.number().nonnegative(),
    queue_ms: z.number().nonnegative().default(0),
  }),
  model_usage: z.array(TaskModelUsageEntrySchema),
  /** Nullable total cost in USD: `null` when any contributing usage cost is unknown. */
  total_cost_usd: z.number().nonnegative().nullable(),
  tool_calls: z.object({
    total: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative().default(0),
    by_tool: z.record(z.string(), z.number().int().nonnegative()),
  }),
  outputs: z.object({
    code_lines_added: z.number().int().nonnegative().default(0),
    code_lines_deleted: z.number().int().nonnegative().default(0),
    files_changed: z.number().int().nonnegative().default(0),
    artifacts_produced: z.number().int().nonnegative().default(0),
    media_assets_produced: z.number().int().nonnegative().default(0),
  }),
  governance: z.object({
    approvals_requested: z.number().int().nonnegative().default(0),
    approvals_granted: z.number().int().nonnegative().default(0),
    approvals_rejected: z.number().int().nonnegative().default(0),
    revisions: z.number().int().nonnegative().default(0),
  }),
  has_completion_evidence: z.boolean(),
  evidence_refs: z.array(z.string()).default([]),
})
export type TaskCompletionStats = z.infer<typeof TaskCompletionStatsSchema>

export const ONBOARDING_CAPABILITY_FLAGS = ['onboarding_wizard_v1', 'aigora_native_v1'] as const
