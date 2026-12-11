import { ECOSYSTEM_READINESS_KEYS, type EcosystemReadinessKey } from './ecosystem.js'

export const LARES_BILLING_MODES = ['self_hosted_byok', 'managed_cloud'] as const
export type LaresBillingMode = (typeof LARES_BILLING_MODES)[number]

export const LARES_CLOUD_TIERS = ['free', 'plus', 'pro', 'studio'] as const
export type LaresCloudTier = (typeof LARES_CLOUD_TIERS)[number]

export const LARES_EXECUTION_LANES = ['fast', 'off_peak'] as const
export type LaresExecutionLane = (typeof LARES_EXECUTION_LANES)[number]

export const LARES_PANE_DECK_KINDS = [
  'bot_profile_compact',
  'storyboard_cast',
  'script_outline_diff',
  'live_webapp_sandbox',
  'agent_markdown',
  'agent_table',
  'agent_chart',
  'agent_file_tree',
  'agent_webapp',
] as const
export type LaresPaneDeckKind = (typeof LARES_PANE_DECK_KINDS)[number]

export const LARES_QUOTE_OPERATIONS = [
  'image_single',
  'image_compare_3',
  'video_t2v',
  'video_i2v',
  'audio_tts',
  'audio_sfx',
  'drama_crew_batch',
  'hosted_webapp',
] as const
export type LaresQuoteOperation = (typeof LARES_QUOTE_OPERATIONS)[number]

export const LARES_BUDGET_GUARD_ACTIONS = [
  'allow',
  'require_confirm',
  'reconcile_required',
  'upgrade_or_byok',
] as const
export type LaresBudgetGuardAction = (typeof LARES_BUDGET_GUARD_ACTIONS)[number]

export interface CommerceEntitlementPayload {
  schema: 'assistant.commerce_entitlement.v1'
  owner_ref: string
  billing_mode: LaresBillingMode
  tier: LaresCloudTier
  ledger_state: 'ready' | 'unknown'
  quotas: {
    concurrent_runs: number | null
    hosted_sites: number | null
    cloud_watchers: number | null
    max_video_resolution: '720p' | '1080p'
    max_video_duration_s: 5 | 10 | 15
    pro_packs: boolean
  }
  credits: {
    /** null 表示未知或自托管 BYOK 无平台积分上限，严禁归零 */
    available_total: number | null
    daily_refresh_balance: number | null
    monthly_fast_balance: number | null
    topup_balance: number | null
    settled_spend_usd: number | null
    off_peak_discount_pct: number
  }
  verified_pack_ids: string[]
  revision: number
  updated_at: string
}

export interface CommerceQuotePayload {
  schema: 'assistant.commerce_quote.v1'
  billing_mode: LaresBillingMode
  tier: LaresCloudTier
  operation: LaresQuoteOperation
  lane: LaresExecutionLane
  fast_credits: number
  off_peak_credits: number
  effective_credits: number
  /** null 表示未知或 BYOK 无上限，严禁归零 */
  available_credits: number | null
  tier_allowed: boolean
  tier_block_reason?: string
  budget_guard_action: LaresBudgetGuardAction
  deduction_plan: {
    from_daily_refresh: number
    from_monthly_fast: number
    from_topup: number
  } | null
}

export const LARES_MEDIA_KINDS = ['image', 'video_t2v', 'video_i2v', 'audio_tts', 'audio_sfx'] as const
export type LaresMediaKind = (typeof LARES_MEDIA_KINDS)[number]

export const LARES_MEDIA_ROUTES = ['eikona', 'aigora_gateway', 'scaena_shot', 'sonora'] as const
export type LaresMediaRoute = (typeof LARES_MEDIA_ROUTES)[number]

export const LARES_MEDIA_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'] as const
export type LaresMediaStatus = (typeof LARES_MEDIA_STATUSES)[number] | 'unsupported'

export interface MediaCandidateView {
  candidate_id: string
  index: number
  artifact_ref?: string
  external_uri?: string
  adopted: boolean
}

export interface MediaJobView {
  schema: 'assistant.media_job.v1'
  job_ref: string
  kind: LaresMediaKind
  route: LaresMediaRoute
  mode: 'single' | 'compare_3'
  lane: LaresExecutionLane
  status: LaresMediaStatus
  reconcile_required: boolean
  unlocked_for_resubmit: boolean
  model_ref: string
  prompt: string
  redacted_preview?: string
  error_code?: string
  error_message?: string
  size: string
  aspect_ratio: '1:1' | '16:9' | '9:16'
  quality: 'low' | 'medium' | 'high' | 'auto'
  duration_s?: 5 | 10 | 15
  resolution?: '720p' | '1080p'
  voice_ref?: string
  audio_format?: 'mp3' | 'wav'
  reference_uris: string[]
  bot_ref?: string
  team_ref?: string
  run_ref?: string
  scaena_binding?: {
    project_ref: string
    episode_ref: string
    shot_ref: string
    character_anchor_refs: string[]
    sonora_audio_ref?: string
    scaena_operation_ref: string
    solocut_bundle_ref: string
  }
  candidates: MediaCandidateView[]
  artifact_refs: string[]
  credits_charged: number
  receipt_ref: string
  revision: number
  created_at: string
  updated_at: string
}

export interface MediaJobAllowedActions {
  /** unknown 或 reconcile_required 时只允许发起单步对账 */
  canReconcile: boolean
  /** 严禁在 unknown/reconcile_required 时暴露普通重试；仅失败/已取消解锁后允许重新发起 */
  canResubmit: boolean
  /** 仅 compare_3 成功且有多候选时允许采纳定稿 */
  canAdopt: boolean
}

export function mediaJobAllowedActions(job: Pick<MediaJobView, 'status' | 'reconcile_required' | 'unlocked_for_resubmit' | 'mode' | 'candidates'>): MediaJobAllowedActions {
  const needsReconcile = job.status === 'unknown' || job.reconcile_required
  if (needsReconcile) {
    return { canReconcile: true, canResubmit: false, canAdopt: false }
  }
  const canResubmit = job.status === 'failed' || (job.status === 'cancelled' && job.unlocked_for_resubmit)
  const canAdopt = job.status === 'succeeded' && job.mode === 'compare_3' && job.candidates.length > 0
  return { canReconcile: false, canResubmit, canAdopt }
}

export type LaresScenarioId =
  | 'lares-scenario-manga-drama'
  | 'lares-scenario-screenplay'
  | 'lares-scenario-office-autopilot'

export interface ScenarioMatrixView {
  scenario_id: LaresScenarioId
  readiness: 'exploratory' | 'first-support' | 'mature'
  playbook_id: 'manga-drama-crew' | 'script-writers-room' | 'executive-office-loop'
  recommended_pane: 'storyboard_cast' | 'script_outline_diff' | 'live_webapp_sandbox'
  target_user: string
  job_to_be_done: string
  paid_hypothesis: string
  required_artifacts: string[]
  gate_checks: string[]
  review_evidence: string[]
  export_or_handoff: string[]
}

export interface CrewAnchorSlotView {
  anchor_id: string
  name: string
  role: 'lead' | 'supporting' | 'location'
  reference_uri?: string
  frozen: boolean
  frozen_at?: string
}

export type LaresShotSlotKind = 'still_frame' | 'video_clip' | 'voiceover' | 'dialogue'

export interface CrewShotSlotView {
  shot_id: string
  order: number
  beat_title: string
  dialogue: string
  camera_note: string
  character_anchor_ids: string[]
  still_artifact_ref?: string
  video_artifact_ref?: string
  audio_artifact_ref?: string
  media_job_ref?: string
  status: 'draft' | 'still_ready' | 'video_ready'
  revision: number
  slot_revisions: Record<LaresShotSlotKind, number>
}

export interface CrewBeatView {
  beat_id: string
  title: string
  summary: string
  status: 'planned' | 'drafted' | 'accepted'
}

export interface CrewSessionView {
  schema: 'assistant.crew_session.v1'
  session_ref: string
  scenario_id: LaresScenarioId
  playbook_id: 'manga-drama-crew' | 'script-writers-room' | 'executive-office-loop'
  title: string
  thread_kind?: 'bot' | 'team'
  thread_ref?: string
  space_ref?: string
  project_ref: string
  episode_ref: string
  status: 'active' | 'completed'
  character_anchors: CrewAnchorSlotView[]
  shots: CrewShotSlotView[]
  beats: CrewBeatView[]
  solocut_bundle_ref?: string
  redacted_preview?: string
  revision: number
  created_at: string
  updated_at: string
}

export interface ProactiveDraftView {
  schema: 'assistant.proactive_draft.v1'
  draft_ref: string
  bot_ref: string
  space_ref?: string
  trigger_kind: 'commitment_due' | 'unsettled_observation' | 'watcher_signal'
  source_ref: string
  title: string
  proposed_message: string
  suggested_action: 'dispatch_followup_run' | 'convert_to_todo' | 'send_brief'
  status: 'pending' | 'accepted' | 'dismissed'
  revision: number
  created_at: string
  updated_at: string
}

export interface ProactiveScanView {
  status: 'scanned' | 'skipped_budget_guard' | 'skipped_locked'
  remaining_space_units: number | null
  created_drafts: ProactiveDraftView[]
}

export interface SkillifyResultView {
  schema: 'assistant.skillify_result.v1'
  replayed: boolean
  title: string
  skill_markdown: string
  steps: string[]
  manifest_digest: string
  executable_code: false
  prompt_app_ref?: string
  taste_rule_ref?: string
}

export type EcosystemReadinessState = 'ready' | 'configured_gateway' | 'optional_cli_missing'

export interface AmbientHudView {
  grounding: {
    active_memory_count: number
    temporal_fact_count: number
    contested_fact_count: number
    pinax_linked: boolean
  }
  budget_and_credits: {
    billing_mode: LaresBillingMode
    tier: LaresCloudTier
    /** null 表示未知或 BYOK 无平台积分上限，严禁当 0 */
    available_credits: number | null
    space_remaining_units: number | null
    settled_spend_usd: number | null
  }
  agent_team_pulse: {
    active_runs: number
    max_depth_active: number
    waiting_approvals: number
    unknown_reconcile_runs: number
    auto_turn_cap: number
  }
  /** 生态就绪通道：key 单一真源见 ./ecosystem.ts ECOSYSTEM_READINESS_KEYS */
  ecosystem_readiness: Record<EcosystemReadinessKey, EcosystemReadinessState>
}

export interface HostedWebAppView {
  schema: 'assistant.hosted_webapp.v1'
  site_ref: string
  thread_key: string
  title: string
  state: 'active' | 'archived'
  /** 严格锁定为 allow-scripts，绝不包含 allow-same-origin */
  iframe_sandbox: 'allow-scripts'
  allow_same_origin: false
  compiled_html: string
  data_feed: Record<string, unknown>
  post_message_envelope: {
    channel: 'lares:data-feed'
    payload: Record<string, unknown>
  }
  bundle_digest: string
  redacted_preview?: string
  created_at: string
  updated_at: string
}

export interface ThreadPaneDeckView {
  schema: 'assistant.pane_deck.v1'
  thread: { kind: 'bot' | 'team'; ref: string; key: string }
  recommended_pane: LaresPaneDeckKind
  available_panes: LaresPaneDeckKind[]
  mounted_pane: Record<string, unknown>
  ambient_hud: AmbientHudView
  locked: boolean
}

const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/** 严格保留 null/未知，绝不用 Number(null) 变成 0 */
export function parseNullableNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function formatNullableCredits(value: number | null, fallbackLabel = '未知 / 未设上限'): string {
  if (value === null) return fallbackLabel
  return value.toLocaleString('zh-CN')
}

function parseEnum<T extends string>(allowed: readonly T[], raw: unknown, fallback: T): T {
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}

export function normalizeCommerceEntitlement(raw: unknown): CommerceEntitlementPayload {
  const o = rec(raw)
  const q = rec(o.quotas)
  const c = rec(o.credits)
  return {
    schema: 'assistant.commerce_entitlement.v1',
    owner_ref: typeof o.owner_ref === 'string' ? o.owner_ref : 'owner_redacted',
    billing_mode: parseEnum(LARES_BILLING_MODES, o.billing_mode, 'self_hosted_byok'),
    tier: parseEnum(LARES_CLOUD_TIERS, o.tier, 'free'),
    ledger_state: o.ledger_state === 'ready' ? 'ready' : 'unknown',
    quotas: {
      concurrent_runs: parseNullableNumber(q.concurrent_runs),
      hosted_sites: parseNullableNumber(q.hosted_sites),
      cloud_watchers: parseNullableNumber(q.cloud_watchers),
      max_video_resolution: q.max_video_resolution === '1080p' ? '1080p' : '720p',
      max_video_duration_s: q.max_video_duration_s === 10 || q.max_video_duration_s === 15 ? q.max_video_duration_s : 5,
      pro_packs: q.pro_packs === true,
    },
    credits: {
      available_total: parseNullableNumber(c.available_total),
      daily_refresh_balance: parseNullableNumber(c.daily_refresh_balance),
      monthly_fast_balance: parseNullableNumber(c.monthly_fast_balance),
      topup_balance: parseNullableNumber(c.topup_balance),
      settled_spend_usd: parseNullableNumber(c.settled_spend_usd),
      off_peak_discount_pct: typeof c.off_peak_discount_pct === 'number' ? c.off_peak_discount_pct : 50,
    },
    verified_pack_ids: Array.isArray(o.verified_pack_ids) ? o.verified_pack_ids.filter((x): x is string => typeof x === 'string') : [],
    revision: typeof o.revision === 'number' ? o.revision : 1,
    updated_at: typeof o.updated_at === 'string' ? o.updated_at : '',
  }
}

export function normalizeCommerceQuote(raw: unknown): CommerceQuotePayload {
  const o = rec(raw)
  const dp = o.deduction_plan && typeof o.deduction_plan === 'object' ? rec(o.deduction_plan) : null
  return {
    schema: 'assistant.commerce_quote.v1',
    billing_mode: parseEnum(LARES_BILLING_MODES, o.billing_mode, 'self_hosted_byok'),
    tier: parseEnum(LARES_CLOUD_TIERS, o.tier, 'free'),
    operation: parseEnum(LARES_QUOTE_OPERATIONS, o.operation, 'image_single'),
    lane: parseEnum(LARES_EXECUTION_LANES, o.lane, 'fast'),
    fast_credits: typeof o.fast_credits === 'number' ? o.fast_credits : 0,
    off_peak_credits: typeof o.off_peak_credits === 'number' ? o.off_peak_credits : 0,
    effective_credits: typeof o.effective_credits === 'number' ? o.effective_credits : 0,
    available_credits: parseNullableNumber(o.available_credits),
    tier_allowed: o.tier_allowed === true,
    ...(typeof o.tier_block_reason === 'string' ? { tier_block_reason: o.tier_block_reason } : {}),
    budget_guard_action: parseEnum(LARES_BUDGET_GUARD_ACTIONS, o.budget_guard_action, 'require_confirm'),
    deduction_plan: dp
      ? {
          from_daily_refresh: typeof dp.from_daily_refresh === 'number' ? dp.from_daily_refresh : 0,
          from_monthly_fast: typeof dp.from_monthly_fast === 'number' ? dp.from_monthly_fast : 0,
          from_topup: typeof dp.from_topup === 'number' ? dp.from_topup : 0,
        }
      : null,
  }
}

export function normalizeMediaJob(raw: unknown): MediaJobView {
  const o = rec(raw)
  const rawStatus = typeof o.status === 'string' && (LARES_MEDIA_STATUSES as readonly string[]).includes(o.status)
    ? (o.status as (typeof LARES_MEDIA_STATUSES)[number])
    : 'unsupported'
  const candidates: MediaCandidateView[] = Array.isArray(o.candidates)
    ? o.candidates.map((c, idx) => {
        const cr = rec(c)
        return {
          candidate_id: typeof cr.candidate_id === 'string' ? cr.candidate_id : `cand_${idx + 1}`,
          index: typeof cr.index === 'number' ? cr.index : idx + 1,
          ...(typeof cr.artifact_ref === 'string' ? { artifact_ref: cr.artifact_ref } : {}),
          ...(typeof cr.external_uri === 'string' ? { external_uri: cr.external_uri } : {}),
          adopted: cr.adopted === true,
        }
      })
    : []
  const sb = o.scaena_binding && typeof o.scaena_binding === 'object' ? rec(o.scaena_binding) : null
  return {
    schema: 'assistant.media_job.v1',
    job_ref: String(o.job_ref ?? ''),
    kind: parseEnum(LARES_MEDIA_KINDS, o.kind, 'image'),
    route: parseEnum(LARES_MEDIA_ROUTES, o.route, 'eikona'),
    mode: o.mode === 'compare_3' ? 'compare_3' : 'single',
    lane: parseEnum(LARES_EXECUTION_LANES, o.lane, 'fast'),
    status: rawStatus,
    reconcile_required: o.reconcile_required === true || rawStatus === 'unknown',
    unlocked_for_resubmit: o.unlocked_for_resubmit === true,
    model_ref: typeof o.model_ref === 'string' ? o.model_ref : 'openai/gpt-image-2.5-sunburst',
    prompt: typeof o.prompt === 'string' ? o.prompt : '',
    ...(typeof o.redacted_preview === 'string' ? { redacted_preview: o.redacted_preview } : {}),
    ...(typeof o.error_code === 'string' ? { error_code: o.error_code } : {}),
    ...(typeof o.error_message === 'string' ? { error_message: o.error_message } : {}),
    size: typeof o.size === 'string' ? o.size : '1024x1024',
    aspect_ratio: o.aspect_ratio === '16:9' || o.aspect_ratio === '9:16' ? o.aspect_ratio : '1:1',
    quality: o.quality === 'low' || o.quality === 'medium' || o.quality === 'auto' ? o.quality : 'high',
    ...(o.duration_s === 5 || o.duration_s === 10 || o.duration_s === 15 ? { duration_s: o.duration_s } : {}),
    ...(o.resolution === '720p' || o.resolution === '1080p' ? { resolution: o.resolution } : {}),
    ...(typeof o.voice_ref === 'string' && o.voice_ref.trim() ? { voice_ref: o.voice_ref.trim() } : {}),
    ...(o.audio_format === 'mp3' || o.audio_format === 'wav' ? { audio_format: o.audio_format } : {}),
    reference_uris: Array.isArray(o.reference_uris) ? o.reference_uris.filter((x): x is string => typeof x === 'string') : [],
    ...(typeof o.bot_ref === 'string' ? { bot_ref: o.bot_ref } : {}),
    ...(typeof o.team_ref === 'string' ? { team_ref: o.team_ref } : {}),
    ...(typeof o.run_ref === 'string' ? { run_ref: o.run_ref } : {}),
    ...(sb
      ? {
          scaena_binding: {
            project_ref: String(sb.project_ref ?? ''),
            episode_ref: String(sb.episode_ref ?? ''),
            shot_ref: String(sb.shot_ref ?? ''),
            character_anchor_refs: Array.isArray(sb.character_anchor_refs) ? sb.character_anchor_refs.filter((x): x is string => typeof x === 'string') : [],
            ...(typeof sb.sonora_audio_ref === 'string' ? { sonora_audio_ref: sb.sonora_audio_ref } : {}),
            scaena_operation_ref: String(sb.scaena_operation_ref ?? ''),
            solocut_bundle_ref: String(sb.solocut_bundle_ref ?? ''),
          },
        }
      : {}),
    candidates,
    artifact_refs: Array.isArray(o.artifact_refs) ? o.artifact_refs.filter((x): x is string => typeof x === 'string') : [],
    credits_charged: typeof o.credits_charged === 'number' ? o.credits_charged : 0,
    receipt_ref: String(o.receipt_ref ?? ''),
    revision: typeof o.revision === 'number' ? o.revision : 1,
    created_at: String(o.created_at ?? ''),
    updated_at: String(o.updated_at ?? ''),
  }
}

export function normalizeCrewSession(raw: unknown): CrewSessionView {
  const o = rec(raw)
  const anchors: CrewAnchorSlotView[] = Array.isArray(o.character_anchors)
    ? o.character_anchors.map((a, idx) => {
        const ar = rec(a)
        return {
          anchor_id: typeof ar.anchor_id === 'string' ? ar.anchor_id : `anchor_${idx + 1}`,
          name: String(ar.name ?? ''),
          role: ar.role === 'supporting' || ar.role === 'location' ? ar.role : 'lead',
          ...(typeof ar.reference_uri === 'string' ? { reference_uri: ar.reference_uri } : {}),
          frozen: ar.frozen === true,
          ...(typeof ar.frozen_at === 'string' ? { frozen_at: ar.frozen_at } : {}),
        }
      })
    : []
  const shots: CrewShotSlotView[] = Array.isArray(o.shots)
    ? o.shots.map((s, idx) => {
        const sr = rec(s)
        const sl = rec(sr.slot_revisions)
        return {
          shot_id: typeof sr.shot_id === 'string' ? sr.shot_id : `shot_${idx + 1}`,
          order: typeof sr.order === 'number' ? sr.order : idx + 1,
          beat_title: String(sr.beat_title ?? ''),
          dialogue: String(sr.dialogue ?? ''),
          camera_note: String(sr.camera_note ?? ''),
          character_anchor_ids: Array.isArray(sr.character_anchor_ids) ? sr.character_anchor_ids.filter((x): x is string => typeof x === 'string') : [],
          ...(typeof sr.still_artifact_ref === 'string' ? { still_artifact_ref: sr.still_artifact_ref } : {}),
          ...(typeof sr.video_artifact_ref === 'string' ? { video_artifact_ref: sr.video_artifact_ref } : {}),
          ...(typeof sr.audio_artifact_ref === 'string' ? { audio_artifact_ref: sr.audio_artifact_ref } : {}),
          ...(typeof sr.media_job_ref === 'string' ? { media_job_ref: sr.media_job_ref } : {}),
          status: sr.status === 'still_ready' || sr.status === 'video_ready' ? sr.status : 'draft',
          revision: typeof sr.revision === 'number' ? sr.revision : 1,
          slot_revisions: {
            still_frame: typeof sl.still_frame === 'number' ? sl.still_frame : 1,
            video_clip: typeof sl.video_clip === 'number' ? sl.video_clip : 1,
            voiceover: typeof sl.voiceover === 'number' ? sl.voiceover : 1,
            dialogue: typeof sl.dialogue === 'number' ? sl.dialogue : 1,
          },
        }
      })
    : []
  const beats: CrewBeatView[] = Array.isArray(o.beats)
    ? o.beats.map((b, idx) => {
        const br = rec(b)
        return {
          beat_id: typeof br.beat_id === 'string' ? br.beat_id : `beat_${idx + 1}`,
          title: String(br.title ?? ''),
          summary: String(br.summary ?? ''),
          status: br.status === 'drafted' || br.status === 'accepted' ? br.status : 'planned',
        }
      })
    : []
  const scenarioId: LaresScenarioId =
    o.scenario_id === 'lares-scenario-screenplay' || o.scenario_id === 'lares-scenario-office-autopilot'
      ? o.scenario_id
      : 'lares-scenario-manga-drama'
  const playbookId: CrewSessionView['playbook_id'] =
    o.playbook_id === 'script-writers-room' || o.playbook_id === 'executive-office-loop'
      ? o.playbook_id
      : 'manga-drama-crew'
  return {
    schema: 'assistant.crew_session.v1',
    session_ref: String(o.session_ref ?? ''),
    scenario_id: scenarioId,
    playbook_id: playbookId,
    title: String(o.title ?? ''),
    ...(o.thread_kind === 'bot' || o.thread_kind === 'team' ? { thread_kind: o.thread_kind } : {}),
    ...(typeof o.thread_ref === 'string' ? { thread_ref: o.thread_ref } : {}),
    ...(typeof o.space_ref === 'string' ? { space_ref: o.space_ref } : {}),
    project_ref: String(o.project_ref ?? ''),
    episode_ref: String(o.episode_ref ?? ''),
    status: o.status === 'completed' ? 'completed' : 'active',
    character_anchors: anchors,
    shots,
    beats,
    ...(typeof o.solocut_bundle_ref === 'string' ? { solocut_bundle_ref: o.solocut_bundle_ref } : {}),
    ...(typeof o.redacted_preview === 'string' ? { redacted_preview: o.redacted_preview } : {}),
    revision: typeof o.revision === 'number' ? o.revision : 1,
    created_at: String(o.created_at ?? ''),
    updated_at: String(o.updated_at ?? ''),
  }
}

export function normalizeProactiveDraft(raw: unknown): ProactiveDraftView {
  const o = rec(raw)
  return {
    schema: 'assistant.proactive_draft.v1',
    draft_ref: String(o.draft_ref ?? o.ref ?? ''),
    bot_ref: String(o.bot_ref ?? ''),
    ...(typeof o.space_ref === 'string' ? { space_ref: o.space_ref } : {}),
    trigger_kind:
      o.trigger_kind === 'unsettled_observation' || o.trigger_kind === 'watcher_signal'
        ? o.trigger_kind
        : 'commitment_due',
    source_ref: String(o.source_ref ?? ''),
    title: String(o.title ?? ''),
    proposed_message: String(o.proposed_message ?? ''),
    suggested_action:
      o.suggested_action === 'convert_to_todo' || o.suggested_action === 'send_brief'
        ? o.suggested_action
        : 'dispatch_followup_run',
    status: o.status === 'accepted' || o.status === 'dismissed' ? o.status : 'pending',
    revision: typeof o.revision === 'number' ? o.revision : 1,
    created_at: String(o.created_at ?? ''),
    updated_at: String(o.updated_at ?? ''),
  }
}

export function normalizeSkillifyResult(raw: unknown): SkillifyResultView {
  const o = rec(raw)
  return {
    schema: 'assistant.skillify_result.v1',
    replayed: o.replayed === true,
    title: String(o.title ?? ''),
    skill_markdown: String(o.skill_markdown ?? ''),
    steps: Array.isArray(o.steps) ? o.steps.filter((x): x is string => typeof x === 'string') : [],
    manifest_digest: String(o.manifest_digest ?? ''),
    executable_code: false,
    ...(typeof o.prompt_app_ref === 'string' ? { prompt_app_ref: o.prompt_app_ref } : {}),
    ...(typeof o.taste_rule_ref === 'string' ? { taste_rule_ref: o.taste_rule_ref } : {}),
  }
}

function parseEcoState(v: unknown): EcosystemReadinessState {
  return v === 'ready' || v === 'configured_gateway' ? v : 'optional_cli_missing'
}

export function normalizeAmbientHud(raw: unknown): AmbientHudView {
  const o = rec(raw)
  const g = rec(o.grounding)
  const b = rec(o.budget_and_credits)
  const p = rec(o.agent_team_pulse)
  const e = rec(o.ecosystem_readiness)
  return {
    grounding: {
      active_memory_count: typeof g.active_memory_count === 'number' ? g.active_memory_count : 0,
      temporal_fact_count: typeof g.temporal_fact_count === 'number' ? g.temporal_fact_count : 0,
      contested_fact_count: typeof g.contested_fact_count === 'number' ? g.contested_fact_count : 0,
      pinax_linked: g.pinax_linked === true,
    },
    budget_and_credits: {
      billing_mode: parseEnum(LARES_BILLING_MODES, b.billing_mode, 'self_hosted_byok'),
      tier: parseEnum(LARES_CLOUD_TIERS, b.tier, 'free'),
      available_credits: parseNullableNumber(b.available_credits),
      space_remaining_units: parseNullableNumber(b.space_remaining_units),
      settled_spend_usd: parseNullableNumber(b.settled_spend_usd),
    },
    agent_team_pulse: {
      active_runs: typeof p.active_runs === 'number' ? p.active_runs : 0,
      max_depth_active: typeof p.max_depth_active === 'number' ? p.max_depth_active : 0,
      waiting_approvals: typeof p.waiting_approvals === 'number' ? p.waiting_approvals : 0,
      unknown_reconcile_runs: typeof p.unknown_reconcile_runs === 'number' ? p.unknown_reconcile_runs : 0,
      auto_turn_cap: typeof p.auto_turn_cap === 'number' ? p.auto_turn_cap : 4,
    },
    ecosystem_readiness: Object.fromEntries(
      ECOSYSTEM_READINESS_KEYS.map((k) => [k, parseEcoState(e[k])]),
    ) as Record<EcosystemReadinessKey, EcosystemReadinessState>,
  }
}

export function normalizeHostedWebApp(raw: unknown): HostedWebAppView {
  const o = rec(raw)
  const env = rec(o.post_message_envelope)
  const dataFeed = rec(o.data_feed)
  // 安全红线：若后端或外部篡改携带 allow-same-origin，前端强制剥离并清空 HTML
  const unsafeOrigin =
    o.allow_same_origin === true ||
    (typeof o.iframe_sandbox === 'string' && o.iframe_sandbox.includes('allow-same-origin'))
  return {
    schema: 'assistant.hosted_webapp.v1',
    site_ref: String(o.site_ref ?? ''),
    thread_key: String(o.thread_key ?? ''),
    title: String(o.title ?? '动态数据看板'),
    state: o.state === 'archived' ? 'archived' : 'active',
    iframe_sandbox: 'allow-scripts',
    allow_same_origin: false,
    compiled_html: unsafeOrigin ? '' : String(o.compiled_html ?? ''),
    data_feed: dataFeed,
    post_message_envelope: {
      channel: 'lares:data-feed',
      payload: Object.keys(rec(env.payload)).length > 0 ? rec(env.payload) : dataFeed,
    },
    bundle_digest: String(o.bundle_digest ?? ''),
    ...(typeof o.redacted_preview === 'string' ? { redacted_preview: o.redacted_preview } : {}),
    created_at: String(o.created_at ?? ''),
    updated_at: String(o.updated_at ?? ''),
  }
}

export function normalizeThreadPaneDeck(raw: unknown): ThreadPaneDeckView {
  const o = rec(raw)
  const th = rec(o.thread)
  const kind: 'bot' | 'team' = th.kind === 'team' ? 'team' : 'bot'
  const ref = String(th.ref ?? '')
  const available = Array.isArray(o.available_panes)
    ? o.available_panes.filter((x): x is LaresPaneDeckKind => typeof x === 'string' && (LARES_PANE_DECK_KINDS as readonly string[]).includes(x))
    : [...LARES_PANE_DECK_KINDS]
  const mounted = rec(o.mounted_pane)
  return {
    schema: 'assistant.pane_deck.v1',
    thread: { kind, ref, key: typeof th.key === 'string' && th.key ? th.key : `${kind}:${ref}` },
    recommended_pane: parseEnum(LARES_PANE_DECK_KINDS, o.recommended_pane, 'bot_profile_compact'),
    available_panes: available.length ? available : [...LARES_PANE_DECK_KINDS],
    mounted_pane: mounted,
    ambient_hud: normalizeAmbientHud(o.ambient_hud),
    locked: o.locked === true,
  }
}

export function normalizeScenarioMatrix(raw: unknown): ScenarioMatrixView[] {
  const o = rec(raw)
  const arr = Array.isArray(o.scenarios) ? o.scenarios : Array.isArray(raw) ? raw : []
  return arr.map((item) => {
    const r = rec(item)
    const scenarioId: LaresScenarioId =
      r.scenario_id === 'lares-scenario-screenplay' || r.scenario_id === 'lares-scenario-office-autopilot'
        ? r.scenario_id
        : 'lares-scenario-manga-drama'
    const playbookId: ScenarioMatrixView['playbook_id'] =
      r.playbook_id === 'script-writers-room' || r.playbook_id === 'executive-office-loop'
        ? r.playbook_id
        : 'manga-drama-crew'
    const pane: ScenarioMatrixView['recommended_pane'] =
      r.recommended_pane === 'script_outline_diff' || r.recommended_pane === 'live_webapp_sandbox'
        ? r.recommended_pane
        : 'storyboard_cast'
    return {
      scenario_id: scenarioId,
      readiness: r.readiness === 'exploratory' || r.readiness === 'mature' ? r.readiness : 'first-support',
      playbook_id: playbookId,
      recommended_pane: pane,
      target_user: String(r.target_user ?? ''),
      job_to_be_done: String(r.job_to_be_done ?? ''),
      paid_hypothesis: String(r.paid_hypothesis ?? ''),
      required_artifacts: Array.isArray(r.required_artifacts) ? r.required_artifacts.filter((x): x is string => typeof x === 'string') : [],
      gate_checks: Array.isArray(r.gate_checks) ? r.gate_checks.filter((x): x is string => typeof x === 'string') : [],
      review_evidence: Array.isArray(r.review_evidence) ? r.review_evidence.filter((x): x is string => typeof x === 'string') : [],
      export_or_handoff: Array.isArray(r.export_or_handoff) ? r.export_or_handoff.filter((x): x is string => typeof x === 'string') : [],
    }
  })
}
