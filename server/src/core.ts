import { gatewayBudgetLimits } from './gateway/budget.js';
import { RunCheckpointStore, type CheckpointInput } from './run-kernel/checkpoint.js';
import type { HerdrReconcilePort } from './run-kernel/herdr-reconcile.js';
import { getPromptTemplate } from './prompts/templates.js';
import { ArtifactService, MAX_ARTIFACT_BYTES } from './artifacts.js';
import { authReadiness } from './http/auth.js';
import { forwardConnectorInbound } from './connectors/links.js';
import { LaresBotEngine } from './lares/index.js';
import { stewardFor } from './steward/service.js';
import { attachResident } from './resident/service.js';
import { attachRoutines, routinesEnabled } from './routines/service.js';
import { isHiringOrgEnabled } from './hiring/routes.js';
import { assetHubEnabled } from './assets-hub/routes.js';
import { assetUriResolverFor } from './assets-hub/uri-resolver.js';
import { AssetLibraryService } from './artifacts-library.js';
import { AssetBoardService } from './asset-boards.js';
import { attachStaged, stagedFor } from './routines/orchestrator.js';
import { budgetsFor } from './routines/budgets.js';
import { attachChannels } from './channels/service.js';
import { ControlPlaneApiError } from './errors.js';
import { computeDigest, id } from './shared/primitives.js';
import { ACTIVE_RUN_STATUSES, asyncWorkerEnabled } from './shared/run-queue.js';
import { DEFAULT_MAX_QUEUED_RUNS, MAX_SUBAGENT_DEPTH, MAX_SUBAGENT_DEPTH_CEILING, MAX_TEAM_MEMBERS } from './teams/constants.js';
import { teamsFor, type TeamCreateInput, type TeamMemberInput, type TeamUpdateInput } from './teams/service.js';
import { continuityFor } from './bots/continuity.js';
import {
  RuntimeRegistry,
  type RuntimeDriverCallbacks,
  type RuntimeItem,
  type RuntimePermissionRequest,
  type RuntimeStepEvent,
} from './runtime/registry.js';
import { evaluateTurnWithJev, getEffectivePiConfig } from './runtime/pi-jev-config.js';
import { mapPaNativeStep } from './runtime/event-map.js';
import { createInteractionLaneStore, type InteractionLaneStore, type RecoveryOutcome } from './runtime/interaction-lane.js';
import { FakeRuntime } from './runtime/drivers.js';
import { buildBuiltinAdapterSpecs, resolveAdapterCommand, type AgentAdapterSpec } from './runtime/adapters.js';
import { AcpRuntime } from './runtime/acp.js';
import type { AcpHerdrMirror } from './runtime/acp-mirror.js';
import { stripSecretText } from './import/secrets.js';
import { CliPtyRuntime } from './runtime/cli-pty.js';
import { CodexRuntime } from './runtime/codex.js';
import { BotSessionStore } from './runtime/execution-driver.js';
import { RuntimeShadowSwitch } from './runtime/shadow.js';
import { PaNativeRuntime } from './runtime/pa-native.js';
import { migrateLegacyConfig, type LegacyMigrationOptions } from './migrate-legacy.js';
import { createOfficePlatformServices, type OfficePlatformServices } from './office-bridge.js';
import { materializeSocialBot, socialBotProjections, socialTeamProjections, syncGenomeFromBot } from './social/routes.js';
import {
  FakeHerdrCoreClient,
  HerdrCoreRuntime,
  type HerdrCoreClient,
  type HerdrLifecycleEvent,
  type HerdrWaitMode,
} from './runtime/herdr-core.js';
import { OutboxService } from './runtime/outbox.js';
import { WorktreeManager } from './runtime/worktree.js';
import type { TriageTargetKind } from './triage.js';
import { TodoService } from './todos.js';
import type { AuditQuery } from './agents-audit.js';
import { UsageRoutingService } from './usage/index.js';
import { ModelGateway } from './gateway/model-gateway.js';
import { CredentialImports, type CredentialImportInput } from './gateway/credential-import.js';
import { BriefService } from './brief/service.js';
import { PlanService } from './plans/service.js';
import type { Brief } from './brief/types.js';
import { RunEventSpine } from './spine/run-events.js';
import type { HerdrWorkspaceAgent, HerdrWorkspaceClient, HerdrWorkspaceInfo, HerdrWorkspaceStatus } from './runtime/herdr-workspace.js';
import type { ConnectorItem } from './connectors.js';
import {
  type RuntimeRepositoryLike,
  type ReconcileOutcome,
  type RunRole,
  type Run,
  type HerdrAgentProjection,
  MAX_CONCURRENT_WORKTREES,
  type RunLink,
} from './runs/types.js';
import type { Goal } from './goals/types.js';
import type { Approval, ActionIntent } from './approvals/types.js';
import {
  type BotJob,
  MAX_BOTS,
  MAX_MESSAGE_CHARS,
  type ChatEventType,
  type ChatMessage,
  type AgentTeam,
  MAX_MESSAGE_ATTACHMENTS,
} from './subagents/types.js';
import { type HermesAdapter, FakeHermesAdapter } from './runs/hermes.js';
import { Store } from './goals/store.js';
import { GoalService } from './goals/service.js';
import { RunService } from './runs/service.js';
import { SubagentService } from './subagents/service.js';
import { ApprovalService } from './approvals/service.js';
import { ActionIntentService } from './approvals/intents.js';
import { RunProjection } from './runs/projection.js';
import { RunCheckpoints } from './runs/checkpoints.js';
import { ControlSnapshot } from './goals/snapshot.js';
import { BotProfiles } from './subagents/bot-profiles.js';
import { ConversationService } from './runs/conversations.js';
import { HerdrService } from './runs/herdr.js';
import { ConnectorMessages } from './subagents/connector-messages.js';

export { type GoalStatus, type Decision, type Goal, type Observation, type CompletionEvidence } from './goals/types.js';
export {
  type RunStatus,
  type RunQueueState,
  type AsyncAdmissionResponse,
  type RuntimeRepositoryLike,
  type ReconcileOutcome,
  type Event,
  type RunRole,
  type Run,
  type FallbackTraceEntry,
  type HerdrAgentProjection,
  type HerdrHierarchyCoverage,
  herdrHierarchyCoverage,
  herdrWorkspacePaneRef,
  MAX_CONCURRENT_WORKTREES,
} from './runs/types.js';
export {
  type SensitivityLevel,
  type GroundingState,
  type ActionIntentStatus,
  type Approval,
  type CommitmentLoop,
  type ActionIntent,
  type NotificationAction,
  type NotificationEnvelope,
  type TranscriptArchive,
  type DeviceRegistration,
  type WakeArbitrationRecord,
  type KillSwitchState,
} from './approvals/types.js';
export {
  BOT_MODEL_TIERS,
  type BotModelTier,
  BOT_FALLBACK_ERROR_KINDS,
  type BotFallbackErrorKind,
  type BotFallbackStep,
  type BotFallbackPolicy,
  type BotProfile,
  BOT_JOBS,
  type BotJob,
  MAX_BOTS,
  MAX_MESSAGE_CHARS,
  CHAT_PREVIEW_CHARS,
  type ChatEventType,
  type ChatMessage,
  type ChatThreadKind,
  type SideChatAnswer,
  type CommandStatus,
  type BotLastMessage,
  type AgentTeamState,
  type AgentTeamMemberRole,
  type AgentTeamMember,
  type AgentTeamDependency,
  type AgentTeamHandoffStatus,
  type AgentTeamHandoff,
  type AgentTeamPolicy,
  type AgentTeam,
  chatPreview,
  MAX_MESSAGE_ATTACHMENTS,
} from './subagents/types.js';
export const assetLibraryV2Enabled = (): boolean => {
  const value = process.env.LARES_ASSET_LIBRARY_V2?.trim().toLowerCase();
  return value !== '0' && value !== 'false';
};

export const assetLibraryM2Enabled = (flag: 'piles' | 'dedupe'): boolean => {
  if (!assetLibraryV2Enabled()) return false;
  const value = process.env[`LARES_ASSET_LIBRARY_V2_${flag.toUpperCase()}`]?.trim().toLowerCase();
  return value !== '0' && value !== 'false';
};

export const assetLibraryM3Enabled = (flag: 'boards'): boolean => {
  if (!assetLibraryV2Enabled()) return false;
  const value = process.env['LARES_ASSET_LIBRARY_V2_' + flag.toUpperCase()]?.trim().toLowerCase();
  return value !== '0' && value !== 'false';
};
export { type HermesAdapter, FakeHermesAdapter, HermesRunsHttpAdapter } from './runs/hermes.js';
export { Store } from './goals/store.js';
export { ControlPlaneApiError } from './errors.js';
export { TEAM_COLLABORATION_MODES, type TeamCollaborationMode } from './teams/constants.js';
export { MAX_SUBAGENT_DEPTH, MAX_SUBAGENT_DEPTH_CEILING, MAX_TEAM_MEMBERS, DEFAULT_MAX_QUEUED_RUNS } from './teams/constants.js';
export { id, computeDigest };
export { seedWorkbenchStore, createSeededControlPlane } from './workbench-seed.js';
export { createServer } from './http/server.js';

export class ControlPlane {
  private readonly goals: GoalService;
  private readonly runs: RunService;
  private readonly subagents: SubagentService;
  private readonly approvals: ApprovalService;
  private readonly intents: ActionIntentService;
  private readonly runProjection: RunProjection;
  private readonly checkpoints: RunCheckpoints;
  private readonly views: ControlSnapshot;
  private readonly bots: BotProfiles;
  private readonly conversations: ConversationService;
  private readonly herdr: HerdrService;
  private readonly connectorMessages: ConnectorMessages;

  /** Runtime metadata is projection-only and never contains credentials or provider payloads. */
  readonly runtime = {
    persistence: 'memory' as 'memory'|'pglite'|'postgres',
    identity: process.env.PA_AUTH_MODE === 'proxy' ? 'proxy' as const : process.env.PA_AUTH_MODE === 'session' ? 'session' as const : 'dev_owner' as const,
    scheduler: process.env.PA_SCHEDULER_ENABLED === 'false'
      ? 'disabled' as const
      : 'ready' as const,
  };

  /** Fake-mode synthetic reply delay in ms; null disables replies (real HTTP adapter). */
  fakeReplyDelayMs: number | null = process.env.HERMES_MODE === 'fake' ? 800 : null;

  private pendingReplies = new Set<{ timer: ReturnType<typeof setTimeout>; done: Promise<void>; finish: () => void }>();

  private disposed = false;

  private readonly herdrLivenessTimer: ReturnType<typeof setInterval>;

  readonly interactionLanes: InteractionLaneStore;

  readonly artifacts: ArtifactService;

  readonly assetLibrary: AssetLibraryService;

  readonly assetBoards: AssetBoardService;

  readonly paNative: PaNativeRuntime;

  readonly office: OfficePlatformServices;

  readonly usage: UsageRoutingService;

  /** assistant.run_event.v1 事件脊柱：去重、来源层覆盖、缺口与回填 */
  readonly runEvents: RunEventSpine;

  readonly gateway: ModelGateway;

  readonly credentialImports: CredentialImports;

  readonly briefs: BriefService;

  readonly plans: PlanService;

  readonly runtimes: RuntimeRegistry;

  readonly botSessions = new BotSessionStore();

  readonly todos: TodoService;

  readonly herdrCore: HerdrCoreClient;

  /** herdr 工作区管理器（用户正在用的面板）；未连接时为 undefined，终端视图回退占位屏 */
  herdrWorkspace?: { client: HerdrWorkspaceClient; status: () => HerdrWorkspaceStatus };

  /** ACP 线程的 herdr 只读镜像（PA_ACP_HERDR_MIRROR=1 时由 main 装上） */
  acpMirror?: AcpHerdrMirror;

  readonly lares = new LaresBotEngine();

  readonly outbox: OutboxService;

  readonly worktrees: WorktreeManager;

  fakeConnectors = process.env.HERMES_MODE === 'fake';

  private readonly workerRef = process.env.PA_WORKER_REF ?? `pa-worker-${process.pid}`;

  private readonly adapterSpecs: AgentAdapterSpec[];

  /** Per-kind shadow rollout state; rollback never mutates unknown/evidence records. */
  readonly runtimeShadow: RuntimeShadowSwitch;

  constructor(
    public store = new Store(),
    public hermes: HermesAdapter = new FakeHermesAdapter(),
    herdrClient: HerdrCoreClient = new FakeHerdrCoreClient(),
    runtimeRepository?: RuntimeRepositoryLike,
    public runCheckpoints = runtimeRepository?.runCheckpoints ?? new RunCheckpointStore(),
    herdrReconcile?: HerdrReconcilePort,
  ) {
    const control = this;
    this.goals = new GoalService(this, this);
    this.runs = new RunService(this, {
      cancelPendingRuntimeApprovals: (...args) => this.approvals.cancelPendingRuntimeApprovals(...args),
      clearSettled: (...args) => this.herdr.clearSettled(...args),
      get disposed() { return control.disposed; },
      herdrReconcile,
      persistTurn: (...args) => this.checkpoints.persistTurn(...args),
      postChat: (...args) => this.conversations.postChat(...args),
      requireTeam: (...args) => this.requireTeam(...args),
      runtimeRepository,
      upsertHerdrPaneFromTerminal: (...args) => this.herdr.upsertHerdrPaneFromTerminal(...args),
      workerRef: this.workerRef,
    });
    this.subagents = new SubagentService(this, {
      assertTeamCanRun: (...args) => this.assertTeamCanRun(...args),
      normalizeAttachments: (...args) => this.conversations.normalizeAttachments(...args),
      postChat: (...args) => this.conversations.postChat(...args),
      projectTeam: (...args) => this.projectTeam(...args),
      requireTeam: (...args) => this.requireTeam(...args),
      resolveAssetGrounding: (...args) => this.conversations.resolveAssetGrounding(...args),
      get staged() { return stagedFor(control); },
      get budgets() { return budgetsFor(control); },
    });
    this.approvals = new ApprovalService(this, {
      beginExecution: (...args) => this.intents.beginExecution(...args),
      clearSettled: (...args) => this.herdr.clearSettled(...args),
      emitIntentUpdated: (...args) => this.intents.emitIntentUpdated(...args),
    });
    this.intents = new ActionIntentService(this);
    this.runProjection = new RunProjection(this);
    this.checkpoints = new RunCheckpoints(this, {
      track: (...args) => this.track(...args),
    });
    this.views = new ControlSnapshot(this, {
      projectBot: (...args) => this.bots.projectBot(...args),
      socialBots: owner => socialBotProjections(this, owner),
      socialTeams: owner => socialTeamProjections(this, owner),
    });
    this.bots = new BotProfiles(this, {
      botActiveRuns: (...args) => this.runs.botActiveRuns(...args),
      botQueuedRuns: (...args) => this.runs.botQueuedRuns(...args),
      runBot: (...args) => this.runs.runBot(...args),
      materializeBot: (owner, ref) => materializeSocialBot(this, owner, ref),
      checkPromptTemplate: (owner, ref) => getPromptTemplate(this, owner, ref),
      syncGenome: bot => syncGenomeFromBot(this, bot),
    });
    this.conversations = new ConversationService(this, {
      get adapterSpecs() { return control.adapterSpecs; },
      assertBotCanQueue: (...args) => this.runs.assertBotCanQueue(...args),
      assertTeamCanRun: (...args) => this.assertTeamCanRun(...args),
      cancelPendingRuntimeApprovals: (...args) => this.approvals.cancelPendingRuntimeApprovals(...args),
      get disposed() { return control.disposed; },
      later: (...args) => this.later(...args),
      persistTurn: (...args) => this.checkpoints.persistTurn(...args),
      projectBot: (...args) => this.bots.projectBot(...args),
      projectTeam: (...args) => this.projectTeam(...args),
      requireTeam: (...args) => this.requireTeam(...args),
      runBot: (...args) => this.runs.runBot(...args),
      track: (...args) => this.track(...args),
      groundAssets: (...args) => assetUriResolverFor(this).buildPromptGroundingBlock(...args),
      replyWithModelStep: (...args) => stewardFor(this).replyWithModelStep(...args),
      piConfig: owner => getEffectivePiConfig(this, owner),
      evaluateTurn: (owner, input, role) => evaluateTurnWithJev(this, owner, input, role),
    });
    this.herdr = new HerdrService(this, {
      rawReasonForRun: (...args) => this.runProjection.rawReasonForRun(...args),
      requireTeam: (...args) => this.requireTeam(...args),
    });
    this.connectorMessages = new ConnectorMessages(this, {
      normalizeMessageBody: (...args) => this.conversations.normalizeMessageBody(...args),
      migrate: (owner, options) => migrateLegacyConfig(this, owner, options),
      forwardInbound: (owner, ref, message) => forwardConnectorInbound(this, owner, ref, message),
    });

    this.herdrCore = herdrClient;
    const configuredHerdrLivenessMs = Number(process.env.PA_HERDR_LIVENESS_MS ?? 30_000);
    const herdrLivenessMs = Number.isFinite(configuredHerdrLivenessMs) && configuredHerdrLivenessMs > 0 ? configuredHerdrLivenessMs : 30_000;
    this.herdrLivenessTimer = setInterval(() => void this.checkHerdrLiveness(), herdrLivenessMs);
    (this.herdrLivenessTimer as { unref?: () => void }).unref?.();
    // Bot 跨 session 延续：授予的记忆与接手的交接摘要进入 Lares prompt
    continuityFor(this);
    this.interactionLanes = createInteractionLaneStore({
      max_queue_depth: Number(process.env.PA_MAX_QUEUE_DEPTH ?? 32),
    });
    this.outbox = new OutboxService(
      store.commandReceipts,
      store.outboxEffects,
      () => this.store.onMutation(),
      runtimeRepository,
      this.workerRef,
    );
    this.worktrees = new WorktreeManager(
      store.worktrees,
      store.checkpoints,
      (type, agg, corr, data, rev) => this.store.emit(type, agg, corr, data, rev),
      (runRef) => {
        const r = this.store.runs.get(runRef);
        return Boolean(r && ACTIVE_RUN_STATUSES.has(r.status));
      },
    );
    this.runEvents = new RunEventSpine({
      onRecorded: (owner, ev, upgraded) =>
        this.store.emit(
          'run.event_recorded',
          ev.run_id,
          { owner_ref: owner, run_ref: ev.run_id },
          { event_ref: ev.event_ref, kind: ev.kind, seq: ev.seq, source: ev.source, upgraded },
          ev.seq,
        ),
      runEndedAt: (owner, runRef) => {
        const r = this.store.runs.get(runRef);
        return r && r.owner_ref === owner && !ACTIVE_RUN_STATUSES.has(r.status) ? r.updated_at : undefined;
      },
    });
    store.subscribers.add((event) => this.herdr.bridgeHerdrObservability(event));
    this.artifacts = new ArtifactService(store, (delay, fn) => this.later(delay, fn), {
      botOf: (run) => this.runs.runBot(run),
      onScriptEnd: (run, produced) => this.runs.finishScriptedRun(run, produced),
    });
    this.assetLibrary = new AssetLibraryService(store, this.artifacts);
    this.assetBoards = new AssetBoardService(this);
    this.plans = new PlanService(this);
    this.artifacts.attachLibrary(this.assetLibrary);
    this.paNative = new PaNativeRuntime({
      emitStreamDelta: (owner, threadKey, delta, seq, modelRef) => {
        const [kind, ref = threadKey] = threadKey.includes(':') ? (threadKey.split(':', 2) as [string, string]) : ['bot', threadKey];
        this.store.emit(
          'chat.turn_delta',
          ref,
          { owner_ref: owner, ...(kind === 'team' ? { team_ref: ref } : { bot_ref: ref }) },
          { thread_key: threadKey, delta, seq, model_ref: modelRef },
          seq,
          'pa_native',
        );
      },
      recordNativeStep: (owner, runRef, stepKind, title, status, toolName) => {
        const r = this.store.runs.get(runRef);
        if (!r) return;
        const step = this.artifacts.startStep(r, { kind: stepKind, title, tool_name: toolName, source: 'pa_native' });
        if (status !== 'running') {
          this.artifacts.finishStep(r, step, status);
        }
        const mapped = mapPaNativeStep(
          {
            kind: stepKind,
            status: status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'done',
            tool: toolName,
            text: title,
            step_ref: step.step_ref,
          },
          { run_id: runRef },
        );
        for (const event of mapped) void this.runEvents.record(owner, event);
      },
      listOpenTodosSummary: (owner) => {
        const open = this.todos.list(owner).filter((t) => t.status === 'open' || t.status === 'doing');
        return { count: open.length, titles: open.map((t) => t.title) };
      },
      createPersonalTodo: (owner, title, botRef) => {
        const res = this.todos.create(
          owner,
          { title, source: 'bot', ...(botRef ? { assignee: { kind: 'bot', ref: botRef } } : {}) },
          `pa_native_todo_${crypto.randomUUID()}`,
        );
        return { todoRef: res.todo.todo_ref, title: res.todo.title };
      },
      requestTier2ToolApproval: input => this.approvals.requestTier2ToolApproval(input),
      completeApprovedToolAction: input => this.approvals.completeApprovedToolAction(input),
      postAssistantReply: (owner, threadKey, botRef, bodyText) => {
        const [rawKind, ref = botRef] = threadKey.includes(':') ? threadKey.split(':', 2) : ['bot', botRef];
        const kind: 'bot'|'team' = rawKind === 'team' ? 'team' : 'bot';
        this.conversations.postChat(owner, kind, ref, { author: { kind: 'bot', ref: botRef }, kind: 'text', body: bodyText.slice(0, MAX_MESSAGE_CHARS) });
      },
      modelReply: (owner, botRef, prompt, opts) => stewardFor(this).reply(owner, botRef, prompt, opts),
      modelReplyStream: (owner, botRef, prompt, opts) => stewardFor(this).replyStream(owner, botRef, prompt, opts),
    });
    this.office = createOfficePlatformServices(process.env.PA_OWNER_REF ?? 'yeisme', this.store.pluginItems);
    this.office.audit.setOnAppend((entry) => {
      if (entry.event_type === 'stats.rollup.read') return;
      const ownerRef = entry.actor.kind === 'user' && entry.actor.ref ? entry.actor.ref : (process.env.PA_OWNER_REF ?? 'yeisme');
      this.store.emit(
        entry.event_type,
        entry.aggregate_ref,
        { owner_ref: ownerRef, ...(entry.correlation_id ? { correlation_id: entry.correlation_id } : {}) },
        {
          actor: entry.actor,
          aggregate_kind: entry.aggregate_kind,
          summary: entry.summary,
          outcome: entry.outcome,
          detail: entry.detail,
        },
      );
    });
    this.usage = new UsageRoutingService({
      onAudit: ({ owner, event_type, aggregate_ref, summary, detail }) => {
        this.store.emit(
          event_type,
          aggregate_ref,
          { owner_ref: owner },
          {
            actor: { kind: 'user', label: '你' },
            aggregate_kind: 'route_policy',
            summary,
            outcome: 'ok',
            detail,
          },
        );
      },
    });
    this.gateway = new ModelGateway({
      host: {
        runActive: (owner, runRef) => {
          const r = this.store.runs.get(runRef);
          return Boolean(r && r.owner_ref === owner && ACTIVE_RUN_STATUSES.has(r.status));
        },
        killSwitchEngaged: () => this.store.killSwitches.runtime || this.store.killSwitches.writer,
        runAttribution: (owner, ref) => {
          const run = this.store.runs.get(ref);
          return run?.owner_ref === owner ? run : undefined;
        },
        budgetLimit: gatewayBudgetLimits,
        recordUsage: (owner, input) => void this.usage.recordUsage(owner, input),
        recordRunEvent: (owner, input) => void this.runEvents.record(owner, input),
        audit: (owner, eventType, detail) =>
          this.store.emit(eventType, String(detail.token_ref ?? detail.run_ref ?? 'gateway'), { owner_ref: owner, ...(typeof detail.run_ref === 'string' ? { run_ref: detail.run_ref } : {}) }, {
            actor: { kind: 'system', label: 'model_gateway' }, aggregate_kind: 'gateway', summary: eventType, outcome: eventType.endsWith('denied') ? 'denied' : 'ok', detail,
          }),
      },
    });
    this.credentialImports = new CredentialImports(this.gateway);
    this.briefs = new BriefService(this.approvals.briefHost(), store.briefs);
    // brief Run 离开活跃态 → 推进 brief 状态机（Receipt / 红灯轮次 / unknown）
    store.subscribers.add((event) => {
      const runRef = event.correlation.run_ref;
      if (runRef && this.briefs.byRun(runRef)) this.briefs.onRunStatus(runRef);
    });
    // Run 终态 → revoke 该 Run 的全部网关 token 并 release 预留（unknown 部分保留到 reconcile）。
    store.subscribers.add((event) => {
      const runRef = event.correlation.run_ref;
      if (!runRef || !this.gateway.hasLiveTokens(runRef)) return;
      const r = this.store.runs.get(runRef);
      if (r && !ACTIVE_RUN_STATUSES.has(r.status)) this.gateway.revokeRun(r.owner_ref, runRef, `run_${r.status}`);
    });
    this.adapterSpecs = buildBuiltinAdapterSpecs();
    this.runtimeShadow = new RuntimeShadowSwitch();
    const emitRuntimeState = (item: RuntimeItem) =>
      this.store.emit('runtime.state_changed', item.runtime_ref, { runtime_ref: item.runtime_ref }, { state: item.state, detail: item.detail ?? '' });
    const adapterDrivers = this.adapterSpecs.map((spec) => {
      const resolved = resolveAdapterCommand(spec);
      const callbacks: RuntimeDriverCallbacks = {
        onState: emitRuntimeState,
        onDelta: (threadKey: string, chunk: string, meta?: { owner?: string; botRef?: string }) => {
          const [kind, ref = threadKey] = threadKey.includes(':') ? (threadKey.split(':', 2) as [string, string]) : ['bot', threadKey];
          const ownerRef = meta?.owner ?? (process.env.PA_OWNER_REF ?? 'yeisme');
          this.store.emit(
            'chat.turn_delta',
            ref,
            { owner_ref: ownerRef, ...(kind === 'team' ? { team_ref: ref } : { bot_ref: ref }) },
            { thread_key: threadKey, delta: stripSecretText(chunk).text, model_ref: spec.runtime_ref, runtime_kind: spec.kind },
            undefined,
            'product',
          );
        },
        onStep: (threadKey, step, meta) => this.onRuntimeStep(spec, threadKey, step, meta),
        onNativeMessage: (threadKey, message, meta) => this.conversations.onRuntimeNativeMessage(spec, threadKey, message, meta),
        onTurnEnd: (threadKey, outcome, meta) => this.conversations.onRuntimeTurnEnd(spec, threadKey, outcome, meta),
        onPermissionRequest: (req) => this.bridgeRuntimePermission(spec, req),
      };
      if (resolved.transport === 'acp_stdio') {
        const mirrored: RuntimeDriverCallbacks = {
          ...callbacks,
          onDelta: (threadKey, chunk, meta) => {
            callbacks.onDelta?.(threadKey, chunk, meta);
            this.acpMirror?.delta(threadKey, chunk);
          },
          onStep: (threadKey, step, meta) => {
            callbacks.onStep?.(threadKey, step, meta);
            this.acpMirror?.step(threadKey, step);
          },
          onTurnStart: (threadKey, text, meta) => {
            const bot = meta?.botRef ? this.store.bots.get(meta.botRef) : undefined;
            this.acpMirror?.turnStart(threadKey, text, bot?.display_name ?? spec.display_name, meta);
          },
          onTurnEnd: (threadKey, outcome, meta) => {
            callbacks.onTurnEnd?.(threadKey, outcome, meta);
            this.acpMirror?.turnEnd(threadKey, outcome);
          },
        };
        return new AcpRuntime({ ...spec, capabilities: resolved.capabilities }, { bin: resolved.command, args: resolved.args, callbacks: mirrored, shadow: () => this.runtimeShadow.isEnabled(spec.kind) });
      }
      return new CliPtyRuntime(spec, { bin: resolved.command, args: resolved.args, callbacks, shadow: () => this.runtimeShadow.isEnabled(spec.kind) });
    });

    this.runtimes = new RuntimeRegistry([
      this.paNative,
      new HerdrCoreRuntime(this.herdrCore),
      new CodexRuntime(undefined, undefined, emitRuntimeState, (req) => this.bridgeRuntimePermission({ runtime_ref: 'rt_codex', display_name: 'Codex' }, req), {
        onNativeMessage: (threadKey, message, meta) => this.conversations.onRuntimeNativeMessage({ runtime_ref: 'rt_codex', kind: 'codex', display_name: 'Codex' } as AgentAdapterSpec, threadKey, message, meta),
        onTurnEnd: (threadKey, outcome, meta) => this.conversations.onRuntimeTurnEnd({ runtime_ref: 'rt_codex', kind: 'codex', display_name: 'Codex' } as AgentAdapterSpec, threadKey, outcome, meta),
      }, () => this.runtimeShadow.isEnabled('codex')),
      ...adapterDrivers,
      new FakeRuntime(process.env.HERMES_MODE === 'fake' || this.hermes instanceof FakeHermesAdapter),
    ]);
    this.todos = new TodoService(store, {
      assertWritable: () => this.assertWritable(),
      checkAssignee: (owner, a) => this.conversations.checkAssignee(owner, a),
      dispatch: (owner, todo, key) => this.conversations.dispatchTodo(owner, todo, key),
      digest: computeDigest,
      admission: (owner, runRef, receiptRef) => {
        const run = this.store.runs.get(runRef);
        if (!run || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Todo run not found.');
        return this.projectAsyncAdmission(run, receiptRef);
      },
    });
    attachResident(this);
    attachRoutines(this);
    attachStaged(this);
    attachChannels(this);
  }

  /** 新 Bot 与未设置运行时的 Bot：fake 模式走模拟运行时，否则默认走第一方原生 Pi 内核 rt_pa_native */
  get defaultRuntimeRef() {
    if (process.env.HERMES_MODE === 'fake' || this.hermes instanceof FakeHermesAdapter) return 'rt_fake';
    return 'rt_pa_native';
  }

  /** 把一个异步任务挂到延时队列，dispose / flushReplies 一并等待 */
  private track(task: Promise<unknown>) {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const entry = { timer: undefined as unknown as ReturnType<typeof setTimeout>, done, finish };
    this.pendingReplies.add(entry);
    void task.catch(() => undefined).finally(() => {
      this.pendingReplies.delete(entry);
      finish();
    });
  }

  /** 统一的延时任务（fake 回复、fake 步骤），dispose / flushReplies 一并管理 */
  private later(delayMs: number, fn: () => void) {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // SAFETY: timer is assigned immediately before the entry is exposed to the pending set.
    const entry = { timer: undefined as unknown as ReturnType<typeof setTimeout>, done, finish };
    entry.timer = setTimeout(() => {
      this.pendingReplies.delete(entry);
      try {
        fn();
      } finally {
        finish();
      }
    }, delayMs);
    (entry.timer as { unref?: () => void }).unref?.();
    this.pendingReplies.add(entry);
  }

  /** Cancel scheduled synthetic replies (tests / shutdown). */
  dispose() {
    this.disposed = true;
    clearInterval(this.herdrLivenessTimer);
    this.herdrCore.dispose?.();
    this.acpMirror?.disconnectFleet();
    this.conversations.dispose();
    this.approvals.dispose();
    this.runtimes.dispose();
    this.gateway.stop();
    for (const p of this.pendingReplies) {
      clearTimeout(p.timer);
      p.finish();
    }
    this.pendingReplies.clear();
  }

  /** Resolves once all currently scheduled synthetic replies have run. */
  async flushReplies() {
    // 脚本步骤会接着排下一步，循环直到队列清空
    while (this.pendingReplies.size) await Promise.all([...this.pendingReplies].map((p) => p.done));
  }

  capabilities(_owner?: string) {
    return {
      schema: 'assistant.capabilities.v1',
      contract_version: 'assistant.surfaces.v3',
      spec_version: 'personal-assistant.v0.1',
      web_entry_enabled: !this.store.killSwitches.surface && !this.store.killSwitches.writer,
      features: {
        goals: true,
        observations: true,
        runs: true,
        approvals: true,
        commitments: true,
        archive: true,
        herdr_projection: true,
        events: true,
        agent_teams: true,
        subagents: true,
        bot_chat_history: true,
        bot_create: true,
        bot_appearance: true,
        run_steps: true,
        artifacts: true,
        runtimes: true,
        slash_commands: true,
        todos: true,
        connectors: true,
        artifact_upload: true,
        chat_attachments: true,
        bot_model_asset: true,
        herdr_core: true,
        worktrees: true,
        checkpoints: true,
        attention_triage: true,
        run_attribution: true,
        proposals: true,
        audit_log: true,
        todo_tags: true,
        todo_projects: true,
        todo_subtasks: true,
        todo_schedule: true,
        todo_props: true,
        todo_breakdown: true,
        todo_view_describe: true,
        fleet_terminal_v2: true,
        presets: true,
        artifact_links: true,
        usage_ledger: true,
        route_policies: true,
        native_harness: true,
        stats_rollup: true,
        plugin_management: true,
        skill_assets: true,
        connector_links: true,
        skills_registry: true,
        mcp_servers: true,
        bot_tools: true,
        connector_setup: true,
        memory_vault: true,
        prompt_apps: true,
        plugins_v1: true,
        chrome_relay: true,
        realtime_multimodal: true,
        mobile_pairing: true,
        interactive_artifacts: true,
        async_dispatch: asyncWorkerEnabled(),
        async_worker_admission: asyncWorkerEnabled(),
        social_workos_v2: true,
        intelligence_v3: true,
        browser_copilot_v1: true,
        lares_bot_v1: true,
        multi_bubble_delivery: true,
        memory_tombstones: true,
        federation_bridge_v1: true,
        steward_readiness_v1: true,
        resident_inbox_v1: true,
        agent_panes_v1: true,
        queue_lanes_v1: true,
        proactive_drafts_v1: true,
        playbook_skillify_v1: true,
        multimodal_media_v1: true,
        scenario_crews_v1: true,
        adaptive_pane_deck_v1: true,
        ecosystem_jobs_v1: true,
        commerce_entitlements_v1: true,
        agent_plan_v1: true,
        work_submenu_v1: true,
        freeform_panes_v1: true,
        onboarding_wizard_v1: true,
        aigora_native_v1: true,
        notification_channels: true,
        feishu_outbound: true,
        message_edit_v1: true,
        message_regenerate_v1: true,
        thread_fork_v1: true,
        side_chat_v1: true,
        goal_control_v1: true,
        team_playbook_mode_v1: true,
        routines_v1: routinesEnabled(),
        staged_playbook_v1: routinesEnabled(),
        run_budgets_v1: routinesEnabled(),
        hiring_org_v1: isHiringOrgEnabled(),
        byoa_adapters_v1: isHiringOrgEnabled(),
        asset_hub_v1: assetHubEnabled(),
        steward_patrol_v1: assetHubEnabled(),
        spatial_canvas_v1: true,
        agent_asset_uri_v1: true,
        asset_preview_plugins_v1: true,
        asset_library_v2: assetLibraryV2Enabled(),
        asset_library_v2_piles: assetLibraryM2Enabled('piles'),
        asset_library_v2_dedupe: assetLibraryM2Enabled('dedupe'),
        asset_library_v2_boards: assetLibraryM3Enabled('boards'),
      },
      limits: {
        max_artifact_bytes: MAX_ARTIFACT_BYTES,
        max_message_attachments: MAX_MESSAGE_ATTACHMENTS,
        max_asset_batch_ops: 500,
        max_bots: MAX_BOTS,
        max_message_chars: MAX_MESSAGE_CHARS,
        max_subagent_depth: Number(process.env.PA_MAX_SUBAGENT_DEPTH ?? MAX_SUBAGENT_DEPTH),
        max_subagent_depth_ceiling: MAX_SUBAGENT_DEPTH_CEILING,
        max_team_members: MAX_TEAM_MEMBERS,
        max_concurrent_worktrees: MAX_CONCURRENT_WORKTREES,
        max_queued_runs: DEFAULT_MAX_QUEUED_RUNS,
        max_todo_title_chars: 200,
        max_todo_body_chars: 4000,
      },
      kill_switches: { ...this.store.killSwitches },
      runtime: {
        ...this.runtime,
        native_readiness: 'ready' as const,
        auth: authReadiness(),
      },
    };
  }

  createGoal(owner_ref: string, input: { title: string; success_criteria: string; check_every_minutes?: number }, idempotencyKey?: string) {
    return this.goals.createGoal(owner_ref, input, idempotencyKey);
  }

  getGoal(owner: string, ref: string) {
    return this.goals.getGoal(owner, ref);
  }

  updateGoal(owner: string, ref: string, input: { status?: unknown; success_criteria?: unknown; expected_revision?: number }, ifMatch?: string) {
    return this.goals.updateGoal(owner, ref, input, ifMatch);
  }

  addObservation(owner: string, goal_ref: string, input: { source_event_id: string; kind: string; summary: string }) {
    return this.goals.addObservation(owner, goal_ref, input);
  }

  listRuns(owner: string, goal_ref: string) {
    return this.goals.listRuns(owner, goal_ref);
  }

  tick(owner: string) {
    return this.runs.tick(owner);
  }

  startRun(owner: string, goal: Goal, role: RunRole, trigger: string, key: string, link: RunLink = {}) {
    return this.runs.startRun(owner, goal, role, trigger, key, link);
  }

  drainQueuedRuns(owner: string, limit = DEFAULT_MAX_QUEUED_RUNS) {
    return this.runs.drainQueuedRuns(owner, limit);
  }

  checkHerdrLiveness() {
    return this.runs.checkHerdrLiveness();
  }

  reconcile(owner: string, ref: string) {
    return this.runs.reconcile(owner, ref);
  }

  reconcileResource(owner: string, kind: 'intent'|'run'|'commitment', ref: string, preferredOutcome: ReconcileOutcome = 'confirmed_succeeded') {
    return this.runs.reconcileResource(owner, kind, ref, preferredOutcome);
  }

  submitActionIntent(owner: string, input: Parameters<ActionIntentService['submitActionIntent']>[1], idempotencyKey?: string) {
    return this.intents.submitActionIntent(owner, input, idempotencyKey);
  }

  /** Optional executor for approved Tier 2 intents; throwing marks the intent `failed`. Default: none (approval is the effect). */
  executeApprovedIntent?: (intent: ActionIntent, ctx: { idempotency_key: string; attempt: number }) => void;

  approveActionIntent(owner: string, intentId: string, input: Parameters<ActionIntentService['approveActionIntent']>[2], ifMatch?: string) {
    return this.intents.approveActionIntent(owner, intentId, input, ifMatch);
  }

  mutateCommitmentLoop(owner: string, loopId: string, input: Parameters<ActionIntentService['mutateCommitmentLoop']>[2], ifMatch?: string) {
    return this.intents.mutateCommitmentLoop(owner, loopId, input, ifMatch);
  }

  actOnNotification(owner: string, notificationId: string, input: { action_id?: string; expected_revision?: number }, ifMatch?: string) {
    return this.intents.actOnNotification(owner, notificationId, input, ifMatch);
  }

  deleteTranscript(owner: string, transcriptId: string, input: { authentication?: { method?: string; proof_ref?: string } }) {
    return this.intents.deleteTranscript(owner, transcriptId, input);
  }

  requireBot(owner: string, botRef: string) {
    return this.bots.requireBot(owner, botRef);
  }

  uploadArtifact(owner: string, input: { bytes: Uint8Array; mime: string; title?: string }, idempotencyKey?: string) {
    return this.conversations.uploadArtifact(owner, input, idempotencyKey);
  }

  postChatEvent(owner: string, kind: 'bot'|'team', ref: string, type: ChatEventType, body: string, refs: Record<string, string> = {}) {
    return this.conversations.postChatEvent(owner, kind, ref, type, body, refs);
  }

  postBotMessageAs(owner: string, botRef: string, body: string, extra?: Partial<Pick<ChatMessage, 'bubbles'|'retracted'|'humanized_approval'|'run_pill'|'memory_imprint'>>, opts?: { silent_push?: boolean }) {
    return this.conversations.postBotMessageAs(owner, botRef, body, extra, opts);
  }

  recentBotTurns(owner: string, botRef: string, limit: number) {
    return this.conversations.recentBotTurns(owner, botRef, limit);
  }

  botName(botRef: string) {
    return this.conversations.botName(botRef);
  }

  listBotMessages(owner: string, botRef: string, afterSeq?: number, limit?: number) {
    return this.conversations.listBotMessages(owner, botRef, afterSeq, limit);
  }

  listTeamMessages(owner: string, teamRef: string, afterSeq?: number, limit?: number) {
    return this.conversations.listTeamMessages(owner, teamRef, afterSeq, limit);
  }

  createBot(owner: string, input: { display_name?: string; job?: string; role_summary?: string; prompt_config?: unknown }, idempotencyKey?: string) {
    return this.bots.createBot(owner, input, idempotencyKey);
  }

  updateBot(owner: string, botRef: string, input: Parameters<BotProfiles['updateBot']>[2], ifMatch?: string) {
    return this.bots.updateBot(owner, botRef, input, ifMatch);
  }

  reconcileInteractionLane(owner: string, kind: 'bot'|'team', ref: string, turnRef: string, outcome: RecoveryOutcome = 'cancelled') {
    return this.conversations.reconcileInteractionLane(owner, kind, ref, turnRef, outcome);
  }

  sendBotMessage(owner: string, botRef: string, input: { body?: string; message_ref?: string; idempotency_key?: string; attachments?: unknown }, idempotencyKey?: string) {
    return this.conversations.sendBotMessage(owner, botRef, input, idempotencyKey);
  }

  sendTeamMessage(owner: string, teamRef: string, input: { body?: string; attachments?: unknown }, idempotencyKey?: string) {
    return this.conversations.sendTeamMessage(owner, teamRef, input, idempotencyKey);
  }

  listRuntimes() {
    return this.conversations.listRuntimes();
  }

  listRuntimeAdapters() {
    return this.conversations.listRuntimeAdapters();
  }

  probeRuntime(runtimeRef: string) {
    return this.conversations.probeRuntime(runtimeRef);
  }

  getLastTurnFallbackTrace(threadKey: string) {
    return this.conversations.getLastTurnFallbackTrace(threadKey);
  }

  private get runtimeTurns() { return this.conversations.runtimeTurns; }

  private onRuntimeStep(spec: AgentAdapterSpec, threadKey: string, step: RuntimeStepEvent, meta?: { owner?: string; botRef?: string }) {
    return this.conversations.onRuntimeStep(spec, threadKey, step, meta);
  }

  private finishRuntimeTurn(threadKey: string, outcome: 'done' | 'unknown' | 'failed', messages: CheckpointInput['messages_snapshot'] = []) {
    return this.conversations.finishRuntimeTurn(threadKey, outcome, messages);
  }

  editMessage(owner: string, rawThread: string, messageRef: string, input: { body?: unknown; expected_seq?: number }, idempotencyKey?: string) {
    return this.conversations.editMessage(owner, rawThread, messageRef, input, idempotencyKey);
  }

  regenerateMessage(owner: string, rawThread: string, messageRef: string, idempotencyKey?: string) {
    return this.conversations.regenerateMessage(owner, rawThread, messageRef, idempotencyKey);
  }

  forkThread(owner: string, rawThread: string, input: { from_message_ref?: unknown; display_name?: unknown }, idempotencyKey?: string) {
    return this.conversations.forkThread(owner, rawThread, input, idempotencyKey);
  }

  sideChat(owner: string, rawThread: string, input: { question?: unknown }, idempotencyKey?: string) {
    return this.conversations.sideChat(owner, rawThread, input, idempotencyKey);
  }

  listThreadCommands(owner: string, rawThread: string) {
    return this.conversations.listThreadCommands(owner, rawThread);
  }

  runChatCommand(owner: string, rawThread: string, input: { name?: unknown; args?: unknown; confirm_digest?: unknown }, idempotencyKey?: string) {
    return this.conversations.runChatCommand(owner, rawThread, input, idempotencyKey);
  }

  upsertMigratedConnector(owner: string, connector: ConnectorItem) {
    return this.connectorMessages.upsertMigratedConnector(owner, connector);
  }

  upsertMigratedBot(owner: string, input: { bot_ref: string; display_name: string; role_summary: string; job: BotJob; runtime_ref: string }) {
    return this.connectorMessages.upsertMigratedBot(owner, input);
  }

  migrateLegacy(owner: string, options: LegacyMigrationOptions) {
    return this.connectorMessages.migrateLegacy(owner, options);
  }

  listConnectors(owner: string) {
    return this.connectorMessages.listConnectors(owner);
  }

  probeConnector(owner: string, ref: string) {
    return this.connectorMessages.probeConnector(owner, ref);
  }

  listConnectorMessages(owner: string, ref: string, afterSeq?: number) {
    return this.connectorMessages.listConnectorMessages(owner, ref, afterSeq);
  }

  connectorTestMessage(owner: string, ref: string, input: { body?: unknown }, idempotencyKey?: string) {
    return this.connectorMessages.connectorTestMessage(owner, ref, input, idempotencyKey);
  }

  simulateConnectorInbound(owner: string, ref: string, input: { body?: unknown; author?: unknown }, idempotencyKey?: string) {
    return this.connectorMessages.simulateConnectorInbound(owner, ref, input, idempotencyKey);
  }

  seedFakeConnector(owner: string) {
    return this.connectorMessages.seedFakeConnector(owner);
  }

  simulateControlEvent(owner: string, kind: 'digest_drift'|'herdr_events_lost'|'cursor_expired'|'run_completed_goal_active') {
    return this.connectorMessages.simulateControlEvent(owner, kind);
  }

  assertWritable() {
    if (this.store.killSwitches.writer || this.store.killSwitches.surface) {
      throw new ControlPlaneApiError(
        503,
        'writer_unavailable',
        'Writer or surface kill-switch is active; mutations are blocked fail-closed.',
        true,
        'inspect_kill_switches',
      );
    }
  }

  private projectTeam(team: AgentTeam): AgentTeam {
    return teamsFor(this).project(team);
  }

  private requireTeam(owner: string, teamRef: string) {
    return teamsFor(this).require(owner, teamRef);
  }

  queueSummary(owner: string, target?: { bot_ref?: string; team_ref?: string }) {
    return this.runs.queueSummary(owner, target);
  }

  reservationReceipt(owner: string, target: { bot_ref?: string; team_ref?: string } = {}) {
    return this.runs.reservationReceipt(owner, target);
  }

  listTeams(owner: string) {
    return teamsFor(this).list(owner);
  }

  getTeam(owner: string, teamRef: string) {
    return teamsFor(this).get(owner, teamRef);
  }

  createTeam(owner: string, input: TeamCreateInput, idempotencyKey?: string) {
    return teamsFor(this).create(owner, input, idempotencyKey);
  }

  updateTeam(owner: string, teamRef: string, input: TeamUpdateInput, ifMatch?: string) {
    return teamsFor(this).update(owner, teamRef, input, ifMatch);
  }

  upsertTeamMember(owner: string, teamRef: string, input: TeamMemberInput, ifMatch?: string) {
    return teamsFor(this).upsertMember(owner, teamRef, input, ifMatch);
  }

  removeTeamMember(owner: string, teamRef: string, memberRef: string, ifMatch?: string) {
    return teamsFor(this).removeMember(owner, teamRef, memberRef, ifMatch);
  }

  setTeamState(owner: string, teamRef: string, state: 'active'|'paused', ifMatch?: string) {
    return teamsFor(this).setState(owner, teamRef, state, ifMatch);
  }

  private assertTeamCanRun(team: AgentTeam) {
    teamsFor(this).assertCanRun(team);
  }

  dispatchToTeam(owner: string, teamRef: string, input: Parameters<SubagentService['dispatchToTeam']>[2], idempotencyKey?: string) {
    return this.subagents.dispatchToTeam(owner, teamRef, input, idempotencyKey);
  }

  spawnSubagent(owner: string, parentRef: string, input: Parameters<SubagentService['spawnSubagent']>[2], idempotencyKey?: string) {
    return this.subagents.spawnSubagent(owner, parentRef, input, idempotencyKey);
  }

  startStageRun(owner: string, rootRunRef: string, input: Parameters<SubagentService['startStageRun']>[2], idempotencyKey?: string) {
    return this.subagents.startStageRun(owner, rootRunRef, input, idempotencyKey);
  }

  runFamily(owner: string, runRef: string) {
    return this.runs.runFamily(owner, runRef);
  }

  listRunEventViews(owner: string, runRef: string) {
    return this.runs.listRunEventViews(owner, runRef);
  }

  listRunEvents(owner: string, runRef: string) {
    return this.runs.listRunEvents(owner, runRef);
  }

  snapshot(owner: string) {
    return this.views.snapshot(owner);
  }

  snapshotSlice(owner: string, sections: readonly string[]) {
    return this.views.snapshotSlice(owner, sections);
  }

  projectPane(pane: HerdrAgentProjection) {
    return this.herdr.projectPane(pane);
  }

  herdrHierarchyCoverage(owner?: string) {
    return this.herdr.herdrHierarchyCoverage(owner);
  }

  projectAsyncAdmission(run: Run, receiptRef = run.receipt_ref ?? run.idempotency_key) {
    return this.runProjection.projectAsyncAdmission(run, receiptRef);
  }

  projectRun(run: Run) {
    return this.runProjection.projectRun(run);
  }

  listRunSteps(owner: string, runRef: string) {
    return this.runProjection.listRunSteps(owner, runRef);
  }

  eventsSince(owner: string, cursor: number) {
    const owned = new Set([...this.store.goals.values()].filter((g) => g.owner_ref === owner).map((g) => g.ref));
    return this.store.events
      .slice(cursor)
      .filter((event) => owned.has(event.correlation.goal_ref ?? '') || event.correlation.owner_ref === owner);
  }

  requestApproval(owner: string, runRef: string, subagentLabel?: string, kind?: Approval['kind']) {
    return this.approvals.requestApproval(owner, runRef, subagentLabel, kind);
  }

  requestCredentialImport(owner: string, input: CredentialImportInput) {
    return this.approvals.requestCredentialImport(owner, input);
  }

  revokeCredentialImport(owner: string, ref: string) {
    return this.approvals.revokeCredentialImport(owner, ref);
  }

  submitBrief(owner: string, input: { markdown?: unknown; parent_run_ref?: string; team_ref?: string; goal_ref?: string }) {
    return this.approvals.submitBrief(owner, input);
  }

  getBrief(owner: string, ref: string) {
    return this.approvals.getBrief(owner, ref);
  }

  listBriefs(owner: string) {
    return this.approvals.listBriefs(owner);
  }

  projectBrief(brief: Brief, full = true) {
    return this.approvals.projectBrief(brief, full);
  }

  launchBrief(owner: string, ref: string) {
    return this.approvals.launchBrief(owner, ref);
  }

  cancelBrief(owner: string, ref: string) {
    return this.approvals.cancelBrief(owner, ref);
  }

  reconcileBrief(owner: string, ref: string) {
    return this.approvals.reconcileBrief(owner, ref);
  }

  reportBrief(owner: string, ref: string, claims: unknown) {
    return this.approvals.reportBrief(owner, ref, claims);
  }

  requestBriefMerge(owner: string, ref: string) {
    return this.approvals.requestBriefMerge(owner, ref);
  }

  requestBriefBypass(owner: string, ref: string, ttlS: unknown) {
    return this.approvals.requestBriefBypass(owner, ref, ttlS);
  }

  private bridgeRuntimePermission(spec: { runtime_ref: string; display_name: string }, req: RuntimePermissionRequest) {
    return this.approvals.bridgeRuntimePermission(spec, req);
  }

  briefBypassFor(owner: string, runRef: string, tier: number, tool: string) {
    return this.approvals.briefBypassFor(owner, runRef, tier, tool);
  }

  approvalGuardPreview(owner: string, approvalRef: string) {
    return this.approvals.approvalGuardPreview(owner, approvalRef);
  }

  decideApproval(owner: string, approvalRef: string, decision: 'approved'|'denied', feedback?: string, guards?: { expected_digest?: string; expected_revision?: number; idempotencyKey?: string }) {
    return this.approvals.decideApproval(owner, approvalRef, decision, feedback, guards);
  }

  sweepExpiredProposals(owner: string) {
    return this.approvals.sweepExpiredProposals(owner);
  }

  createProposal(owner: string, rawInput: unknown, idempotencyKey?: string) {
    return this.approvals.createProposal(owner, rawInput, idempotencyKey);
  }

  listProposals(owner: string, status?: string) {
    return this.approvals.listProposals(owner, status);
  }

  decideProposal(owner: string, proposalRef: string, input: { kind?: string; option_id?: string; reason?: string }, idempotencyKey?: string, ifMatch?: string) {
    return this.approvals.decideProposal(owner, proposalRef, input, idempotencyKey, ifMatch);
  }

  queryAudit(owner: string, query: AuditQuery) {
    return this.approvals.queryAudit(owner, query);
  }

  describeTodoView(owner: string, text: string) {
    return this.approvals.describeTodoView(owner, text);
  }

  stopRun(owner: string, runRef: string) {
    return this.runs.stopRun(owner, runRef);
  }

  listPlaybooks() {
    return this.subagents.listPlaybooks();
  }

  listActionCatalog(query?: string, domain?: string) {
    return this.subagents.listActionCatalog(query, domain);
  }

  getRunTree(owner: string, runRef: string) {
    return this.subagents.getRunTree(owner, runRef);
  }

  handoffSubagent(owner: string, fromRunRef: string, input: Parameters<SubagentService['handoffSubagent']>[2], idempotencyKey?: string) {
    return this.subagents.handoffSubagent(owner, fromRunRef, input, idempotencyKey);
  }

  listHerdrTemplates() {
    return this.herdr.listHerdrTemplates();
  }

  replaceHerdrWorkspacePanes(owner: string, agents: HerdrWorkspaceAgent[], workspaces: HerdrWorkspaceInfo[]) {
    return this.herdr.replaceHerdrWorkspacePanes(owner, agents, workspaces);
  }

  markHerdrWorkspaceDisconnected(owner: string, _reason: string) {
    return this.herdr.markHerdrWorkspaceDisconnected(owner, _reason);
  }

  ingestHerdrEvent(owner: string, input: Partial<HerdrLifecycleEvent>) {
    return this.herdr.ingestHerdrEvent(owner, input);
  }

  takeoverHerdrPane(owner: string, paneId: string, expectedControllerOwner: string, idempotencyKey: string) {
    return this.herdr.takeoverHerdrPane(owner, paneId, expectedControllerOwner, idempotencyKey);
  }

  handbackHerdrPane(owner: string, paneId: string, expectedControllerOwner: string, idempotencyKey: string) {
    return this.herdr.handbackHerdrPane(owner, paneId, expectedControllerOwner, idempotencyKey);
  }

  finalizeRunTurn(owner: string, run: Run, summaryNote?: string) {
    return this.runs.finalizeRunTurn(owner, run, summaryNote);
  }

  steerRun(owner: string, runRef: string, input: { message?: string; only_if?: 'idle'|'working' }, idempotencyKey?: string) {
    return this.runs.steerRun(owner, runRef, input, idempotencyKey);
  }

  waitRun(owner: string, runRef: string, input: { mode?: HerdrWaitMode } = {}) {
    return this.runs.waitRun(owner, runRef, input);
  }

  createWorktree(owner: string, input: { workspace_ref?: string; branch?: string; base_branch?: string; team_ref?: string }, idempotencyKey?: string) {
    return this.checkpoints.createWorktree(owner, input, idempotencyKey);
  }

  releaseWorktree(owner: string, worktreeRef: string, input: { force?: boolean } = {}) {
    return this.checkpoints.releaseWorktree(owner, worktreeRef, input);
  }

  cleanupWorktree(owner: string, worktreeRef: string, input: { force_discard_dirty?: boolean } = {}) {
    return this.checkpoints.cleanupWorktree(owner, worktreeRef, input);
  }

  checkpointStore() {
    return this.checkpoints.checkpointStore();
  }

  flushRunCheckpoints() {
    return this.checkpoints.flushRunCheckpoints();
  }

  runTurnSnapshot(run: Run, messages: CheckpointInput['messages_snapshot']) {
    return this.checkpoints.runTurnSnapshot(run, messages);
  }

  createRunCheckpoint(owner: string, runRef: string, input: { label?: string; changed_files?: string[]; insertions?: number; deletions?: number }, idempotencyKey?: string) {
    return this.checkpoints.createRunCheckpoint(owner, runRef, input, idempotencyKey);
  }

  listRunCheckpoints(owner: string, runRef: string) {
    return this.checkpoints.listRunCheckpoints(owner, runRef);
  }

  restoreCheckpoint(owner: string, checkpointRef: string, input: { confirm_digest?: string } = {}, idempotencyKey?: string) {
    return this.checkpoints.restoreCheckpoint(owner, checkpointRef, input, idempotencyKey);
  }

  settleTriageTarget(owner: string, kind: TriageTargetKind, ref: string, input: { settled?: boolean } = {}) {
    return this.herdr.settleTriageTarget(owner, kind, ref, input);
  }

  snoozeTriageTarget(owner: string, kind: TriageTargetKind, ref: string, input: { until?: string | null; minutes?: number }) {
    return this.herdr.snoozeTriageTarget(owner, kind, ref, input);
  }

  sweepExpiredSnoozes(owner: string) {
    return this.herdr.sweepExpiredSnoozes(owner);
  }

  listInboxTriage(owner: string) {
    return this.herdr.listInboxTriage(owner);
  }

  completeGoal(owner: string, goalRef: string, input: { summary: string; source_ref?: string }) {
    return this.goals.completeGoal(owner, goalRef, input);
  }

  getCommitment(owner: string, goalRef: string) {
    return this.goals.getCommitment(owner, goalRef);
  }
}
