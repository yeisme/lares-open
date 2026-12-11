import type { ResearchBundle, OpportunityMatrix, WatchRule, WatchCheckReceipt, VentureLaunchReceipt } from '../../../packages/contracts/src/research-watch-venture.js';
import type { RunStep, StoredArtifact } from '../artifacts.js';
import { id, now } from '../shared/primitives.js';
import type { CommandReceipt, OutboxEffect } from '../runtime/outbox.js';
import type { CheckpointItem, WorktreeLease } from '../runtime/worktree.js';
import type { AttentionState } from '../triage.js';
import type { TeamHandoffPacket } from '../team-playbooks.js';
import type { TodoItem, TodoProject } from '../todo-types.js';
import type { ProposalRecord } from '../agents-audit.js';
import type { Brief } from '../brief/types.js';
import type { ConnectorItem } from '../connectors.js';
import type {
  GroundingState,
  Approval,
  CommitmentLoop,
  ActionIntent,
  NotificationEnvelope,
  TranscriptArchive,
  DeviceRegistration,
  WakeArbitrationRecord,
  KillSwitchState,
} from '../approvals/types.js';
import type { Event, Run, HerdrAgentProjection } from '../runs/types.js';
import type { Goal, Observation, CompletionEvidence } from './types.js';
import type { BotProfile, ChatMessage, ChatThreadKind, AgentTeam } from '../subagents/types.js';

export class Store {
  licenses = new Map<string, import('../commerce/license.js').OwnerLicense>();
  whitelabelBrands = new Map<string, import('../../../packages/contracts/src/commercial-growth.js').WhiteLabelBrand>();
  packTrials = new Map<string, import('../../../packages/contracts/src/commercial-growth.js').PackTrialReceipt>();
  shareSnapshots = new Map<string, import('../../../packages/contracts/src/commercial-growth.js').ShareSnapshotRecord>();
  polarWebhookIds = new Set<string>();
  polarReferralOrders = new Map<string, { code: string; credit_usd_cents: number }>();
  /** Audit coverage for unapproved-write accounting starts here (intents are in-memory; nothing earlier is known). */
  readonly bootedAt = new Date().toISOString();
  goals = new Map<string, Goal>();
  observations = new Map<string, Observation>();
  runs = new Map<string, Run>();
  approvals = new Map<string, Approval>();
  proposals = new Map<string, ProposalRecord>();
  evidence = new Map<string, CompletionEvidence>();
  commitments = new Map<string, CommitmentLoop>();
  actionIntents = new Map<string, ActionIntent>();
  bots = new Map<string, BotProfile>();
  herdrPanes = new Map<string, HerdrAgentProjection>();
  agentTeams = new Map<string, AgentTeam>();
  /** Chat transcripts keyed by `bot:<ref>` / `team:<ref>`; seq is the 1-based index. */
  chatMessages = new Map<string, ChatMessage[]>();
  /** Run steps keyed by run_ref (seq = 1-based index). */
  runSteps = new Map<string, RunStep[]>();
  researchBundles = new Map<string, ResearchBundle>();
  opportunityMatrices = new Map<string, OpportunityMatrix>();
  watchRules = new Map<string, WatchRule>();
  watchReceipts = new Map<string, WatchCheckReceipt>();
  ventures = new Map<string, VentureLaunchReceipt>();
  videoCutPlans = new Map<string, import('../../../packages/contracts/src/gemini-decisions.js').VideoCutPlan>();
  artifacts = new Map<string, StoredArtifact>();
  todos = new Map<string, TodoItem>();
  todoProjects = new Map<string, TodoProject>();
  worktrees = new Map<string, WorktreeLease>();
  checkpoints = new Map<string, CheckpointItem>();
  handoffs = new Map<string, TeamHandoffPacket>();
  /** Bot 世界：跨 session 的会话交接与记忆授予（与 Team 的 handoffs 分开存放） */
  botHandoffs = new Map<string, import('../bots/continuity.js').BotSessionHandoff>();
  botMemoryGrants = new Map<string, import('../bots/continuity.js').BotMemoryGrant>();
  briefs = new Map<string, Brief>();
  agentPanes = new Map<string, import('../panes/agent-panes.js').AgentPaneRecord>();
  pluginItems = new Map<string, import('../plugins/index.js').PluginItem>();
  commandReceipts = new Map<string, CommandReceipt>();
  outboxEffects = new Map<string, OutboxEffect>();
  triageStates = new Map<string, AttentionState>();
  customConnectors = new Map<string, ConnectorItem>();
  connectorLinks = new Map<string, import('../connectors/links.js').ConnectorLink>();
  promptTemplates = new Map<string, import('../prompts/templates.js').StoredPromptTemplate>();
  skillAssets = new Map<string, import('../skills/assets.js').SkillAssetMeta>();
  notifications = new Map<string, NotificationEnvelope>();
  transcripts = new Map<string, TranscriptArchive>();
  devices = new Map<string, DeviceRegistration>();
  wakeRecords = new Map<string, WakeArbitrationRecord>();
  killSwitches: KillSwitchState = {
    wake: false,
    runtime: false,
    writer: false,
    notification: false,
    surface: false,
  };
  deviceLocked = new Map<string, boolean>();
  groundingOverview = new Map<
    string,
    { state: GroundingState; active_source_count: number; filtered_invalid_count: number; note: string }
  >();
  events: Event[] = [];
  /** O(1) per-owner monotonic event counter replacing O(N) `events.filter(...)` scans. */
  ownerEventSeq = new Map<string, number>();
  idempotency = new Map<string, string>();
  mutationIdempotency = new Map<string, { digest: string; result: unknown }>();
  subscribers = new Set<(event: Event) => void>();
  /** Persistence adapters subscribe here; the memory implementation keeps it as a no-op. */
  onMutation: () => void = () => {};

  addChatMessage(
    kind: ChatThreadKind,
    ref: string,
    input: Pick<ChatMessage, 'author'|'kind'|'body'> &
      Partial<Pick<ChatMessage, 'event'|'delivery_state'|'created_at'|'message_ref'|'attachments'|'command'|'bubbles'|'retracted'|'edited_from'|'humanized_approval'|'run_pill'|'memory_imprint'>>,
  ): ChatMessage {
    const key = `${kind}:${ref}`;
    const list = this.chatMessages.get(key) ?? [];
    this.chatMessages.set(key, list);
    const message: ChatMessage = {
      schema: 'assistant.chat_message.v1',
      message_ref: input.message_ref ?? id('msg'),
      seq: list.length + 1,
      thread: { kind, ref },
      author: input.author,
      kind: input.kind,
      body: input.body,
      ...(input.event ? { event: input.event } : {}),
      ...(input.delivery_state ? { delivery_state: input.delivery_state } : {}),
      ...(input.attachments?.length ? { attachments: [...input.attachments] } : {}),
      ...(input.command ? { command: { ...input.command } } : {}),
      ...(input.bubbles?.length ? { bubbles: input.bubbles } : {}),
      ...(input.retracted ? { retracted: input.retracted } : {}),
      ...(input.edited_from ? { edited_from: input.edited_from } : {}),
      ...(input.humanized_approval ? { humanized_approval: input.humanized_approval } : {}),
      ...(input.run_pill ? { run_pill: input.run_pill } : {}),
      ...(input.memory_imprint ? { memory_imprint: input.memory_imprint } : {}),
      created_at: input.created_at ?? now(),
    };
    list.push(message);
    return message;
  }

  emit(
    event_type: string,
    aggregate_ref: string,
    correlation: Record<string, string>,
    data: Record<string, unknown>,
    aggregate_revision = 1,
    source: 'product'|'pa_native'|'hermes'|'herdr'|'plugin'|'connector' = 'product',
  ) {
    const cursor = String(this.events.length + 1);
    const event: Event = {
      schema: 'assistant.event.v1',
      event_id: id('evt'),
      event_type,
      aggregate_ref,
      aggregate_revision,
      source,
      occurred_at: now(),
      cursor,
      correlation,
      data,
    };
    this.events.push(event);
    const ownerRef = correlation.owner_ref;
    if (ownerRef) {
      this.ownerEventSeq.set(ownerRef, (this.ownerEventSeq.get(ownerRef) ?? 0) + 1);
    }
    this.onMutation();
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // ignore listener failure
      }
    }
    return event;
  }

  ownerEventCount(owner: string): number {
    return this.ownerEventSeq.get(owner) ?? 0;
  }

  appendHydratedEvents(events: readonly Event[]): void {
    for (const event of events) {
      this.events.push(event);
      const ownerRef = event.correlation?.owner_ref;
      if (ownerRef) {
        this.ownerEventSeq.set(ownerRef, (this.ownerEventSeq.get(ownerRef) ?? 0) + 1);
      }
    }
  }
}
