import { z } from 'zod'

// ---------------------------------------------------------------- Constants & Routes

export const GEMINI_DECISION_MODEL = 'gemini-decision-1' as const
export const GEMINI_DECISIONS_MAX_QUESTIONS = 1000 as const
export const GEMINI_DECISIONS_MAX_CRITERIA = 255 as const
export const GEMINI_DECISIONS_INPUT_PRICE_PER_M_USD = 0.1 as const

export const DECISION_EVALUATION_SCHEMA = 'lares.gemini_decision_eval.v1' as const
export const DECISION_STATUS_SCHEMA = 'lares.gemini_decision_status.v1' as const
export const VIDEO_CUT_PLAN_SCHEMA = 'lares.video_cut_plan.v1' as const
export const VIDEO_CUT_PRESETS_SCHEMA = 'lares.video_decision_presets.v1' as const

export const GEMINI_DECISIONS_API = {
  status: '/v1/decisions/status',
  evaluate: '/v1/decisions/evaluate',
} as const

export const VIDEO_DECISIONS_API = {
  presets: '/v1/media/video-decisions/presets',
  list: '/v1/media/video-decisions',
  analyze: '/v1/media/video-decisions/analyze',
  detail: (planRef: string) => `/v1/media/video-decisions/${encodeURIComponent(planRef)}`,
  ruling: (planRef: string) => `/v1/media/video-decisions/${encodeURIComponent(planRef)}/ruling`,
  execute: (planRef: string) => `/v1/media/video-decisions/${encodeURIComponent(planRef)}/execute`,
  reconcile: (planRef: string) => `/v1/media/video-decisions/${encodeURIComponent(planRef)}/reconcile`,
} as const

// ---------------------------------------------------------------- Layer 1: Gemini Decisions API Contracts

const CriteriaMapSchema = z
  .record(z.string().min(1), z.string().min(1))
  .refine(
    (map) => {
      const count = Object.keys(map).length
      return count >= 2 && count <= GEMINI_DECISIONS_MAX_CRITERIA
    },
    { message: `criteria must contain between 2 and ${GEMINI_DECISIONS_MAX_CRITERIA} options` },
  )

export const DecisionQuestionNoulSchema = z.object({
  type: z.literal('noul'),
  instructions: z.string().min(1),
})
export type DecisionQuestionNoul = z.infer<typeof DecisionQuestionNoulSchema>

export const DecisionQuestionChoiceSchema = z.object({
  type: z.literal('choice'),
  instructions: z.string().min(1),
  criteria: CriteriaMapSchema,
})
export type DecisionQuestionChoice = z.infer<typeof DecisionQuestionChoiceSchema>

export const DecisionQuestionScoreSchema = z.object({
  type: z.literal('score'),
  instructions: z.string().min(1),
  criteria: CriteriaMapSchema,
})
export type DecisionQuestionScore = z.infer<typeof DecisionQuestionScoreSchema>

export const DecisionQuestionSchema = z.discriminatedUnion('type', [
  DecisionQuestionNoulSchema,
  DecisionQuestionChoiceSchema,
  DecisionQuestionScoreSchema,
])
export type DecisionQuestion = z.infer<typeof DecisionQuestionSchema>

export const DecisionQuestionsMapSchema = z
  .record(z.string().min(1), DecisionQuestionSchema)
  .refine(
    (map) => {
      const count = Object.keys(map).length
      return count >= 1 && count <= GEMINI_DECISIONS_MAX_QUESTIONS
    },
    { message: `questions must contain between 1 and ${GEMINI_DECISIONS_MAX_QUESTIONS} entries` },
  )
export type DecisionQuestionsMap = z.infer<typeof DecisionQuestionsMapSchema>

export const DecisionVideoMetadataSchema = z.object({
  fps: z.number().positive().max(30).optional(),
  start_offset: z.string().min(1).optional(),
  end_offset: z.string().min(1).optional(),
})
export type DecisionVideoMetadata = z.infer<typeof DecisionVideoMetadataSchema>

export const DecisionInputPartSchema = z.union([
  z.object({
    type: z.literal('text'),
    text: z.string().min(1),
  }),
  z.object({
    type: z.literal('inline_data'),
    mime_type: z.string().min(1),
    data_base64: z.string().min(1),
    video_metadata: DecisionVideoMetadataSchema.optional(),
  }),
  z.object({
    type: z.literal('file_uri'),
    mime_type: z.string().min(1),
    file_uri: z.string().min(1),
    video_metadata: DecisionVideoMetadataSchema.optional(),
  }),
  z.object({
    type: z.literal('artifact_ref'),
    artifact_ref: z.string().min(1),
    video_metadata: DecisionVideoMetadataSchema.optional(),
  }),
])
export type DecisionInputPart = z.infer<typeof DecisionInputPartSchema>

export const DecisionEvaluateRequestSchema = z.object({
  model: z.string().min(1).default(GEMINI_DECISION_MODEL).optional(),
  input: z.union([z.string().min(1), z.array(DecisionInputPartSchema).min(1)]),
  questions: DecisionQuestionsMapSchema,
  bot_ref: z.string().min(1).optional(),
  team_ref: z.string().min(1).optional(),
  run_ref: z.string().min(1).optional(),
})
export type DecisionEvaluateRequest = z.infer<typeof DecisionEvaluateRequestSchema>

export const DecisionResultNoulSchema = z.object({
  type: z.literal('noul'),
  noul: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
})

export const DecisionResultChoiceSchema = z.object({
  type: z.literal('choice'),
  choice: z.string().min(1),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
  confidence: z.number().min(0).max(1),
})

export const DecisionResultScoreSchema = z.object({
  type: z.literal('score'),
  score: z.number(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
  legend: z.record(z.string(), z.string()).optional(),
  confidence: z.number().min(0).max(1),
})

export const DecisionResultItemSchema = z.discriminatedUnion('type', [
  DecisionResultNoulSchema,
  DecisionResultChoiceSchema,
  DecisionResultScoreSchema,
])
export type DecisionResultItem = z.infer<typeof DecisionResultItemSchema>

export const DecisionUsageMetadataSchema = z.object({
  prompt_token_count: z.number().int().nonnegative(),
  candidates_token_count: z.number().int().nonnegative().default(0),
  total_token_count: z.number().int().nonnegative(),
  estimated_cost_usd: z.number().nonnegative().optional(),
})
export type DecisionUsageMetadata = z.infer<typeof DecisionUsageMetadataSchema>

export const DecisionEvaluateResponseSchema = z.object({
  schema: z.literal(DECISION_EVALUATION_SCHEMA),
  model: z.string().min(1),
  outcome: z.enum(['ok', 'unknown']),
  results: z.record(z.string(), DecisionResultItemSchema),
  usage: DecisionUsageMetadataSchema,
  batches: z.number().int().positive(),
  latency_ms: z.number().nonnegative(),
  created_at: z.string().min(1),
})
export type DecisionEvaluateResponse = z.infer<typeof DecisionEvaluateResponseSchema>

export const DecisionStatusResponseSchema = z.object({
  schema: z.literal(DECISION_STATUS_SCHEMA),
  ready: z.boolean(),
  model: z.string().min(1),
  source: z.enum(['byok_google', 'env_gemini', 'unconfigured']),
  key_hint: z.string().nullable(),
  base_url: z.string().min(1),
  max_questions_per_pass: z.number().int().positive(),
  input_price_per_m_usd: z.number().nonnegative(),
  output_tokens_billed: z.literal(0),
  vertical_media_enabled: z.boolean(),
  editroom_mcp_connected: z.boolean(),
  ffmpeg_available: z.boolean(),
})
export type DecisionStatusResponse = z.infer<typeof DecisionStatusResponseSchema>

// ---------------------------------------------------------------- Layer 2: Video Decision Editing Contracts

export const VIDEO_DECISION_PRESET_IDS = [
  'talking_head_tight',
  'short_form_retention',
  'vlog_highlights',
  'custom',
] as const
export const VideoDecisionPresetIdSchema = z.enum(VIDEO_DECISION_PRESET_IDS)
export type VideoDecisionPresetId = z.infer<typeof VideoDecisionPresetIdSchema>

export const VideoDecisionPresetSpecSchema = z.object({
  id: VideoDecisionPresetIdSchema,
  name: z.string().min(1),
  tagline: z.string().min(1),
  description: z.string().min(1),
  default_confidence_threshold: z.number().min(0.5).max(0.99),
  questions_per_segment: z.number().int().positive(),
  max_segments_per_batch: z.number().int().positive(),
  target_shape: z.enum(['original', 'vertical', 'square', 'portrait']),
  target_loudness_lufs: z.number(),
  rubric_keys: z.array(z.string().min(1)),
})
export type VideoDecisionPresetSpec = z.infer<typeof VideoDecisionPresetSpecSchema>

export const VideoDecisionPresetsResponseSchema = z.object({
  schema: z.literal(VIDEO_CUT_PRESETS_SCHEMA),
  presets: z.array(VideoDecisionPresetSpecSchema),
})
export type VideoDecisionPresetsResponse = z.infer<typeof VideoDecisionPresetsResponseSchema>

export const VideoSourceInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('local_file'),
    path: z.string().min(1),
    title: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('editroom_project'),
    asset_ids: z.array(z.string().min(1)).optional(),
    project_title: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('artifact_ref'),
    artifact_ref: z.string().min(1),
  }),
])
export type VideoSourceInput = z.infer<typeof VideoSourceInputSchema>

export const VideoCutZoneSchema = z.enum(['auto_keep', 'needs_you', 'auto_cut'])
export type VideoCutZone = z.infer<typeof VideoCutZoneSchema>

export const VideoCutActionSchema = z.enum(['keep', 'cut', 'hook', 'broll'])
export type VideoCutAction = z.infer<typeof VideoCutActionSchema>

export const VideoTransitionKindSchema = z.enum(['none', 'dissolve', 'dipToBlack', 'wipe'])
export type VideoTransitionKind = z.infer<typeof VideoTransitionKindSchema>

export const VideoSpeedHintSchema = z.enum(['normal_1x', 'slowmo_0_5x', 'ramp_fast_2x'])
export type VideoSpeedHint = z.infer<typeof VideoSpeedHintSchema>

export const VideoCutEditHintsSchema = z.object({
  transition: VideoTransitionKindSchema.optional(),
  speed_hint: VideoSpeedHintSchema.optional(),
  caption_emphasis: z.boolean().optional(),
  grade_look: z.string().min(1).optional(),
  trim_in_offset_s: z.number().optional(),
  trim_out_offset_s: z.number().optional(),
})
export type VideoCutEditHints = z.infer<typeof VideoCutEditHintsSchema>

export const VideoSegmentCandidateSchema = z.object({
  segment_id: z.string().min(1),
  index: z.number().int().nonnegative(),
  source_ref: z.string().min(1),
  asset_id: z.string().min(1).optional(),
  start_s: z.number().nonnegative(),
  end_s: z.number().positive(),
  duration_s: z.number().positive(),
  transcript_excerpt: z.string().optional(),
  thumbnail_url: z.string().optional(),
  thumbnail_artifact_ref: z.string().optional(),
  pre_metrics: z
    .object({
      silence_ratio: z.number().min(0).max(1).optional(),
      scene_score: z.number().min(0).max(1).optional(),
      editroom_moment_score: z.number().min(0).max(1).optional(),
    })
    .optional(),
})
export type VideoSegmentCandidate = z.infer<typeof VideoSegmentCandidateSchema>

export const VideoCutDecisionItemSchema = VideoSegmentCandidateSchema.extend({
  zone: VideoCutZoneSchema,
  effective_action: VideoCutActionSchema,
  human_override: VideoCutActionSchema.optional(),
  human_note: z.string().optional(),
  order_index: z.number().int().nonnegative(),
  keep_prob: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  shot_role: z.string().min(1),
  reason: z.string(),
  scores: z.object({
    hook_power: z.number().min(0).max(5).optional(),
    visual_craft: z.number().min(0).max(5).optional(),
    pacing_energy: z.number().min(0).max(5).optional(),
    narrative_value: z.number().min(0).max(5).optional(),
  }),
  flags: z.object({
    is_dead_air: z.boolean().optional(),
    is_technical_reject: z.boolean().optional(),
    is_hook_candidate: z.boolean().optional(),
    conflict_detected: z.boolean().optional(),
  }),
  edit_hints: VideoCutEditHintsSchema.optional(),
  zoom_rescored: z.boolean().default(false),
  raw_results: z.record(z.string(), DecisionResultItemSchema).optional(),
})
export type VideoCutDecisionItem = z.infer<typeof VideoCutDecisionItemSchema>

export const VIDEO_CUT_EXECUTION_TARGETS = [
  'editroom_mcp',
  'ffmpeg_mp4',
  'fcpxml',
  'edl',
] as const
export const VideoCutExecutionTargetSchema = z.enum(VIDEO_CUT_EXECUTION_TARGETS)
export type VideoCutExecutionTarget = z.infer<typeof VideoCutExecutionTargetSchema>

export const VideoCutExecutionReceiptSchema = z.object({
  execution_ref: z.string().min(1),
  target: VideoCutExecutionTargetSchema,
  status: z.enum(['succeeded', 'failed', 'unknown']),
  idempotency_key: z.string().min(1),
  applied_clip_ids: z.array(z.string()).default([]),
  output_artifact_ref: z.string().optional(),
  output_path: z.string().optional(),
  fcpxml_content: z.string().optional(),
  edl_content: z.string().optional(),
  undo_hint: z.string().optional(),
  reconcile_required: z.boolean().default(false),
  error_code: z.string().optional(),
  error_message: z.string().optional(),
  executed_at: z.string().min(1),
})
export type VideoCutExecutionReceipt = z.infer<typeof VideoCutExecutionReceiptSchema>

export const VideoCutPlanSummarySchema = z.object({
  total_segments: z.number().int().nonnegative(),
  auto_keep_count: z.number().int().nonnegative(),
  needs_you_count: z.number().int().nonnegative(),
  auto_cut_count: z.number().int().nonnegative(),
  zoom_rescored_count: z.number().int().nonnegative(),
  source_duration_s: z.number().nonnegative(),
  kept_duration_s: z.number().nonnegative(),
  reduction_pct: z.number().min(0).max(100),
  estimated_input_tokens: z.number().int().nonnegative(),
  estimated_output_tokens: z.literal(0),
  estimated_cost_usd: z.number().nonnegative(),
})
export type VideoCutPlanSummary = z.infer<typeof VideoCutPlanSummarySchema>

export const VIDEO_CUT_PLAN_STATUSES = [
  'draft',
  'needs_ruling',
  'ready',
  'executing',
  'executed',
  'unknown',
  'failed',
] as const
export const VideoCutPlanStatusSchema = z.enum(VIDEO_CUT_PLAN_STATUSES)
export type VideoCutPlanStatus = z.infer<typeof VideoCutPlanStatusSchema>

export const VideoCutPlanSchema = z.object({
  schema: z.literal(VIDEO_CUT_PLAN_SCHEMA),
  plan_ref: z.string().min(1),
  owner_ref: z.string().min(1),
  title: z.string().min(1),
  source: VideoSourceInputSchema,
  preset_id: VideoDecisionPresetIdSchema,
  status: VideoCutPlanStatusSchema,
  confidence_threshold: z.number().min(0.5).max(0.99),
  model: z.string().min(1),
  version: z.number().int().positive(),
  summary: VideoCutPlanSummarySchema,
  segments: z.array(VideoCutDecisionItemSchema),
  inbox_triage_ref: z.string().optional(),
  bot_ref: z.string().optional(),
  team_ref: z.string().optional(),
  execution_receipts: z.array(VideoCutExecutionReceiptSchema).default([]),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
})
export type VideoCutPlan = z.infer<typeof VideoCutPlanSchema>

export const VideoCutPlanListResponseSchema = z.object({
  items: z.array(VideoCutPlanSchema),
  total: z.number().int().nonnegative(),
})
export type VideoCutPlanListResponse = z.infer<typeof VideoCutPlanListResponseSchema>

export const VideoCutAnalyzeRequestSchema = z.object({
  source: VideoSourceInputSchema,
  preset_id: VideoDecisionPresetIdSchema.default('short_form_retention'),
  title: z.string().min(1).optional(),
  confidence_threshold: z.number().min(0.5).max(0.99).default(0.85).optional(),
  proxy_fps: z.number().min(0.5).max(6).default(1.5).optional(),
  enable_zoom_rescore: z.boolean().default(true).optional(),
  max_zoom_rescore_segments: z.number().int().min(0).max(24).default(12).optional(),
  custom_rubric: z.record(z.string().min(1), DecisionQuestionSchema).optional(),
  bubble_to_inbox: z.boolean().default(true).optional(),
  bot_ref: z.string().min(1).optional(),
  team_ref: z.string().min(1).optional(),
})
export type VideoCutAnalyzeRequest = z.infer<typeof VideoCutAnalyzeRequestSchema>

export const VideoCutRulingItemSchema = z.object({
  segment_id: z.string().min(1),
  action: VideoCutActionSchema,
  order_index: z.number().int().nonnegative().optional(),
  note: z.string().max(400).optional(),
})
export type VideoCutRulingItem = z.infer<typeof VideoCutRulingItemSchema>

export const VideoCutRulingRequestSchema = z.object({
  rulings: z.array(VideoCutRulingItemSchema).min(1),
  confidence_threshold: z.number().min(0.5).max(0.99).optional(),
})
export type VideoCutRulingRequest = z.infer<typeof VideoCutRulingRequestSchema>

export const VideoCutExecuteRequestSchema = z.object({
  target: VideoCutExecutionTargetSchema,
  confirmed: z.boolean(),
  approval_digest: z.string().min(1).optional(),
  include_captions: z.boolean().default(true).optional(),
  include_transitions: z.boolean().default(true).optional(),
  include_speed_ramps: z.boolean().default(true).optional(),
  include_grade: z.boolean().default(false).optional(),
  export_after_edit: z.boolean().default(false).optional(),
  shape: z.enum(['original', 'vertical', 'square', 'portrait']).optional(),
  loudness_lufs: z.number().min(-24).max(-9).optional(),
})
export type VideoCutExecuteRequest = z.infer<typeof VideoCutExecuteRequestSchema>
