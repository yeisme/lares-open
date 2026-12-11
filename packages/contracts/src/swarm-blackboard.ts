import { z } from 'zod'

export const SWARM_SITUATIONAL_BRIEF_SCHEMA = 'assistant.swarm_situational_brief.v1' as const
export const SWARM_VIEW_SCHEMA = 'assistant.swarm_view.v1' as const
export const SWARM_BOARD_POST_SCHEMA = 'assistant.swarm_board_post.v1' as const

export const SWARM_WORKER_STATUS_LIGHTS = ['working', 'waiting', 'blocked', 'paused', 'failed', 'idle'] as const
export const SwarmWorkerStatusLightSchema = z.enum(SWARM_WORKER_STATUS_LIGHTS)
export type SwarmWorkerStatusLight = z.infer<typeof SwarmWorkerStatusLightSchema>

export const HandoffProposalSchema = z.object({
  handoff_ref: z.string().min(1),
  mode: z.enum(['continue', 'handoff', 'escalate']),
  from_bot_ref: z.string().min(1),
  to_kind: z.enum(['bot', 'team']),
  to_ref: z.string().min(1),
  summary: z.string(),
  state: z.enum(['pending', 'accepted', 'declined']),
  created_at: z.string(),
  updated_at: z.string(),
})
export type HandoffProposal = z.infer<typeof HandoffProposalSchema>

export const SwarmGoalProjectionSchema = z.object({
  goal_ref: z.string().min(1),
  title: z.string(),
  status: z.string(),
  success_criteria: z.string(),
  has_completion_evidence: z.boolean(),
  completion_evidence_count: z.number().int().nonnegative(),
})
export type SwarmGoalProjection = z.infer<typeof SwarmGoalProjectionSchema>

export const SwarmWorkerWorktreeProjectionSchema = z.object({
  worktree_ref: z.string(),
  branch: z.string(),
  base_branch: z.string(),
  path_label: z.string(),
  lease_status: z.string(),
  ahead_count: z.number().int(),
  behind_count: z.number().int(),
  dirty_file_count: z.number().int(),
})
export type SwarmWorkerWorktreeProjection = z.infer<typeof SwarmWorkerWorktreeProjectionSchema>

export const SwarmWorkerProjectionSchema = z.object({
  worker_ref: z.string().min(1),
  handle: z.string(),
  display_name: z.string(),
  kind: z.enum(['bot', 'herdr_agent']),
  role: z.enum(['lead', 'member', 'reviewer']),
  model_ref: z.string().nullable(),
  status_light: SwarmWorkerStatusLightSchema,
  active_run_ref: z.string().nullable(),
  worktree: SwarmWorkerWorktreeProjectionSchema.nullable(),
  duration_ms: z.number().nonnegative(),
  tokens: z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cached: z.number().nonnegative(),
    total: z.number().nonnegative(),
  }),
  /** Strictly null when unknown; never fabricated as 0. */
  cost_minor: z.number().int().nullable(),
  currency: z.string().nullable(),
  last_activity_at: z.string().nullable(),
})
export type SwarmWorkerProjection = z.infer<typeof SwarmWorkerProjectionSchema>

export const SwarmWorkGroupProjectionSchema = z.object({
  group_id: z.string().min(1),
  title: z.string(),
  status: z.enum(['running', 'waiting', 'completed', 'failed', 'idle']),
  worker_refs: z.array(z.string()),
  run_refs: z.array(z.string()),
  depends_on: z.array(z.string()),
  progress: z.object({
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
})
export type SwarmWorkGroupProjection = z.infer<typeof SwarmWorkGroupProjectionSchema>

export const SwarmBoardMessageProjectionSchema = z.object({
  seq: z.number().int().positive(),
  seq_label: z.string(),
  message_ref: z.string().min(1),
  author: z.object({
    kind: z.enum(['user', 'bot', 'system', 'external']),
    ref: z.string().nullable(),
    display_name: z.string(),
  }),
  body: z.string(),
  mentions: z.array(z.string()),
  is_broadcast: z.boolean(),
  is_done: z.boolean(),
  attachments: z.array(z.string()),
  created_at: z.string(),
})
export type SwarmBoardMessageProjection = z.infer<typeof SwarmBoardMessageProjectionSchema>

export const SwarmArtifactTimelineItemSchema = z.object({
  artifact_ref: z.string().min(1),
  kind: z.string(),
  title: z.string(),
  mime: z.string(),
  size_bytes: z.number().nonnegative(),
  worker_ref: z.string().nullable(),
  run_ref: z.string().nullable(),
  thumb_path: z.string().nullable(),
  content_path: z.string(),
  is_visual: z.boolean(),
  created_at: z.string(),
})
export type SwarmArtifactTimelineItem = z.infer<typeof SwarmArtifactTimelineItemSchema>

export const SwarmBoardOrchestrationStateSchema = z.object({
  status: z.enum(['idle', 'active', 'suspended_for_ruling']),
  consecutive_auto_turns: z.number().int().nonnegative(),
  max_auto_turns: z.number().int().min(1).max(6),
  ruling_ref: z.string().nullable().optional(),
})
export type SwarmBoardOrchestrationState = z.infer<typeof SwarmBoardOrchestrationStateSchema>

export const SwarmViewProjectionSchema = z.object({
  schema: z.literal(SWARM_VIEW_SCHEMA),
  team_ref: z.string().min(1),
  display_name: z.string(),
  purpose: z.string(),
  state: z.enum(['active', 'paused', 'archived']),
  collaboration_mode: z.string().nullable(),
  playbook_id: z.string().nullable(),
  group_ref: z.string().nullable().optional(),
  generated_at: z.string(),
  goal: SwarmGoalProjectionSchema.nullable(),
  workers: z.array(SwarmWorkerProjectionSchema),
  work_groups: z.array(SwarmWorkGroupProjectionSchema),
  dependencies: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      kind: z.string(),
      status: z.string(),
    }),
  ),
  board_messages: z.array(SwarmBoardMessageProjectionSchema),
  artifact_timeline: z.array(SwarmArtifactTimelineItemSchema),
  orchestration: SwarmBoardOrchestrationStateSchema.optional(),
  summary: z.object({
    worker_count: z.number().int().nonnegative(),
    working_count: z.number().int().nonnegative(),
    waiting_count: z.number().int().nonnegative(),
    blocked_count: z.number().int().nonnegative(),
    board_message_count: z.number().int().nonnegative(),
    artifact_count: z.number().int().nonnegative(),
    total_tokens: z.number().nonnegative(),
    cost_minor: z.number().int().nullable(),
    currency: z.string().nullable(),
  }),
})
export type SwarmViewProjection = z.infer<typeof SwarmViewProjectionSchema>

export const SwarmBoardPostInputSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  author_kind: z.enum(['user', 'bot', 'system']).optional(),
  author_ref: z.string().min(1).max(160).optional(),
  attachments: z.array(z.string().min(1)).max(12).optional(),
  wake_mentions: z.boolean().optional(),
  max_auto_turns: z.number().int().min(1).max(6).optional(),
})
export type SwarmBoardPostInput = z.infer<typeof SwarmBoardPostInputSchema>

export const SwarmBoardResolvedMentionSchema = z.object({
  handle: z.string(),
  worker_ref: z.string().nullable(),
  matched: z.boolean(),
})
export type SwarmBoardResolvedMention = z.infer<typeof SwarmBoardResolvedMentionSchema>

export const SwarmBoardWokenBotSchema = z.object({
  bot_ref: z.string().min(1),
  status: z.enum(['enqueued', 'skipped', 'suspended_for_ruling', 'budget_exceeded']),
  message_ref: z.string().optional(),
  reservation_ref: z.string().optional(),
  reason: z.string().optional(),
})
export type SwarmBoardWokenBot = z.infer<typeof SwarmBoardWokenBotSchema>

export const SwarmBoardPostResultSchema = z.object({
  schema: z.literal(SWARM_BOARD_POST_SCHEMA),
  team_ref: z.string().min(1),
  seq: z.number().int().positive(),
  seq_label: z.string(),
  message: SwarmBoardMessageProjectionSchema,
  resolved_mentions: z.array(SwarmBoardResolvedMentionSchema),
  replayed: z.boolean().optional(),
  woken_bots: z.array(SwarmBoardWokenBotSchema).optional(),
  orchestration: SwarmBoardOrchestrationStateSchema.optional(),
})
export type SwarmBoardPostResult = z.infer<typeof SwarmBoardPostResultSchema>

export const SwarmDelegatedExecutionSchema = z.object({
  run_ref: z.string().min(1),
  status: z.string(),
  reconcile_required: z.boolean(),
  execution_sla: z.record(z.string(), z.unknown()).nullable().optional(),
})
export type SwarmDelegatedExecution = z.infer<typeof SwarmDelegatedExecutionSchema>

export const SwarmSituationalGoalItemSchema = z.object({
  goal_ref: z.string().min(1),
  title: z.string(),
  status: z.string(),
  has_completion_evidence: z.boolean(),
})

export const SwarmSituationalWorkerItemSchema = z.object({
  worker_ref: z.string().min(1),
  handle: z.string(),
  display_name: z.string(),
  kind: z.enum(['bot', 'herdr_agent']),
  role: z.enum(['lead', 'member', 'reviewer']),
  status_light: SwarmWorkerStatusLightSchema,
  active_run_ref: z.string().nullable(),
})

export const SwarmSituationalBoardPostSchema = z.object({
  seq: z.number().int().positive(),
  seq_label: z.string(),
  author_kind: z.string(),
  author_name: z.string(),
  body: z.string(),
  mentions: z.array(z.string()),
  is_done: z.boolean(),
  created_at: z.string(),
})

export const SwarmSituationalTeamItemSchema = z.object({
  team_ref: z.string().min(1),
  display_name: z.string(),
  state: z.string(),
  group_ref: z.string().nullable().optional(),
  goal_ref: z.string().nullable().optional(),
  orchestration_status: z.enum(['idle', 'active', 'suspended_for_ruling']).optional(),
  workers: z.array(SwarmSituationalWorkerItemSchema),
  recent_board_posts: z.array(SwarmSituationalBoardPostSchema),
})

export const SwarmSituationalBriefSchema = z.object({
  schema: z.literal(SWARM_SITUATIONAL_BRIEF_SCHEMA),
  generated_at: z.string(),
  workspace_ref: z.string(),
  compact: z.boolean(),
  device_locked: z.boolean(),
  redacted: z.boolean(),
  token_budget_target: z.number().int().positive(),
  estimated_tokens: z.number().int().nonnegative(),
  viewer: z.object({
    kind: z.enum(['human', 'bot', 'system']),
    ref: z.string(),
    can_read_memory: z.boolean(),
  }),
  active_goals: z.array(SwarmSituationalGoalItemSchema),
  active_teams: z.array(SwarmSituationalTeamItemSchema),
  pending_human_gates: z.object({
    approvals: z.array(
      z.object({
        approval_ref: z.string(),
        kind: z.string(),
        summary: z.string(),
        risk_tier: z.number().int().optional(),
        run_ref: z.string().nullable().optional(),
      }),
    ),
    memory_proposals: z.array(
      z.object({
        proposal_ref: z.string(),
        memory_key: z.string(),
        bot_ref: z.string().nullable(),
        status: z.string(),
      }),
    ),
    rulings: z.array(
      z.object({
        ruling_ref: z.string(),
        scope_ref: z.string(),
        reason: z.string(),
        question: z.string(),
      }),
    ),
    unknown_reconcile: z.array(
      z.object({
        kind: z.enum(['run', 'action_intent', 'reservation']),
        ref: z.string(),
        summary: z.string(),
      }),
    ),
    total: z.number().int().nonnegative(),
  }),
  shared_assets: z.array(
    z.object({
      uri: z.string().startsWith('lares://asset/'),
      kind: z.string(),
      title: z.string(),
    }),
  ),
  handoff_proposals: z.array(HandoffProposalSchema),
  budget_headroom: z.object({
    currency: z.string().nullable(),
    bot_limit_minor: z.number().int().nullable(),
    bot_remaining_minor: z.number().int().nullable(),
    team_caps_minor: z.record(z.string(), z.number().int()).optional(),
    held_unknown_minor: z.number().int().nonnegative(),
    reconcile_required_count: z.number().int().nonnegative(),
    daily_token_budget: z.number().int().nullable().optional(),
    daily_tokens_remaining: z.number().int().nullable().optional(),
  }),
  fleet_summary: z
    .object({
      active_threads: z.number().int().nonnegative(),
      blocked_panes: z.number().int().nonnegative(),
    })
    .optional(),
})
export type SwarmSituationalBrief = z.infer<typeof SwarmSituationalBriefSchema>
