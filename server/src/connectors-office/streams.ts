/**
 * 企微 / 钉钉 / Slack / 签名 Webhook 第一方适配器：
 * - `verifyWebhookSignature`：HMAC-SHA256 验签 + 常量时间比较 + 时间戳重放窗口；
 *   密钥只按不透明 `credential_ref` 由回调取出，错误信息里永不出现密钥本体。
 * - 入站消息归一化为 `assistant.connector_inbound.v1`，出站返回受治理回执
 *   `assistant.connector_receipt.v1`：Tier 2 审批缺失 = denied，超时 = unknown（交给 reconcile）。
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ConnectorHealthState } from '../../../packages/contracts/src/connectors-v2.js';
import { ControlPlaneApiError } from '../errors.js';

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

export type StreamPlatform = 'pa_native_wecom' | 'pa_native_dingtalk' | 'pa_native_slack' | 'webhook';

export type WebhookFailureReason =
  | 'missing_signature'
  | 'missing_timestamp'
  | 'stale_timestamp'
  | 'unknown_credential'
  | 'malformed_signature'
  | 'signature_mismatch';

export type WebhookVerification =
  | { ok: true; platform: StreamPlatform; credential_ref: string; signed_payload_digest: string; timestamp: number }
  | { ok: false; platform: StreamPlatform; reason: WebhookFailureReason; detail: string };

export interface WebhookVerifyInput {
  platform: StreamPlatform;
  /** 原始请求体字符串（验签前不要解析成 JSON 再序列化） */
  body: string;
  /** 形如 `sha256=<hex>` / `<hex>` / Slack `v0=<hex>` */
  signature: string | null | undefined;
  /** 秒级或毫秒级时间戳；缺省视为缺失 */
  timestamp: string | number | null | undefined;
  credential_ref: string;
  /** 只返回密钥本体给本函数内部使用，绝不外泄 */
  resolveSecret: (credential_ref: string) => string | undefined | Promise<string | undefined>;
  now_ms?: number;
  /** 默认 300 秒 */
  window_s?: number;
}

function canonicalPayload(platform: StreamPlatform, timestamp: string, body: string): string {
  switch (platform) {
    case 'pa_native_slack':
      return `v0:${timestamp}:${body}`;
    case 'pa_native_wecom':
      return `${timestamp}\n${body}`;
    default:
      return `${timestamp}.${body}`;
  }
}

function normalizeTimestamp(raw: string | number | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const numeric = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  // 秒级时间戳自动升级为毫秒
  return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
}

/** 上游签名时用的原始时间戳字串（秒或毫秒原样保留），不能拿归一化后的毫秒值回算。 */
function rawTimestamp(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  return typeof raw === 'number' ? String(raw) : String(raw).trim();
}

function stripSignaturePrefix(raw: string): string {
  return raw.trim().replace(/^sha256=/i, '').replace(/^v0=/i, '');
}

function safeEqualHex(expectedHex: string, providedHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(providedHex) || expectedHex.length !== providedHex.length) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

export async function verifyWebhookSignature(input: WebhookVerifyInput): Promise<WebhookVerification> {
  const { platform } = input;
  const fail = (reason: WebhookFailureReason, detail: string): WebhookVerification => ({ ok: false, platform, reason, detail });

  if (!input.signature || !input.signature.trim()) return fail('missing_signature', 'Webhook signature header is missing.');
  const timestamp = normalizeTimestamp(input.timestamp);
  if (timestamp === undefined) return fail('missing_timestamp', 'Webhook timestamp header is missing or invalid.');

  const windowS = input.window_s ?? 300;
  const nowMs = input.now_ms ?? Date.now();
  if (windowS > 0 && Math.abs(nowMs - timestamp) > windowS * 1000) {
    return fail('stale_timestamp', 'Webhook timestamp is outside the replay window.');
  }

  const secret = await input.resolveSecret(input.credential_ref);
  if (!secret) return fail('unknown_credential', 'No credential is configured for this credential_ref.');

  const providedHex = stripSignaturePrefix(input.signature);
  if (!/^[0-9a-f]{16,}$/i.test(providedHex)) return fail('malformed_signature', 'Webhook signature is not a hex digest.');

  const expectedHex = createHmac('sha256', secret).update(canonicalPayload(platform, rawTimestamp(input.timestamp), input.body)).digest('hex');
  if (!safeEqualHex(expectedHex, providedHex)) return fail('signature_mismatch', 'Webhook signature does not match the payload.');

  return {
    ok: true,
    platform,
    credential_ref: input.credential_ref,
    signed_payload_digest: sha256(`${platform}|${rawTimestamp(input.timestamp)}|${input.body}`),
    timestamp,
  };
}

export interface ConnectorInboundMessage {
  schema: 'assistant.connector_inbound.v1';
  connector_ref: string;
  driver: StreamPlatform;
  platform: StreamPlatform;
  message_id: string;
  conversation_ref: string;
  sender_ref: string;
  text: string;
  mentions_bot: boolean;
  received_at: string;
  idempotency_key: string;
}

export type ConnectorReceiptStatus = 'sent' | 'queued' | 'denied' | 'unknown';

export interface ConnectorOutboundReceipt {
  schema: 'assistant.connector_receipt.v1';
  connector_ref: string;
  driver: StreamPlatform;
  status: ConnectorReceiptStatus;
  receipt_ref?: string;
  idempotency_key: string;
  payload_digest: string;
  reconcile_required: boolean;
  reason?: string;
  detail?: string;
}

export interface StreamOutboundRequest {
  connector_ref: string;
  platform: StreamPlatform;
  idempotency_key: string;
  conversation_ref: string;
  text: string;
  /** Tier 2：对外发送前必须由用户确认 `(payload_digest, expected_revision)` */
  approval?: { expected_revision: number; payload_digest: string; confirmed: boolean };
  expected_revision?: number;
}

export type StreamTransportOutcome = { kind: 'ok'; provider_message_id?: string } | { kind: 'queued' } | { kind: 'timeout' } | { kind: 'denied'; reason: string };

export interface OfficeStreamHostOptions {
  /** 默认 true：对外发送一律要求 Tier 2 确认 */
  require_approval?: boolean;
  /** Credential presence and optional live session probe for this host. */
  adapterStatus?: (platform: StreamPlatform) => { configured: boolean; probe?: ConnectorHealthState };
  transport?: (input: { connector_ref: string; platform: StreamPlatform; conversation_ref: string; text: string }) => Promise<StreamTransportOutcome>;
  now?: () => string;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export class OfficeStreamHost {
  private readonly observed = new Map<StreamPlatform, ConnectorHealthState>();
  private readonly adapterStatus: OfficeStreamHostOptions['adapterStatus'];
  private readonly requireApproval: boolean;
  private readonly transport?: OfficeStreamHostOptions['transport'];
  private readonly now: () => string;
  private readonly seen = new Set<string>();
  private readonly receipts = new Map<string, { digest: string; receipt: ConnectorOutboundReceipt }>();

  constructor(options: OfficeStreamHostOptions = {}) {
    this.adapterStatus = options.adapterStatus;
    this.requireApproval = options.require_approval !== false;
    this.transport = options.transport;
    this.now = options.now ?? now;
  }

  health(platform: StreamPlatform): ConnectorHealthState {
    const status = this.adapterStatus?.(platform);
    if (status && !status.configured) return 'unconfigured';
    return status?.probe ?? this.observed.get(platform) ?? (status?.configured || this.transport ? 'unknown' : 'unconfigured');
  }

  static payloadDigest(request: Pick<StreamOutboundRequest, 'platform' | 'conversation_ref' | 'text'>): string {
    return sha256(JSON.stringify({ platform: request.platform, conversation_ref: request.conversation_ref, text: request.text }));
  }

  normalizeInbound(platform: StreamPlatform, connectorRef: string, raw: unknown): ConnectorInboundMessage {
    const root = rec(raw);
    const parsed = this.parsePlatform(platform, root);
    if (!parsed) {
      throw new ControlPlaneApiError(400, 'invalid_payload', `Unrecognized ${platform} inbound payload.`, false, 'fix_payload');
    }
    const dedupeKey = `${platform}:${connectorRef}:${parsed.message_id}`;
    if (this.seen.has(dedupeKey)) {
      throw new ControlPlaneApiError(409, 'duplicate_inbound', 'This inbound message was already accepted.', false, 'ignore_duplicate');
    }
    this.seen.add(dedupeKey);
    return {
      schema: 'assistant.connector_inbound.v1',
      connector_ref: connectorRef,
      driver: platform,
      platform,
      message_id: parsed.message_id,
      conversation_ref: parsed.conversation_ref,
      sender_ref: parsed.sender_ref,
      text: parsed.text,
      mentions_bot: parsed.mentions_bot,
      received_at: this.now(),
      idempotency_key: `connector:${dedupeKey}`,
    };
  }

  private parsePlatform(
    platform: StreamPlatform,
    root: Rec,
  ): { message_id: string; conversation_ref: string; sender_ref: string; text: string; mentions_bot: boolean } | undefined {
    if (platform === 'pa_native_wecom') {
      const messageId = str(root.MsgId ?? root.msg_id ?? root.message_id, 80);
      const conversation = str(root.ChatId ?? root.chat_id ?? root.conversation_id, 80) || 'wecom_default';
      if (!messageId) return undefined;
      const from = rec(root.From ?? root.from);
      return {
        message_id: messageId,
        conversation_ref: conversation,
        sender_ref: str(from.UserName ?? from.user_id, 80) || 'wecom_user',
        text: str(root.Content ?? root.text ?? rec(root.text).content),
        mentions_bot: root.MsgType === 'mention' || /@/i.test(str(root.Content ?? root.text)),
      };
    }
    if (platform === 'pa_native_dingtalk') {
      const messageId = str(root.msgId ?? root.msg_id ?? root.message_id, 80);
      const conversation = str(root.conversationId ?? root.conversation_id, 80) || 'dingtalk_default';
      if (!messageId) return undefined;
      return {
        message_id: messageId,
        conversation_ref: conversation,
        sender_ref: str(root.senderStaffId ?? root.sender_id, 80) || 'dingtalk_user',
        text: str(rec(root.text).content ?? root.text),
        mentions_bot: root.isInAtList === true || root.is_in_at_list === true,
      };
    }
    if (platform === 'pa_native_slack') {
      const event = rec(root.event ?? root);
      const messageId = str(root.event_id ?? event.event_ts ?? event.ts, 80);
      if (!messageId) return undefined;
      return {
        message_id: messageId,
        conversation_ref: str(event.channel, 80) || 'slack_default',
        sender_ref: str(event.user, 80) || 'slack_user',
        text: str(event.text),
        mentions_bot: /<@[A-Z0-9]+>/.test(str(event.text)),
      };
    }
    // webhook：只接受显式字段，缺失就是 malformed
    const messageId = str(root.message_id ?? root.id, 80);
    if (!messageId) return undefined;
    return {
      message_id: messageId,
      conversation_ref: str(root.conversation_ref ?? root.conversation_id, 80) || 'webhook_default',
      sender_ref: str(root.sender_ref ?? root.sender, 80) || 'webhook_sender',
      text: str(root.text ?? root.body),
      mentions_bot: root.mentions_bot === true,
    };
  }

  async sendGoverned(request: StreamOutboundRequest): Promise<ConnectorOutboundReceipt> {
    const digest = OfficeStreamHost.payloadDigest(request);
    if (!request.idempotency_key) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Connector outbound writes require an Idempotency-Key.');
    }
    const replay = this.receipts.get(request.idempotency_key);
    if (replay) {
      if (replay.digest !== digest) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different connector payload.');
      }
      return replay.receipt;
    }
    if (!request.text.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Connector outbound text is empty.');
    }

    if (this.requireApproval) {
      if (!request.approval) {
        // 审批缺失/未确认属于「没发生过」，不缓存：用户确认后同一 Idempotency-Key 仍可正常发送
        return this.denied(request, digest, 'tier2_approval_required', 'External sends require a Tier 2 approval bound to the payload digest.');
      }
      if (request.approval.payload_digest !== digest) {
        throw new ControlPlaneApiError(
          409,
          'approval_digest_mismatch',
          'Approval payload_digest does not match the current outbound payload.',
          false,
          'refresh_preview',
        );
      }
      if (request.approval.confirmed !== true) {
        return this.denied(request, digest, 'approval_not_confirmed', 'Approval was not confirmed.');
      }
      if (request.expected_revision !== undefined && request.expected_revision !== request.approval.expected_revision) {
        throw new ControlPlaneApiError(409, 'revision_conflict', 'Connector outbound revision changed; refresh before retrying.', true, 'fetch_latest_and_repreview');
      }
    }

    if (!this.transport) {
      return this.denied(request, digest, 'writer_unavailable', 'Connector transport is not configured.');
    }

    let outcome: StreamTransportOutcome;
    try {
      outcome = await this.transport({
        connector_ref: request.connector_ref,
        platform: request.platform,
        conversation_ref: request.conversation_ref,
        text: request.text,
      });
    } catch {
      outcome = { kind: 'timeout' };
    }

    this.observed.set(request.platform, outcome.kind === 'timeout' ? 'reconcile_required' : outcome.kind === 'denied' ? 'degraded' : 'ready');
    const receipt = this.outboundReceipt(request, digest, outcome);
    return this.remember(request.idempotency_key, digest, receipt);
  }

  private outboundReceipt(
    request: StreamOutboundRequest,
    digest: string,
    outcome: StreamTransportOutcome,
  ): ConnectorOutboundReceipt {
    const base = {
      schema: 'assistant.connector_receipt.v1',
      connector_ref: request.connector_ref,
      driver: request.platform,
      idempotency_key: request.idempotency_key,
      payload_digest: digest,
    } as const;
    if (outcome.kind === 'ok' || outcome.kind === 'queued') {
      return {
        ...base,
        status: outcome.kind === 'ok' ? 'sent' : 'queued',
        receipt_ref: id('rcpt_connector'),
        reconcile_required: false,
      };
    }
    if (outcome.kind === 'timeout') {
      return {
        ...base,
        status: 'unknown',
        reconcile_required: true,
        reason: 'transport_timeout',
        detail: 'Outcome unknown; reconcile before any retry.',
      };
    }
    return this.denied(request, digest, outcome.reason, 'Connector transport denied the send.');
  }

  private denied(request: StreamOutboundRequest, digest: string, reason: string, detail: string): ConnectorOutboundReceipt {
    return {
      schema: 'assistant.connector_receipt.v1',
      connector_ref: request.connector_ref,
      driver: request.platform,
      status: 'denied',
      idempotency_key: request.idempotency_key,
      payload_digest: digest,
      reconcile_required: false,
      reason,
      detail,
    };
  }

  private remember(key: string, digest: string, receipt: ConnectorOutboundReceipt) {
    this.receipts.set(key, { digest, receipt });
    return receipt;
  }
}
