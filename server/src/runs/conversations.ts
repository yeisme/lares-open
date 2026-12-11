import type { RunCheckpointStore, CheckpointInput, RunCheckpoint } from '../run-kernel/checkpoint.js';
import type { ArtifactService, RunStep, RuntimeStepTracker } from '../artifacts.js';
import type { LaresBotEngine, PlannedBotReply } from '../lares/index.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { asyncWorkerEnabled } from '../shared/run-queue.js';
import type { RuntimeRegistry, RuntimeItem, RuntimeStepEvent, SlashCommand, CommandOutcome, RuntimeTurnMeta } from '../runtime/registry.js';
import type { evaluateTurnWithJev, getEffectivePiConfig } from '../runtime/pi-jev-config.js';
import { mapCodexMessage, mapRuntimeStep } from '../runtime/event-map.js';
import type { RuntimeProbe } from '../runtime/probe.js';
import type { InteractionLaneStore, LaneKey, RecoveryOutcome, SettleOutcome } from '../runtime/interaction-lane.js';
import { redactAdapterSpec, type AgentAdapterSpec, type RedactedAdapterView } from '../runtime/adapters.js';
import { stripSecretText } from '../import/secrets.js';
import type { PaNativeRuntime } from '../runtime/pa-native.js';
import type { TodoService } from '../todos.js';
import type { TodoAssignee, TodoItem } from '../todo-types.js';
import { runtimeKindFromRef } from '../agents-audit.js';
import type { ModelGateway } from '../gateway/model-gateway.js';
import type { PlanService } from '../plans/service.js';
import type { RunEventSpine } from '../spine/run-events.js';
import type { Goal } from '../goals/types.js';
import type { RunRole, Run, FallbackTraceEntry, RunLink } from './types.js';
import {
  type BotFallbackErrorKind,
  type BotFallbackStep,
  type BotProfile,
  MAX_BOTS,
  MAX_MESSAGE_CHARS,
  type ChatEventType,
  type ChatMessage,
  type ChatThreadKind,
  type SideChatAnswer,
  type AgentTeam,
  chatPreview,
  MAX_MESSAGE_ATTACHMENTS,
  type ProjectedBot,
} from '../subagents/types.js';
import type { Store } from '../goals/store.js';
import type { RunProjection } from './projection.js';
import type { ControlSnapshot } from '../goals/snapshot.js';
import type { PromptGroundingResult } from '../assets-hub/uri-resolver.js';
import type { StewardService } from '../steward/service.js';

const SIDE_CHAT_TTL_MS = 30 * 60_000;

const SIDE_CHAT_MAX = 20;

export interface ConversationServicePorts extends Pick<ConversationService, 'postChatEvent'> {
  readonly artifacts: ArtifactService;
  readonly assertWritable: () => void;
  readonly checkpointStore: () => RunCheckpointStore;
  readonly createGoal: (owner_ref: string, input: { title: string; success_criteria: string; check_every_minutes?: number }, idempotencyKey?: string) => Goal;
  readonly defaultRuntimeRef: 'rt_fake' | 'rt_pa_native';
  readonly dispatchToTeam: (owner: string, teamRef: string, input: { goal_ref: string; brief: string }, key: string) => Promise<{ run: Run }>;
  readonly fakeReplyDelayMs: number | null;
  readonly gateway: ModelGateway;
  readonly getGoal: (owner: string, ref: string) => Goal | undefined;
  readonly interactionLanes: InteractionLaneStore;
  readonly lares: LaresBotEngine;
  readonly paNative: PaNativeRuntime;
  readonly plans: PlanService;
  readonly projectAsyncAdmission: RunProjection['projectAsyncAdmission'];
  readonly requireBot: (owner: string, botRef: string) => BotProfile;
  readonly runEvents: RunEventSpine;
  readonly runTurnSnapshot: (run: Run, messages: CheckpointInput['messages_snapshot']) => CheckpointInput;
  readonly runtimes: RuntimeRegistry;
  readonly snapshot: ControlSnapshot['snapshot'];
  readonly startRun: (owner: string, goal: Goal, role: RunRole, trigger: string, key: string, link?: RunLink) => Promise<Run>;
  readonly stopRun: (owner: string, runRef: string) => Promise<Run | undefined>;
  readonly store: Store;
  readonly todos: TodoService;
}

interface ConversationServiceHooks {
  readonly adapterSpecs: AgentAdapterSpec[];
  readonly assertBotCanQueue: (owner: string, botRef: string) => BotProfile;
  readonly assertTeamCanRun: (team: AgentTeam) => void;
  readonly cancelPendingRuntimeApprovals: (owner: string, filter: { runRef?: string; threadKey?: string }, reason: string) => void;
  readonly disposed: boolean;
  readonly later: (delayMs: number, fn: () => void) => void;
  readonly persistTurn: (run: Run, snapshot: CheckpointInput) => Promise<RunCheckpoint>;
  readonly projectBot: (bot: BotProfile) => ProjectedBot;
  readonly projectTeam: (team: AgentTeam) => AgentTeam;
  readonly requireTeam: (owner: string, teamRef: string) => AgentTeam;
  readonly runBot: (run: Run) => string | undefined;
  readonly track: (task: Promise<unknown>) => void;
  readonly groundAssets: (owner: string, text: string, locked: boolean) => PromptGroundingResult;
  readonly replyWithModelStep: StewardService['replyWithModelStep'];
  readonly piConfig: (owner: string) => ReturnType<typeof getEffectivePiConfig>;
  readonly evaluateTurn: (owner: string, input: string, role: string) => ReturnType<typeof evaluateTurnWithJev>;
}

export class ConversationService {
  readonly runtimeTurns = new Map<string, { run: Run; tracker: RuntimeStepTracker }>();
  private readonly activeInteractionTurns = new Map<string, { owner: string; kind: 'bot'|'team'; ref: string; botRef: string; turnRef: string }>();
  private readonly interactionTurns = new Map<string, { owner: string; kind: 'bot'|'team'; ref: string; botRef: string; turnRef: string; message: ChatMessage }>();
  private readonly sideChats = new Map<string, SideChatAnswer[]>();
  private readonly lastTurnFallbackTraces = new Map<string, FallbackTraceEntry[]>();
  constructor(private readonly ports: ConversationServicePorts, private readonly hooks: ConversationServiceHooks) {}

  /** 消息附件：只能是自己的成果 ref，去重保序，最多 MAX_MESSAGE_ATTACHMENTS 条；别人的 ref 按不存在（404） */
  normalizeAttachments(owner: string, raw: unknown): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'attachments must be an array of artifact refs.');
    }
    const refs = [...new Set(raw as string[])];
    if (refs.length > MAX_MESSAGE_ATTACHMENTS) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `At most ${MAX_MESSAGE_ATTACHMENTS} attachments per message.`);
    }
    for (const ref of refs) this.ports.artifacts.require(owner, ref);
    return refs;
  }

  resolveAssetGrounding(owner: string, text: string | undefined, extraArtifactRefs?: readonly string[]) {
    const hasUri = Boolean(text && text.includes('lares://asset/'));
    const extraRefs = extraArtifactRefs?.filter(Boolean) ?? [];
    if (!hasUri && extraRefs.length === 0) {
      return { uris: [] as string[], artifact_refs: [] as string[], resolved: [] as unknown[], grounding_text: null as string | null };
    }
    const locked = this.ports.store.deviceLocked.get(owner) ?? false;
    const syntheticRefsText = extraRefs
      .map((r) => (r.startsWith('lares://asset/') ? r : `lares://asset/${r}`))
      .join(' ');
    const scanText = [text ?? '', syntheticRefsText].filter(Boolean).join('\n');
    return this.hooks.groundAssets(owner, scanText, locked);
  }

  private withAssetGrounding(owner: string, text: string, extraArtifactRefs?: readonly string[]): string {
    const grounding = this.resolveAssetGrounding(owner, text, extraArtifactRefs);
    if (!grounding.grounding_text) return text;
    return `${text}\n\n${grounding.grounding_text}`;
  }

  /** assistant.asset_upload.v1：上传原始字节，生成 private 成果；同一 Idempotency-Key 重放返回同一成果 */
  uploadArtifact(owner: string, input: { bytes: Uint8Array; mime: string; title?: string }, idempotencyKey?: string) {
    this.ports.assertWritable();
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Upload requires an Idempotency-Key.');
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(input.bytes);
    const digest = computeDigest(`${input.mime}\u0000${input.title ?? ''}\u0000${hasher.digest('hex')}`);
    const scope = `${owner}:artifact_upload:${idempotencyKey}`;
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (existing) {
      if (existing.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different upload.');
      const prior = this.ports.store.artifacts.get(existing.result as string);
      if (prior && prior.owner_ref === owner) return { replayed: true, artifact: this.ports.artifacts.project(prior, this.ports.store.deviceLocked.get(owner) ?? false) };
    }
    const created = this.ports.artifacts.upload(owner, input);
    this.ports.store.mutationIdempotency.set(scope, { digest, result: created.artifact_ref });
    return { replayed: false, artifact: this.ports.artifacts.project(created, this.ports.store.deviceLocked.get(owner) ?? false) };
  }

  normalizeMessageBody(raw: unknown): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) throw new ControlPlaneApiError(400, 'invalid_argument', 'Message body is required.');
    if (text.length > MAX_MESSAGE_CHARS) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Message body exceeds ${MAX_MESSAGE_CHARS} characters.`);
    }
    return text;
  }

  postChat(
    owner: string,
    kind: ChatThreadKind,
    ref: string,
    input: Parameters<Store['addChatMessage']>[2],
    opts?: { silent_push?: boolean },
  ): ChatMessage {
    const message = this.ports.store.addChatMessage(kind, ref, input);
    this.ports.store.emit(
      'chat.message_posted',
      ref,
      kind === 'bot' ? { bot_ref: ref, owner_ref: owner } : kind === 'team' ? { team_ref: ref, owner_ref: owner } : { connector_ref: ref, owner_ref: owner },
      {
        message_ref: message.message_ref,
        seq: message.seq,
        thread_kind: kind,
        author_kind: message.author.kind,
        kind: message.kind,
        preview: chatPreview(message.body),
        ...(opts?.silent_push ? { silent_push: true } : {}),
        ...(message.command ? { command: message.command.name, command_status: message.command.status } : {}),
      },
    );
    return message;
  }

  /** @internal 供 teams/、bots/ 服务写系统事件；外部调用方请走公开 API。 */
  postChatEvent(
    owner: string,
    kind: 'bot'|'team',
    ref: string,
    type: ChatEventType,
    body: string,
    refs: Record<string, string> = {},
  ) {
    return this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'event', body, event: { type, refs } });
  }

  /** 管家等宿主侧功能以 Bot 身份发一条文字消息（默认触发推送；opts.silent_push 改走专用通道）；Bot 不属于该 owner 时返回 undefined */
  postBotMessageAs(
    owner: string,
    botRef: string,
    body: string,
    extra?: Partial<Pick<ChatMessage, 'bubbles'|'retracted'|'humanized_approval'|'run_pill'|'memory_imprint'>>,
    opts?: { silent_push?: boolean },
  ): ChatMessage | undefined {
    if (this.ports.store.bots.get(botRef)?.owner_ref !== owner) return undefined;
    return this.postChat(
      owner,
      'bot',
      botRef,
      {
        author: { kind: 'bot', ref: botRef },
        kind: 'text',
        body: body.slice(0, MAX_MESSAGE_CHARS),
        ...(extra ?? {}),
      },
      opts,
    );
  }

  /** 最近的用户 / Bot 文字往来，给模型当上下文；事件与命令不算 */
  recentBotTurns(owner: string, botRef: string, limit: number): Array<{ role: 'user'|'assistant'; content: string }> {
    if (this.ports.store.bots.get(botRef)?.owner_ref !== owner) return [];
    return (this.ports.store.chatMessages.get(`bot:${botRef}`) ?? [])
      .filter((m) => m.kind === 'text' && (m.author.kind === 'user' || m.author.kind === 'bot') && m.body.trim())
      .slice(-limit)
      .map((m) => ({ role: m.author.kind === 'user' ? 'user' as const : 'assistant' as const, content: m.body.slice(0, 4000) }));
  }

  /** @internal 供 teams/、bots/ 服务显示名称。 */
  botName(botRef: string) {
    return this.ports.store.bots.get(botRef)?.display_name ?? botRef;
  }

  private scheduleFakeReply(owner: string, kind: 'bot'|'team', ref: string, userMessage: ChatMessage, turnRef: string) {
    if (this.ports.fakeReplyDelayMs === null) {
      // Preserve the legacy contract: without a chat-capable runtime, the
      // message remains queued and the lane stays observable as active.
      return;
    }
    this.hooks.later(this.ports.fakeReplyDelayMs, () => {
      try {
        if (this.hooks.disposed) return;
        const botRef = kind === 'bot' ? ref : this.ports.store.agentTeams.get(ref)?.lead_bot_ref;
        if (!botRef) throw new Error('interaction lane target disappeared');
        userMessage.delivery_state = 'delivered';
        this.ports.store.emit(
          'chat.message_delivered',
          ref,
          kind === 'bot' ? { bot_ref: ref, owner_ref: owner } : { team_ref: ref, owner_ref: owner },
          { message_ref: userMessage.message_ref, seq: userMessage.seq, thread_kind: kind, delivery_state: 'delivered' },
        );
        const snippet = userMessage.body.length > 20 ? userMessage.body.slice(0, 20) + '…' : userMessage.body;
        const attachment = this.fakeReplyAttachment(owner, kind, ref, botRef, userMessage.body);
        const cited = (userMessage.attachments ?? []).map((r) => this.ports.store.artifacts.get(r)?.title).filter((t): t is string => Boolean(t));
        const lines = cited.length
          ? [`看了你附带的「${cited[0]}」${cited.length > 1 ? `等 ${cited.length} 份` : ''}，我按它来处理「${snippet}」。`]
          : attachment
          ? [`给你做了一份「${attachment.title}」，先看看是不是你要的。`, `「${snippet}」的初稿在这里，有问题直接说。`, `整理好了，附件是「${attachment.title}」。`]
          : kind === 'bot'
            ? [
                `收到，我先看一下「${snippet}」，有结果就回你。`,
                `好的，「${snippet}」我记下了，先去核对一下。`,
                `明白，这件事我来跟，稍后在这里告诉你进展。`,
              ]
            : [
                `收到，我来协调大家处理「${snippet}」，有进展会在群里同步。`,
                `好的，「${snippet}」我先拆一下，再分给合适的人。`,
                `明白，我先看看现状，稍后在群里回你。`,
              ];
        this.postChat(owner, kind, ref, {
          author: { kind: 'bot', ref: botRef },
          kind: 'text',
          body: lines[userMessage.seq % lines.length],
          ...(attachment ? { attachments: [attachment.artifact_ref] } : {}),
        });
        this.settleInteractionTurn(owner, kind, ref, turnRef, 'completed');
      } catch {
        userMessage.delivery_state = 'unknown';
        this.settleInteractionTurn(owner, kind, ref, turnRef, 'failed');
      }
    });
  }

  /** fake 回复按关键词附带一份夹具成果；没有命中关键词就不附带 */
  private fakeReplyAttachment(owner: string, kind: 'bot'|'team', ref: string, botRef: string, body: string) {
    const rules: [RegExp, string][] = [
      [/视频|短片|video/i, 'standup-recap.mp4'],
      [/音|声|播报|audio|music/i, 'chime-chord.wav'],
      [/图|画|配色|image|picture/i, 'cell-pattern.png'],
      [/表|报销|csv|table/i, 'expense-summary.csv'],
      [/代码|脚本|code|script/i, 'dedupe-notes.ts'],
      [/简报|报告|总结|笔记|report|brief|notes/i, 'weekly-brief.md'],
    ];
    const file = rules.find(([re]) => re.test(body))?.[1];
    if (!file) return undefined;
    return this.ports.artifacts.fromFixture(owner, file, { bot_ref: botRef, ...(kind === 'team' ? { team_ref: ref } : {}) });
  }

  private listChat(kind: 'bot'|'team', ref: string, afterSeq?: number, limit?: number) {
    const all = this.ports.store.chatMessages.get(`${kind}:${ref}`) ?? [];
    const after = Number.isFinite(afterSeq) && (afterSeq as number) > 0 ? Math.floor(afterSeq as number) : 0;
    const cap = Number.isFinite(limit) && (limit as number) > 0 ? Math.min(200, Math.floor(limit as number)) : 100;
    const rest = all.filter((m) => m.seq > after);
    const messages = rest.slice(0, cap).map((m) => ({ ...m, ...(m.event ? { event: { ...m.event, refs: { ...m.event.refs } } } : {}) }));
    return {
      messages,
      next_after_seq: messages.length ? messages[messages.length - 1].seq : after,
      has_more: rest.length > messages.length,
    };
  }

  listBotMessages(owner: string, botRef: string, afterSeq?: number, limit?: number) {
    this.ports.requireBot(owner, botRef);
    return this.listChat('bot', botRef, afterSeq, limit);
  }

  listTeamMessages(owner: string, teamRef: string, afterSeq?: number, limit?: number) {
    this.hooks.requireTeam(owner, teamRef);
    return this.listChat('team', teamRef, afterSeq, limit);
  }

  private interactionLaneKey(owner: string, kind: 'bot'|'team', ref: string): LaneKey {
    return { owner_ref: owner, thread_kind: kind, thread_ref: ref };
  }

  private interactionTurnKey(owner: string, kind: 'bot'|'team', ref: string, turnRef: string) {
    return `${JSON.stringify(this.interactionLaneKey(owner, kind, ref))}:${turnRef}`;
  }

  private enqueueInteractionTurn(owner: string, kind: 'bot'|'team', ref: string, turnRef: string) {
    const result = this.ports.interactionLanes.enqueue(this.interactionLaneKey(owner, kind, ref), turnRef);
    if (!result.accepted) {
      if (result.reason === 'duplicate_turn') {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Message reference is already queued in this interaction lane.');
      }
      throw new ControlPlaneApiError(
        429,
        'queue_full',
        `Interaction lane queue is full (maximum ${result.snapshot.queue_depth} queued messages).`,
        true,
        'wait_for_lane_capacity',
        undefined,
        { lane_ref: result.snapshot.key_ref, queue_depth: result.snapshot.queue_depth },
      );
    }
    return result.turn;
  }

  /** 轮次 ref 缺省就是消息 ref；重答时同一条用户消息换一个新轮次 */
  private registerInteractionMessage(owner: string, kind: 'bot'|'team', ref: string, botRef: string, message: ChatMessage, turnRef = message.message_ref) {
    this.interactionTurns.set(this.interactionTurnKey(owner, kind, ref, turnRef), { owner, kind, ref, botRef, turnRef, message });
  }

  private cancelInteractionTurn(owner: string, kind: 'bot'|'team', ref: string, turnRef: string) {
    try { this.ports.interactionLanes.cancel(this.interactionLaneKey(owner, kind, ref), turnRef); } catch { /* best effort rollback */ }
  }

  /**
   * Owner-scoped recovery for an interaction lane blocked by an unknown provider turn.
   * Recovery never replays the unknown provider call: callers must send a new message/turn
   * after recovery, or use a separately audited provider confirmation flow.
   */
  reconcileInteractionLane(
    owner: string,
    kind: 'bot'|'team',
    ref: string,
    turnRef: string,
    outcome: RecoveryOutcome = 'cancelled',
  ) {
    this.ports.assertWritable();
    if (outcome !== 'cancelled' && outcome !== 'retry_after_reconcile') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Interaction lane outcome must be cancelled or retry_after_reconcile.');
    }
    if (kind === 'bot') this.ports.requireBot(owner, ref);
    else this.hooks.requireTeam(owner, ref);
    const key = this.interactionLaneKey(owner, kind, ref);
    const laneTurn = this.ports.interactionLanes.snapshot(key).turns.find((turn) => turn.turn_ref === turnRef);
    if (!laneTurn || laneTurn.state !== 'unknown') {
      throw new ControlPlaneApiError(409, 'interaction_recovery_required', 'Only an unknown interaction turn can be reconciled.');
    }
    let recovered;
    try {
      recovered = this.ports.interactionLanes.recover(key, turnRef, outcome);
    } catch (error) {
      throw new ControlPlaneApiError(
        409,
        'interaction_recovery_required',
        error instanceof Error ? error.message : 'Interaction lane recovery is not available.',
      );
    }
    const interactionKey = this.interactionTurnKey(owner, kind, ref, turnRef);
    const context = this.interactionTurns.get(interactionKey);
    this.activeInteractionTurns.delete(interactionKey);
    this.interactionTurns.delete(interactionKey);
    this.ports.store.emit(
      'chat.interaction_reconciled',
      ref,
      kind === 'bot' ? { bot_ref: ref, owner_ref: owner } : { team_ref: ref, owner_ref: owner },
      { message_ref: turnRef, thread_kind: kind, outcome, replayed: false },
    );
    this.dispatchNextInteractionTurn(owner, kind, ref);
    return {
      ...(context?.message ? { message: context.message } : {}),
      turn: recovered.turn,
      snapshot: this.ports.interactionLanes.snapshot(key),
      outcome,
      replayed: false as const,
    };
  }

  sendBotMessage(
    owner: string,
    botRef: string,
    input: { body?: string; message_ref?: string; idempotency_key?: string; attachments?: unknown },
    idempotencyKey?: string,
  ) {
    const bot = this.ports.requireBot(owner, botRef);
    this.ports.assertWritable();
    const body = this.normalizeMessageBody(input.body);
    const explicitAttachments = this.normalizeAttachments(owner, input.attachments);
    const grounding = this.resolveAssetGrounding(owner, body);
    const attachments = [...new Set([...explicitAttachments, ...grounding.artifact_refs])].slice(0, MAX_MESSAGE_ATTACHMENTS);
    const key = idempotencyKey ?? input.idempotency_key;
    const scope = key ? `${owner}:bot:${botRef}:message:${key}` : undefined;
    const digest = computeDigest(attachments.length ? `${body}\u0000${attachments.join(',')}` : body);
    if (scope) {
      const existing = this.ports.store.mutationIdempotency.get(scope);
      if (existing) {
        if (existing.digest !== digest) {
          throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different message.');
        }
        return {
          bot: this.hooks.projectBot(bot),
          message: existing.result as ChatMessage,
          snapshot: this.ports.snapshot(owner),
        };
      }
    }
    if (bot.live_owner_state === 'busy') {
      throw new ControlPlaneApiError(
        409,
        'permission_denied',
        'Target session has an active external CLI owner; competitive takeover is blocked.',
        false,
        'use_gateway_ws_attach',
      );
    }
    const messageRef = input.message_ref ?? id('msg');
    this.enqueueInteractionTurn(owner, 'bot', botRef, messageRef);
    bot.delivery_state = 'queued';
    bot.last_delivery_ref = 'dlv_' + (key ?? id('dlv')).slice(0, 8);
    bot.status_note = `已向 ${bot.display_name} 投递消息并收到 queued 回执（等待目标轮次处理，不等于执行完成）。`;
    bot.updated_at = now();
    this.ports.store.emit('bot.message_queued', botRef, { bot_ref: botRef, owner_ref: owner }, { delivery_state: 'queued' });
    this.ports.store.emit(
      'bot.state_changed',
      botRef,
      { bot_ref: botRef, owner_ref: owner },
      { live_owner_state: bot.live_owner_state, delivery_state: bot.delivery_state },
    );
    let message: ChatMessage;
    try {
      message = this.postChat(owner, 'bot', botRef, {
        author: { kind: 'user' },
        kind: 'text',
        body,
        message_ref: messageRef,
        delivery_state: 'queued',
        ...(attachments.length ? { attachments } : {}),
      });
    } catch (error) {
      this.cancelInteractionTurn(owner, 'bot', botRef, messageRef);
      throw error;
    }
    this.registerInteractionMessage(owner, 'bot', botRef, botRef, message);
    if (scope) this.ports.store.mutationIdempotency.set(scope, { digest, result: message });
    this.dispatchTurn(owner, 'bot', botRef, botRef, message);
    return { bot: this.hooks.projectBot(bot), message, snapshot: this.ports.snapshot(owner) };
  }

  sendTeamMessage(owner: string, teamRef: string, input: { body?: string; attachments?: unknown }, idempotencyKey?: string) {
    const team = this.hooks.requireTeam(owner, teamRef);
    this.ports.assertWritable();
    if (asyncWorkerEnabled()) this.hooks.assertTeamCanRun(team);
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Team message requires an Idempotency-Key.');
    }
    const body = this.normalizeMessageBody(input.body);
    const explicitAttachments = this.normalizeAttachments(owner, input.attachments);
    const grounding = this.resolveAssetGrounding(owner, body);
    const attachments = [...new Set([...explicitAttachments, ...grounding.artifact_refs])].slice(0, MAX_MESSAGE_ATTACHMENTS);
    const scope = `${owner}:team:${teamRef}:message:${idempotencyKey}`;
    const digest = computeDigest(attachments.length ? `${body}\u0000${attachments.join(',')}` : body);
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (existing) {
      if (existing.digest !== digest) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different message.');
      }
      return {
        replayed: true,
        message: existing.result as ChatMessage,
        team: this.hooks.projectTeam(team),
        snapshot: this.ports.snapshot(owner),
      };
    }
    if (team.state !== 'active') {
      throw new ControlPlaneApiError(409, 'team_paused', 'Agent team is not active; resume it before messaging.', false, 'resume_team');
    }
    const messageRef = id('msg');
    this.enqueueInteractionTurn(owner, 'team', teamRef, messageRef);
    let message: ChatMessage;
    try {
      message = this.postChat(owner, 'team', teamRef, {
        author: { kind: 'user' },
        kind: 'text',
        body,
        message_ref: messageRef,
        delivery_state: 'queued',
        ...(attachments.length ? { attachments } : {}),
      });
    } catch (error) {
      this.cancelInteractionTurn(owner, 'team', teamRef, messageRef);
      throw error;
    }
    this.registerInteractionMessage(owner, 'team', teamRef, team.lead_bot_ref, message);
    this.ports.store.mutationIdempotency.set(scope, { digest, result: message });
    this.dispatchTurn(owner, 'team', teamRef, team.lead_bot_ref, message);
    return { replayed: false, message, team: this.hooks.projectTeam(team), snapshot: this.ports.snapshot(owner) };
  }

  // ---- assistant.runtime.v1：运行时分发与斜杠命令 ----

  listRuntimes(): RuntimeItem[] {
    return this.ports.runtimes.list();
  }

  listRuntimeAdapters(): RedactedAdapterView[] {
    return this.hooks.adapterSpecs.map((spec) => redactAdapterSpec(spec));
  }

  /** execution-spine §4.2：按证据探测（含 --version 与供应链）；HTTP、CLI runtime probe 与 MCP runtime.probe 同源 */
  probeRuntime(runtimeRef: string): RuntimeProbe {
    const item = this.ports.runtimes.probe(runtimeRef);
    if (!item) throw new ControlPlaneApiError(404, 'not_found', `Runtime ${runtimeRef} not found.`, false, 'pa runtime probe rt_pa_native');
    this.ports.store.emit(
      'runtime.state_changed',
      item.runtime_ref,
      { runtime_ref: item.runtime_ref },
      { state: item.state, detail: item.detail ?? '' },
    );
    return item;
  }

  private runtimeRefOf(kind: 'bot'|'team', ref: string) {
    const botRef = kind === 'bot' ? ref : this.ports.store.agentTeams.get(ref)?.lead_bot_ref;
    const bot = botRef ? this.ports.store.bots.get(botRef) : undefined;
    return bot?.runtime_ref ?? this.ports.defaultRuntimeRef;
  }

  /** Claims and dispatches the next queued turn after an explicit recovery or normal settlement. */
  private dispatchNextInteractionTurn(owner: string, kind: 'bot'|'team', ref: string) {
    const key = this.interactionLaneKey(owner, kind, ref);
    const next = this.ports.interactionLanes.claim(key);
    if (!next.claimed) return;
    const queued = this.interactionTurns.get(this.interactionTurnKey(owner, kind, ref, next.turn.turn_ref));
    if (!queued) {
      try { this.ports.interactionLanes.cancel(key, next.turn.turn_ref); } catch { /* best effort */ }
      return;
    }
    this.hooks.track(this.dispatchClaimedTurn(queued).catch(() => {
      queued.message.delivery_state = 'unknown';
      this.settleInteractionTurn(owner, kind, ref, queued.turnRef, 'failed');
    }));
  }

  /** Settles one claimed turn and immediately claims the next queued turn in the same lane. */
  private settleInteractionTurn(
    owner: string,
    kind: 'bot'|'team',
    ref: string,
    turnRef: string,
    outcome: SettleOutcome,
  ) {
    const key = this.interactionLaneKey(owner, kind, ref);
    try { this.ports.interactionLanes.settle(key, turnRef, outcome); } catch { return; }
    this.activeInteractionTurns.delete(this.interactionTurnKey(owner, kind, ref, turnRef));
    const context = this.interactionTurns.get(this.interactionTurnKey(owner, kind, ref, turnRef));
    if (outcome === 'unknown' || this.hooks.disposed) return;
    this.interactionTurns.delete(this.interactionTurnKey(owner, kind, ref, turnRef));
    this.dispatchNextInteractionTurn(owner, kind, ref);
    void context;
  }

  getLastTurnFallbackTrace(threadKey: string): FallbackTraceEntry[] | undefined {
    return this.lastTurnFallbackTraces.get(threadKey) ?? this.ports.paNative.getLastFallbackTrace(threadKey);
  }

  private classifyRuntimeFailure(msg?: string): BotFallbackErrorKind {
    const t = (msg ?? '').toLowerCase();
    if (t.includes('429') || t.includes('rate_limit') || t.includes('rate limit') || t.includes('限流')) return 'rate_limit';
    if (t.includes('timeout') || t.includes('timed out') || t.includes('超时')) return 'timeout';
    if (t.includes('401') || t.includes('403') || t.includes('unauthorized') || t.includes('auth')) return 'auth';
    return 'unavailable';
  }

  private stepMatchesFallbackError(step: BotFallbackStep, errKind: BotFallbackErrorKind): boolean {
    if (!step.on_error || step.on_error.length === 0) return true;
    return step.on_error.includes('any') || step.on_error.includes(errKind);
  }

  private recordTurnFallbackTrace(
    owner: string,
    kind: 'bot'|'team',
    ref: string,
    botRef: string,
    trace: FallbackTraceEntry[],
    resolved: boolean,
  ) {
    if (!trace.length) return;
    const threadKey = `${kind}:${ref}`;
    this.lastTurnFallbackTraces.set(threadKey, trace);
    const turnRun = this.runtimeTurns.get(threadKey)?.run;
    if (turnRun) {
      turnRun.fallback_trace = trace;
    }
    const corr: Record<string, string> = kind === 'bot' ? { bot_ref: ref, owner_ref: owner } : { team_ref: ref, owner_ref: owner };
    this.ports.store.emit(
      resolved ? 'bot.fallback_resolved' : 'bot.fallback_exhausted',
      ref,
      corr,
      { bot_ref: botRef, thread_kind: kind, hops: trace.length, fallback_trace: trace },
    );
  }

  private async executeFallbackChain(
    context: { owner: string; kind: 'bot'|'team'; ref: string; botRef: string; message: ChatMessage },
    bot: BotProfile,
    initialLabel: string,
    initialErrKind: BotFallbackErrorKind,
    initialTrace: FallbackTraceEntry[],
  ): Promise<{
    status: 'done' | 'unknown' | 'rejected';
    reply?: string;
    message?: string;
    trace: FallbackTraceEntry[];
  }> {
    const chain = bot.fallback_chain ?? [];
    const maxHops = Math.max(0, Math.min(10, bot.fallback_policy?.max_hops ?? 3));
    const trace = [...initialTrace];
    let hops = trace.length;
    let lastLabel = initialLabel;
    let errKind = initialErrKind;
    let lastStatus: 'unknown' | 'rejected' = 'rejected';
    let lastMessage = '所有模型与运行时降级通道均失败，已 fail-closed 拦截。';
    const threadKey = `${context.kind}:${context.ref}`;

    for (const step of chain) {
      if (hops >= maxHops) break;
      if (!this.stepMatchesFallbackError(step, errKind)) continue;
      if (step.kind === 'model') {
        // Model steps are already executed inside StewardService for rt_pa_native; only execute here when primary was another runtime.
        if ((bot.runtime_ref ?? this.ports.defaultRuntimeRef) === 'rt_pa_native') continue;
        hops += 1;
        const t0 = Date.now();
        const targetLabel = `${step.provider_id ?? 'model'}/${step.model ?? step.model_tier ?? 'default'}`;
        const out = await this.hooks.replyWithModelStep(context.owner, context.botRef, this.withAssetGrounding(context.owner, context.message.body), step, { threadKey });
        const latencyMs = Date.now() - t0;
        if (!out) {
          trace.push({ from: lastLabel, to: targetLabel, reason: `${errKind}:step_unconfigured`, latency_ms: latencyMs, ok: false });
          lastLabel = targetLabel;
          errKind = 'unavailable';
          lastMessage = `降级模型 ${targetLabel} 未配置。`;
          continue;
        }
        trace.push({ from: lastLabel, to: `${step.provider_id ?? 'model'}/${out.kind === 'done' && out.model ? out.model : (step.model ?? step.model_tier ?? 'default')}`, reason: `${errKind}:fallback`, latency_ms: latencyMs, ok: out.kind === 'done' });
        if (out.kind === 'done') {
          return { status: 'done', reply: out.text, trace };
        }
        lastLabel = targetLabel;
        lastStatus = out.kind === 'unknown' ? 'unknown' : 'rejected';
        lastMessage = out.message;
        errKind = this.classifyRuntimeFailure(out.message);
        continue;
      }

      if (step.kind === 'runtime' && step.runtime_ref) {
        hops += 1;
        const t0 = Date.now();
        const fbDriver = this.ports.runtimes.get(step.runtime_ref);
        let fbState: RuntimeItem['state'] | undefined;
        try { fbState = fbDriver?.probe().state; } catch { fbState = 'error'; }
        if (!fbDriver || fbState === 'disabled' || fbState === 'not_installed' || fbState === 'error' || !fbDriver.chat || !fbDriver.sendTurn) {
          trace.push({
            from: lastLabel,
            to: step.runtime_ref,
            reason: `${errKind}:runtime_${fbState ?? 'missing'}`,
            latency_ms: Date.now() - t0,
            ok: false,
          });
          lastLabel = step.runtime_ref;
          errKind = 'unavailable';
          lastMessage = `备用运行时 ${step.runtime_ref} 不可用（${fbState ?? 'missing'}）。`;
          continue;
        }
        try {
          const fbOut = (await fbDriver.sendTurn(threadKey, this.withAssetGrounding(context.owner, context.message.body), {
            owner: context.owner,
            botRef: context.botRef,
          })) as { status: 'done' | 'unknown' | 'rejected'; reply?: string; message?: string; fallback_trace?: FallbackTraceEntry[] };
          const latencyMs = Date.now() - t0;
          if (fbOut.fallback_trace?.length) {
            trace.push(...fbOut.fallback_trace);
          } else {
            trace.push({
              from: lastLabel,
              to: step.runtime_ref,
              reason: `${errKind}:runtime_fallback`,
              latency_ms: latencyMs,
              ok: fbOut.status === 'done',
            });
          }
          if (fbOut.status === 'done') {
            return { status: 'done', reply: fbOut.reply ?? '', trace };
          }
          lastLabel = step.runtime_ref;
          lastStatus = fbOut.status === 'unknown' ? 'unknown' : 'rejected';
          lastMessage = fbOut.message ?? `备用运行时 ${step.runtime_ref} 执行失败。`;
          errKind = this.classifyRuntimeFailure(fbOut.message);
        } catch (err) {
          trace.push({
            from: lastLabel,
            to: step.runtime_ref,
            reason: `${errKind}:runtime_exception`,
            latency_ms: Date.now() - t0,
            ok: false,
          });
          lastLabel = step.runtime_ref;
          lastStatus = 'unknown';
          lastMessage = err instanceof Error ? err.message : '备用运行时调用异常。';
          errKind = this.classifyRuntimeFailure(lastMessage);
        }
      }
    }

    return {
      status: lastStatus,
      message: trace.length
        ? `${lastMessage}（共尝试 ${trace.length} 步降级均失败，已 fail-closed 拦截）`
        : lastMessage,
      trace,
    };
  }

  private async dispatchClaimedTurn(context: { owner: string; kind: 'bot'|'team'; ref: string; botRef: string; turnRef: string; message: ChatMessage }) {
    const { owner, kind, ref, botRef, turnRef, message } = context;
    this.activeInteractionTurns.set(this.interactionTurnKey(owner, kind, ref, turnRef), { owner, kind, ref, botRef, turnRef });
    const bot = this.ports.store.bots.get(botRef);
    const primaryRuntimeRef = this.runtimeRefOf(kind, ref);
    const driver = this.ports.runtimes.get(primaryRuntimeRef);
    let state: RuntimeItem['state'] | undefined;
    let probeFailed = false;
    try {
      state = driver?.probe().state;
    } catch {
      probeFailed = true;
    }
    const driverUnavailable = !driver || probeFailed || state === 'disabled' || state === 'not_installed';
    if (driverUnavailable) {
      if (bot?.fallback_chain?.length) {
        const corr: Record<string, string> = kind === 'bot' ? { bot_ref: ref, owner_ref: owner } : { team_ref: ref, owner_ref: owner };
        this.hooks.track(
          this.executeFallbackChain(context, bot, primaryRuntimeRef, 'unavailable', [])
            .then(async (fb) => {
              this.recordTurnFallbackTrace(owner, kind, ref, botRef, fb.trace, fb.status === 'done');
              if (fb.status === 'done') {
                message.delivery_state = 'delivered';
                this.ports.store.emit('chat.message_delivered', ref, corr, { message_ref: message.message_ref, seq: message.seq, thread_kind: kind, delivery_state: 'delivered' });
                if (bot.fallback_policy?.notify_in_chat && fb.trace.length) {
                  const lastHop = fb.trace[fb.trace.length - 1]!;
                  this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: `主运行时不可用，已自动降级至 ${lastHop.to} 完成本次回复。` });
                }
                const planned: PlannedBotReply = await this.ports.lares.planBotReply(owner, botRef, fb.reply ?? '', {
                  userText: message.body,
                  chatType: kind === 'team' ? 'group' : 'dm',
                  ...((fb.reply ?? '').length > 40 ? { scene: 'deliver' as const } : {}),
                });
                if (!planned.ghosted) {
                  this.postChat(owner, kind, ref, {
                    author: { kind: 'bot', ref: botRef },
                    kind: 'text',
                    body: planned.text.slice(0, MAX_MESSAGE_CHARS),
                    bubbles: planned.bubbles,
                    ...(planned.retracted ? { retracted: { replaced_at: now() } } : {}),
                  });
                }
                this.settleInteractionTurn(owner, kind, ref, turnRef, 'completed');
                return;
              }
              const delivery = fb.status === 'unknown' ? 'unknown' : 'permission_denied';
              message.delivery_state = delivery;
              this.ports.store.emit('chat.message_delivered', ref, corr, { message_ref: message.message_ref, seq: message.seq, thread_kind: kind, delivery_state: delivery });
              this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: fb.message ?? '运行时及降级链均不可用。' });
              this.settleInteractionTurn(owner, kind, ref, turnRef, fb.status === 'unknown' ? 'unknown' : 'failed');
            })
            .catch(() => {
              message.delivery_state = 'unknown';
              this.settleInteractionTurn(owner, kind, ref, turnRef, 'failed');
            }),
        );
        return;
      }
      if (probeFailed) {
        // A driver that cannot report readiness is unavailable; preserve the queued message
        // and active lane rather than projecting a terminal delivery state.
        this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: '运行时暂时不可用，消息保持排队。' });
        return;
      }
      if (driver && (state === 'disabled' || state === 'not_installed')) {
        // Preserve the legacy unavailable-driver contract: the message remains queued and
        // the claimed lane remains active until the runtime is available or the owner recovers it.
        this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: `${driver.display_name} 运行时未启用，消息保持排队。` });
        return;
      }
      this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: '运行时已不可用，消息保持排队。' });
      return;
    }
    // Fake replies can be disabled; scheduleFakeReply then leaves the user
    // message queued, matching the pre-lane runtime contract.
    if (driver.kind === 'fake' || !driver.chat || !driver.sendTurn) {
      this.scheduleFakeReply(owner, kind, ref, message, turnRef);
      return;
    }
    const corr: Record<string, string> = kind === 'bot' ? { bot_ref: ref, owner_ref: owner } : { team_ref: ref, owner_ref: owner };
    const runtimeTurn = this.ensureRuntimeTurn({ runtime_ref: primaryRuntimeRef, kind: driver.kind, display_name: driver.display_name } as AgentAdapterSpec, `${kind}:${ref}`, { owner, botRef });
    const profile = driver.executionProfile?.();
    let gatewayLaunch: RuntimeTurnMeta['gatewayLaunch'];
    const gatewayReady = this.ports.gateway.port !== undefined;
    try {
      gatewayLaunch = gatewayReady && profile?.gateway_wire?.length
        ? await this.ports.gateway.launchForRuntime(owner, {
            run_ref: runtimeTurn.run.ref,
            bot_ref: botRef,
            runtime_kind: runtimeKindFromRef(runtimeTurn.run.runtime_ref) ?? driver.kind,
            wires: profile.gateway_wire,
          })
        : undefined;
    } catch (err) {
      this.finishRuntimeTurn(`${kind}:${ref}`, 'failed');
      message.delivery_state = 'permission_denied';
      this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: `运行时网关未能为本次 Run 建立隔离令牌，执行已阻止：${err instanceof Error ? err.message : String(err)}` });
      this.settleInteractionTurn(owner, kind, ref, turnRef, 'failed');
      return;
    }
    if (gatewayReady && profile?.gateway_wire?.length && !gatewayLaunch) {
      this.finishRuntimeTurn(`${kind}:${ref}`, 'failed');
      message.delivery_state = 'permission_denied';
      this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: '运行时没有可用的受控模型网关路由，执行已阻止。' });
      this.settleInteractionTurn(owner, kind, ref, turnRef, 'failed');
      return;
    }
    const keepMessages = primaryRuntimeRef !== 'rt_pa_native' || !this.ports.paNative.getThreadState(`${kind}:${ref}`).incognito;
    const runtimeMetaBase: RuntimeTurnMeta = { owner, botRef, runRef: runtimeTurn.run.ref, ...(gatewayLaunch ? { gatewayLaunch } : {}) };
    this.hooks.track(
      (async () => {
        const [piConfig, jev] = await Promise.all([
          this.hooks.piConfig(owner),
          this.hooks.evaluateTurn(owner, message.body, bot?.job ?? 'assistant'),
        ]);
        const runtimeMeta = { ...runtimeMetaBase, pi_config: piConfig, jev } as RuntimeTurnMeta & { pi_config: typeof piConfig; jev: typeof jev };
        const pending = this.ports.runTurnSnapshot(runtimeTurn.run, keepMessages ? [{ role: 'user', content: stripSecretText(message.body).text }] : []);
        pending.tool_ledger.push({ name: 'runtime_turn', status: 'pending', side_effect: true });
        await this.ports.checkpointStore().reserveTurn(pending);
        return driver.sendTurn!(`${kind}:${ref}`, this.withAssetGrounding(owner, message.body), runtimeMeta);
      })()
        .then(async (rawOutcome) => {
          let outcome = rawOutcome as { status: 'done' | 'unknown' | 'rejected'; reply?: string; message?: string; fallback_trace?: FallbackTraceEntry[] };
          if (outcome.status !== 'done' && bot?.fallback_chain?.length) {
            const existingTrace = outcome.fallback_trace ?? [];
            const maxHops = Math.max(0, Math.min(10, bot.fallback_policy?.max_hops ?? 3));
            if (existingTrace.length < maxHops) {
              const fb = await this.executeFallbackChain(
                context,
                bot,
                primaryRuntimeRef,
                this.classifyRuntimeFailure(outcome.message),
                existingTrace,
              );
              if (fb.trace.length > 0) {
                outcome = fb.status === 'done'
                  ? { status: 'done', reply: fb.reply ?? '', fallback_trace: fb.trace }
                  : { status: fb.status, message: fb.message ?? outcome.message ?? '降级失败', fallback_trace: fb.trace };
              }
            }
          }
          if (outcome.fallback_trace?.length) {
            this.recordTurnFallbackTrace(owner, kind, ref, botRef, outcome.fallback_trace, outcome.status === 'done');
          }
          await this.finishRuntimeTurn(`${kind}:${ref}`, outcome.status === 'done' ? 'done' : outcome.status === 'unknown' ? 'unknown' : 'failed', keepMessages ? [
            { role: 'user', content: stripSecretText(message.body).text },
            { role: 'assistant', content: stripSecretText(outcome.reply ?? outcome.message ?? '').text },
          ] : []);
          if (outcome.status === 'done') {
            message.delivery_state = 'delivered';
            this.ports.store.emit('chat.message_delivered', ref, corr, { message_ref: message.message_ref, seq: message.seq, thread_kind: kind, delivery_state: 'delivered' });
            if (bot?.fallback_policy?.notify_in_chat && outcome.fallback_trace?.length) {
              const lastHop = outcome.fallback_trace[outcome.fallback_trace.length - 1]!;
              this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: `主通道异常（${lastHop.reason}），已降级至 ${lastHop.to} 完成回复。` });
            }
            const replyBody = outcome.reply ?? '';
            const planned: PlannedBotReply = await this.ports.lares.planBotReply(owner, botRef, replyBody, {
              userText: message.body,
              chatType: kind === 'team' ? 'group' : 'dm',
              ...(replyBody.length > 40 ? { scene: 'deliver' as const } : {}),
            });
            if (!planned.ghosted) {
              this.postChat(owner, kind, ref, {
                author: { kind: 'bot', ref: botRef },
                kind: 'text',
                body: planned.text.slice(0, MAX_MESSAGE_CHARS),
                bubbles: planned.bubbles,
                ...(planned.retracted ? { retracted: { replaced_at: now() } } : {}),
              });
            }
            for (const r of this.ports.store.runs.values()) {
              if (
                r.owner_ref === owner &&
                r.idempotency_key.startsWith('acp_perm_') &&
                r.status === 'running' &&
                (kind === 'team' ? r.team_ref === ref : r.bot_ref === ref && !r.team_ref)
              ) {
                r.status = 'completed';
                r.queue_state = 'completed';
                r.revision += 1;
                r.updated_at = now();
                this.ports.store.emit(
                  'run.status_changed',
                  r.ref,
                  { goal_ref: r.goal_ref, run_ref: r.ref, owner_ref: owner },
                  { status: r.status, summary: r.summary },
                  r.revision,
                  'product',
                );
              }
            }
            this.hooks.cancelPendingRuntimeApprovals(owner, { threadKey: `${kind}:${ref}` }, 'turn_completed');
            this.settleInteractionTurn(owner, kind, ref, turnRef, 'completed');
            return;
          }
          this.hooks.cancelPendingRuntimeApprovals(owner, { threadKey: `${kind}:${ref}` }, outcome.status);
          for (const r of this.ports.store.runs.values()) {
            if (
              r.owner_ref === owner &&
              r.idempotency_key.startsWith('acp_perm_') &&
              (r.status === 'running' || r.status === 'waiting_approval') &&
              (kind === 'team' ? r.team_ref === ref : r.bot_ref === ref && !r.team_ref)
            ) {
              r.status = outcome.status === 'unknown' ? 'unknown' : 'failed';
              r.queue_state = outcome.status === 'unknown' ? 'unknown' : 'failed';
              r.revision += 1;
              r.updated_at = now();
              this.ports.store.emit(
                'run.status_changed',
                r.ref,
                { goal_ref: r.goal_ref, run_ref: r.ref, owner_ref: owner },
                { status: r.status, summary: r.summary },
                r.revision,
                'product',
              );
            }
          }
          const delivery = outcome.status === 'unknown' ? 'unknown' : 'permission_denied';
          message.delivery_state = delivery;
          this.ports.store.emit('chat.message_delivered', ref, corr, { message_ref: message.message_ref, seq: message.seq, thread_kind: kind, delivery_state: delivery });
          this.postChat(owner, kind, ref, { author: { kind: 'system' }, kind: 'text', body: outcome.message ?? '执行失败。' });
          this.settleInteractionTurn(owner, kind, ref, turnRef, outcome.status === 'unknown' ? 'unknown' : 'failed');
        })
        .catch(() => {
          this.finishRuntimeTurn(`${kind}:${ref}`, 'unknown');
          this.hooks.cancelPendingRuntimeApprovals(owner, { threadKey: `${kind}:${ref}` }, 'turn_error');
          message.delivery_state = 'unknown';
          this.settleInteractionTurn(owner, kind, ref, turnRef, 'failed');
        }),
    );
  }

  onRuntimeStep(
    spec: AgentAdapterSpec,
    threadKey: string,
    step: RuntimeStepEvent,
    meta?: { owner?: string; botRef?: string },
  ) {
    if (this.hooks.disposed) return;
    const turn = this.ensureRuntimeTurn(spec, threadKey, meta);
    if (this.ports.runEvents.list(turn.run.owner_ref, new Set([turn.run.ref])).every((event) => event.kind !== 'turn.started')) {
      void this.ports.runEvents.record(turn.run.owner_ref, {
        run_id: turn.run.ref,
        kind: 'turn.started',
        source: 'native',
        source_call_id: `turn:${threadKey}`,
      });
    }
    this.ports.artifacts.recordRuntimeStep(turn.run, turn.tracker, step);
    for (const event of mapRuntimeStep(step, { run_id: turn.run.ref })) {
      void this.ports.runEvents.record(turn.run.owner_ref, event);
    }
  }

  onRuntimeNativeMessage(
    spec: AgentAdapterSpec,
    threadKey: string,
    message: Record<string, unknown>,
    meta?: { owner?: string; botRef?: string },
  ) {
    if (this.hooks.disposed || spec.kind !== 'codex') return;
    const turn = this.ensureRuntimeTurn(spec, threadKey, meta);
    for (const event of mapCodexMessage(message, { run_id: turn.run.ref })) {
      void this.ports.runEvents.record(turn.run.owner_ref, event);
    }
  }

  private ensureRuntimeTurn(spec: AgentAdapterSpec, threadKey: string, meta?: { owner?: string; botRef?: string }) {
    const existing = this.runtimeTurns.get(threadKey);
    if (existing) return existing;
    const ownerRef = meta?.owner ?? (process.env.PA_OWNER_REF ?? 'yeisme');
    const [rawKind, ref = threadKey] = threadKey.includes(':') ? (threadKey.split(':', 2) as [string, string]) : ['bot', threadKey];
    const kind: 'bot' | 'team' = rawKind === 'team' ? 'team' : 'bot';
    const botRef = kind === 'bot' ? (meta?.botRef ?? ref) : meta?.botRef;
    const goal = [...this.ports.store.goals.values()].find((g) => g.owner_ref === ownerRef && g.status !== 'completed' && g.status !== 'cancelled') ?? this.ports.createGoal(ownerRef, { title: `${spec.display_name} 对话回合`, success_criteria: '用户明确确认目标已完成并提交完成证据' });
    const runRef = id('run');
    const createdAt = now();
    const run: Run = { ref: runRef, owner_ref: ownerRef, goal_ref: goal.ref, role: 'lead', status: 'running', queue_state: 'claimed', trigger: 'chat_tool', session_authority: 'personal_assistant_api_session', idempotency_key: `acp_turn_${runRef}`, summary: `${spec.display_name} 对话回合`, revision: 1, ...(kind === 'team' ? { team_ref: ref } : {}), ...(botRef ? { bot_ref: botRef } : {}), runtime_ref: spec.runtime_ref, spawned_by: 'control_plane', dispatched_by: kind === 'team' ? { kind: 'team', ref } : { kind: 'bot', ref: botRef ?? ref }, created_at: createdAt, updated_at: createdAt };
    this.ports.store.runs.set(runRef, run);
    const turn = { run, tracker: { tools: new Map<string, RunStep>() } };
    this.runtimeTurns.set(threadKey, turn);
    return turn;
  }

  onRuntimeTurnEnd(
    spec: AgentAdapterSpec,
    threadKey: string,
    outcome: import('../runtime/registry.js').TurnOutcome,
    meta?: { owner?: string; botRef?: string },
  ) {
    const turn = this.runtimeTurns.get(threadKey);
    if (!turn) return;
    const status = outcome.status === 'done' ? 'ok' : outcome.status === 'rejected' ? 'error' : 'unknown';
    void this.ports.runEvents.record(turn.run.owner_ref, {
      run_id: turn.run.ref,
      kind: 'turn.finished',
      source: 'native',
      source_call_id: `turn:${threadKey}`,
      status,
    });
    void spec;
    void meta;
  }

  finishRuntimeTurn(threadKey: string, outcome: 'done' | 'unknown' | 'failed', messages: CheckpointInput['messages_snapshot'] = []) {
    const turn = this.runtimeTurns.get(threadKey);
    if (!turn) return;
    this.runtimeTurns.delete(threadKey);
    const { run, tracker } = turn;
    this.ports.artifacts.closeRuntimeSteps(run, tracker, outcome);
    run.status = outcome === 'done' ? 'completed' : outcome === 'unknown' ? 'unknown' : 'failed';
    run.queue_state = outcome === 'done' ? 'completed' : outcome === 'unknown' ? 'unknown' : 'failed';
    run.revision += 1;
    run.updated_at = now();
    this.ports.store.emit(
      'run.status_changed',
      run.ref,
      { goal_ref: run.goal_ref, run_ref: run.ref, owner_ref: run.owner_ref },
      { status: run.status, summary: run.summary },
      run.revision,
      'product',
    );
    const snapshot = this.ports.runTurnSnapshot(run, messages);
    if (outcome === 'unknown') snapshot.tool_ledger.push({ name: 'runtime_turn', status: 'unknown', side_effect: true });
    return this.hooks.persistTurn(run, snapshot);
  }

  /** Claims only the oldest queued turn for this lane. */
  private dispatchTurn(owner: string, kind: 'bot'|'team', ref: string, botRef: string, message: ChatMessage, turnRef = message.message_ref) {
    const key = this.interactionLaneKey(owner, kind, ref);
    const claimed = this.ports.interactionLanes.claim(key);
    if (!claimed.claimed) return;
    const context = this.interactionTurns.get(this.interactionTurnKey(owner, kind, ref, claimed.turn.turn_ref));
    if (!context || claimed.turn.turn_ref !== turnRef) {
      try { this.ports.interactionLanes.cancel(key, claimed.turn.turn_ref); } catch { /* best effort */ }
      return;
    }
    this.hooks.track(this.dispatchClaimedTurn({ ...context, botRef }).catch(() => {
      const failed = this.interactionTurns.get(this.interactionTurnKey(owner, kind, ref, claimed.turn.turn_ref))?.message;
      if (failed) failed.delivery_state = 'unknown';
      this.settleInteractionTurn(owner, kind, ref, claimed.turn.turn_ref, 'failed');
    }));
  }

  /** `bot:<ref>` / `team:<ref>`；不带前缀按 Bot 处理 */
  private parseThread(owner: string, raw: string): { kind: 'bot'|'team'; ref: string } {
    const i = raw.indexOf(':');
    const head = i > 0 ? raw.slice(0, i) : 'bot';
    const ref = i > 0 ? raw.slice(i + 1) : raw;
    if (head === 'team') {
      this.hooks.requireTeam(owner, ref);
      return { kind: 'team', ref };
    }
    if (head !== 'bot') throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown thread kind: ${head}.`);
    this.ports.requireBot(owner, ref);
    return { kind: 'bot', ref };
  }

  // ---- assistant.conversation_control.v1：改写 / 重答 / 分叉 / 旁问 ----

  /** 同一幂等键同载荷直接回放；换了载荷报 409 */
  private replayMutation<T>(scope: string, digest: string): T | undefined {
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (!existing) return undefined;
    if (existing.digest !== digest) {
      throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different payload.');
    }
    return existing.result as T;
  }

  private requireIdempotencyKey(key: string | undefined, what: string): string {
    if (!key) throw new ControlPlaneApiError(400, 'idempotency_key_required', `${what} requires an Idempotency-Key.`);
    return key;
  }

  private threadBotRef(owner: string, thread: { kind: 'bot'|'team'; ref: string }) {
    return thread.kind === 'bot' ? thread.ref : this.hooks.requireTeam(owner, thread.ref).lead_bot_ref;
  }

  private retractMessage(owner: string, thread: { kind: 'bot'|'team'; ref: string }, message: ChatMessage) {
    message.retracted = { original_preview: chatPreview(message.body), replaced_at: now() };
    this.ports.store.emit(
      'chat.message_retracted',
      thread.ref,
      thread.kind === 'bot' ? { bot_ref: thread.ref, owner_ref: owner } : { team_ref: thread.ref, owner_ref: owner },
      { message_ref: message.message_ref, seq: message.seq, thread_kind: thread.kind },
    );
  }

  /** 只能改写最后一条还在排队、没被车道认领的用户消息 */
  editMessage(owner: string, rawThread: string, messageRef: string, input: { body?: unknown; expected_seq?: number }, idempotencyKey?: string) {
    const thread = this.parseThread(owner, rawThread);
    this.ports.assertWritable();
    const key = this.requireIdempotencyKey(idempotencyKey, 'Message edit');
    const body = this.normalizeMessageBody(input.body);
    const scope = `${owner}:${thread.kind}:${thread.ref}:edit:${key}`;
    const digest = computeDigest(`${messageRef}\u0000${body}`);
    const replayed = this.replayMutation<ChatMessage>(scope, digest);
    if (replayed) return { replayed: true, message: replayed, snapshot: this.ports.snapshot(owner) };
    const list = this.ports.store.chatMessages.get(`${thread.kind}:${thread.ref}`) ?? [];
    if (input.expected_seq !== undefined && list.length && list[list.length - 1]!.seq !== input.expected_seq) {
      throw new ControlPlaneApiError(409, 'thread_changed', 'The thread has new messages; refresh before editing.', true, 'fetch_latest_and_repreview');
    }
    const lastUser = [...list].reverse().find((m) => m.author.kind === 'user' && m.kind === 'text' && !m.retracted);
    const target = list.find((m) => m.message_ref === messageRef);
    if (!target) throw new ControlPlaneApiError(404, 'not_found', 'Message not found.');
    if (target !== lastUser) throw new ControlPlaneApiError(409, 'not_latest_user_message', 'Only the latest user message can be edited.');
    const laneKey = this.interactionLaneKey(owner, thread.kind, thread.ref);
    const turn = this.ports.interactionLanes.snapshot(laneKey).turns.find((t) => t.turn_ref === messageRef);
    if (!turn || turn.state !== 'queued') {
      throw new ControlPlaneApiError(409, 'message_already_dispatched', 'The message has already been picked up; send a follow-up instead.');
    }
    if (thread.kind === 'team' && this.hooks.requireTeam(owner, thread.ref).state !== 'active') {
      throw new ControlPlaneApiError(409, 'team_paused', 'Agent team is not active; resume it first.', false, 'resume_team');
    }
    const nextRef = id('msg');
    this.enqueueInteractionTurn(owner, thread.kind, thread.ref, nextRef);
    this.cancelInteractionTurn(owner, thread.kind, thread.ref, messageRef);
    this.interactionTurns.delete(this.interactionTurnKey(owner, thread.kind, thread.ref, messageRef));
    this.retractMessage(owner, thread, target);
    const editGrounding = this.resolveAssetGrounding(owner, body);
    const mergedEditAttachments = [...new Set([...(target.attachments ?? []), ...editGrounding.artifact_refs])].slice(0, MAX_MESSAGE_ATTACHMENTS);
    const message = this.postChat(owner, thread.kind, thread.ref, {
      author: { kind: 'user' },
      kind: 'text',
      body,
      message_ref: nextRef,
      delivery_state: 'queued',
      edited_from: messageRef,
      ...(mergedEditAttachments.length ? { attachments: mergedEditAttachments } : {}),
    });
    const botRef = this.threadBotRef(owner, thread);
    this.registerInteractionMessage(owner, thread.kind, thread.ref, botRef, message);
    this.ports.store.mutationIdempotency.set(scope, { digest, result: message });
    this.dispatchTurn(owner, thread.kind, thread.ref, botRef, message);
    return { replayed: false, message, snapshot: this.ports.snapshot(owner) };
  }

  /** 线程空闲时撤回这条 Bot 回复，把它之前那条用户消息重新跑一轮 */
  regenerateMessage(owner: string, rawThread: string, messageRef: string, idempotencyKey?: string) {
    const thread = this.parseThread(owner, rawThread);
    this.ports.assertWritable();
    const key = this.requireIdempotencyKey(idempotencyKey, 'Regenerate');
    const scope = `${owner}:${thread.kind}:${thread.ref}:regenerate:${key}`;
    const digest = computeDigest(messageRef);
    const replayed = this.replayMutation<{ turn_ref: string; retracted_message_ref: string }>(scope, digest);
    if (replayed) return { replayed: true, ...replayed, snapshot: this.ports.snapshot(owner) };
    const list = this.ports.store.chatMessages.get(`${thread.kind}:${thread.ref}`) ?? [];
    const index = list.findIndex((m) => m.message_ref === messageRef);
    const target = list[index];
    if (!target) throw new ControlPlaneApiError(404, 'not_found', 'Message not found.');
    if (target.author.kind !== 'bot' || target.kind !== 'text' || target.retracted) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Only a bot text reply can be regenerated.');
    }
    const prompt = list.slice(0, index).reverse().find((m) => m.author.kind === 'user' && m.kind === 'text' && !m.retracted);
    if (!prompt) throw new ControlPlaneApiError(409, 'no_prompt', 'There is no user message before this reply to answer again.');
    const laneKey = this.interactionLaneKey(owner, thread.kind, thread.ref);
    if (this.ports.interactionLanes.snapshot(laneKey).state !== 'idle' || this.activeRunsOf(owner, thread).length) {
      throw new ControlPlaneApiError(409, 'run_active', 'Wait for the current turn to finish before regenerating.', true, 'wait_for_turn');
    }
    if (thread.kind === 'team' && this.hooks.requireTeam(owner, thread.ref).state !== 'active') {
      throw new ControlPlaneApiError(409, 'team_paused', 'Agent team is not active; resume it first.', false, 'resume_team');
    }
    const turnRef = id('turn');
    this.enqueueInteractionTurn(owner, thread.kind, thread.ref, turnRef);
    this.retractMessage(owner, thread, target);
    prompt.delivery_state = 'queued';
    const botRef = this.threadBotRef(owner, thread);
    this.registerInteractionMessage(owner, thread.kind, thread.ref, botRef, prompt, turnRef);
    const result = { turn_ref: turnRef, retracted_message_ref: target.message_ref };
    this.ports.store.mutationIdempotency.set(scope, { digest, result });
    this.dispatchTurn(owner, thread.kind, thread.ref, botRef, prompt, turnRef);
    return { replayed: false, ...result, snapshot: this.ports.snapshot(owner) };
  }

  /** v1 只分叉 Bot 线程：克隆 Bot，复制截至这条消息的文字往来；记忆、待办、Run 不复制 */
  forkThread(owner: string, rawThread: string, input: { from_message_ref?: unknown; display_name?: unknown }, idempotencyKey?: string) {
    if (rawThread.startsWith('team:')) {
      throw new ControlPlaneApiError(400, 'unsupported_thread_kind', 'Only bot threads can be forked in this version.');
    }
    const thread = this.parseThread(owner, rawThread);
    this.ports.assertWritable();
    const key = this.requireIdempotencyKey(idempotencyKey, 'Fork');
    const from = typeof input.from_message_ref === 'string' ? input.from_message_ref : '';
    const source = this.ports.requireBot(owner, thread.ref);
    const name = (typeof input.display_name === 'string' && input.display_name.trim() ? input.display_name.trim() : `${source.display_name}（分叉）`).slice(0, 80);
    const scope = `${owner}:bot:${thread.ref}:fork:${key}`;
    const digest = computeDigest(`${from}\u0000${name}`);
    const replayed = this.replayMutation<string>(scope, digest);
    if (replayed) return { replayed: true, bot: this.hooks.projectBot(this.ports.store.bots.get(replayed)!), snapshot: this.ports.snapshot(owner) };
    const list = this.ports.store.chatMessages.get(`bot:${thread.ref}`) ?? [];
    const index = list.findIndex((m) => m.message_ref === from);
    if (index < 0) throw new ControlPlaneApiError(404, 'not_found', 'Message not found.');
    if ([...this.ports.store.bots.values()].filter((b) => b.owner_ref === owner).length >= MAX_BOTS) {
      throw new ControlPlaneApiError(409, 'bot_limit_reached', `At most ${MAX_BOTS} bots are allowed.`);
    }
    const bot_ref = id('bot');
    const at = now();
    const bot: BotProfile = {
      bot_ref,
      owner_ref: owner,
      display_name: name,
      role_summary: source.role_summary,
      authority: 'product_run_facade',
      canonical_chat_ref: `chat_${bot_ref}`,
      live_owner_state: 'idle',
      delivery_state: 'completed',
      status_note: `从「${source.display_name}」的对话分叉。`,
      updated_at: at,
      ...(source.job ? { job: source.job } : {}),
      ...(source.avatar_hue !== undefined ? { avatar_hue: source.avatar_hue } : {}),
      ...(source.prompt_config ? { prompt_config: structuredClone(source.prompt_config) } : {}),
      ...(source.appearance ? { appearance: structuredClone(source.appearance) } : {}),
      ...(source.runtime_ref ? { runtime_ref: source.runtime_ref } : {}),
      revision: 1,
      editable: true,
      forked_from: { bot_ref: source.bot_ref, message_ref: from, at },
    };
    this.ports.store.bots.set(bot_ref, bot);
    for (const m of list.slice(0, index + 1)) {
      if (m.kind !== 'text' || m.retracted) continue;
      this.ports.store.addChatMessage('bot', bot_ref, {
        author: m.author.kind === 'bot' ? { kind: 'bot', ref: bot_ref } : { ...m.author },
        kind: 'text',
        body: m.body,
        created_at: m.created_at,
        ...(m.author.kind === 'user' ? { delivery_state: 'delivered' as const } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      });
    }
    this.ports.store.mutationIdempotency.set(scope, { digest, result: bot_ref });
    this.ports.store.emit('bot.created', bot_ref, { bot_ref, owner_ref: owner }, { display_name: name, forked_from: source.bot_ref }, 1);
    return { replayed: false, bot: this.hooks.projectBot(bot), snapshot: this.ports.snapshot(owner) };
  }

  /** 旁问：不进车道、不写会话、不进记忆；答案只在内存里留 30 分钟 */
  async sideChat(owner: string, rawThread: string, input: { question?: unknown }, idempotencyKey?: string): Promise<SideChatAnswer> {
    const thread = this.parseThread(owner, rawThread);
    const key = this.requireIdempotencyKey(idempotencyKey, 'Side chat');
    const question = this.normalizeMessageBody(input.question);
    this.sweepSideChats(owner);
    const mine = this.sideChats.get(owner) ?? [];
    const old = mine.find((a) => a.idempotency_key === key);
    if (old) {
      if (old.question !== question) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different question.');
      return old;
    }
    const botRef = this.threadBotRef(owner, thread);
    const driver = this.ports.runtimes.get(this.runtimeRefOf(thread.kind, thread.ref));
    const base = { schema: 'assistant.side_chat.v1' as const, side_ref: id('side'), thread, question, idempotency_key: key, created_at: now() };
    let answer: SideChatAnswer;
    if (this.ports.fakeReplyDelayMs !== null && (!driver || driver.kind === 'fake' || !driver.chat || !driver.sendTurn)) {
      const snippet = question.length > 20 ? question.slice(0, 20) + '…' : question;
      answer = { ...base, status: 'done', source: 'fake', answer: `（演示答复）关于「${snippet}」：这是旁问，不会写进主对话。` };
    } else {
      let state: RuntimeItem['state'] | undefined;
      try { state = driver?.probe().state; } catch { state = undefined; }
      if (!driver || !driver.chat || !driver.sendTurn || state !== 'ready') {
        throw new ControlPlaneApiError(503, 'runtime_unavailable', 'No chat runtime is ready to answer a side question.', true, 'retry_later');
      }
      const context = (this.ports.store.chatMessages.get(`${thread.kind}:${thread.ref}`) ?? [])
        .filter((m) => m.kind === 'text' && !m.retracted && (m.author.kind === 'user' || m.author.kind === 'bot'))
        .slice(-6)
        .map((m) => `${m.author.kind === 'user' ? '用户' : 'Bot'}：${chatPreview(m.body)}`)
        .join('\n');
      const groundedQuestion = this.withAssetGrounding(owner, question);
      const prompt = `${context ? `主对话最近几句（只供参考，不要接着它说）：\n${context}\n\n` : ''}旁问：${groundedQuestion}`;
      try {
        const outcome = await driver.sendTurn(`side:${thread.kind}:${thread.ref}:${base.side_ref}`, prompt, { owner, botRef });
        answer = outcome.status === 'done'
          ? { ...base, status: 'done', source: 'runtime', answer: outcome.reply.slice(0, MAX_MESSAGE_CHARS) }
          : { ...base, status: outcome.status, source: 'runtime', answer: outcome.message };
      } catch {
        answer = { ...base, status: 'unknown', source: 'runtime', answer: '运行时没有给出结果，这次旁问结果不明。' };
      }
    }
    mine.push(answer);
    while (mine.length > SIDE_CHAT_MAX) mine.shift();
    this.sideChats.set(owner, mine);
    return answer;
  }

  private sweepSideChats(owner: string) {
    const cutoff = Date.now() - SIDE_CHAT_TTL_MS;
    const mine = this.sideChats.get(owner);
    if (mine) this.sideChats.set(owner, mine.filter((a) => Date.parse(a.created_at) >= cutoff));
  }

  listThreadCommands(owner: string, rawThread: string): { thread: { kind: 'bot'|'team'; ref: string }; runtime_ref: string; commands: SlashCommand[] } {
    const thread = this.parseThread(owner, rawThread);
    const runtime_ref = this.runtimeRefOf(thread.kind, thread.ref);
    return { thread, runtime_ref, commands: this.ports.runtimes.commandsFor(runtime_ref) };
  }

  /** 这个线程名下的活跃 Run：编队按 team_ref，Bot 按执行 Bot */
  private activeRunsOf(owner: string, thread?: { kind: 'bot'|'team'; ref: string }) {
    const active = new Set(['accepted', 'running', 'waiting_approval']);
    return [...this.ports.store.runs.values()].filter((r) => {
      if (r.owner_ref !== owner || !active.has(r.status)) return false;
      if (!thread) return true;
      return thread.kind === 'team' ? r.team_ref === thread.ref : this.hooks.runBot(r) === thread.ref;
    });
  }

  checkAssignee(owner: string, a: TodoAssignee) {
    if (!a.ref) throw new ControlPlaneApiError(400, 'invalid_argument', 'assignee.ref is required for bot or team.');
    if (a.kind === 'bot') this.ports.requireBot(owner, a.ref);
    else if (a.kind === 'team') this.hooks.requireTeam(owner, a.ref);
  }

  /** 待办派发：目标取待办自带的、编队的，都没有就为这条待办建一个目标（完成仍要你确认） */
  async dispatchTodo(owner: string, todo: TodoItem, key: string) {
    const a = todo.assignee!;
    const teamGoal = a.kind === 'team' ? this.ports.store.agentTeams.get(a.ref!)?.goal_ref : undefined;
    let goal = this.ports.getGoal(owner, todo.goal_ref ?? teamGoal ?? '');
    if (!goal) {
      goal = this.ports.createGoal(owner, { title: `待办：${todo.title}`.slice(0, 200), success_criteria: '你确认这条待办已完成' }, `todo:${todo.todo_ref}`);
    }
    todo.goal_ref = goal.ref;
    if (a.kind === 'team') {
      const dispatchKey = `todo:${todo.todo_ref}:${key}`;
      const result = await this.ports.dispatchToTeam(owner, a.ref!, { goal_ref: goal.ref, brief: todo.title }, dispatchKey);
      return { status: result.run.status, ...this.ports.projectAsyncAdmission(result.run, result.run.receipt_ref ?? `${owner}:team:${a.ref}:dispatch:${dispatchKey}`) };
    }
    const bot = this.ports.requireBot(owner, a.ref!);
    this.hooks.assertBotCanQueue(owner, bot.bot_ref);
    const run = await this.ports.startRun(owner, goal, 'lead', 'todo_dispatch', `${owner}:todo:${todo.todo_ref}:run:${key}`, {
      bot_ref: bot.bot_ref,
      runtime_ref: bot.runtime_ref ?? this.ports.defaultRuntimeRef,
      spawned_by: 'todo_dispatch',
      dispatched_by: { kind: 'todo', ref: todo.todo_ref },
      tags: todo.tags,
    });
    this.ports.postChatEvent(owner, 'bot', bot.bot_ref, 'run_started', `接到待办「${todo.title}」，开始处理。`, {
      run_ref: run.ref,
      goal_ref: goal.ref,
      todo_ref: todo.todo_ref,
    });
    run.receipt_ref = `${owner}:todo:${todo.todo_ref}:dispatch:${key}`;
    return { status: run.status, ...this.ports.projectAsyncAdmission(run, run.receipt_ref) };
  }

  /**
   * 斜杠命令：控制面命令就地执行，其余交给线程运行时；结果作为 kind=command 消息贴回线程。
   * 危险命令先返回 needs_confirmation 与 confirm_digest，带回同一摘要才执行。
   */
  async runChatCommand(
    owner: string,
    rawThread: string,
    input: { name?: unknown; args?: unknown; confirm_digest?: unknown },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Running a command requires an Idempotency-Key.');
    const thread = this.parseThread(owner, rawThread);
    const name = typeof input.name === 'string' ? input.name.trim().replace(/^\//, '') : '';
    const args = typeof input.args === 'string' ? input.args.trim().slice(0, MAX_MESSAGE_CHARS) : '';
    if (!name) throw new ControlPlaneApiError(400, 'invalid_argument', 'Command name is required.');
    const scope = `${owner}:command:${thread.kind}:${thread.ref}:${idempotencyKey}`;
    const digest = computeDigest(`${owner}|${thread.kind}:${thread.ref}|${name}|${args}`);
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (existing) {
      if (existing.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different command.');
      return { replayed: true, ...(existing.result as { outcome: CommandOutcome; message: ChatMessage }) };
    }
    const runtime_ref = this.runtimeRefOf(thread.kind, thread.ref);
    const command = this.ports.runtimes.commandsFor(runtime_ref).find((c) => c.name === name);
    let outcome: CommandOutcome;
    if (!command) {
      outcome = { status: 'rejected', message: `这里没有 /${name} 命令，输入 / 查看可用命令。` };
    } else if (command.scope === 'client') {
      outcome = { status: 'rejected', message: `/${name} 只在输入框里生效，不需要发给控制面。` };
    } else if (command.danger && input.confirm_digest !== digest) {
      return { replayed: false, status: 'needs_confirmation' as const, confirm_digest: digest, notice: `/${name} 会影响多个任务，请确认后再执行。` };
    } else if (command.scope === 'runtime') {
      const driver = this.ports.runtimes.get(runtime_ref);
      outcome = driver?.runCommand
        ? await driver.runCommand(`${thread.kind}:${thread.ref}`, name, args)
        : { status: 'rejected', message: '运行时没有实现这个命令。' };
    } else {
      outcome = await this.controlCommand(owner, thread, name, args, idempotencyKey);
    }
    const message = this.postChat(owner, thread.kind, thread.ref, {
      author: { kind: 'system' },
      kind: 'command',
      body: outcome.message.slice(0, MAX_MESSAGE_CHARS),
      command: { name, ...(args ? { args } : {}), status: outcome.status, ...(outcome.run_ref ? { run_ref: outcome.run_ref } : {}) },
    });
    this.ports.store.emit(
      'chat.command_executed',
      thread.ref,
      thread.kind === 'bot' ? { bot_ref: thread.ref, owner_ref: owner } : { team_ref: thread.ref, owner_ref: owner },
      { name, status: outcome.status, runtime_ref, ...(outcome.run_ref ? { run_ref: outcome.run_ref } : {}) },
    );
    this.ports.store.mutationIdempotency.set(scope, { digest, result: { outcome, message } });
    return { replayed: false, outcome, message };
  }

  private async controlCommand(
    owner: string,
    thread: { kind: 'bot'|'team'; ref: string },
    name: string,
    args: string,
    key: string,
  ): Promise<CommandOutcome> {
    const need = (hint: string): CommandOutcome => ({ status: 'rejected', message: `/${name} 需要参数：${hint}。` });
    const assignee = { kind: thread.kind, ref: thread.ref } as const;
    switch (name) {
      case 'status': {
        const active = this.activeRunsOf(owner, thread);
        const runtime = this.ports.runtimes.get(this.runtimeRefOf(thread.kind, thread.ref))?.probe();
        const todos = this.ports.todos.list(owner).filter((t) => t.assignee?.kind === thread.kind && t.assignee.ref === thread.ref && t.status !== 'done' && t.status !== 'cancelled');
        const lines = [
          `运行时：${runtime?.display_name ?? '未知'}（${runtime?.state ?? 'unknown'}）`,
          `正在跑：${active.length ? active.map((r) => `${r.ref}·${r.status}`).join('、') : '无'}`,
          `名下待办：${todos.length} 条`,
        ];
        return { status: 'done', message: lines.join('\n') };
      }
      case 'todo': {
        if (!args) return need('待办标题');
        const { todo } = this.ports.todos.create(owner, { title: args.slice(0, 200), assignee }, `cmd:${key}`);
        return { status: 'done', message: `已新建待办「${todo.title}」（${todo.todo_ref}）。` };
      }
      case 'goal': {
        if (!args) return need('目标标题');
        const goal = this.ports.createGoal(owner, { title: args.slice(0, 200), success_criteria: '由你确认' }, `cmd:${key}`);
        return { status: 'done', message: `已新建目标「${goal.title}」（${goal.ref}），完成要你确认。` };
      }
      case 'plan': {
        if (!args) return need('计划内容');
        const plan = await this.ports.plans.create(owner, { thread_key: thread.kind + ':' + thread.ref, owner_ref: owner, title: args.slice(0, 512), cli_adapter: { runtime_ref: this.runtimeRefOf(thread.kind, thread.ref), kind: 'pa_native', plan_support: 'native' }, markdown: args.slice(0, 20000) }, 'cmd:' + key);
        return { status: 'done', message: '已新建计划「' + plan.title + '」（' + plan.plan_ref + '），当前状态 ' + plan.status + '。' };
      }
      case 'dispatch': {
        if (!args) return need('要做的事');
        const { todo } = this.ports.todos.create(owner, { title: args.slice(0, 200), assignee }, `cmd:${key}`);
        const result = await this.ports.todos.dispatch(owner, todo.todo_ref, `cmd:${key}`);
        return { status: 'accepted', message: `已派发「${todo.title}」，开工了；完成后要你确认。`, run_ref: result.run_ref };
      }
      case 'artifacts': {
        const locked = this.ports.store.deviceLocked.get(owner) ?? false;
        const q = thread.kind === 'bot' ? { bot_ref: thread.ref, limit: '5' } : { team_ref: thread.ref, limit: '5' };
        const { artifacts } = this.ports.artifacts.list(owner, locked, q);
        if (!artifacts.length) return { status: 'done', message: '这里还没有成果。' };
        return { status: 'done', message: artifacts.map((a) => `· ${(a as { title?: string }).title ?? a.artifact_ref}`).join('\n') };
      }
      case 'stop':
      case 'stop-all': {
        const runs = this.activeRunsOf(owner, name === 'stop' ? thread : undefined);
        if (!runs.length) return { status: 'done', message: '没有正在跑的任务。' };
        const results = [];
        for (const r of runs) {
          const stopped = await this.ports.stopRun(owner, r.ref);
          results.push(`${r.ref}→${stopped?.status ?? 'unknown'}`);
        }
        const anyUnknown = results.some((s) => s.endsWith('unknown') || s.endsWith('reconcile_required'));
        return { status: anyUnknown ? 'unknown' : 'done', message: `逐条结果：${results.join('、')}` };
      }
      default:
        return { status: 'rejected', message: `/${name} 还没有实现。` };
    }
  }

  dispose() {
    for (const turn of this.interactionTurns.values()) {
      try {
        this.ports.interactionLanes.cancel(
          { owner_ref: turn.owner, thread_kind: turn.kind, thread_ref: turn.ref },
          turn.turnRef,
        );
      } catch {
        // A completed runtime may race with disposal; the lane is already terminal in that case.
      }
    }
    this.activeInteractionTurns.clear();
    this.interactionTurns.clear();
  }
}
