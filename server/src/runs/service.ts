import type { RunCheckpointStore, CheckpointInput, RunCheckpoint } from '../run-kernel/checkpoint.js';
import type { HerdrReconcilePort } from '../run-kernel/herdr-reconcile.js';
import type { ArtifactService, RunStep } from '../artifacts.js';
import { botQueueLimit } from '../queue/limits.js';
import {
  coalesceRunAdmission,
  evaluateClaimVerdict,
  evaluateRunAdmission,
  holdsQueuedSlot,
  holdsReservation,
  countReservations,
} from '../queue/admission-boundary.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { ACTIVE_RUN_STATUSES, asyncWorkerEnabled, isActiveRun, isQueuedRun } from '../shared/run-queue.js';
import { DEFAULT_MAX_QUEUED_RUNS } from '../teams/constants.js';
import type { RuntimeRegistry } from '../runtime/registry.js';
import { stripSecretText } from '../import/secrets.js';
import { CliPtyRuntime } from '../runtime/cli-pty.js';
import { CodexRuntime } from '../runtime/codex.js';
import { adaptRuntimeDriver, type BotSessionStore, normalizeRuntimeRef } from '../runtime/execution-driver.js';
import { defaultTemplateForRole, type HerdrCoreClient, type HerdrLifecycleEvent, type HerdrWaitMode } from '../runtime/herdr-core.js';
import type { OutboxService } from '../runtime/outbox.js';
import type { WorktreeManager } from '../runtime/worktree.js';
import { runtimeKindFromRef } from '../agents-audit.js';
import type { UsageRoutingService } from '../usage/index.js';
import type { ModelGateway } from '../gateway/model-gateway.js';
import { projectLegacyEvent, type RunEventSpine, type RunEvent } from '../spine/run-events.js';
import type { RuntimeRepositoryLike, ReconcileOutcome, RunRole, Run, HerdrAgentProjection, RunLink } from './types.js';
import type { Decision, Goal } from '../goals/types.js';
import {
  MAX_MESSAGE_CHARS,
  type BotProfile,
  type ChatEventType,
  type ChatMessage,
  type ChatThreadKind,
  type AgentTeam,
} from '../subagents/types.js';
import { type HermesAdapter, FakeHermesAdapter } from './hermes.js';
import type { Store } from '../goals/store.js';
import type { RunProjection } from './projection.js';
import type { ControlSnapshot } from '../goals/snapshot.js';

export interface RunServicePorts extends Pick<RunService, 'startRun' | 'runFamily' | 'listRunEvents'> {
  readonly artifacts: ArtifactService;
  readonly assertWritable: () => void;
  readonly botName: (botRef: string) => string;
  readonly botSessions: BotSessionStore;
  readonly checkpointStore: () => RunCheckpointStore;
  readonly defaultRuntimeRef: 'rt_fake' | 'rt_pa_native';
  readonly gateway: ModelGateway;
  readonly requireBot: (owner: string, botRef: string) => BotProfile;
  readonly getGoal: (owner: string, ref: string) => Goal | undefined;
  readonly herdrCore: HerdrCoreClient;
  readonly hermes: HermesAdapter;
  readonly ingestHerdrEvent: (owner: string, event: Partial<HerdrLifecycleEvent>) => { pane: HerdrAgentProjection };
  readonly outbox: OutboxService;
  readonly postChatEvent: (owner: string, kind: 'bot' | 'team', ref: string, type: ChatEventType, body: string, refs?: Record<string, string>) => ChatMessage;
  readonly projectRun: RunProjection['projectRun'];
  readonly runEvents: RunEventSpine;
  readonly runTurnSnapshot: (run: Run, messages: CheckpointInput['messages_snapshot']) => CheckpointInput;
  readonly runtimes: RuntimeRegistry;
  readonly snapshot: ControlSnapshot['snapshot'];
  readonly store: Store;
  readonly sweepExpiredSnoozes: (owner: string) => void;
  readonly usage: UsageRoutingService;
  readonly worktrees: WorktreeManager;
}

interface RunServiceHooks {
  readonly cancelPendingRuntimeApprovals: (owner: string, filter: { runRef?: string; threadKey?: string }, reason: string) => void;
  readonly clearSettled: (key: string, owner: string, targetRef: string) => void;
  readonly disposed: boolean;
  readonly herdrReconcile: HerdrReconcilePort | undefined;
  readonly persistTurn: (run: Run, snapshot: CheckpointInput) => Promise<RunCheckpoint>;
  readonly postChat: (owner: string, kind: ChatThreadKind, ref: string, input: Parameters<Store['addChatMessage']>[2], opts?: { silent_push?: boolean }) => ChatMessage;
  readonly requireTeam: (owner: string, teamRef: string) => AgentTeam;
  readonly runtimeRepository: RuntimeRepositoryLike | undefined;
  readonly upsertHerdrPaneFromTerminal: (owner: string, terminal: { terminal_id: string; parent_terminal_id?: string; template_name?: string; machine_ref: string; osc_state: string; turn_seq: number; labels: Record<string, string> }, run?: Run) => HerdrAgentProjection;
  readonly workerRef: string;
}

export class RunService {
  private queuedRunInputs = new Map<string, { brief?: string; parent_terminal_id?: string }>();
  private queuedRunLeases = new Map<string, { workerRef: string; leaseToken: string }>();
  private queuedRunHeartbeats = new Map<string, ReturnType<typeof setInterval>>();
  constructor(private readonly ports: RunServicePorts, private readonly hooks: RunServiceHooks) {}

  /** Run 的执行 Bot：编队顶层 Run 归组长；子 Agent 与非编队 Run 不归属具体 Bot */
  runBot(run: Run): string | undefined {
    if (run.bot_ref) return run.bot_ref;
    if (!run.team_ref || run.parent_run_ref) return undefined;
    return this.ports.store.agentTeams.get(run.team_ref)?.lead_bot_ref;
  }

  /** fake 脚本走完：Run 记为「本次结束」（completed），Goal 不变；成果贴回会话 */
  finishScriptedRun(run: Run, produced: string[]) {
    run.status = 'completed';
    run.summary = '本次结束：步骤已走完，成果已交付（Goal 状态保持独立权威）。';
    run.revision++;
    run.updated_at = now();
    this.hooks.persistTurn(run, this.ports.runTurnSnapshot(run, [{ role: 'assistant', content: run.summary }]));
    this.ports.store.emit(
      'run.status_changed',
      run.ref,
      {
        goal_ref: run.goal_ref,
        run_ref: run.ref,
        owner_ref: run.owner_ref,
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
      },
      { status: run.status, summary: run.summary },
      run.revision,
    );
    const team = run.team_ref ? this.ports.store.agentTeams.get(run.team_ref) : undefined;
    if (!team) return;
    if (run.parent_run_ref) {
      this.hooks.postChat(run.owner_ref, 'team', team.team_ref, {
        author: { kind: 'system' },
        kind: 'event',
        body: `子 Agent 本次结束，交回 ${produced.length} 份成果给 ${this.ports.botName(team.lead_bot_ref)}。`,
        event: { type: 'run_finished', refs: { run_ref: run.ref, team_ref: team.team_ref, goal_ref: run.goal_ref } },
        attachments: produced,
      });
      return;
    }
    this.hooks.postChat(run.owner_ref, 'team', team.team_ref, {
      author: { kind: 'bot', ref: team.lead_bot_ref },
      kind: 'text',
      body: `这次的成果整理好了，共 ${produced.length} 份。本次结束不代表目标完成，目标要等你确认。`,
      attachments: produced,
    });
    this.ports.postChatEvent(run.owner_ref, 'bot', team.lead_bot_ref, 'run_finished', `本次结束：编队「${team.display_name}」的任务已走完步骤。`, {
      run_ref: run.ref,
      team_ref: team.team_ref,
      goal_ref: run.goal_ref,
    });
  }

  async tick(owner: string) {
    this.ports.sweepExpiredSnoozes(owner);
    const decisions: { goal_ref: string; decision: Decision; run?: Run }[] = [];
    for (const goal of this.ports.store.goals.values()) {
      if (goal.owner_ref !== owner || goal.status === 'completed' || goal.status === 'cancelled' || goal.paused_at) continue;
      const observation = [...this.ports.store.observations.values()].find(
        (o) => o.owner_ref === owner && o.goal_ref === goal.ref && o.status === 'new',
      );
      const due = Date.now() >= Date.parse(goal.next_check_at);
      if (!observation && !due) {
        decisions.push({ goal_ref: goal.ref, decision: 'no_change' });
        continue;
      }
      const key = owner + ':' + goal.ref + ':' + (observation?.source_event_id ?? goal.next_check_at);
      if (this.ports.store.idempotency.has(key)) {
        decisions.push({ goal_ref: goal.ref, decision: 'suppress' });
        continue;
      }
      const role = observation ? 'researcher' : 'lead';
      const run = await this.ports.startRun(owner, goal, role, observation ? 'observation' : 'schedule', key);
      if (observation) observation.status = 'consumed';
      goal.status = run.status === 'unknown' ? 'blocked' : 'running';
      goal.revision++;
      goal.updated_at = now();
      decisions.push({
        goal_ref: goal.ref,
        decision: run.status === 'unknown' ? 'suppress' : role === 'researcher' ? 'run_research' : 'run_lead',
        run,
      });
    }
    return decisions;
  }

  async startRun(
    owner: string,
    goal: Goal,
    role: RunRole,
    trigger: string,
    key: string,
    link: RunLink = {},
  ): Promise<Run> {
    return coalesceRunAdmission(this.ports.store, key, async () => {
      const { parent_terminal_id, brief, tags, beforeAdmission, ...runLink } = link;
      const admission = evaluateRunAdmission(this.ports.store, {
        owner,
        idempotency_key: key,
        team_ref: runLink.team_ref,
        bot_ref: runLink.bot_ref,
        durable_queue_enabled: Boolean(this.hooks.runtimeRepository),
      });
      if (admission.decision === 'replay') {
        return admission.existing_run;
      }
      const ref = id('run');
      if (beforeAdmission) await beforeAdmission(ref);
      const hold = beforeAdmission ? undefined : this.ports.gateway.reserveDispatch(owner, ref, runLink.bot_ref ?? 'unassigned', runLink.team_ref);
      const reservation = hold && await hold;
      const template_name = runLink.template_name ?? defaultTemplateForRole(role);
      let dispatched_by = runLink.dispatched_by;
      if (!dispatched_by) {
        if (trigger === 'schedule') dispatched_by = { kind: 'schedule' };
        else if (trigger === 'user' || trigger === 'quick_intent') dispatched_by = { kind: 'user' };
      }
      const matchedRoute = this.ports.usage.matchPolicy(owner, {
        bot_ref: runLink.bot_ref,
        team_ref: runLink.team_ref,
        tags,
        template_name,
      });
      const resolvedRuntimeRef =
        runLink.runtime_ref ??
        (matchedRoute ? `rt_${matchedRoute.target.runtime_kind}` : undefined);
      const shouldQueue = admission.decision === 'admit_queued';
      const durableQueueRequired = admission.decision === 'admit_queued' && admission.durable_queue_required;
      const queuedAt = now();
      const run: Run = {
        ...runLink,
        ...(reservation && { budget_reservation_ref: reservation.reservation_ref }),
        ...(dispatched_by ? { dispatched_by } : {}),
        ...(resolvedRuntimeRef ? { runtime_ref: resolvedRuntimeRef } : {}),
        ref,
        owner_ref: owner,
        goal_ref: goal.ref,
        role,
        template_name,
        status: 'accepted',
        queue_state: shouldQueue ? 'queued' : 'claimed',
        queue_priority: trigger === 'subagent' ? 70 : 80,
        queue_enqueued_at: queuedAt,
        ...(shouldQueue ? {} : { queue_claimed_at: queuedAt }),
        queue_budget: 1,
        trigger,
        session_authority: 'personal_assistant_api_session',
        idempotency_key: key,
        turn_status: 'running',
        turn_seq: 1,
        revision: 1,
        created_at: now(),
        updated_at: now(),
      };
      // Durable admission is the first write in PostgreSQL queue mode. Do not
      // expose the Run through the in-memory projection until the transaction has
      // admitted both the run and its queue item.
      if (durableQueueRequired && this.hooks.runtimeRepository) {
        const admissionParentTerminalId = parent_terminal_id
          ?? (run.parent_run_ref ? this.ports.store.runs.get(run.parent_run_ref)?.herdr_terminal_id : undefined);
        const bounded = (value: string, max = 256) => value.slice(0, max);
        const context = {
          ...(brief !== undefined ? { brief: bounded(brief, MAX_MESSAGE_CHARS) } : {}),
          ...(admissionParentTerminalId !== undefined ? { parent_terminal_id: bounded(admissionParentTerminalId) } : {}),
          ...(run.parent_run_ref !== undefined ? { parent_run_ref: bounded(run.parent_run_ref) } : {}),
          ...(run.team_ref !== undefined ? { team_ref: bounded(run.team_ref) } : {}),
          goal_ref: goal.ref,
          ...(reservation && { budget_reservation_ref: reservation.reservation_ref }),
          idempotency_key: key,
          role: run.role,
          trigger,
          ...(run.runtime_ref !== undefined ? { runtime_ref: bounded(run.runtime_ref) } : {}),
          ...(run.template_name !== undefined ? { template_name: bounded(run.template_name) } : {}),
          ...(run.worktree_ref !== undefined ? { worktree_ref: bounded(run.worktree_ref) } : {}),
          ...(run.worktree_mode !== undefined ? { worktree_mode: bounded(run.worktree_mode) } : {}),
        } satisfies Record<string, unknown>;
        await this.hooks.runtimeRepository.admitRun({
          runRef: ref,
          ownerRef: owner,
          status: 'admitted',
          priority: run.queue_priority,
          source: 'control_plane',
          correlationRef: goal.ref,
          data: context,
          queue: {
            queueItemId: ref,
            itemKind: 'run',
            payload: context,
            dedupeKey: key,
          },
        });
      }

      this.ports.store.runs.set(ref, run);
      this.ports.store.idempotency.set(key, ref);

      // The async worker owns claim/execute later; keep the synchronous fake path unchanged.
      if (shouldQueue) {
        run.summary = '已进入队列，等待 worker claim（不代表外部执行已开始）。';
        run.revision++;
        run.updated_at = now();
        this.queuedRunInputs.set(ref, {
          ...(brief !== undefined ? { brief: brief.slice(0, MAX_MESSAGE_CHARS) } : {}),
          ...(parent_terminal_id !== undefined ? { parent_terminal_id } : {}),
        });
        this.ports.store.emit(
          'run.queued',
          ref,
          { goal_ref: goal.ref, run_ref: ref, owner_ref: owner, ...(run.team_ref ? { team_ref: run.team_ref } : {}) },
          { status: run.status, queue_state: run.queue_state, queue_priority: run.queue_priority },
          run.revision,
        );
        return run;
      }

      await this.executeClaimedRun(run, goal, role, key, parent_terminal_id, brief);
      return run;
    });
  }

  /** Execute a claimed Run. Admission and execution are deliberately separate for the in-memory worker. */
  private async executeClaimedRun(
    run: Run,
    goal: Goal,
    role: RunRole,
    key: string,
    parent_terminal_id?: string,
    brief?: string,
    queueLeaseToken?: string,
  ) {
    const execStartedMs = Date.now();
    const owner = run.owner_ref;
    const ref = run.ref;
    const template_name = run.template_name ?? defaultTemplateForRole(role);
    const effectiveRuntimeRef = normalizeRuntimeRef(run.runtime_ref)
      ?? (!(this.ports.hermes instanceof FakeHermesAdapter) ? this.ports.defaultRuntimeRef : undefined);
    const registeredDriver = effectiveRuntimeRef && effectiveRuntimeRef !== 'rt_herdr_core' && effectiveRuntimeRef !== 'rt_fake'
      ? this.ports.runtimes.get(effectiveRuntimeRef)
      : undefined;
    const allowExternalDriver = !(this.ports.hermes instanceof FakeHermesAdapter) || (!(registeredDriver instanceof CodexRuntime) && !(registeredDriver instanceof CliPtyRuntime));
    const driverReady = Boolean(allowExternalDriver && registeredDriver?.sendTurn && registeredDriver.probe().state === 'ready');

    const messages: CheckpointInput['messages_snapshot'] = [{ role: 'user', content: stripSecretText(brief ?? goal.title).text }];
    const store = this.ports.checkpointStore();
    const prior = await store.resumeFromLatest(owner, ref);
    if (prior) throw new ControlPlaneApiError(409, 'reconcile_required', 'An interrupted turn requires reconciliation.');
    const intent = this.ports.runTurnSnapshot(run, messages);
    intent.tool_ledger.push({ name: 'dispatch', command_ref: key, status: 'pending', side_effect: true });
    await store.reserveTurn(intent);
    const hold = run.budget_reservation_ref;
    if (hold) await this.ports.gateway.beginDispatch(owner, hold, ref);

    if (run.runtime_ref === 'rt_herdr_core') {
      const eff = this.ports.outbox.enqueueEffect(
        owner,
        'herdr_spawn',
        {
          run_ref: ref,
          template_name,
          parent_terminal_id,
          worktree_ref: run.worktree_ref,
        },
        ref,
      );
      try {
        await this.ports.outbox.executeEffect<Awaited<ReturnType<HerdrCoreClient['spawnTerminal']>>>(eff, async () => {
          const wtLease = run.worktree_ref ? this.ports.store.worktrees.get(run.worktree_ref) : undefined;
          const admission = await this.hooks.herdrReconcile?.dispatchCommand(owner, ref, key);
          const command = admission?.command ?? key;
          const prompt = this.hooks.herdrReconcile ? [brief ?? goal.title, '', 'Lares dispatch ' + computeDigest(JSON.stringify([ref, command]))].join('\n') : brief ?? goal.title;
          const dispatchedAt = new Date();
          const spawned = await this.ports.herdrCore.spawnTerminal({
            name: ref.slice(0, 24),
            template_name,
            task_brief: prompt,
            ...(wtLease?.worktree_path_label ? { cwd: wtLease.worktree_path_label } : {}),
            ...(parent_terminal_id ? { parent_terminal_id } : {}),
            keep: true,
            labels: {
              pa_owner: owner,
              pa_run: ref,
              pa_goal: goal.ref,
              ...(run.team_ref ? { pa_team: run.team_ref } : {}),
              ...(run.worktree_ref ? { pa_worktree: run.worktree_ref } : {}),
            },
          });
          if (spawned.ok) {
            run.status = 'running';
            run.herdr_terminal_id = spawned.terminal.terminal_id;
            run.herdr_command_ref = command;
            run.herdr_payload_digest = admission?.payloadDigest ?? computeDigest(prompt);
            await this.hooks.herdrReconcile?.bind(owner, ref, command, spawned.terminal.machine_ref, spawned.terminal.terminal_id, prompt, dispatchedAt);
            run.hermes_run_id = `herdr_${spawned.terminal.terminal_id}`;
            run.summary = `Herdr Core 终端 (${spawned.terminal.terminal_id} · ${template_name}) 运行中。`;
            this.hooks.upsertHerdrPaneFromTerminal(owner, spawned.terminal, run);
            return { status: 'completed', summary: run.summary, value: spawned };
          }
          // Herdr socket disconnected during spawn: isolate observability failure or mark unknown
          run.status = 'unknown';
          run.hermes_run_id = 'herdr_unconfirmed';
          run.summary = `Herdr Core 终端拉起结果未知（${spawned.detail}），禁止盲目重派，请先对账。`;
          this.ports.store.emit(
            'herdr.observability_disconnected',
            ref,
            { run_ref: ref, goal_ref: goal.ref, owner_ref: owner },
            { reason: spawned.reason, detail: spawned.detail },
            run.revision,
            'herdr',
          );
          return { status: 'unknown', summary: run.summary, value: spawned };
        }, { deferDurableSettlement: Boolean(this.hooks.runtimeRepository?.settleExecution && queueLeaseToken) });
      } catch {
        run.status = 'unknown';
        run.hermes_run_id = 'herdr_interrupted';
        run.summary = 'Outbox Effect 执行中断，Run 处于 unknown 状态，仅允许对账。';
      }
    } else if (registeredDriver && driverReady) {
      run.runtime_ref = registeredDriver.runtime_ref;
      run.status = 'running';
      const taskPrompt = (brief ?? goal.title).trim() || goal.title;
      const stepSource = registeredDriver.runtime_ref === 'rt_pa_native' ? 'pa_native' : 'control_plane_synth';
      const execDriver = adaptRuntimeDriver(registeredDriver, this.ports.botSessions);
      const botRef = run.bot_ref ?? `run_bot_${ref}`;
      const laneKey = run.bot_ref ? `${owner}:bot:${run.bot_ref}` : `run:${ref}`;
      const planStep = this.ports.artifacts.startStep(run, {
        kind: 'plan',
        title: `${registeredDriver.display_name} 打开会话并加载目标上下文`,
        source: stepSource,
      });
      let execStep: RunStep | undefined;
      try {
        const session = await execDriver.openSession({
          owner_ref: owner,
          bot_ref: botRef,
          runtime_ref: registeredDriver.runtime_ref,
          run_ref: ref,
          ...(run.team_ref ? { team_ref: run.team_ref } : {}),
          ...(run.worktree_ref ? { worktree_lease_id: run.worktree_ref } : {}),
          lane_key: laneKey,
        });
        this.ports.artifacts.finishStep(run, planStep, 'done');
        execStep = this.ports.artifacts.startStep(run, {
          kind: 'tool_call',
          title: `执行任务：${taskPrompt.slice(0, 60)}`,
          source: stepSource,
        });
        const outcome = await execDriver.submitTurn(session, taskPrompt, {
          meta: {
            owner,
            ...(run.bot_ref ? { botRef: run.bot_ref } : {}),
            runRef: ref,
          },
        });
        messages.push({ role: 'assistant', content: stripSecretText(outcome.status === 'done' ? outcome.reply : outcome.message).text });
        if (outcome.status === 'done') {
          this.ports.artifacts.finishStep(run, execStep, 'done');
          run.status = 'completed';
          run.summary = `${registeredDriver.display_name} 执行完成：${outcome.reply.slice(0, 120)}`;
        } else if (outcome.status === 'unknown') {
          this.ports.artifacts.finishStep(run, execStep, 'unknown');
          run.status = 'unknown';
          run.summary = `${registeredDriver.display_name} 执行结果未知（${outcome.message.slice(0, 120)}），仅允许对账。`;
        } else {
          this.ports.artifacts.finishStep(run, execStep, 'failed');
          run.status = 'failed';
          run.summary = `${registeredDriver.display_name} 拒绝或失败：${outcome.message.slice(0, 120)}`;
        }
      } catch (err) {
        if (planStep.status === 'running') this.ports.artifacts.finishStep(run, planStep, 'unknown');
        if (execStep && execStep.status === 'running') this.ports.artifacts.finishStep(run, execStep, 'unknown');
        run.status = 'unknown';
        run.summary = `${registeredDriver.display_name} 执行中断（${err instanceof Error ? err.message : String(err)}），结果未知，仅允许对账。`;
      }
    } else if (!(this.ports.hermes instanceof FakeHermesAdapter)) {
      run.status = 'failed';
      run.summary = '指定的运行时无法启动 ProductRun。';
    } else {
      const eff = this.ports.outbox.enqueueEffect(
        owner,
        'hermes_create_run',
        { run_ref: ref, role, key },
        ref,
      );
      try {
        await this.ports.outbox.executeEffect<Awaited<ReturnType<HermesAdapter['createRun']>>>(eff, async () => {
          const result = await this.ports.hermes.createRun({
            sessionRef: 'api:' + owner,
            inputRef: 'sealed:' + ref,
            idempotencyKey: key,
            role,
          });
          if (result.kind === 'accepted') {
            run.status = 'running';
            run.hermes_run_id = result.hermesRunId;
            run.summary = `Hermes API Session 运行中 (${result.hermesRunId})。`;
            return { status: 'completed', summary: run.summary, value: result };
          }
          if (result.kind === 'unknown') {
            run.status = 'unknown';
            run.hermes_run_id = result.hermesRunId;
            run.summary = 'Hermes 响应流中断，处于 unknown 状态，禁止重试，请先发起对账。';
            return { status: 'unknown', summary: run.summary, value: result };
          }
          run.status = 'failed';
          run.session_authority = 'external_denied';
          run.summary = '外部会话或权限被拒绝。';
          return { status: 'failed', summary: run.summary, value: result };
        }, { deferDurableSettlement: Boolean(this.hooks.runtimeRepository?.settleExecution && queueLeaseToken) });
      } catch {
        run.status = 'unknown';
        run.hermes_run_id = 'hermes_interrupted';
        run.summary = 'Outbox Effect 执行中断，Run 处于 unknown 状态，仅允许对账。';
      }
    }

    run.queue_state = run.status === 'unknown' || run.status === 'reconcile_required'
      ? 'unknown'
      : run.status === 'completed' ? 'completed'
      : run.status === 'failed' || run.status === 'permission_denied' ? 'failed'
      : run.status === 'cancelled' ? 'cancelled'
      : 'claimed';
    run.queue_claimed_at = run.queue_claimed_at ?? now();
    run.revision++;
    run.updated_at = now();
    const execLatencyMs = Math.max(0, Date.now() - execStartedMs);
    if (hold) {
      // These drivers do not report charges. Releasing a dispatched hold
      // preserves its estimate until a matched actual usage record is available.
      await this.ports.gateway.reservations.update(owner, hold, ledger => {
        if (run.session_authority === 'external_denied' || (!driverReady && run.status === 'failed' && !(this.ports.hermes instanceof FakeHermesAdapter)))
          ledger.cancelCall(hold, ledger.get(hold)!.inflight_minor, ref);
        ledger.release(hold);
      });
    }
    this.ports.usage.recordUsage(owner, {
      ...(hold && { ref, reservation_ref: hold }), at: run.updated_at,
      run_ref: ref,
      ...(run.bot_ref ? { bot_ref: run.bot_ref } : {}),
      ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      runtime_kind: runtimeKindFromRef(run.runtime_ref) ?? 'pa_native',
      cost_state: 'unknown',
      latency_ms: execLatencyMs,
      outcome: run.status === 'unknown' || run.status === 'reconcile_required'
        ? 'unknown'
        : run.status === 'failed' || run.status === 'permission_denied'
          ? 'error'
          : 'ok',
      stream: false,
    });
    this.ports.store.emit(
      'run.status_changed',
      ref,
      {
        goal_ref: goal.ref,
        run_ref: ref,
        owner_ref: owner,
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
      },
      { status: run.status, summary: run.summary, ...(run.trigger ? { trigger: run.trigger } : {}), ...(run.herdr_terminal_id ? { herdr_terminal_id: run.herdr_terminal_id } : {}) },
      run.revision,
    );
    if (this.hooks.runtimeRepository?.settleExecution && queueLeaseToken) {
      const effect = [...this.ports.store.outboxEffects.values()].find((candidate) => candidate.run_ref === ref);
      const effectStatus = effect?.status === 'completed' || effect?.status === 'failed' ? effect.status : 'unknown';
      const eventId = id('evt');
      const settled = await this.hooks.runtimeRepository.settleExecution({
        effect: effect?.lease_token ? { effectId: effect.effect_id, leaseToken: effect.lease_token, settlement: { status: effectStatus, resultSummary: effect.result_summary } } : undefined,
        queue: { queueItemId: ref, leaseToken: queueLeaseToken, status: run.queue_state === 'completed' ? 'completed' : run.queue_state === 'failed' ? 'failed' : run.queue_state === 'unknown' ? 'unknown' : 'claimed' },
        run: { runRef: ref, leaseToken: queueLeaseToken, status: run.status, data: { status: run.status, queue_state: run.queue_state } },
        event: { eventId, ownerRef: owner, eventType: 'run.settled', aggregateType: 'run', aggregateRef: ref, data: { status: run.status, queue_state: run.queue_state }, correlationRef: goal.ref, revision: run.revision },
        ...(this.hooks.runtimeRepository.getProjectionVersion ? {
          projection: {
            projectionRef: `runtime:${owner}`,
            ownerRef: owner,
            projectionName: 'runtime',
            state: { run_ref: ref, status: run.status, queue_state: run.queue_state, revision: run.revision },
            lastEventId: eventId,
          },
        } : {}),
      });
      if (!settled) {
        run.status = 'unknown';
        run.queue_state = 'unknown';
        run.summary = 'Durable settle lease 已失效，结果未知，仅允许对账。';
      }
      const heartbeat = this.queuedRunHeartbeats.get(ref);
      if (heartbeat) clearInterval(heartbeat);
      this.queuedRunHeartbeats.delete(ref);
      this.queuedRunLeases.delete(ref);
    }
    const completed = this.ports.runTurnSnapshot(run, messages);
    completed.tool_ledger.push({ name: 'dispatch', command_ref: key, status: run.status === 'unknown' ? 'unknown' : 'acked', side_effect: true });
    await this.hooks.persistTurn(run, completed);
    this.ports.artifacts.onRunStarted(run);
  }

  /** Claim queued Runs in priority/created order, respecting live team and Bot capacity. */
  async drainQueuedRuns(owner: string, limit = DEFAULT_MAX_QUEUED_RUNS): Promise<Run[]> {
    if (!asyncWorkerEnabled() || limit <= 0) return [];
    const drained: Run[] = [];
    const candidates = [...this.ports.store.runs.values()]
      .filter((run) => run.owner_ref === owner && run.status === 'accepted' && holdsQueuedSlot(run))
      .sort((a, b) => {
        const priority = (b.queue_priority ?? 0) - (a.queue_priority ?? 0);
        return priority || Date.parse(a.queue_enqueued_at ?? a.created_at) - Date.parse(b.queue_enqueued_at ?? b.created_at) || a.created_at.localeCompare(b.created_at) || a.ref.localeCompare(b.ref);
      });
    for (const run of candidates) {
      if (drained.length >= limit) break;
      const claimVerdict = evaluateClaimVerdict(this.ports.store, owner, run);
      if (!claimVerdict.claimable) continue;
      const goal = this.ports.store.goals.get(run.goal_ref);
      if (!goal || goal.owner_ref !== owner) continue;

      // In PostgreSQL mode the lease is the canonical claim. An absent claim
      // means another worker won it (or the item is no longer claimable), so
      // leave the local projection queued and move on. Repository errors are
      // intentionally allowed to surface to the caller.
      let claimedData: Record<string, unknown> | undefined;
      if (this.hooks.runtimeRepository) {
        const claimed = await this.hooks.runtimeRepository.claimQueueItem({
          queueItemId: run.ref,
          ownerRef: owner,
          workerRef: this.hooks.workerRef,
          leaseToken: crypto.randomUUID(),
        });
        if (!claimed) continue;
        claimedData = claimed.data;
        if (claimed.leaseToken) this.queuedRunLeases.set(run.ref, { workerRef: this.hooks.workerRef, leaseToken: claimed.leaseToken });
        const heartbeat = setInterval(() => {
          void this.hooks.runtimeRepository?.heartbeatQueueItem?.({
            queueItemId: run.ref,
            ownerRef: owner,
            workerRef: this.hooks.workerRef,
            leaseToken: claimed.leaseToken ?? '',
          });
        }, 10_000);
        heartbeat.unref?.();
        this.queuedRunHeartbeats.set(run.ref, heartbeat);
      }

      // Memory mode uses this synchronous transition; durable mode reaches it
      // only after the database lease has been acquired.
      run.queue_state = 'claimed';
      run.queue_claimed_at = now();
      run.revision++;
      run.updated_at = now();
      this.ports.store.emit(
        'run.claimed',
        run.ref,
        {
          goal_ref: run.goal_ref,
          run_ref: run.ref,
          owner_ref: owner,
          ...(run.team_ref ? { team_ref: run.team_ref } : {}),
          ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
        },
        { status: run.status, queue_state: run.queue_state, queue_priority: run.queue_priority },
        run.revision,
      );
      const input = this.queuedRunInputs.get(run.ref);
      this.queuedRunInputs.delete(run.ref);
      const parentTerminalId = (typeof claimedData?.parent_terminal_id === 'string' ? claimedData.parent_terminal_id : undefined)
        ?? input?.parent_terminal_id
        ?? (run.parent_run_ref ? this.ports.store.runs.get(run.parent_run_ref)?.herdr_terminal_id : undefined);
      if (typeof claimedData?.budget_reservation_ref === 'string') run.budget_reservation_ref = claimedData.budget_reservation_ref;
      const claimedBrief = typeof claimedData?.brief === 'string' ? claimedData.brief : undefined;
      try {
        await this.executeClaimedRun(run, goal, run.role, run.idempotency_key, parentTerminalId, claimedBrief ?? input?.brief, this.queuedRunLeases.get(run.ref)?.leaseToken);
      } catch {
        // External side effects are already represented by the outbox; an interrupted claim is unknown, never requeued.
        run.status = 'unknown';
        run.queue_state = 'unknown';
        run.summary = 'Queued Run 执行中断，结果未知，仅允许对账。';
        run.revision++;
        run.updated_at = now();
        this.ports.store.emit(
          'run.status_changed',
          run.ref,
          { goal_ref: run.goal_ref, run_ref: run.ref, owner_ref: owner, ...(run.team_ref ? { team_ref: run.team_ref } : {}) },
          { status: run.status, queue_state: run.queue_state, summary: run.summary },
          run.revision,
        );
      }
      drained.push(run);
    }
    return drained;
  }

  async checkHerdrLiveness(): Promise<void> {
    await this.ports.herdrCore.refresh?.();
    // A failed refresh is observability loss, not process death.
    if (!this.ports.herdrCore.isConnected()) return;
    if (this.hooks.disposed) return;
    const observed = this.ports.herdrCore.listTerminals();
    const current = new Map(observed.map((terminal) => [terminal.terminal_id, terminal]));
    // Only terminals already associated with a derived run are candidates. This
    // avoids treating unrelated/shared herdr terminals as control-plane losses.
    for (const run of this.ports.store.runs.values()) {
      const terminalId = run.herdr_terminal_id;
      if (run.runtime_ref !== 'rt_herdr_core' || !terminalId || run.turn_status === 'settled' || !ACTIVE_RUN_STATUSES.has(run.status)) continue;
      const term = current.get(terminalId);
      if (!term) {
        this.ports.ingestHerdrEvent(run.owner_ref, { type: 'lost', terminal_id: terminalId, reason: 'terminal_missing_from_snapshot' });
        continue;
      }
      if (term.state !== 'live') {
        this.ports.ingestHerdrEvent(run.owner_ref, { type: 'lost', terminal_id: terminalId, reason: 'terminal_unobservable' });
        continue;
      }
      if (!term.agent_status || term.agent_status === 'unknown') continue;
      const pane = this.ports.store.herdrPanes.get('pane_hc_' + terminalId.replace(/[^a-zA-Z0-9_-]/g, '_'));
      const state = term.completion_seq !== undefined && term.agent_status === 'idle' ? 'done' : term.osc_state;
      if (pane?.labels?.['herdr.observed_state'] === state && pane.turn_seq === term.turn_seq) continue;
      const projected = this.ports.ingestHerdrEvent(run.owner_ref, { type: 'status', terminal_id: terminalId,
        osc_state: state, turn_seq: term.turn_seq, workspace_ref: term.workspace_id });
      const observedPane = this.ports.store.herdrPanes.get(projected.pane.pane_ref);
      if (observedPane) observedPane.labels = { ...observedPane.labels, 'herdr.observed_state': state };
    }
  }

  async reconcile(owner: string, ref: string) {
    const run = this.ports.store.runs.get(ref);
    if (!run || run.owner_ref !== owner || !run.hermes_run_id) return undefined;
    if (run.status !== 'unknown' && run.status !== 'reconcile_required') return run;
    if (run.runtime_ref === 'rt_herdr_core') {
      if (this.ports.herdrCore.mode !== 'fake') {
        const revision = run.revision;
        const evidence = await this.hooks.herdrReconcile?.inspect({ owner_ref: owner, run_ref: ref, command_ref: run.herdr_command_ref ?? run.idempotency_key,
          payload_digest: run.herdr_payload_digest ?? '', revision, opaque_refs: [] });
        if (evidence?.outcome !== 'effect_confirmed' || run.revision !== revision) return run;
        run.status = 'completed';
        run.turn_status = 'settled';
        run.reconcile_outcome = 'confirmed_succeeded';
      } else {
        await this.ports.herdrCore.refresh?.();
        if (!this.ports.herdrCore.isConnected()) return run;
        const term = run.herdr_terminal_id ? this.ports.herdrCore.getTerminal(run.herdr_terminal_id) : undefined;
        if (term?.agent_status && term.agent_status !== 'done' && !(term.agent_status === 'idle' && term.completion_seq !== undefined)) return run;
        if (term?.state === 'live') {
          run.status = 'completed';
          run.turn_status = 'settled';
          run.reconcile_outcome = 'confirmed_succeeded';
          run.summary = `经 Herdr Core 对账确认终端 (${term.terminal_id}) 已收敛（Goal 状态保持独立权威）。`;
        } else {
          run.status = 'reconcile_required';
          run.reconcile_outcome = 'confirmed_not_applied';
          run.summary = 'Herdr Core 对账确认原请求未生效或终端已丢失（confirmed_not_applied），允许使用原幂等键受控重提。';
        }
      }
    } else {
      const nextStatus = await this.ports.hermes.reconcile(run.hermes_run_id);
      if (nextStatus === 'reconcile_required' || nextStatus === 'unknown') return run;
      run.status = nextStatus;
      run.reconcile_outcome = run.status === 'completed' ? 'confirmed_succeeded' : 'confirmed_not_applied';
      run.summary =
        run.status === 'completed'
          ? '经 Owner 对账确认原 Hermes Run 已完成收敛（Goal 状态保持独立权威）。'
          : '对账确认原请求未生效（confirmed_not_applied），允许使用原幂等键受控重提。';
    }
    run.queue_state = run.status === 'completed' ? 'completed' : run.status === 'failed' || run.status === 'cancelled' ? 'failed' : 'unknown';
    run.revision++;
    run.updated_at = now();
    const event = this.ports.store.emit(
      'run.reconciled',
      ref,
      { run_ref: ref, goal_ref: run.goal_ref, owner_ref: owner },
      { status: run.status, outcome: run.reconcile_outcome },
      run.revision,
    );
    if (run.reconcile_outcome === 'confirmed_succeeded' || run.reconcile_outcome === 'confirmed_not_applied') {
      await this.ports.checkpointStore().settleCommand(owner, ref, run.idempotency_key, event.event_id,
        run.reconcile_outcome === 'confirmed_succeeded' ? 'acked' : 'failed');
    }
    return run;
  }

  reconcileResource(
    owner: string,
    kind: 'intent'|'run'|'commitment',
    ref: string,
    preferredOutcome: ReconcileOutcome = 'confirmed_succeeded',
  ) {
    const nowIso = now();
    if (kind === 'intent') {
      const intent = this.ports.store.actionIntents.get(ref);
      if (!intent || intent.owner_ref !== owner) return undefined;
      if (intent.status !== 'unknown' && intent.status !== 'reconcile_required') {
        throw new ControlPlaneApiError(409, 'invalid_argument', 'Only unknown or reconcile_required ActionIntents may be reconciled.');
      }
      intent.revision++;
      intent.reconcile_outcome = preferredOutcome;
      intent.status = preferredOutcome === 'confirmed_succeeded' ? 'succeeded' : 'reconcile_required';
      if (preferredOutcome === 'confirmed_succeeded') {
        intent.receipt_ref = intent.receipt_ref ?? id('rcpt_reconciled');
      }
      intent.updated_at = nowIso;
      this.ports.store.emit(
        'action_intent.updated',
        intent.resource_id,
        { intent_ref: intent.resource_id, owner_ref: owner, ...(intent.goal_ref ? { goal_ref: intent.goal_ref } : {}) },
        { status: intent.status, reconcile_outcome: preferredOutcome },
        intent.revision,
      );
      return { outcome: preferredOutcome, snapshot: this.ports.snapshot(owner) };
    }
    if (kind === 'commitment') {
      const loop = this.ports.store.commitments.get(ref);
      if (!loop || loop.owner_ref !== owner) return undefined;
      if (loop.status !== 'unknown') {
        throw new ControlPlaneApiError(409, 'invalid_argument', 'Only unknown CommitmentLoops may be reconciled.');
      }
      loop.revision++;
      loop.reconcile_outcome = preferredOutcome;
      loop.status = preferredOutcome === 'confirmed_succeeded' ? 'active' : 'unknown';
      if (preferredOutcome === 'confirmed_succeeded') {
        loop.at_risk_reasons = [];
        loop.last_receipt_ref = id('rcpt_cal_reconciled');
      }
      loop.updated_at = nowIso;
      this.ports.store.emit(
        'commitment_loop.updated',
        loop.loop_id,
        { loop_id: loop.loop_id, owner_ref: owner, ...(loop.goal_ref ? { goal_ref: loop.goal_ref } : {}) },
        { status: loop.status, reconcile_outcome: preferredOutcome },
        loop.revision,
      );
      return { outcome: preferredOutcome, snapshot: this.ports.snapshot(owner) };
    }
    return undefined;
  }

  // ---- Team 世界：编队名册与治理规则在 teams/service.ts；这里只保留同签名委托 ----
  private isQueuedRun(run: Run) {
    return isQueuedRun(run);
  }

  private isActiveRun(run: Run) {
    return isActiveRun(run);
  }

  botActiveRuns(botRef: string) {
    return [...this.ports.store.runs.values()].filter((r) => this.runBot(r) === botRef && this.isActiveRun(r)).length;
  }

  assertBotCanQueue(owner: string, botRef: string) {
    const bot = this.ports.requireBot(owner, botRef);
    if (asyncWorkerEnabled() && this.botQueuedRuns(botRef) >= botQueueLimit(bot)) {
      throw new ControlPlaneApiError(409, 'queue_capacity_exceeded', 'Bot queue capacity reached; wait for queued work to claim or stop one first.', true, 'wait_or_stop_run');
    }
    return bot;
  }

  botQueuedRuns(botRef: string) {
    return [...this.ports.store.runs.values()].filter((r) => this.runBot(r) === botRef && ACTIVE_RUN_STATUSES.has(r.status) && this.isQueuedRun(r)).length;
  }

  /** Queue projection for status surfaces; reservations include unknown until reconcile/cancel. */
  queueSummary(owner: string, target?: { bot_ref?: string; team_ref?: string }) {
    const runs = [...this.ports.store.runs.values()].filter((run) => {
      if (run.owner_ref !== owner || !ACTIVE_RUN_STATUSES.has(run.status)) return false;
      if (target?.team_ref && run.team_ref !== target.team_ref) return false;
      if (target?.bot_ref && this.runBot(run) !== target.bot_ref) return false;
      return true;
    });
    return {
      queued_runs: runs.filter((run) => this.isQueuedRun(run)).length,
      active_runs: runs.filter((run) => this.isActiveRun(run)).length,
      budget_reserved: runs.reduce((sum, run) => sum + (run.queue_budget ?? 1), 0),
      // 模型网关预留（minor 货币单位）与上面的 queue 单位同源：都按活动 Run 计，unknown 保留到 reconcile。
      model_budget_reserved_minor: runs.reduce((sum, run) => sum + this.ports.gateway.budget.reservedFor(owner, { run_ref: run.ref }), 0),
      max_queued_runs: target?.team_ref
        ? (this.hooks.requireTeam(owner, target.team_ref).policy.max_queued_runs ?? DEFAULT_MAX_QUEUED_RUNS)
        : botQueueLimit(target?.bot_ref ? this.ports.store.bots.get(target.bot_ref) : undefined),
      runs: runs.map((run) => this.ports.projectRun(run)),
    };
  }

  /** Read-only reservation receipt aligning in-memory admission, durable queue, and model gateway holds. */
  async reservationReceipt(owner: string, target: { bot_ref?: string; team_ref?: string } = {}) {
    const runs = [...this.ports.store.runs.values()].filter((run) => {
      if (run.owner_ref !== owner || !holdsReservation(run)) return false;
      if (target.team_ref && run.team_ref !== target.team_ref) return false;
      if (target.bot_ref && this.runBot(run) !== target.bot_ref) return false;
      return true;
    });
    const memory = countReservations(runs);
    const durableItems = this.hooks.runtimeRepository?.listQueueItems ? await this.hooks.runtimeRepository.listQueueItems(owner) : [];
    const queue = durableItems.filter((item) => {
      if (target.team_ref && item.data.team_ref !== target.team_ref) return false;
      if (target.bot_ref && item.data.bot_ref !== target.bot_ref) return false;
      return ['queued', 'claimed', 'unknown', 'reconcile_required'].includes(item.status);
    });
    const durable = { queued: queue.filter((item) => item.status === 'queued').length, active: queue.filter((item) => item.status === 'claimed').length, unknown: queue.filter((item) => item.status === 'unknown' || item.status === 'reconcile_required').length };
    const gatewayRunRefs = runs.filter((run) => this.ports.gateway.budget.reservedFor(owner, { run_ref: run.ref }) > 0).map((run) => run.ref)
    const gatewayReservedMinor = gatewayRunRefs.reduce((sum, runRef) => sum + this.ports.gateway.budget.reservedFor(owner, { run_ref: runRef }), 0)
    const durableTotal = durable.queued + durable.active + durable.unknown
    return {
      owner_ref: owner,
      target,
      admission: memory,
      durable_queue: { ...durable, total_reserved: durableTotal },
      model_gateway: { reserved_minor: gatewayReservedMinor, run_refs: gatewayRunRefs },
      consistent: memory.total_reserved === durableTotal,
    };
  }

  /** Run 及其子 Run（深度 ≤ 2） */
  runFamily(owner: string, runRef: string): Set<string> | undefined {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) return undefined;
    const family = new Set([runRef]);
    let added = true;
    while (added) {
      added = false;
      for (const r of this.ports.store.runs.values()) {
        if (r.owner_ref === owner && r.parent_run_ref && family.has(r.parent_run_ref) && !family.has(r.ref)) {
          family.add(r.ref);
          added = true;
        }
      }
    }
    return family;
  }

  /**
   * assistant.run_event.v1 视图：脊柱事件 + 旧事件（step/herdr/subagent）的投影，含子 Run。
   * HTTP `/v1/runs/{ref}/events`、CLI `run events`、MCP `run.events` 同源。
   */
  listRunEventViews(owner: string, runRef: string): { run_ref: string; family: string[]; run_events: RunEvent[] } | undefined {
    const family = this.ports.runFamily(owner, runRef);
    if (!family) return undefined;
    const spine = this.ports.runEvents.list(owner, family);
    const legacy = (this.ports.listRunEvents(owner, runRef) ?? [])
      .map((e) => projectLegacyEvent({ ...e, correlation: { ...e.correlation, ...(this.ports.store.runs.get(e.correlation.run_ref ?? e.aggregate_ref)?.parent_run_ref ? { parent_run_ref: this.ports.store.runs.get(e.correlation.run_ref ?? e.aggregate_ref)!.parent_run_ref! } : {}) } }, owner))
      .filter((e): e is RunEvent => Boolean(e) && family.has(e!.run_id));
    const run_events = [...spine, ...legacy].sort((a, b) => a.started_at.localeCompare(b.started_at) || a.seq - b.seq);
    return { run_ref: runRef, family: [...family], run_events };
  }

  listRunEvents(owner: string, runRef: string) {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) return undefined;
    const family = new Set([runRef]);
    let added = true;
    while (added) {
      added = false;
      for (const r of this.ports.store.runs.values()) {
        if (r.owner_ref === owner && r.parent_run_ref && family.has(r.parent_run_ref) && !family.has(r.ref)) {
          family.add(r.ref);
          added = true;
        }
      }
    }
    return this.ports.store.events.filter(
      (e) =>
        (e.correlation.owner_ref === owner || this.ports.getGoal(owner, e.correlation.goal_ref ?? '')) &&
        (family.has(e.correlation.run_ref ?? '') || family.has(e.aggregate_ref)),
    );
  }

  async stopRun(owner: string, runRef: string) {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) return undefined;
    const wasQueued = run.queue_state === 'queued' && run.status === 'accepted';
    if (wasQueued) {
      if (run.budget_reservation_ref) {
        const hold = run.budget_reservation_ref;
        await this.ports.gateway.reservations.update(owner, hold, ledger => ledger.release(hold));
      }
      // A queued Run has no external execution to stop; cancellation is local only.
      run.status = 'cancelled';
      run.queue_state = 'cancelled';
      this.queuedRunInputs.delete(run.ref);
    } else if (run.herdr_terminal_id) {
      const interrupted = await this.ports.herdrCore.interruptTerminal(run.herdr_terminal_id);
      run.status = interrupted.ok ? 'cancelled' : 'reconcile_required';
      // 同步停止父终端下的活跃子 Run
      for (const child of this.ports.store.runs.values()) {
        if (child.parent_run_ref === run.ref && ACTIVE_RUN_STATUSES.has(child.status)) {
          child.status = interrupted.ok ? 'cancelled' : 'reconcile_required';
          child.queue_state = interrupted.ok ? 'cancelled' : 'unknown';
          child.revision++;
          child.updated_at = now();
          if (child.worktree_ref) {
            try {
              this.ports.worktrees.releaseWorktree(owner, child.worktree_ref, { force: true, run_ref: child.ref });
            } catch {
              // ignore release error on cleanup
            }
          }
        }
      }
    } else if (!run.hermes_run_id && run.runtime_ref && this.ports.runtimes.get(run.runtime_ref)?.cancel && (run.team_ref || run.bot_ref)) {
      // execution-spine §4.4：协议取消 → TERM → KILL；无法确认副作用时进对账，不重派。网关 token 随 Run 离开活跃态统一 revoke。
      const threadKey = run.team_ref ? `team:${run.team_ref}` : `bot:${run.bot_ref}`;
      // 先应答挂起的权限请求（ACP 约定：取消时 request_permission 回 cancelled），执行器才能在 grace 内收敛
      this.hooks.cancelPendingRuntimeApprovals(owner, { runRef: run.ref }, 'run_stopped');
      const res = await this.ports.runtimes.get(run.runtime_ref)!.cancel!(threadKey, 'user');
      run.status = res === 'cancelled' ? 'cancelled' : 'reconcile_required';
    } else if (!run.hermes_run_id) {
      run.status = 'cancelled';
    } else {
      run.status = await this.ports.hermes.stop(run.hermes_run_id);
    }
    run.queue_state = run.status === 'reconcile_required' ? 'unknown' : run.status === 'cancelled' ? 'cancelled' : 'failed';
    if (run.worktree_ref && (run.status === 'cancelled' || run.status === 'completed' || run.status === 'failed')) {
      try {
        this.ports.worktrees.releaseWorktree(owner, run.worktree_ref, { force: true, run_ref: run.ref });
      } catch {
        // ignore
      }
    }
    run.revision++;
    run.updated_at = now();
    this.hooks.cancelPendingRuntimeApprovals(owner, { runRef: run.ref }, 'run_stopped');
    // 取消后一律 revoke 网关 token（含进入对账的 Run；预算预留仍按对账结论结算）
    this.ports.gateway.revokeRun(owner, run.ref, 'run_stopped');
    this.ports.store.emit(
      'run.stopped',
      run.ref,
      { goal_ref: run.goal_ref, run_ref: run.ref, owner_ref: owner },
      { status: run.status },
      run.revision,
    );
    return run;
  }

  /**
   * Turn Completion vs. Settlement 分离（吸收 T3 Code RunFinalizationService）：
   * 1. 先标记 turn_completed；
   * 2. 若绑定了写 Worktree，自动捕获一次无污染 Hidden Git Ref Checkpoint 并生成归因 Diff；
   * 3. 释放写租约并将 Run 置为 settled / completed（绝不自动将 Goal 置为 completed）。
   */
  finalizeRunTurn(owner: string, run: Run, summaryNote?: string) {
    if (run.status === 'unknown' || run.status === 'reconcile_required') throw new ControlPlaneApiError(409, 'reconcile_required', 'Reconcile the interrupted run before finalizing.');
    run.turn_status = 'turn_completed';
    if (run.worktree_ref && run.worktree_mode === 'isolated_worktree') {
      run.turn_status = 'finalizing';
      try {
        const chk = this.ports.worktrees.createCheckpoint(owner, run.ref, run.worktree_ref, {
          label: summaryNote ?? `Run ${run.ref} turn #${run.turn_seq ?? 1} finalized`,
        });
        run.latest_checkpoint_ref = chk.checkpoint_ref;
        this.ports.worktrees.releaseWorktree(owner, run.worktree_ref, { force: true, run_ref: run.ref });
      } catch {
        // keep finalization resilient
      }
    }
    run.turn_status = 'settled';
    run.status = 'completed';
    run.summary = summaryNote
      ? `本次结束（Settled）：${summaryNote}（Goal 状态保持独立权威）。`
      : '本次结束（Settled）：Herdr 终端回合已收敛（Goal 状态保持独立权威）。';
    run.revision++;
    run.updated_at = now();
    this.hooks.persistTurn(run, this.ports.runTurnSnapshot(run, [{ role: 'assistant', content: stripSecretText(run.summary).text }]));
    this.ports.store.emit(
      'run.finalized',
      run.ref,
      {
        run_ref: run.ref,
        goal_ref: run.goal_ref,
        owner_ref: owner,
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      },
      {
        status: run.status,
        turn_status: run.turn_status,
        ...(run.latest_checkpoint_ref ? { latest_checkpoint_ref: run.latest_checkpoint_ref } : {}),
      },
      run.revision,
    );
    if (run.parent_run_ref) {
      this.ports.store.emit(
        'run.subagent_settled',
        run.parent_run_ref,
        {
          run_ref: run.parent_run_ref,
          child_run_ref: run.ref,
          goal_ref: run.goal_ref,
          owner_ref: owner,
          ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        },
        { child_run_ref: run.ref, summary: run.summary },
        run.revision,
      );
      // 若父 Run 绑定了 Herdr 终端，自动将子 Agent 报告送回父终端输入（对齐 Herdr "They report back"）
      const parent = this.ports.store.runs.get(run.parent_run_ref);
      if (parent?.herdr_terminal_id && this.ports.herdrCore.isConnected()) {
        void this.ports.herdrCore.sendToTerminal(
          parent.herdr_terminal_id,
          `<hc from="${run.herdr_terminal_id ?? run.ref}" role="${run.role}"> ${run.summary}`,
          { force: true },
        );
      }
    }
    this.ports.store.emit(
      'run.status_changed',
      run.ref,
      {
        run_ref: run.ref,
        goal_ref: run.goal_ref,
        owner_ref: owner,
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      },
      { status: run.status, summary: run.summary },
      run.revision,
    );
    return run;
  }

  /**
   * 向活跃或等待中的 Run / Subagent 发送动态引导指令（Steer，`hc send`）。
   */
  async steerRun(
    owner: string,
    runRef: string,
    input: { message?: string; only_if?: 'idle'|'working' },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Steering a run requires an Idempotency-Key.');
    }
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    }
    const text = typeof input.message === 'string' ? input.message.trim() : '';
    if (!text) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Steer message is required.');
    }
    const digest = computeDigest(`${runRef}|${text}|${input.only_if ?? ''}`);
    const cached = this.ports.outbox.checkReceipt<{ replayed: boolean; run: ReturnType<RunProjection['projectRun']>; detail: string }>(
      owner,
      `run:${runRef}:steer`,
      idempotencyKey,
      digest,
    );
    if (cached) return { ...cached, replayed: true };

    if (!ACTIVE_RUN_STATUSES.has(run.status)) {
      throw new ControlPlaneApiError(409, 'run_not_active', 'Cannot steer a terminal run.');
    }
    if (run.status === 'unknown' || run.status === 'reconcile_required') {
      throw new ControlPlaneApiError(409, 'reconcile_required', 'Run is in unknown state; reconcile before steering.');
    }

    let detail = `Steered run ${run.ref}.`;
    if (run.herdr_terminal_id) {
      const eff = this.ports.outbox.enqueueEffect(owner, 'herdr_send', { run_ref: run.ref, terminal_id: run.herdr_terminal_id, text }, run.ref);
      const sent = await this.ports.outbox.executeEffect(eff, async () => {
        const res = await this.ports.herdrCore.sendToTerminal(run.herdr_terminal_id!, text, {
          force: true,
          ...(input.only_if ? { onlyIf: input.only_if } : {}),
        });
        return {
          status: res.ok ? 'completed' : 'failed',
          summary: res.detail,
          value: res,
        };
      });
      if (!sent.ok) {
        throw new ControlPlaneApiError(409, 'steer_rejected', sent.detail);
      }
      detail = sent.detail;
    }

    run.turn_seq = (run.turn_seq ?? 1) + 1;
    run.status = 'running';
    run.turn_status = 'running';
    run.summary = `已接收引导 (#${run.turn_seq})：${text.slice(0, 100)}`;
    run.revision++;
    run.updated_at = now();
    this.hooks.clearSettled(`run:${run.ref}`, owner, run.ref);

    this.ports.store.emit(
      'run.steered',
      run.ref,
      {
        run_ref: run.ref,
        goal_ref: run.goal_ref,
        owner_ref: owner,
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      },
      { message: text.slice(0, 200), turn_seq: run.turn_seq, detail },
      run.revision,
    );
    const out = { replayed: false, run: this.ports.projectRun(run), detail };
    this.ports.outbox.recordReceipt(owner, `run:${runRef}:steer`, idempotencyKey, digest, out, 200);
    return out;
  }

  /**
   * 等待 Run 或其子 Agent 收敛（对齐 `hc wait --children any|all`）。
   */
  async waitRun(owner: string, runRef: string, input: { mode?: HerdrWaitMode } = {}) {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    }
    const mode: HerdrWaitMode =
      input.mode === 'children_any' || input.mode === 'children_all' ? input.mode : 'self';
    const children = [...this.ports.store.runs.values()].filter(
      (r) => r.owner_ref === owner && r.parent_run_ref === run.ref,
    );
    if (run.herdr_terminal_id && this.ports.herdrCore.isConnected()) {
      const hcWait = await this.ports.herdrCore.waitTerminal(run.herdr_terminal_id, mode);
      return {
        run_ref: run.ref,
        mode,
        settled: hcWait.settled,
        status: run.status,
        turn_seq: run.turn_seq ?? hcWait.turn_seq,
        children: children.map((c) => ({
          run_ref: c.ref,
          role: c.role,
          status: c.status,
          herdr_terminal_id: c.herdr_terminal_id,
          turn_status: c.turn_status ?? (c.status === 'completed' ? 'settled' : 'running'),
        })),
        summary: hcWait.summary,
      };
    }
    const selfSettled = !ACTIVE_RUN_STATUSES.has(run.status) || run.status === 'waiting_approval';
    const childrenSettledAll = children.every((c) => !ACTIVE_RUN_STATUSES.has(c.status));
    const childrenSettledAny = children.some((c) => !ACTIVE_RUN_STATUSES.has(c.status) || c.status === 'waiting_approval');
    const settled =
      mode === 'self' ? selfSettled : mode === 'children_all' ? childrenSettledAll : selfSettled || childrenSettledAny;
    return {
      run_ref: run.ref,
      mode,
      settled,
      status: run.status,
      turn_seq: run.turn_seq ?? 1,
      children: children.map((c) => ({
        run_ref: c.ref,
        role: c.role,
        status: c.status,
        herdr_terminal_id: c.herdr_terminal_id,
        turn_status: c.turn_status ?? (c.status === 'completed' ? 'settled' : 'running'),
      })),
      summary: settled ? `Run ${run.ref} (${mode}) has settled.` : `Run ${run.ref} (${mode}) is still active.`,
    };
  }
}
