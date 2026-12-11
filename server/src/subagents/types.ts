import type { BotPromptConfig } from '../../../packages/contracts/src/bot-builder.js';
import type { ChatBubbleProjection } from '../delivery/index.js';
import type { LaresBotDomain, LaresBotMechanisms, LaresPersonaFeelingView, LaresPersonaSpec } from '../contracts/lares-bot.js';
import type { BotVitals, ResidentConfig } from '../resident/vitals.js';
import type { TeamCollaborationMode } from '../teams/constants.js';
import type { BotAppearance } from '../appearance.js';
import type { WorktreeMode } from '../runtime/worktree.js';
import type { AttentionState } from '../triage.js';

export const BOT_MODEL_TIERS = ['router_chat', 'fast_daily', 'balanced_work', 'deep_reasoning'] as const;

export type BotModelTier = (typeof BOT_MODEL_TIERS)[number];

export const BOT_FALLBACK_ERROR_KINDS = ['rate_limit', 'timeout', 'auth', 'unavailable', 'any'] as const;

export type BotFallbackErrorKind = (typeof BOT_FALLBACK_ERROR_KINDS)[number];

export type BotFallbackStep = {
  kind: 'model' | 'runtime';
  runtime_ref?: string;
  provider_id?: string;
  model?: string;
  model_tier?: BotModelTier;
  on_error?: BotFallbackErrorKind[];
};

export type BotFallbackPolicy = {
  max_hops?: number;
  fail_closed_on_exhausted?: boolean;
  notify_in_chat?: boolean;
};

export type BotProfile = {
  prompt_config?: BotPromptConfig;
  bot_ref: string;
  owner_ref: string;
  display_name: string;
  role_summary: string;
  authority: 'hermes_bot_mode'|'gateway_ws_attach'|'product_run_facade';
  canonical_chat_ref: string;
  live_owner_state: 'idle'|'active_gateway'|'busy'|'offline';
  delivery_state: 'queued'|'delivered'|'completed'|'unknown'|'permission_denied';
  last_delivery_ref?: string;
  status_note: string;
  updated_at: string;
  job?: BotJob;
  avatar_hue?: number;
  /** assistant.bot_appearance.v1：角色外观与动作（可选，旧 Bot 没有） */
  appearance?: BotAppearance;
  revision?: number;
  editable?: boolean;
  /** assistant.runtime.v1：这个 Bot 的对话交给哪个运行时 */
  runtime_ref?: string;
  /** bot model / fallback 增量（均可选） */
  model_tier?: BotModelTier;
  model_override?: { provider_id?: string; model: string };
  fallback_chain?: BotFallbackStep[];
  fallback_policy?: BotFallbackPolicy;
  /** 常驻：按间隔自己醒来干活，结果留在收件箱直到用户看过 */
  resident?: ResidentConfig;
  /** 软淘汰：归档只是标记，随时可恢复 */
  archived_at?: string;
  /** 并行：这个 Bot 最多同时跑几个运行（默认 1），超出的排队 */
  max_concurrent_runs?: number;
  /** 这个 Bot 最多排几个待跑运行（默认 8） */
  queue_limit?: number;
  /** 暂停后新运行只排队不开跑，已在跑的不受影响 */
  queue_paused?: boolean;
  /** assistant.conversation_control.v1：从哪个 Bot 的哪条消息分叉出来 */
  forked_from?: { bot_ref: string; message_ref: string; at: string };
};

export const BOT_JOBS = ['chief_of_staff', 'inbox', 'research', 'archivist', 'expenses', 'scheduler', 'custom'] as const;

export type BotJob = (typeof BOT_JOBS)[number];

export const MAX_BOTS = 50;

export const MAX_MESSAGE_CHARS = 4000;

export const CHAT_PREVIEW_CHARS = 140;

export type ChatEventType =
  | 'renamed' | 'job_changed' | 'memory_updated' | 'memory_forgotten' | 'handoff' | 'run_started' | 'run_finished'
  | 'approval_requested' | 'subagent_spawned' | 'dispatched' | 'member_added' | 'member_removed'
  | 'paused' | 'resumed';

export type ChatMessage = {
  schema: 'assistant.chat_message.v1';
  message_ref: string;
  seq: number;
  thread: { kind: ChatThreadKind; ref: string };
  /** external：连接器入站（飞书群友等），ref 是平台侧的显示名 */
  author: { kind: 'user'|'bot'|'system'|'external'; ref?: string };
  kind: 'text'|'event'|'command';
  /** kind=command：斜杠命令的执行结果 */
  command?: { name: string; args?: string; status: CommandStatus; run_ref?: string };
  body: string;
  event?: { type: ChatEventType; refs: Record<string, string> };
  delivery_state?: 'queued'|'delivered'|'unknown'|'permission_denied';
  /** assistant.run_artifacts.v1：附带的成果 ref */
  attachments?: string[];
  bubbles?: ChatBubbleProjection[];
  retracted?: { original_preview?: string; replaced_at: string };
  /** assistant.conversation_control.v1：这条是改写哪条消息得来的 */
  edited_from?: string;
  humanized_approval?: {
    approval_ref: string;
    voice_prompt: string;
    impact_summary: string;
    payload_digest: string;
    risk_tier: 0|1|2|3;
  };
  run_pill?: {
    run_ref: string;
    status: 'running'|'needs_you'|'completed'|'failed'|'unknown';
    quiet_label: string;
    colloquial_handoff?: string;
  };
  memory_imprint?: {
    action: 'remembered'|'forgotten_forever';
    summary: string;
    tombstone_ref?: string;
  };
  created_at: string;
};

export type ChatThreadKind = 'bot'|'team'|'connector';

/** assistant.side_chat.v1：旁问答案，只在内存里，不进会话与持久化 */
export type SideChatAnswer = {
  schema: 'assistant.side_chat.v1';
  side_ref: string;
  thread: { kind: 'bot'|'team'; ref: string };
  question: string;
  answer: string;
  status: 'done'|'unknown'|'rejected';
  source: 'runtime'|'fake';
  idempotency_key: string;
  created_at: string;
};

export type CommandStatus = 'accepted'|'done'|'rejected'|'unknown';

export type BotLastMessage = { author_kind: ChatMessage['author']['kind']; preview: string; at: string };

export type AgentTeamState = 'active'|'paused'|'archived';

export type AgentTeamMemberRole = 'lead'|'member'|'reviewer';

export type AgentTeamMember = {
  member_ref: string;
  kind: 'bot'|'herdr_agent';
  role: AgentTeamMemberRole;
  template_name?: string;
  default_worktree_mode?: WorktreeMode;
  /** Optional capability projection: absent = unavailable/legacy, null = explicitly unavailable. */
  capabilities?: string[] | null;
  /** Optional member execution ceiling: absent = unavailable/legacy, null = explicitly unavailable. */
  max_concurrent_runs?: number | null;
  joined_at: string;
};

export type AgentTeamDependency = {
  /** The member whose work is waiting. */
  waiting_member_ref: string;
  /** The member whose work must be available first. */
  blocking_member_ref: string;
};

export type AgentTeamHandoffStatus = 'pending'|'accepted'|'declined'|'completed'|'failed';

export type AgentTeamHandoff = {
  handoff_ref: string;
  from_member_ref: string;
  to_member_ref: string;
  handed_at: string;
  status: AgentTeamHandoffStatus;
};

export type AgentTeamPolicy = {
  max_concurrent_runs: number;
  /** Queue capacity is separate from execution concurrency. */
  max_queued_runs?: number;
  approval_tier_ceiling: 0|1|2;
  budget_units: number;
  escalation: 'notify'|'ask_approval';
  max_subagent_depth?: number;
  max_fanout?: number;
};

export type AgentTeam = {
  schema: 'assistant.agent_team.v1';
  team_ref: string;
  owner_ref: string;
  display_name: string;
  purpose: string;
  state: AgentTeamState;
  goal_ref?: string;
  lead_bot_ref: string;
  members: AgentTeamMember[];
  policy: AgentTeamPolicy;
  /** Optional dependency projection; null is preserved when the source explicitly reports unavailable. */
  dependencies?: AgentTeamDependency[] | null;
  /** Optional handoff projection; null is preserved when the source explicitly reports unavailable. */
  handoffs?: AgentTeamHandoff[] | null;
  /** assistant.team_playbook_mode.v1：派活时缺省用的剧本与协作方式 */
  playbook_id?: string;
  collaboration_mode?: TeamCollaborationMode;
  /** Optional bridge to a Social OrgSpace GroupThread for unified orchestration rulings. */
  group_ref?: string;
  usage: {
    active_runs: number;
    queued_runs: number;
    budget_used: number;
    budget_reserved: number;
    max_queued_runs: number;
  };
  attention?: AttentionState;
  revision: number;
  created_at: string;
  updated_at: string;
};

export const chatPreview = (body: string) =>
  body.length > CHAT_PREVIEW_CHARS ? body.slice(0, CHAT_PREVIEW_CHARS - 1) + '…' : body;

export const MAX_MESSAGE_ATTACHMENTS = 12;

export type ProjectedBot = BotProfile & {
  last_message?: BotLastMessage;
  queue?: { active_runs: number; queued_runs: number; budget_reserved: number; max_queued_runs: number; max_concurrent_runs: number; queue_paused: boolean };
  archetype_id?: string;
  domain?: LaresBotDomain;
  persona?: LaresPersonaSpec;
  mechanisms?: LaresBotMechanisms;
  feeling?: LaresPersonaFeelingView;
  manifest_digest?: string;
} & BotVitals;
