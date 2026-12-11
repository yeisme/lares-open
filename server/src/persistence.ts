import type { ResearchBundle, OpportunityMatrix, WatchRule, WatchCheckReceipt, VentureLaunchReceipt } from '../../packages/contracts/src/research-watch-venture.js';
import { and, eq } from 'drizzle-orm';
import type {
  ActionIntent, AgentTeam, Approval, BotProfile, ChatMessage, CommitmentLoop, CompletionEvidence, DeviceRegistration,
  Event, Goal, HerdrAgentProjection, KillSwitchState, NotificationEnvelope, Observation, Run, Store, TranscriptArchive,
  WakeArbitrationRecord, GroundingState,
} from './core.js';
import { Store as MemoryStore } from './core.js';
import type { RunStep, StoredArtifact } from './artifacts.js';
import type { TodoItem, TodoProject } from './todo-types.js';
import type { ProposalRecord } from './agents-audit.js';
import type { CommandReceipt, OutboxEffect } from './runtime/outbox.js';
import type { CheckpointItem, WorktreeLease } from './runtime/worktree.js';
import type { TeamHandoffPacket } from './team-playbooks.js';
import type { AttentionState } from './triage.js';
import type { AssistantDb } from './db/client.js';
import { assistantRunEvents, assistantState } from './db/schema.js';
import { migrateAssistantDb } from './db/migrate.js';
import { RuntimeRepository } from './db/runtime-repository.js';
import { instrumentDbRepository } from './observability/metrics.js';

type StoredEntries<K extends keyof Store> = Store[K] extends Map<string, infer V> ? [string, V][] : never;
type SerializedState = {
  licenses?: StoredEntries<'licenses'>;
  whitelabelBrands?: StoredEntries<'whitelabelBrands'>;
  packTrials?: StoredEntries<'packTrials'>;
  shareSnapshots?: StoredEntries<'shareSnapshots'>;
  polarWebhookIds?: string[];
  polarReferralOrders?: StoredEntries<'polarReferralOrders'>;
  goals: Goal[]; observations: Observation[]; runs: Run[]; approvals: Approval[]; proposals?: ProposalRecord[]; evidence: CompletionEvidence[];
  commitments: CommitmentLoop[]; actionIntents: ActionIntent[]; bots: BotProfile[]; herdrPanes: HerdrAgentProjection[];
  agentTeams: AgentTeam[]; chatMessages: [string, ChatMessage[]][]; runSteps?: [string, RunStep[]][]; artifacts?: StoredArtifact[]; todos?: TodoItem[]; todoProjects?: TodoProject[];
  worktrees?: WorktreeLease[]; checkpoints?: CheckpointItem[]; handoffs?: TeamHandoffPacket[]; botHandoffs?: import('./bots/continuity.js').BotSessionHandoff[]; botMemoryGrants?: import('./bots/continuity.js').BotMemoryGrant[]; briefs?: import('./brief/types.js').Brief[]; commandReceipts?: CommandReceipt[]; outboxEffects?: OutboxEffect[];
  triageStates?: [string, AttentionState][];
  agentPanes?: import('./panes/agent-panes.js').AgentPaneRecord[];
  customConnectors?: [string, import('./connectors.js').ConnectorItem][];
  connectorLinks?: import('./connectors/links.js').ConnectorLink[];
  promptTemplates?: import('./prompts/templates.js').StoredPromptTemplate[];
  skillAssets?: import('./skills/assets.js').SkillAssetMeta[];
  pluginItems?: [string, import('./plugins/index.js').PluginItem][];
  researchBundles?: ResearchBundle[];
  opportunityMatrices?: OpportunityMatrix[];
  watchRules?: WatchRule[];
  watchReceipts?: WatchCheckReceipt[];
  ventures?: VentureLaunchReceipt[];
  videoCutPlans?: import('../../packages/contracts/src/gemini-decisions.js').VideoCutPlan[];
  notifications: NotificationEnvelope[];
  transcripts: TranscriptArchive[]; devices: DeviceRegistration[]; wakeRecords: WakeArbitrationRecord[];
  killSwitches: KillSwitchState; deviceLocked: [string, boolean][];
  groundingOverview: [string, { state: GroundingState; active_source_count: number; filtered_invalid_count: number; note: string }][];
  events: Event[]; idempotency: [string, string][]; mutationIdempotency: [string, { digest: string; result: unknown }][];
};

export function serializeStore(store: Store): SerializedState {
  return {
    goals: [...store.goals.values()], observations: [...store.observations.values()], runs: [...store.runs.values()],
    approvals: [...store.approvals.values()], proposals: [...store.proposals.values()], evidence: [...store.evidence.values()], commitments: [...store.commitments.values()],
    actionIntents: [...store.actionIntents.values()], bots: [...store.bots.values()], herdrPanes: [...store.herdrPanes.values()],
    agentTeams: [...store.agentTeams.values()], chatMessages: [...store.chatMessages.entries()],
    runSteps: [...store.runSteps.entries()], artifacts: [...store.artifacts.values()], todos: [...store.todos.values()], todoProjects: [...store.todoProjects.values()],
    worktrees: [...store.worktrees.values()], checkpoints: [...store.checkpoints.values()],
    handoffs: [...store.handoffs.values()],
    botHandoffs: [...store.botHandoffs.values()],
    botMemoryGrants: [...store.botMemoryGrants.values()],
    briefs: [...store.briefs.values()],
    commandReceipts: [...store.commandReceipts.values()], outboxEffects: [...store.outboxEffects.values()],
    triageStates: [...store.triageStates.entries()],
    agentPanes: [...store.agentPanes.values()],
    customConnectors: [...store.customConnectors.entries()],
    connectorLinks: [...store.connectorLinks.values()],
    promptTemplates: [...store.promptTemplates.values()],
    skillAssets: [...store.skillAssets.values()],
    pluginItems: [...store.pluginItems.entries()].map(([k, p]) => [k, typeof p.content === 'string' || p.content === undefined ? p : { ...p, content: undefined }] as [string, typeof p]),
    polarReferralOrders: [...store.polarReferralOrders],
    licenses: [...store.licenses], whitelabelBrands: [...store.whitelabelBrands],
    packTrials: [...store.packTrials], shareSnapshots: [...store.shareSnapshots], polarWebhookIds: [...store.polarWebhookIds],
    researchBundles: [...store.researchBundles.values()],
    opportunityMatrices: [...store.opportunityMatrices.values()],
    watchRules: [...store.watchRules.values()],
    watchReceipts: [...store.watchReceipts.values()],
    ventures: [...store.ventures.values()],
    videoCutPlans: [...store.videoCutPlans.values()],
    notifications: [...store.notifications.values()],
    transcripts: [...store.transcripts.values()], devices: [...store.devices.values()], wakeRecords: [...store.wakeRecords.values()],
    killSwitches: { ...store.killSwitches }, deviceLocked: [...store.deviceLocked.entries()], groundingOverview: [...store.groundingOverview.entries()],
    events: [...store.events], idempotency: [...store.idempotency.entries()], mutationIdempotency: [...store.mutationIdempotency.entries()],
  };
}

export function restoreStore(store: Store, state: SerializedState): void {
  const put = <T extends { ref?: string; resource_id?: string; bot_ref?: string; pane_ref?: string; team_ref?: string; loop_id?: string; notification_id?: string; transcript_id?: string; device_id?: string; wake_claim_id?: string }>(items: T[], map: Map<string, T>) => {
    for (const item of items) {
      const key = item.ref ?? item.resource_id ?? item.bot_ref ?? item.pane_ref ?? item.team_ref ?? item.loop_id ?? item.notification_id ?? item.transcript_id ?? item.device_id ?? item.wake_claim_id;
      if (key) map.set(key, item);
    }
  };
  store.licenses = new Map(state.licenses);
  store.whitelabelBrands = new Map(state.whitelabelBrands);
  store.packTrials = new Map(state.packTrials);
  store.shareSnapshots = new Map(state.shareSnapshots);
  store.polarWebhookIds = new Set(state.polarWebhookIds);
  store.polarReferralOrders = new Map(state.polarReferralOrders);
  put(state.goals, store.goals); put(state.observations, store.observations); put(state.runs, store.runs); put(state.approvals, store.approvals);
  for (const prop of state.proposals ?? []) store.proposals.set(prop.proposal_ref, prop);
  put(state.evidence, store.evidence); put(state.commitments, store.commitments); put(state.actionIntents, store.actionIntents); put(state.bots, store.bots);
  put(state.herdrPanes, store.herdrPanes); put(state.agentTeams, store.agentTeams); put(state.notifications, store.notifications); put(state.transcripts, store.transcripts);
  put(state.devices, store.devices); put(state.wakeRecords, store.wakeRecords);
  for (const [key, messages] of state.chatMessages) store.chatMessages.set(key, messages);
  for (const [key, steps] of state.runSteps ?? []) store.runSteps.set(key, steps);
  for (const row of state.researchBundles ?? []) store.researchBundles.set(row.bundle_ref, row);
  for (const row of state.opportunityMatrices ?? []) store.opportunityMatrices.set(row.matrix_ref, row);
  for (const row of state.watchRules ?? []) {
    const watch = row.last_receipt?.status === 'unknown' ? { ...row, state: 'paused' as const, next_check_at: null } : row;
    store.watchRules.set(row.watch_ref, watch);
  }
  for (const row of state.watchReceipts ?? []) store.watchReceipts.set(row.check_ref, row);
  for (const row of state.ventures ?? []) store.ventures.set(row.venture_ref, row);
  for (const plan of state.videoCutPlans ?? []) {
    if (plan.status === 'executing') {
      plan.status = 'unknown';
      plan.version++;
      const receipt = plan.execution_receipts.at(-1);
      if (receipt) { receipt.status = 'unknown'; receipt.reconcile_required = true; }
    }
    store.videoCutPlans.set(plan.plan_ref, plan);
  }
  for (const artifact of state.artifacts ?? []) store.artifacts.set(artifact.artifact_ref, artifact);
  for (const todo of state.todos ?? []) store.todos.set(todo.todo_ref, { ...todo, tags: Array.isArray(todo.tags) ? todo.tags : [] });
  for (const proj of state.todoProjects ?? []) store.todoProjects.set(proj.project_ref, proj);
  for (const wt of state.worktrees ?? []) store.worktrees.set(wt.worktree_ref, wt);
  for (const chk of state.checkpoints ?? []) store.checkpoints.set(chk.checkpoint_ref, chk);
  for (const ho of state.handoffs ?? []) store.handoffs.set(ho.handoff_ref, ho);
  for (const ho of state.botHandoffs ?? []) store.botHandoffs.set(ho.handoff_ref, ho);
  for (const g of state.botMemoryGrants ?? []) store.botMemoryGrants.set(g.grant_ref, g);
  for (const b of state.briefs ?? []) store.briefs.set(b.brief_ref, b);
  for (const rcpt of state.commandReceipts ?? []) store.commandReceipts.set(rcpt.receipt_key, rcpt);
  for (const eff of state.outboxEffects ?? []) store.outboxEffects.set(eff.effect_id, eff);
  for (const [key, ts] of state.triageStates ?? []) store.triageStates.set(key, ts);
  for (const pane of state.agentPanes ?? []) store.agentPanes.set(pane.pane_id, pane);
  for (const [key, cn] of state.customConnectors ?? []) store.customConnectors.set(key, cn);
  for (const l of state.connectorLinks ?? []) store.connectorLinks.set(l.link_id, l);
  for (const row of state.promptTemplates ?? []) store.promptTemplates.set(row.template.id, row);
  for (const a of state.skillAssets ?? []) store.skillAssets.set(a.skill_ref, a);
  for (const [key, p] of state.pluginItems ?? []) store.pluginItems.set(key, p);
  store.killSwitches = { ...store.killSwitches, ...state.killSwitches };
  for (const [key, value] of state.deviceLocked) store.deviceLocked.set(key, value);
  for (const [key, value] of state.groundingOverview) store.groundingOverview.set(key, value);
  store.appendHydratedEvents(state.events); for (const [key, value] of state.idempotency) store.idempotency.set(key, value);
  for (const [key, value] of state.mutationIdempotency) store.mutationIdempotency.set(key, value);
}

export class PostgresStore extends MemoryStore {
  readonly persistence = { mode: 'postgres' as const, status: 'ready' as const };
  readonly runtimeRepository: RuntimeRepository;
  private revision = 0;
  private pending: Promise<void> = Promise.resolve();
  private persistQueued = false;
  private persistDirty = false;

  private constructor(private readonly db: AssistantDb, private readonly owner: string, private readonly key = `owner:${owner}`) {
    super();
    this.runtimeRepository = instrumentDbRepository(new RuntimeRepository(db));
    this.onMutation = () => this.schedulePersist();
  }

  static async open(db: AssistantDb, owner: string): Promise<PostgresStore> {
    await migrateAssistantDb(db);
    const store = new PostgresStore(db, owner);
    await store.runtimeRepository.recoverOutbox(owner);
    const rows = await db.select().from(assistantState).where(eq(assistantState.key, store.key));
    // Keep the legacy assistant_state snapshot as the in-memory projection
    // source. Durable runtime rows are intentionally not fully hydrated here;
    // workers claim queued work from RuntimeRepository as needed.
    if (rows[0]?.state) {
      restoreStore(store, rows[0].state as SerializedState);
      store.revision = rows[0].revision;
    }
    // Canonical runtime rows may have committed after the last compatibility
    // snapshot. Hydrate missing runs so restart does not hide durable work.
    for (const durable of await store.runtimeRepository.listRuns(owner)) {
      const data = durable.data;
      const existing = store.runs.get(durable.runRef);
      const status = durable.status === 'admitted' ? 'accepted' : durable.status as Run['status'];
      const queueState = status === 'accepted' ? 'queued'
        : status === 'completed' ? 'completed'
        : status === 'failed' || status === 'cancelled' ? 'failed'
        : status === 'unknown' || status === 'reconcile_required' ? 'unknown'
        : 'claimed';
      if (existing) {
        existing.status = status;
        existing.queue_state = queueState;
        existing.updated_at = existing.updated_at ?? new Date().toISOString();
        continue;
      }
      const role = typeof data.role === 'string' ? data.role as Run['role'] : 'lead';
      const createdAt = typeof data.created_at === 'string' ? data.created_at : new Date().toISOString();
      const run: Run = {
        ref: durable.runRef,
        owner_ref: owner,
        goal_ref: typeof data.goal_ref === 'string' ? data.goal_ref : durable.correlationRef ?? 'unknown',
        role,
        status,
        queue_state: queueState,
        queue_priority: (durable.priority as Run['queue_priority']) ?? 40,
        trigger: typeof data.trigger === 'string' ? data.trigger : 'recovered',
        idempotency_key: typeof data.idempotency_key === 'string' ? data.idempotency_key : durable.runRef,
        revision: typeof data.revision === 'number' ? data.revision : 1,
        created_at: createdAt,
        updated_at: new Date().toISOString(),
        ...(typeof data.team_ref === 'string' ? { team_ref: data.team_ref } : {}),
        ...(typeof data.bot_ref === 'string' ? { bot_ref: data.bot_ref } : {}),
        ...(typeof data.parent_run_ref === 'string' ? { parent_run_ref: data.parent_run_ref } : {}),
        ...(typeof data.runtime_ref === 'string' ? { runtime_ref: data.runtime_ref } : {}),
        ...(typeof data.template_name === 'string' ? { template_name: data.template_name } : {}),
        ...(typeof data.worktree_ref === 'string' ? { worktree_ref: data.worktree_ref } : {}),
        ...(typeof data.worktree_mode === 'string' ? { worktree_mode: data.worktree_mode as Run['worktree_mode'] } : {}),
        ...(typeof data.brief === 'string' ? { summary: data.brief } : {}),
      };
      store.runs.set(run.ref, run);
      if (typeof data.idempotency_key === 'string') store.idempotency.set(data.idempotency_key, run.ref);
    }
    // Recover queue rows that survived without a corresponding run snapshot.
    // Only queued or expired claimed work is surfaced; active claims are left
    // fenced until their lease expires, and unknown effects are never replayed.
    for (const queued of await store.runtimeRepository.listQueueItems(owner)) {
      if (store.runs.has(queued.queueItemId)) continue;
      const expiredClaim = queued.status === 'claimed' && (!queued.leaseUntil || queued.leaseUntil.getTime() <= Date.now());
      if (queued.status !== 'queued' && !expiredClaim) continue;
      const data = queued.data;
      const goalRef = typeof data.goal_ref === 'string' ? data.goal_ref : undefined;
      if (!goalRef) continue;
      const createdAt = typeof data.created_at === 'string' ? data.created_at : new Date().toISOString();
      const recovered: Run = {
        ref: queued.queueItemId,
        owner_ref: owner,
        goal_ref: goalRef,
        role: typeof data.role === 'string' ? data.role as Run['role'] : 'lead',
        status: 'accepted',
        queue_state: 'queued',
        queue_priority: (queued.priority as Run['queue_priority']) ?? 40,
        trigger: typeof data.trigger === 'string' ? data.trigger : 'recovered_queue',
        idempotency_key: typeof data.idempotency_key === 'string' ? data.idempotency_key : queued.queueItemId,
        revision: typeof data.revision === 'number' ? data.revision : 1,
        created_at: createdAt,
        updated_at: new Date().toISOString(),
        ...(typeof data.team_ref === 'string' ? { team_ref: data.team_ref } : {}),
        ...(typeof data.bot_ref === 'string' ? { bot_ref: data.bot_ref } : {}),
        ...(typeof data.parent_run_ref === 'string' ? { parent_run_ref: data.parent_run_ref } : {}),
        ...(typeof data.runtime_ref === 'string' ? { runtime_ref: data.runtime_ref } : {}),
        ...(typeof data.template_name === 'string' ? { template_name: data.template_name } : {}),
        ...(typeof data.worktree_ref === 'string' ? { worktree_ref: data.worktree_ref } : {}),
        ...(typeof data.worktree_mode === 'string' ? { worktree_mode: data.worktree_mode as Run['worktree_mode'] } : {}),
        ...(typeof data.brief === 'string' ? { summary: data.brief } : {}),
      };
      store.runs.set(recovered.ref, recovered);
      if (typeof data.idempotency_key === 'string') store.idempotency.set(data.idempotency_key, recovered.ref);
    }
    // Reconcile herdrPanes with durable open observability.gap rows so a crash
    // between RunEventSpine persistence and assistant_state snapshot still surfaces events_lost.
    const gapRows = await db
      .select()
      .from(assistantRunEvents)
      .where(and(eq(assistantRunEvents.ownerRef, owner), eq(assistantRunEvents.kind, 'observability.gap')));
    const openGapByRun = new Map<string, { reason: string; from?: string }>();
    for (const row of gapRows) {
      const data = (typeof row.dataJson === 'string' ? JSON.parse(row.dataJson) : row.dataJson) as {
        gap?: { reason?: string; from?: string; to?: string };
      };
      if (data?.gap && !data.gap.to) {
        openGapByRun.set(row.runRef, { reason: data.gap.reason ?? 'herdr.events_lost', from: data.gap.from });
      }
    }
    if (openGapByRun.size > 0) {
      for (const pane of store.herdrPanes.values()) {
        if (pane.owner_ref !== owner) continue;
        let matchedGap: { reason: string; from?: string } | undefined;
        for (const run of store.runs.values()) {
          if (run.owner_ref !== owner) continue;
          const linked = (pane.terminal_id && run.herdr_terminal_id === pane.terminal_id) || pane.labels?.pa_run === run.ref;
          if (!linked) continue;
          const g = openGapByRun.get(run.ref);
          if (g) {
            matchedGap = g;
            break;
          }
        }
        if (matchedGap) {
          pane.events_lost = true;
          if (matchedGap.reason === 'herdr.events_lost') {
            pane.state = 'events_lost';
            pane.observability_state = 'events_lost';
          } else if (pane.observability_state !== 'observability_disconnected') {
            pane.observability_state = 'events_lost';
          }
        }
      }
    }
    return store;
  }

  private schedulePersist(): void {
    this.persistDirty = true;
    if (this.persistQueued) return;
    this.persistQueued = true;
    this.pending = this.pending.then(async () => {
      while (this.persistDirty) {
        this.persistDirty = false;
        await this.persist();
      }
      this.persistQueued = false;
    }).catch(() => { this.persistQueued = false; this.persistDirty = false; });
  }

  override addChatMessage(...args: Parameters<MemoryStore['addChatMessage']>) {
    const message = super.addChatMessage(...args);
    this.schedulePersist();
    return message;
  }

  async persist(): Promise<void> {
    const state = serializeStore(this);
    this.revision += 1;
    await this.db.insert(assistantState).values({ key: this.key, ownerRef: this.owner, revision: this.revision, state, updatedAt: new Date() })
      .onConflictDoUpdate({ target: assistantState.key, set: { ownerRef: this.owner, revision: this.revision, state, updatedAt: new Date() } });
  }

  async flushPersistence(): Promise<void> { await this.pending; await this.persist(); }

}
