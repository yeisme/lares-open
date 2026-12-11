/**
 * 飞书 / Lark 第一方原生适配器（`pa_native_feishu`）：
 * - 入站：WebSocket 长连接会话状态 + `im.message.receive_v1` 事件归一化；
 *   命中「待办：」前缀 → 待办，否则按群/@ 归属路由到 Bot 线程；message_id 幂等去重。
 * - 交互卡片：`card.action.trigger` 审批回调必须先校验目标 Tier 2 `ActionIntent`
 *   的 `(expected_revision, payload_digest)`；过期或摘要不符直接 409，且绝不执行外部写入，
 *   只回一张刷新后的卡片描述符。
 * - 出站：`sendMessage` / `createTask` / `createCalendarEvent` 区分 bot_identity 与
 *   user_identity（个人任务/日历写入要求已配置 user_identity，否则 503 writer_unavailable
 *   或 dry-run 预览）；网络超时映射为 `unknown` 交给 reconcile，绝不盲目重试。
 * 明文 bot token / app secret 从不进入这里：只接受不透明的 `credential_ref` 与布尔「已配置」。
 */
import { createHash } from 'node:crypto';
import { todoFromInbound } from '../channels/legacy-connectors.js';
import { ControlPlaneApiError } from '../errors.js';

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

export type FeishuIdentityKind = 'bot_identity' | 'user_identity';
export type FeishuSessionPhase = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

/** WebSocket 长连接会话状态（无需公网 IP 的长连接通道）。 */
export interface FeishuWsSessionState {
  schema: 'assistant.feishu_ws_session.v1';
  session_ref: string;
  phase: FeishuSessionPhase;
  attempts: number;
  heartbeat_ok: boolean;
  opened_at?: string;
  last_pong_at?: string;
  closed_reason?: string;
}

export interface FeishuNormalizedEvent {
  schema: 'assistant.feishu_inbound.v1';
  event_id: string;
  message_id: string;
  chat_id: string;
  chat_type: 'p2p' | 'group';
  sender_ref: string;
  text: string;
  received_at: string;
  mentions_bot: boolean;
  idempotency_key: string;
}

export type FeishuInboundDisposition =
  | { kind: 'todo'; title: string }
  | { kind: 'bot_thread'; bot_ref: string; thread_ref: string }
  | { kind: 'ignored'; reason: 'duplicate' | 'unaddressed' | 'not_text' | 'malformed' };

export interface FeishuInboundRouting {
  message_id: string;
  idempotency_key: string;
  disposition: FeishuInboundDisposition;
}

export interface FeishuInboundBatch {
  schema: 'assistant.feishu_inbound_batch.v1';
  connector_ref: string;
  events: FeishuNormalizedEvent[];
  routing: FeishuInboundRouting[];
  duplicates: number;
}

export interface FeishuCardApprovalTarget {
  intent_ref: string;
  revision: number;
  payload_digest: string;
  risk_tier: 1 | 2 | 3;
  status: string;
  approval_expires_at?: string;
}

export interface FeishuCardActionInput {
  action: 'approve' | 'reject' | 'refresh';
  intent_ref: string;
  expected_revision: number;
  payload_digest?: string;
  operator_ref?: string;
}

/** 卡片刷新描述符：只含渲染所需元数据，不含任何可执行载荷。 */
export interface FeishuCardRefresh {
  schema: 'assistant.feishu_card_refresh.v1';
  card_ref: string;
  intent_ref: string;
  title: string;
  status_line: string;
  badge: 'awaiting' | 'approved' | 'rejected' | 'stale' | 'unavailable';
  requires_refetch: boolean;
  buttons: Array<{ action: 'approve' | 'reject' | 'refresh'; label: string; disabled: boolean }>;
}

export interface FeishuCardActionOutcome {
  schema: 'assistant.feishu_card_action.v1';
  applied: boolean;
  decision?: 'approve' | 'reject';
  receipt_ref?: string;
  card: FeishuCardRefresh;
  error?: { status: number; code: string; message: string; recovery: string };
  /** 外部写入是否真的发生：审批校验失败时永远为 false。 */
  external_write_executed: boolean;
}

export type FeishuOutboundAction = 'sendMessage' | 'createTask' | 'createCalendarEvent';

export interface FeishuOutboundRequest {
  action: FeishuOutboundAction;
  identity?: FeishuIdentityKind;
  idempotency_key: string;
  chat_id?: string;
  text?: string;
  task?: { summary: string; due_at?: string };
  calendar?: { summary: string; starts_at: string; ends_at: string; attendee_refs?: string[] };
}

export type FeishuOutboundResult =
  | {
      schema: 'assistant.feishu_outbound.v1';
      status: 'sent';
      action: FeishuOutboundAction;
      identity: FeishuIdentityKind;
      receipt_ref: string;
      receipt_digest: string;
      replayed: boolean;
    }
  | {
      schema: 'assistant.feishu_outbound.v1';
      status: 'dry_run';
      action: FeishuOutboundAction;
      identity: FeishuIdentityKind;
      required_identity: FeishuIdentityKind;
      preview: { summary_line: string; steps: string[] };
    }
  | {
      schema: 'assistant.feishu_outbound.v1';
      status: 'unknown';
      action: FeishuOutboundAction;
      identity: FeishuIdentityKind;
      reconcile_required: true;
      reconcile_reason: string;
      delivery_ref?: string;
    }
  | {
      schema: 'assistant.feishu_outbound.v1';
      status: 'denied';
      retry_after_ms?: number;
      action: FeishuOutboundAction;
      identity: FeishuIdentityKind;
      reason: string;
    };

export type FeishuTransportOutcome =
  | { kind: 'ok'; provider_message_id?: string }
  | { kind: 'timeout'; delivery_ref?: string }
  | { kind: 'error'; retryable: boolean; detail?: string; retry_after_ms?: number };

export type FeishuCredentialsStatus = { bot_configured: boolean; user_identity_configured: boolean };

export type FeishuReceiptStore = {
  get(idempotencyKey: string): Promise<{ digest: string; result: FeishuOutboundResult } | undefined>;
  set(idempotencyKey: string, digest: string, result: FeishuOutboundResult): void;
};

export interface FeishuAdapterOptions {
  owner: string;
  connector_ref?: string;
  /** 只报告「已配置」，绝不接收明文 token；支持静态值或每次读取时求值的闭包（动态凭据解析） */
  credentials?: FeishuCredentialsStatus | (() => FeishuCredentialsStatus);
  transport?: (input: {
    action: FeishuOutboundAction;
    identity: FeishuIdentityKind;
    payload: Record<string, unknown>;
  }) => Promise<FeishuTransportOutcome>;
  /** 可选持久化回执存储（用于重启后 unknown 对账不重发与跨重启幂等重放）。 */
  receiptStore?: FeishuReceiptStore;
  /** 群聊 → Bot 线程映射；没有映射的群消息视为未点名 */
  botRefForChat?: (chatId: string) => string | undefined;
  now?: () => string;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const PERSONAL_WRITES: ReadonlySet<FeishuOutboundAction> = new Set(['createTask', 'createCalendarEvent']);

export class FeishuOfficeAdapter {
  readonly connector_ref: string;
  private readonly now: () => string;
  private readonly botRefForChat: (chatId: string) => string | undefined;
  private readonly transport?: FeishuAdapterOptions['transport'];
  private readonly seenMessages = new Set<string>();
  private readonly receipts = new Map<string, { digest: string; result: FeishuOutboundResult }>();
  private readonly receiptStore?: FeishuReceiptStore;
  private readonly credentialsSource: FeishuCredentialsStatus | (() => FeishuCredentialsStatus);
  private session: FeishuWsSessionState;

  constructor(options: FeishuAdapterOptions) {
    this.connector_ref = options.connector_ref ?? 'cn_feishu_native';
    this.now = options.now ?? now;
    this.botRefForChat = options.botRefForChat ?? (() => undefined);
    this.transport = options.transport;
    this.receiptStore = options.receiptStore;
    this.credentialsSource =
      typeof options.credentials === 'function'
        ? options.credentials
        : {
            bot_configured: options.credentials?.bot_configured === true,
            user_identity_configured: options.credentials?.user_identity_configured === true,
          };
    this.session = {
      schema: 'assistant.feishu_ws_session.v1',
      session_ref: id('fwss'),
      phase: 'idle',
      attempts: 0,
      heartbeat_ok: false,
    };
  }

  // ---------------------------------------------------------------- session

  /** 当前凭据「已配置」状态（静态值或闭包求值；仍不携带任何明文 token）。 */
  credentialsStatus(): FeishuCredentialsStatus {
    const raw = typeof this.credentialsSource === 'function' ? this.credentialsSource() : this.credentialsSource;
    return {
      bot_configured: raw?.bot_configured === true,
      user_identity_configured: raw?.user_identity_configured === true,
    };
  }

  getSession(): FeishuWsSessionState {
    return { ...this.session };
  }

  connect(): FeishuWsSessionState {
    this.session = { ...this.session, phase: 'connecting', attempts: this.session.attempts + 1 };
    this.session = { ...this.session, phase: 'connected', heartbeat_ok: true, opened_at: this.now(), last_pong_at: this.now() };
    delete this.session.closed_reason;
    return this.getSession();
  }

  heartbeat(ok: boolean): FeishuWsSessionState {
    if (!ok) {
      this.session = { ...this.session, heartbeat_ok: false, phase: 'reconnecting', attempts: this.session.attempts + 1 };
      return this.getSession();
    }
    this.session = { ...this.session, heartbeat_ok: true, phase: 'connected', last_pong_at: this.now() };
    return this.getSession();
  }

  disconnect(reason = 'client_closed'): FeishuWsSessionState {
    this.session = { ...this.session, phase: 'closed', heartbeat_ok: false, closed_reason: reason };
    return this.getSession();
  }

  /** 长连接断开但未确认关闭：不能继续声明 connected */
  fail(detail = 'transport_error'): FeishuWsSessionState {
    this.session = { ...this.session, phase: 'error', heartbeat_ok: false, closed_reason: detail };
    return this.getSession();
  }

  // ---------------------------------------------------------------- inbound

  /** 归一化 `im.message.receive_v1`；无法识别时给 malformed 而不是猜。 */
  ingestInbound(raw: unknown): FeishuInboundBatch {
    const root = rec(raw);
    const header = rec(root.header);
    const payload = rec(root.event ?? root);
    const message = rec(payload.message);
    const sender = rec(payload.sender);
    const senderId = rec(sender.sender_id ?? sender.senderId);
    const eventId = str(header.event_id ?? payload.event_id, 80);
    const messageId = str(message.message_id ?? payload.message_id, 80);
    const chatId = str(message.chat_id ?? payload.chat_id ?? payload.open_chat_id, 80);
    const chatType = str(message.chat_type ?? payload.chat_type, 16) === 'p2p' ? 'p2p' : 'group';
    const senderRef = str(senderId.open_id ?? senderId.user_id ?? sender.sender_id, 80) || 'unknown_sender';
    const text = this.extractText(message, payload);
    const mentionsBot = this.hasBotMention(message, payload);
    const receivedAt = this.now();
    const idempotencyKey = `feishu:${eventId || messageId || sha256(JSON.stringify(payload))}`;
    const events: FeishuNormalizedEvent[] = [];
    const routing: FeishuInboundRouting[] = [];
    let duplicates = 0;

    if (!messageId && !eventId) {
      routing.push({ message_id: messageId, idempotency_key: idempotencyKey, disposition: { kind: 'ignored', reason: 'malformed' } });
      return { schema: 'assistant.feishu_inbound_batch.v1', connector_ref: this.connector_ref, events, routing, duplicates };
    }

    const dedupeKey = messageId || eventId;
    if (this.seenMessages.has(dedupeKey)) {
      duplicates += 1;
      routing.push({ message_id: messageId, idempotency_key: idempotencyKey, disposition: { kind: 'ignored', reason: 'duplicate' } });
      return { schema: 'assistant.feishu_inbound_batch.v1', connector_ref: this.connector_ref, events, routing, duplicates };
    }
    this.seenMessages.add(dedupeKey);

    const event: FeishuNormalizedEvent = {
      schema: 'assistant.feishu_inbound.v1',
      event_id: eventId || dedupeKey,
      message_id: messageId || dedupeKey,
      chat_id: chatId || 'unknown_chat',
      chat_type: chatType,
      sender_ref: senderRef,
      text,
      received_at: receivedAt,
      mentions_bot: mentionsBot,
      idempotency_key: idempotencyKey,
    };
    events.push(event);

    if (!text) {
      routing.push({ message_id: event.message_id, idempotency_key: idempotencyKey, disposition: { kind: 'ignored', reason: 'not_text' } });
    } else if (todoFromInbound(text)) {
      routing.push({ message_id: event.message_id, idempotency_key: idempotencyKey, disposition: { kind: 'todo', title: todoFromInbound(text)! } });
    } else {
      const botRef = chatType === 'p2p' || mentionsBot ? (this.botRefForChat(chatId) ?? 'bot_default') : undefined;
      routing.push(
        botRef
          ? {
              message_id: event.message_id,
              idempotency_key: idempotencyKey,
              disposition: { kind: 'bot_thread', bot_ref: botRef, thread_ref: `bot:${botRef}` },
            }
          : { message_id: event.message_id, idempotency_key: idempotencyKey, disposition: { kind: 'ignored', reason: 'unaddressed' } },
      );
    }
    return { schema: 'assistant.feishu_inbound_batch.v1', connector_ref: this.connector_ref, events, routing, duplicates };
  }

  private extractText(message: Rec, payload: Rec): string {
    const rawContent = message.content ?? payload.content;
    if (typeof rawContent === 'string') {
      const trimmed = rawContent.trim();
      if (trimmed.startsWith('{')) {
        try {
          return str(rec(JSON.parse(trimmed)).text);
        } catch {
          return str(trimmed, 4000);
        }
      }
      return str(trimmed);
    }
    const content = rec(rawContent);
    return str(content.text ?? payload.text);
  }

  private hasBotMention(message: Rec, payload: Rec): boolean {
    const mentions = message.mentions ?? payload.mentions;
    if (Array.isArray(mentions) && mentions.length > 0) {
      return mentions.some((m) => {
        const key = rec(m).key ?? rec(m).name;
        return typeof key === 'string' && key.length > 0;
      });
    }
    const text = this.extractText(message, payload);
    return /@_user_\d+/.test(text) || /@(?:bot|助手)/i.test(text);
  }

  // ------------------------------------------------------------ card action

  /** 卡片审批目标摘要（供卡片渲染时携带），不含 payload 正文。 */
  static approvalDigest(target: Pick<FeishuCardApprovalTarget, 'intent_ref' | 'revision' | 'payload_digest'>): string {
    return sha256(`${target.intent_ref}|${target.revision}|${target.payload_digest}`);
  }

  /**
   * 校验卡片回调：返回可渲染的卡片描述符，且从不执行外部写入。
   * 校验失败时同时给出 `ControlPlaneApiError`（调用方可抛出，也可直接用返回值渲染）。
   */
  verifyCardAction(
    target: FeishuCardApprovalTarget | undefined,
    input: FeishuCardActionInput,
  ): FeishuCardActionOutcome {
    const intentRef = str(input.intent_ref, 80) || (target?.intent_ref ?? 'unknown');
    if (!target) {
      const error = new ControlPlaneApiError(404, 'invalid_argument', 'Approval target not found.', false, 'refresh_approval');
      return {
        schema: 'assistant.feishu_card_action.v1',
        applied: false,
        card: this.refreshCard(intentRef, 'unavailable', '这张审批已不存在，请重新发起。', false),
        error: { status: error.status, code: error.code, message: error.message, recovery: error.recovery },
        external_write_executed: false,
      };
    }
    if (target.risk_tier === 3) {
      const error = new ControlPlaneApiError(403, 'tier3_disabled', 'Tier 3 actions are permanently disabled in V1.');
      return {
        schema: 'assistant.feishu_card_action.v1',
        applied: false,
        card: this.refreshCard(intentRef, 'unavailable', 'Tier 3 动作永久关闭。', false),
        error: { status: error.status, code: error.code, message: error.message, recovery: error.recovery },
        external_write_executed: false,
      };
    }
    if (input.action === 'refresh') {
      return {
        schema: 'assistant.feishu_card_action.v1',
        applied: false,
        card: this.refreshCard(intentRef, 'awaiting', `R${target.revision} 待审批`, true),
        external_write_executed: false,
      };
    }
    if (target.approval_expires_at && Date.parse(target.approval_expires_at) <= Date.parse(this.now())) {
      const error = new ControlPlaneApiError(409, 'approval_expired', 'This approval has expired; re-preview before retrying.', true, 'refresh_preview');
      return {
        schema: 'assistant.feishu_card_action.v1',
        applied: false,
        card: this.refreshCard(intentRef, 'stale', '审批已过期，请重新预览。', true),
        error: { status: error.status, code: error.code, message: error.message, recovery: error.recovery },
        external_write_executed: false,
      };
    }
    if (!input.payload_digest || input.payload_digest !== target.payload_digest) {
      const error = new ControlPlaneApiError(
        409,
        'approval_digest_mismatch',
        'Approval payload_digest does not match the current ActionIntent.',
        false,
        'refresh_preview',
      );
      return {
        schema: 'assistant.feishu_card_action.v1',
        applied: false,
        card: this.refreshCard(intentRef, 'stale', '审批内容已变化，请重新预览后再确认。', true),
        error: { status: error.status, code: error.code, message: error.message, recovery: error.recovery },
        external_write_executed: false,
      };
    }
    if (Number(input.expected_revision) !== target.revision) {
      const error = new ControlPlaneApiError(
        409,
        'revision_conflict',
        'ActionIntent revision has changed; fetch latest preview before approving.',
        true,
        'fetch_latest_and_repreview',
      );
      return {
        schema: 'assistant.feishu_card_action.v1',
        applied: false,
        card: this.refreshCard(intentRef, 'stale', `审批版本已变为 R${target.revision}，请重新预览。`, true),
        error: { status: error.status, code: error.code, message: error.message, recovery: error.recovery },
        external_write_executed: false,
      };
    }

    const decision = input.action === 'approve' ? 'approve' : 'reject';
    const card = this.refreshCard(
      intentRef,
      decision === 'approve' ? 'approved' : 'rejected',
      decision === 'approve' ? `R${target.revision} 已批准` : `R${target.revision} 已拒绝`,
      false,
    );
    return {
      schema: 'assistant.feishu_card_action.v1',
      applied: true,
      decision,
      receipt_ref: id('rcpt_feishu_card'),
      card,
      external_write_executed: false,
    };
  }

  /**
   * 卡片回调入口：先校验再（可选的）执行外部写入。
   * 校验失败时抛出与 `card_refresh` 一致的 `ControlPlaneApiError`，并且不调用 `execute`。
   */
  async handleCardAction(
    target: FeishuCardApprovalTarget | undefined,
    input: FeishuCardActionInput,
    execute?: (decision: 'approve' | 'reject') => Promise<{ kind: 'ok' | 'unknown'; effect_ref?: string }>,
  ): Promise<FeishuCardActionOutcome> {
    const verified = this.verifyCardAction(target, input);
    if (!verified.applied || !verified.decision) return verified;
    if (verified.decision === 'reject') return verified;
    if (!execute) {
      return { ...verified, external_write_executed: false, card: { ...verified.card, status_line: `${verified.card.status_line} · 待执行` } };
    }
    const effect = await execute(verified.decision);
    return {
      ...verified,
      external_write_executed: effect.kind === 'ok',
      card: {
        ...verified.card,
        status_line: effect.kind === 'ok' ? `${verified.card.status_line} · 已执行` : `${verified.card.status_line} · 结果未知（待对账）`,
      },
    };
  }

  private refreshCard(
    intentRef: string,
    badge: FeishuCardRefresh['badge'],
    statusLine: string,
    requiresRefetch: boolean,
  ): FeishuCardRefresh {
    const disabled = badge !== 'awaiting';
    return {
      schema: 'assistant.feishu_card_refresh.v1',
      card_ref: id('card'),
      intent_ref: intentRef,
      title: badge === 'unavailable' ? '审批不可用' : '办公写入审批',
      status_line: statusLine,
      badge,
      requires_refetch: requiresRefetch,
      buttons: [
        { action: 'approve', label: '批准', disabled: disabled || requiresRefetch },
        { action: 'reject', label: '拒绝', disabled: disabled },
        ...(requiresRefetch ? [{ action: 'refresh' as const, label: '重新预览', disabled: false }] : []),
      ],
    };
  }

  // --------------------------------------------------------------- outbound

  async sendOutbound(
    request: FeishuOutboundRequest,
    options: { dry_run?: boolean } = {},
  ): Promise<FeishuOutboundResult> {
    const identity: FeishuIdentityKind = request.identity ?? (PERSONAL_WRITES.has(request.action) ? 'user_identity' : 'bot_identity');
    if (!request.idempotency_key) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Feishu outbound actions require an Idempotency-Key.');
    }
    const payload = this.outboundPayload(request);
    const digest = sha256(JSON.stringify({ action: request.action, identity, payload }));
    const replay = this.receipts.get(request.idempotency_key) ?? (await this.receiptStore?.get(request.idempotency_key));
    if (replay) {
      if (replay.digest !== digest) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different Feishu payload.');
      }
      this.rememberReceipt(request.idempotency_key, digest, replay.result, false);
      return replay.result;
    }
    if (!this.normalizePayload(request, payload)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Feishu ${request.action} payload is incomplete.`);
    }

    const configured = identity === 'user_identity' ? this.credentialsStatus().user_identity_configured : this.credentialsStatus().bot_configured;
    if (!configured) {
      if (options.dry_run) {
        const preview: FeishuOutboundResult = {
          schema: 'assistant.feishu_outbound.v1',
          status: 'dry_run',
          action: request.action,
          identity,
          required_identity: identity,
          preview: {
            summary_line: `${request.action} 需要 ${identity} 已配置，当前为 dry-run 预览`,
            steps: [
              `在控制面凭据入口设置 ${identity === 'user_identity' ? '用户身份（user_access_token）' : '机器人身份（bot token）'}`,
              `确认后重发 ${request.action}`,
            ],
          },
        };
        this.rememberReceipt(request.idempotency_key, digest, preview);
        return preview;
      }
      throw new ControlPlaneApiError(
        503,
        'writer_unavailable',
        `${identity === 'user_identity' ? 'Personal task/calendar writes' : 'Bot identity writes'} require configured Feishu credentials.`,
        false,
        'configure_credentials',
      );
    }

    if (!this.transport) {
      throw new ControlPlaneApiError(503, 'writer_unavailable', 'Feishu transport is not configured.', false, 'configure_credentials');
    }

    let outcome: FeishuTransportOutcome;
    try {
      outcome = await this.transport({ action: request.action, identity, payload });
    } catch {
      // 传输异常一律按「结果未知」处理：调用方必须 reconcile，绝不盲目重发
      outcome = { kind: 'timeout' };
    }

    const result = this.outboundResult(request, identity, digest, outcome);
    this.rememberReceipt(request.idempotency_key, digest, result);
    return result;
  }

  /** 回执缓存（幂等重放）带 LRU 上限：防永久 receipts 无限增长。 */
  private rememberReceipt(key: string, digest: string, result: FeishuOutboundResult, persist = true): void {
    this.receipts.delete(key);
    this.receipts.set(key, { digest, result });
    while (this.receipts.size > RECEIPTS_LRU_CAP) {
      const oldest = this.receipts.keys().next().value;
      if (oldest === undefined) break;
      this.receipts.delete(oldest);
    }
    if (persist) {
      this.receiptStore?.set(key, digest, result);
    }
  }

  private outboundResult(
    request: FeishuOutboundRequest,
    identity: FeishuIdentityKind,
    digest: string,
    outcome: FeishuTransportOutcome,
  ): FeishuOutboundResult {
    const base = { schema: 'assistant.feishu_outbound.v1', action: request.action, identity } as const;
    if (outcome.kind === 'ok') {
      return { ...base, status: 'sent', receipt_ref: id('rcpt_feishu'), receipt_digest: digest, replayed: false };
    }
    if (outcome.kind === 'timeout') {
      return {
        ...base,
        status: 'unknown',
        reconcile_required: true,
        reconcile_reason: 'feishu_transport_timeout',
        ...(outcome.delivery_ref ? { delivery_ref: outcome.delivery_ref } : {}),
      };
    }
    return {
      ...base,
      status: 'denied',
      ...(outcome.retry_after_ms ? { retry_after_ms: outcome.retry_after_ms } : {}),
      reason: outcome.detail ?? (outcome.retryable ? 'feishu_transport_retryable' : 'feishu_transport_failed'),
    };
  }

  private outboundPayload(request: FeishuOutboundRequest): Record<string, unknown> {
    switch (request.action) {
      case 'sendMessage':
        return { chat_id: str(request.chat_id, 80), text: str(request.text, 4000) };
      case 'createTask':
        return { summary: str(request.task?.summary, 200), ...(request.task?.due_at ? { due_at: request.task.due_at } : {}) };
      case 'createCalendarEvent':
        return {
          summary: str(request.calendar?.summary, 200),
          starts_at: str(request.calendar?.starts_at, 40),
          ends_at: str(request.calendar?.ends_at, 40),
          attendee_refs: (request.calendar?.attendee_refs ?? []).slice(0, 20),
        };
      default:
        return {};
    }
  }

  private normalizePayload(request: FeishuOutboundRequest, payload: Record<string, unknown>): boolean {
    switch (request.action) {
      case 'sendMessage':
        return Boolean(payload.chat_id) && Boolean(payload.text);
      case 'createTask':
        return Boolean(payload.summary);
      case 'createCalendarEvent':
        return Boolean(payload.summary) && Boolean(payload.starts_at) && Boolean(payload.ends_at);
      default:
        return false;
    }
  }
}

const RECEIPTS_LRU_CAP = 4096;

export const FEISHU_DRIVER = 'pa_native_feishu' as const;
export const FEISHU_CONNECTOR_REF = 'cn_feishu_native';

/**
 * Deliver planned multi-bubble messages to Feishu honoring IM human_delay offsets (`delay_ms`).
 * Never alters `delay_ms`; schedules sequentially relative to turn start.
 */
export async function deliverFeishuBubbles(
  adapter: FeishuOfficeAdapter,
  chatId: string,
  bubbles: Array<{ bubble_id: string; text: string; delay_ms: number }>,
  baseIdempotencyKey: string,
  sleepFn: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<FeishuOutboundResult[]> {
  const results: FeishuOutboundResult[] = [];
  let elapsed = 0;
  for (const b of bubbles) {
    const wait = Math.max(0, b.delay_ms - elapsed);
    if (wait > 0) {
      await sleepFn(wait);
      elapsed += wait;
    }
    const res = await adapter.sendOutbound({
      action: 'sendMessage',
      chat_id: chatId,
      text: b.text,
      idempotency_key: `${baseIdempotencyKey}:${b.bubble_id}`,
    });
    results.push(res);
  }
  return results;
}
