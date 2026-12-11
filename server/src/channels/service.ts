/**
 * 多通道通知投递服务（in_app / web_push / feishu / webhook）。
 *
 * External notifications default to count_only. Each owner may opt a connector
 * into redacted summaries or scoped content. Locked devices skip external fanout.
 *
 * 实例隔离（review P0）：`channelsFor(control)` 按 ControlPlane 实例缓存（WeakMap），
 * 不做任何全局单例回调覆盖；飞书凭据与适配器按 owner 隔离，非默认 owner 读不到默认 owner 的凭据。
 *
 * 失败语义（契约）：超时 / 5xx → `unknown` + `reconcile_required: true`，绝不自动重试。
 */
import { ConnectorRegistry } from './connector-registry.js';
import { healthRecord } from './health.js';
import { outboundText, parseDlpMode, retryAfterMs, type DlpMode } from './policy.js';
import { normalizeConnectorHealthState } from '../../../packages/contracts/src/connectors-v2.js';
import { issueCard, consumeCard } from './approval-cards.js';
import { denied, missing, required, conflict } from './connector-types.js';
import { createHmac, randomBytes } from 'node:crypto';
import { lookup as defaultDnsLookup } from 'node:dns/promises';
import type { ControlPlane, Event } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { FEISHU_CONNECTOR_REF, FeishuOfficeAdapter } from '../connectors-office/index.js';
import {
  createFeishuOpenApiTransport,
  resolveFeishuEnvCredentials,
  type FeishuTransportCredentials,
} from '../connectors-office/feishu-transport.js';
import { pushSender, registerPushPolicy, type PushPayload, type PushPolicy, type PushUrgency } from '../push/sender.js';
import { pushStore } from '../push/store.js';
import { assertSafeOutboundUrl, isPrivateEgressAllowed, pinnedOutboundRequest, resolveSafeOutboundUrl, type DnsLookupFn } from './egress.js';
import { channelStore, type ChannelStore, type StoredDeliveryRecord } from './store.js';

export const CHANNEL_SETTINGS_SCHEMA = 'lares.channel_settings.v1';
export const CHANNELS_OVERVIEW_SCHEMA = 'lares.channels.v1';
export const CHANNEL_KINDS = ['in_app', 'web_push', 'feishu', 'webhook'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const CHANNEL_EVENT_CATEGORIES = [
  'bot_reply',
  'approval',
  'run_terminal',
  'resident_result',
  'fleet_needs_you',
  'todo_review',
  'steward_brief',
  'steward_nudge',
] as const;
export type ChannelEventCategory = (typeof CHANNEL_EVENT_CATEGORIES)[number];
export type ChannelEventToggles = Record<ChannelEventCategory, boolean>;

export interface ChannelQuietHours {
  enabled: boolean;
  start_hour: number;
  end_hour: number;
  timezone: string;
  bypass_quiet_for_urgent: boolean;
}

type StoredChannelSettings = {
  quiet_hours: ChannelQuietHours;
  events: ChannelEventToggles;
  channels: {
    in_app: { enabled: boolean };
    web_push: { enabled: boolean };
    feishu: {
      dlp_mode: DlpMode;
      enabled: boolean;
      app_id: string;
      app_secret?: string;
      user_access_token?: string;
      default_chat_id: string;
      base_url: string;
    };
    webhook: {
      dlp_mode: DlpMode;
      enabled: boolean;
      url: string;
      secret?: string;
    };
  };
  revision: number;
  updated_at: string;
};

export interface ChannelSettingsView {
  schema: typeof CHANNEL_SETTINGS_SCHEMA;
  quiet_hours: ChannelQuietHours;
  events: ChannelEventToggles;
  channels: {
    in_app: { enabled: boolean };
    web_push: { enabled: boolean };
    feishu: {
      dlp_mode: DlpMode;
      enabled: boolean;
      app_id: string;
      app_id_set: boolean;
      app_secret_set: boolean;
      app_secret_hint?: string;
      app_secret_source: 'settings' | 'env' | 'none';
      user_identity_set: boolean;
      user_identity_source: 'settings' | 'env' | 'none';
      default_chat_id: string;
      base_url: string;
      ready: boolean;
    };
    webhook: {
      dlp_mode: DlpMode;
      enabled: boolean;
      url: string;
      url_set: boolean;
      secret_set: boolean;
      secret_hint?: string;
      ready: boolean;
    };
  };
  revision: number;
  updated_at: string;
}

export type ChannelStatusState = 'ready' | 'disabled' | 'needs_setup' | 'degraded' | 'error' | 'blocked';

export interface ChannelStatusItem {
  channel: ChannelKind;
  display_name: string;
  enabled: boolean;
  configured: boolean;
  state: ChannelStatusState;
  detail: string;
  last_attempt_at?: string;
  last_delivered_at?: string;
  last_error_code?: string;
  stats_24h: { sent: number; failed: number; unknown: number; skipped: number };
  meta?: Record<string, unknown>;
}

/** 晨报 / 提醒的计数级摘要输入（只有数字，没有任何标题/正文/preview）。 */
export interface BriefCounts {
  open_todos: number;
  approvals_pending: number;
  overdue: number;
  needs_you: number;
}

/** 外发通知（计数级）：title/line 是固定话术或纯数字摘要，counts 只含数字。 */
type ExternalNotice = {
  category: ChannelEventCategory;
  urgent: boolean;
  title: string;
  line: string;
  counts?: Record<string, number>;
  url: string;
  dedupeKey: string;
};

/** 通道投递去重槽（feishu/webhook/web_push 共用）。 */
const DELIVERY_DEDUPE_MS = 5 * 60_000;
/** 去重表 LRU 上限（TTL 清理之外的硬上限）。 */
const DEDUPE_LRU_CAP = 2048;
const WEBHOOK_TIMEOUT_MS = 8_000;
const DEFAULT_FEISHU_BASE_URL = 'https://open.feishu.cn';

const FEISHU_TEST_PROBE_TEXT = 'Personal Assistant 飞书通知通道测试成功。';
const WEBHOOK_TEST_PROBE_TITLE = 'Personal Assistant Webhook 测试通知';
const WEBHOOK_TEST_PROBE_LINE = 'Webhook 通道连通正常。';

function defaultFeishuOwner(): string {
  return process.env.PA_OWNER_REF?.trim() || 'yeisme';
}

const invalid = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);
const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const rid = () => `dlv_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

/** 短密钥脱敏：长度 <= 8 只显示 `••••`，绝不把短密钥当 hint 返回。 */
export function secretHint(secret?: string): string | undefined {
  if (!secret) return undefined;
  if (secret.length <= 8) return '••••';
  return `…${secret.slice(-4)}`;
}

/** TTL + LRU 去重表：claim 返回 false 表示窗口内重复（不再投递）。 */
class TtlLru {
  private m = new Map<string, number>();
  constructor(private readonly ttlMs: number, private readonly cap: number) {}
  claim(key: string, now: number): boolean {
    this.prune(now);
    const prev = this.m.get(key);
    if (prev !== undefined && now - prev < this.ttlMs) return false;
    this.m.delete(key);
    this.m.set(key, now);
    return true;
  }
  private prune(now: number): void {
    if (this.m.size <= this.cap) return;
    for (const [k, t] of this.m) {
      if (now - t >= this.ttlMs) this.m.delete(k);
    }
    while (this.m.size > this.cap) {
      const first = this.m.keys().next().value;
      if (first === undefined) break;
      this.m.delete(first);
    }
  }
}

function validHour(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 23) {
    throw invalid(`${field} must be an integer between 0 and 23.`);
  }
  return raw;
}

function safeUrlOrThrow400(raw: string, field: string, allowPrivate: boolean): string {
  try {
    return assertSafeOutboundUrl(raw, { allowPrivate }).toString();
  } catch (err) {
    const code = err instanceof Error ? err.message : 'invalid_url';
    throw invalid(`${field} rejected (${code}).`);
  }
}

function validTz(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 64) {
    throw invalid('timezone must be a valid IANA timezone.');
  }
  const tz = raw.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw invalid('Unknown timezone.');
  }
  return tz;
}

function strVal(raw: unknown, field: string, max: number): string {
  if (typeof raw !== 'string') throw invalid(`${field} must be a string.`);
  const trimmed = raw.trim();
  if (trimmed.length > max) throw invalid(`${field} is too long.`);
  return trimmed;
}

/**
 * 事件 → 外部通道计数级通知。 PRIVACY：绝不读取/拼装 `preview` / `summary` / `text` 等内容字段，
 * 只有固定话术 + 数字计数。
 */
export function externalNoticeFor(e: Event | { event_type: string; aggregate_ref: string; correlation: Record<string, string>; data: Record<string, unknown> }): ExternalNotice | null {
  const d = e.data;
  switch (e.event_type) {
    case 'chat.message_posted': {
      if (d.author_kind !== 'bot' && d.author_kind !== 'agent') return null;
      if (d.silent === true || d.silent_push === true) return null;
      if (d.thread_kind === 'connector') return null; // 连接器回流不外发（防回环）
      return {
        category: 'bot_reply',
        urgent: false,
        title: 'Bot 回复了你',
        line: '有 1 条新回复，打开应用查看。',
        counts: { messages: 1 },
        url: `#/bots/bot/${encodeURIComponent(e.aggregate_ref)}`,
        dedupeKey: `chat:${e.aggregate_ref}:${String(d.message_ref ?? '')}`,
      };
    }
    case 'approval.created':
      return {
        category: 'approval',
        urgent: true,
        title: '有一项等你批准',
        line: '待审批事项 1 项。',
        counts: { approvals: 1 },
        url: '#/quests?tab=decide',
        dedupeKey: `approval:${e.aggregate_ref}`,
      };
    case 'run.status_changed': {
      if (d.trigger === 'resident') return null;
      const status = String(d.status ?? '');
      const terminal = new Set(['completed', 'failed', 'permission_denied', 'unknown', 'reconcile_required']);
      if (!terminal.has(status)) return null;
      const run = e.correlation.run_ref || e.aggregate_ref;
      const title = status === 'completed' ? '一次运行已结束' : status === 'failed' || status === 'permission_denied' ? '一次运行出错了' : '有运行需要你核对';
      return {
        category: 'run_terminal',
        urgent: status !== 'completed',
        title,
        line: `${title}（1 次）。`,
        counts: { runs: 1 },
        url: `#/runs/${encodeURIComponent(run)}`,
        dedupeKey: `run:${run}:${status}`,
      };
    }
    case 'resident.run_completed': {
      const run = e.correlation.run_ref || e.aggregate_ref;
      const failed = d.status === 'failed';
      return {
        category: 'resident_result',
        urgent: failed,
        title: failed ? '常驻任务出错了' : '常驻 Bot 有新结果',
        line: failed ? '常驻任务失败 1 次。' : '常驻结果 1 条。',
        counts: { results: 1 },
        url: `#/runs/${encodeURIComponent(run)}`,
        dedupeKey: `resident:${run}:${String(d.status ?? '')}`,
      };
    }
    case 'fleet.thread.needs_you': {
      const threadRef = typeof d.thread_ref === 'string' ? d.thread_ref : e.aggregate_ref;
      return {
        category: 'fleet_needs_you',
        urgent: true,
        title: '有线程在等你确认',
        line: '等待确认的线程 1 条。',
        counts: { threads: 1 },
        url: `#/fleet?thread=${encodeURIComponent(threadRef)}`,
        dedupeKey: `fleet:${threadRef}`,
      };
    }
    case 'todo.review_needed': {
      const todoRef = typeof d.todo_ref === 'string' ? d.todo_ref : e.aggregate_ref;
      return {
        category: 'todo_review',
        urgent: false,
        title: '有一条待办等你确认完成',
        line: '待确认完成的待办 1 项。',
        counts: { todos: 1 },
        url: `#/tasks?side=todo:${encodeURIComponent(todoRef)}`,
        dedupeKey: `todo:${todoRef}`,
      };
    }
    default:
      return null;
  }
}

/** 晨报的计数级外发文案（只有数字）。 */
export function briefNoticeLine(c: BriefCounts): string {
  const parts: string[] = [];
  if (c.overdue) parts.push(`${c.overdue} 项已逾期`);
  if (c.approvals_pending) parts.push(`${c.approvals_pending} 项待批`);
  if (c.open_todos) parts.push(`${c.open_todos} 项待办`);
  if (c.needs_you) parts.push(`${c.needs_you} 件需要你`);
  return parts.length ? `管家晨报：${parts.join('，')}。` : '管家晨报：今天没有需要你处理的事。';
}

export type ChannelTestResult = {
  ok: boolean;
  channel: ChannelKind;
  status: StoredDeliveryRecord['status'];
  detail: string;
  delivery: StoredDeliveryRecord;
};

export class ChannelGateway {
  readonly store: ChannelStore;
  now: () => Date;
  testFetch?: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
  dnsLookup?: DnsLookupFn;
  private readonly control: ControlPlane;
  private feishuAdapters = new Map<string, FeishuOfficeAdapter>();
  /** 通道投递去重槽（web_push/feishu/webhook 共用，TTL + LRU 上限）。 */
  private deliverySlots = new TtlLru(DELIVERY_DEDUPE_MS, DEDUPE_LRU_CAP);
  /** 测试投递幂等缓存（owner|channel|idempotencyKey → 原回执）。 */
  private testReceipts = new Map<string, ChannelTestResult>();
  private testInflight = new Map<string, Promise<ChannelTestResult>>();
  private inflight = new Set<Promise<unknown>>();

  constructor(
    control: ControlPlane,
    deps: { store?: ChannelStore; now?: () => Date; testFetch?: typeof fetch; dnsLookup?: DnsLookupFn } = {},
  ) {
    this.control = control;
    this.store = deps.store ?? channelStore;
    this.now = deps.now ?? (() => new Date());
    this.testFetch = deps.testFetch;
    this.dnsLookup = deps.dnsLookup;
  }

  // Cards presented to the owner session expire on gateway restart. Public
  // provider callbacks use the connector credential and the durable nonce store.
  private readonly sessionCardKey = randomBytes(32).toString('base64url');

  async feishuIntentCard(owner: string, input: Record<string, unknown>, issue: boolean) {
    this.control.assertWritable();
    const ref = required(input.intent_ref, 'intent_ref');
    const intent = this.control.store.actionIntents.get(ref);
    if (!intent || intent.owner_ref !== owner) throw missing();
    const context = { connector_id: 'cn_feishu_native', thread: ref, actor: owner };
    if (issue) {
      if (intent.status !== 'awaiting_approval') throw conflict('intent_not_pending');
      return this.store.center.write(owner, rows => issueCard(rows, this.sessionCardKey, { ...context, ref,
        expected_digest: intent.payload_digest, expected_revision: intent.revision }, this.now().getTime()));
    }
    const action = input.action;
    if (action !== 'approve' && action !== 'reject' && action !== 'refresh') throw invalid('Invalid card action.');
    const target = { ...intent, intent_ref: ref, risk_tier: intent.risk_tier || 1 as const };
    const verified = this.control.office.connectors.feishu.verifyCardAction(target, {
      action, intent_ref: ref, expected_revision: Number(input.expected_revision),
      payload_digest: typeof input.payload_digest === 'string' ? input.payload_digest : undefined,
    });
    if (!verified.applied) return verified;
    const claimed = await this.store.center.write(owner, async rows => {
      const claim = await consumeCard(rows, this.sessionCardKey, context, String(input.callback_token ?? ''), this.now().getTime());
      if (claim.action !== (action === 'approve' ? 'approve' : 'deny') || claim.card.expected_digest !== intent.payload_digest ||
          claim.card.expected_revision !== intent.revision) throw denied();
      return claim.card;
    });
    this.control.approveActionIntent(owner, ref, { decision: verified.decision, intent_revision: claimed.expected_revision,
      payload_digest: claimed.expected_digest });
    return { ...verified, external_write_executed: action === 'approve' };
  }

  registry(owner: string) { return new ConnectorRegistry(this.control, owner, this); }

  async notificationRecords(owner: string) {
    const settings = this.getSettings(owner);
    const result = [];
    for (const status of this.listStatuses(owner)) {
      const kind = status.channel;
      if (kind !== 'feishu' && kind !== 'webhook') continue;
      const id = 'channel_' + kind;
      const fence = await this.store.center.read(owner).get('fence', id);
      const wait = (fence?.retry_at ?? 0) - this.now().getTime();
      const state = !status.enabled || this.control.store.killSwitches.notification ? 'disabled'
        : fence?.unknown_delivery_refs?.length ? 'reconcile_required' : wait > 0 ? 'rate_limited'
        : status.state === 'error' ? 'degraded' : normalizeConnectorHealthState(status.state);
      const row = healthRecord({ id, kind, name: status.display_name, enabled: status.enabled,
        status: state === 'ready' ? 'connected' : 'disconnected', messages_24h: 0, routes: [],
        config_summary: { dlp_mode: settings.channels[kind].dlp_mode, configured: status.configured } }, state, settings.updated_at);
      row.capability_scopes = { inbound: false, outbound: state === 'ready', interactive_form: false, sync: false, webhook: kind === 'webhook' };
      row.stats_24h = { received: 0, sent: status.stats_24h.sent, failed: status.stats_24h.failed, unknown: status.stats_24h.unknown };
      row.revision = settings.revision;
      if (wait > 0) row.diagnostic.retry_after_ms = Math.max(1000, wait);
      if (fence?.unknown_delivery_refs?.length) row.diagnostic.unknown_delivery_refs = fence.unknown_delivery_refs;
      result.push(row);
    }
    return result;
  }

  async blockedEgress(owner: string, id: string) {
    const fence = await this.store.center.read(owner).get('fence', id);
    if (fence?.unknown_delivery_refs?.length) return { reason: 'reconcile_required', reconcile_required: true } as const;
    const wait = (fence?.retry_at ?? 0) - this.now().getTime();
    return wait > 0 ? { reason: 'rate_limited', retry_after_ms: Math.max(1000, wait) } as const : undefined;
  }

  async fenceEgress(owner: string, id: string, unknownRef?: string, retryMs?: number) {
    if (!unknownRef && !retryMs) return;
    await this.store.center.write(owner, async tx => {
      const current = await tx.get('fence', id) ?? { id };
      if (unknownRef) (current.unknown_delivery_refs ??= []).push(unknownRef);
      if (retryMs) current.retry_at = Math.max(current.retry_at ?? 0, this.now().getTime() + retryMs);
      await tx.put('fence', current);
    });
  }

  // ------------------------------------------------------------ 设置

  private defaultSettings(owner: string): StoredChannelSettings {
    const isDefaultOwner = owner === defaultFeishuOwner();
    const envFeishu = isDefaultOwner ? resolveFeishuEnvCredentials() : {};
    const envChatId = isDefaultOwner
      ? process.env.LARES_FEISHU_CHAT_ID?.trim() || process.env.PA_FEISHU_CHAT_ID?.trim() || process.env.FEISHU_CHAT_ID?.trim() || ''
      : '';
    return {
      quiet_hours: {
        enabled: false,
        start_hour: 22,
        end_hour: 7,
        timezone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        bypass_quiet_for_urgent: true,
      },
      events: {
        bot_reply: true,
        approval: true,
        run_terminal: true,
        resident_result: true,
        fleet_needs_you: true,
        todo_review: true,
        steward_brief: true,
        steward_nudge: true,
      },
      channels: {
        in_app: { enabled: true },
        web_push: { enabled: true },
        feishu: {
          dlp_mode: 'count_only',
          enabled: false,
          app_id: envFeishu.app_id ?? '',
          default_chat_id: envChatId,
          base_url: envFeishu.base_url ?? DEFAULT_FEISHU_BASE_URL,
        },
        webhook: { enabled: false, url: '', dlp_mode: 'count_only' },
      },
      revision: 0,
      updated_at: this.now().toISOString(),
    };
  }

  private raw(owner: string): StoredChannelSettings {
    const def = this.defaultSettings(owner);
    const saved = this.store.getSettings<Partial<StoredChannelSettings>>(owner);
    if (!saved) return def;
    return {
      quiet_hours: { ...def.quiet_hours, ...(saved.quiet_hours ?? {}) },
      events: { ...def.events, ...(saved.events ?? {}) },
      channels: {
        in_app: { ...def.channels.in_app, ...(saved.channels?.in_app ?? {}) },
        web_push: { ...def.channels.web_push, ...(saved.channels?.web_push ?? {}) },
        feishu: { ...def.channels.feishu, ...(saved.channels?.feishu ?? {}) },
        webhook: { ...def.channels.webhook, ...(saved.channels?.webhook ?? {}) },
      },
      revision: typeof saved.revision === 'number' ? saved.revision : def.revision,
      updated_at: typeof saved.updated_at === 'string' ? saved.updated_at : def.updated_at,
    };
  }

  /** 飞书凭据（settings 优先，进程级 env 仅对默认 owner 兜底）；按 owner 隔离。 */
  resolveFeishuCredentials(owner: string): FeishuTransportCredentials & { default_chat_id?: string } {
    const s = this.raw(owner).channels.feishu;
    const isDefaultOwner = owner === defaultFeishuOwner();
    const env = isDefaultOwner ? resolveFeishuEnvCredentials() : {};
    const appId = s.app_id || env.app_id;
    const appSecret = s.app_secret || env.app_secret;
    const userAccessToken = s.user_access_token || env.user_access_token;
    const baseUrl = (s.base_url || env.base_url || DEFAULT_FEISHU_BASE_URL).replace(/\/+$/, '');
    const defaultChatId =
      s.default_chat_id ||
      (isDefaultOwner
        ? process.env.LARES_FEISHU_CHAT_ID?.trim() || process.env.PA_FEISHU_CHAT_ID?.trim() || process.env.FEISHU_CHAT_ID?.trim() || undefined
        : undefined);
    return {
      ...(appId ? { app_id: appId } : {}),
      ...(appSecret ? { app_secret: appSecret } : {}),
      ...(userAccessToken ? { user_access_token: userAccessToken } : {}),
      base_url: baseUrl,
      ...(defaultChatId ? { default_chat_id: defaultChatId } : {}),
    };
  }

  /** 每 owner 一个适配器：凭据闭包只读该 owner 的设置，凭据互不可见。 */
  feishuAdapterFor(owner: string): FeishuOfficeAdapter {
    let adapter = this.feishuAdapters.get(owner);
    if (!adapter) {
      const send = createFeishuOpenApiTransport({
        resolveCredentials: () => this.resolveFeishuCredentials(owner),
        allowSend: () => !this.control.store.deviceLocked.get(owner) && !this.control.store.killSwitches.notification,
        ...(this.testFetch ? { testFetch: this.testFetch } : {}),
        lookupFn: (h, o) => (this.dnsLookup ? this.dnsLookup(h, o) : defaultDnsLookup(h, { all: true })),
        now: () => this.now().getTime(),
      });
      adapter = new FeishuOfficeAdapter({
        owner,
        credentials: () => {
          const creds = this.resolveFeishuCredentials(owner);
          return {
            bot_configured: Boolean(creds.app_id && creds.app_secret),
            user_identity_configured: Boolean(creds.user_access_token),
          };
        },
        transport: async input => {
          const blocked = await this.blockedEgress(owner, 'channel_feishu');
          if (blocked) return { kind: 'error', retryable: false, detail: blocked.reason, retry_after_ms: blocked.retry_after_ms };
          const outcome = await send(input);
          if (outcome.kind === 'timeout') {
            const delivery_ref = rid();
            await this.fenceEgress(owner, 'channel_feishu', delivery_ref);
            return { ...outcome, delivery_ref };
          }
          if (outcome.kind === 'error') await this.fenceEgress(owner, 'channel_feishu', undefined, outcome.retry_after_ms);
          return outcome;
        },
        receiptStore: {
          get: async (idempotencyKey) => {
            const rec = await this.store.lookupFeishuReceiptAsync(owner, idempotencyKey);
            return rec ? (rec as unknown as { digest: string; result: import('../connectors-office/feishu.js').FeishuOutboundResult }) : undefined;
          },
          set: (idempotencyKey, digest, result) => {
            this.store.saveFeishuReceipt(owner, idempotencyKey, digest, result as unknown as Record<string, unknown>);
          },
        },
      });
      this.feishuAdapters.set(owner, adapter);
    }
    return adapter;
  }

  getSettings(owner: string): ChannelSettingsView {
    const s = this.raw(owner);
    const isDefaultOwner = owner === defaultFeishuOwner();
    const env = isDefaultOwner ? resolveFeishuEnvCredentials() : {};
    const feishuCreds = this.resolveFeishuCredentials(owner);
    const secretSource: 'settings' | 'env' | 'none' = s.channels.feishu.app_secret ? 'settings' : env.app_secret ? 'env' : 'none';
    const userSource: 'settings' | 'env' | 'none' = s.channels.feishu.user_access_token ? 'settings' : env.user_access_token ? 'env' : 'none';
    const secretVal = s.channels.feishu.app_secret || env.app_secret;
    const feishuReady = Boolean(feishuCreds.app_id && feishuCreds.app_secret && feishuCreds.default_chat_id);
    return {
      schema: CHANNEL_SETTINGS_SCHEMA,
      quiet_hours: { ...s.quiet_hours },
      events: { ...s.events },
      channels: {
        in_app: { enabled: s.channels.in_app.enabled },
        web_push: { enabled: s.channels.web_push.enabled },
        feishu: {
          dlp_mode: s.channels.feishu.dlp_mode,
          enabled: s.channels.feishu.enabled,
          app_id: feishuCreds.app_id ?? '',
          app_id_set: Boolean(feishuCreds.app_id),
          app_secret_set: Boolean(secretVal),
          ...(secretVal ? { app_secret_hint: secretHint(secretVal) } : {}),
          app_secret_source: secretSource,
          user_identity_set: Boolean(feishuCreds.user_access_token),
          user_identity_source: userSource,
          default_chat_id: feishuCreds.default_chat_id ?? '',
          base_url: feishuCreds.base_url ?? DEFAULT_FEISHU_BASE_URL,
          ready: feishuReady,
        },
        webhook: {
          dlp_mode: s.channels.webhook.dlp_mode,
          enabled: s.channels.webhook.enabled,
          url: s.channels.webhook.url,
          url_set: Boolean(s.channels.webhook.url),
          secret_set: Boolean(s.channels.webhook.secret),
          ...(s.channels.webhook.secret ? { secret_hint: secretHint(s.channels.webhook.secret) } : {}),
          ready: Boolean(s.channels.webhook.url),
        },
      },
      revision: s.revision,
      updated_at: s.updated_at,
    };
  }

  updateSettings(owner: string, input: Record<string, unknown>, expectedRevision: number | undefined): ChannelSettingsView {
    this.control.assertWritable();
    const cur = this.raw(owner);
    if (expectedRevision === undefined) {
      throw new ControlPlaneApiError(428, 'precondition_required', 'Updating channel settings requires expected_revision or If-Match.');
    }
    if (!Number.isInteger(expectedRevision)) {
      throw invalid('expected_revision / If-Match must be an integer revision.');
    }
    if (expectedRevision !== cur.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Channel settings changed elsewhere; reload and retry.', true, 'reload');
    }

    const next: StoredChannelSettings = structuredClone(cur);
    // webhook / feishu 出网目标：仅非生产环境显式 env 放行私网（本地联调），生产环境强制忽略并 warn。
    const allowPrivate = isPrivateEgressAllowed();

    if ('quiet_hours' in input) {
      const q = rec(input.quiet_hours);
      if ('enabled' in q) {
        if (typeof q.enabled !== 'boolean') throw invalid('quiet_hours.enabled must be a boolean.');
        next.quiet_hours.enabled = q.enabled;
      }
      if ('start_hour' in q) next.quiet_hours.start_hour = validHour(q.start_hour, 'quiet_hours.start_hour');
      if ('end_hour' in q) next.quiet_hours.end_hour = validHour(q.end_hour, 'quiet_hours.end_hour');
      if ('timezone' in q) next.quiet_hours.timezone = validTz(q.timezone);
      if ('bypass_quiet_for_urgent' in q) {
        if (typeof q.bypass_quiet_for_urgent !== 'boolean') throw invalid('quiet_hours.bypass_quiet_for_urgent must be a boolean.');
        next.quiet_hours.bypass_quiet_for_urgent = q.bypass_quiet_for_urgent;
      }
    }

    if ('events' in input) {
      const ev = rec(input.events);
      for (const k of Object.keys(ev)) {
        if (!(CHANNEL_EVENT_CATEGORIES as readonly string[]).includes(k)) throw invalid(`Unknown channel event category: ${k}.`);
        if (typeof ev[k] !== 'boolean') throw invalid(`events.${k} must be a boolean.`);
        next.events[k as ChannelEventCategory] = ev[k] as boolean;
      }
    }

    if ('channels' in input) {
      const ch = rec(input.channels);
      const bool = (v: unknown, field: string): boolean => {
        if (typeof v !== 'boolean') throw invalid(`${field} must be a boolean.`);
        return v;
      };
      if ('in_app' in ch && 'enabled' in rec(ch.in_app)) next.channels.in_app.enabled = bool(rec(ch.in_app).enabled, 'channels.in_app.enabled');
      if ('web_push' in ch && 'enabled' in rec(ch.web_push)) next.channels.web_push.enabled = bool(rec(ch.web_push).enabled, 'channels.web_push.enabled');
      if ('feishu' in ch) {
        const fs = rec(ch.feishu);
        if ('dlp_mode' in fs) next.channels.feishu.dlp_mode = parseDlpMode(fs.dlp_mode);
        if ('enabled' in fs) next.channels.feishu.enabled = bool(fs.enabled, 'channels.feishu.enabled');
        if ('app_id' in fs) next.channels.feishu.app_id = strVal(fs.app_id, 'channels.feishu.app_id', 120);
        if ('default_chat_id' in fs) next.channels.feishu.default_chat_id = strVal(fs.default_chat_id, 'channels.feishu.default_chat_id', 120);
        if ('base_url' in fs) {
          if (typeof fs.base_url !== 'string') throw invalid('channels.feishu.base_url must be a string.');
          const parsed = fs.base_url.trim();
          if (parsed) {
            if (parsed.length > 500) throw invalid('channels.feishu.base_url is too long.');
            next.channels.feishu.base_url = safeUrlOrThrow400(parsed, 'channels.feishu.base_url', allowPrivate).replace(/\/+$/, '');
          } else {
            next.channels.feishu.base_url = DEFAULT_FEISHU_BASE_URL;
          }
        }
        if ('app_secret' in fs) {
          if (fs.app_secret === null || fs.app_secret === '') delete next.channels.feishu.app_secret;
          else next.channels.feishu.app_secret = strVal(fs.app_secret, 'channels.feishu.app_secret', 400);
        }
        if ('user_access_token' in fs) {
          if (fs.user_access_token === null || fs.user_access_token === '') delete next.channels.feishu.user_access_token;
          else next.channels.feishu.user_access_token = strVal(fs.user_access_token, 'channels.feishu.user_access_token', 400);
        }
      }
      if ('webhook' in ch) {
        const wh = rec(ch.webhook);
        if ('dlp_mode' in wh) next.channels.webhook.dlp_mode = parseDlpMode(wh.dlp_mode);
        if ('enabled' in wh) next.channels.webhook.enabled = bool(wh.enabled, 'channels.webhook.enabled');
        if ('url' in wh) {
          if (typeof wh.url !== 'string') throw invalid('channels.webhook.url must be a string.');
          const raw = wh.url.trim();
          if (!raw) {
            next.channels.webhook.url = '';
          } else {
            if (raw.length > 500) throw invalid('channels.webhook.url is too long.');
            next.channels.webhook.url = safeUrlOrThrow400(raw, 'channels.webhook.url', allowPrivate);
          }
        }
        if ('secret' in wh) {
          if (wh.secret === null || wh.secret === '') delete next.channels.webhook.secret;
          else next.channels.webhook.secret = strVal(wh.secret, 'channels.webhook.secret', 400);
        }
      }
    }

    const isDefaultOwner = owner === defaultFeishuOwner();
    const envFeishu = isDefaultOwner ? resolveFeishuEnvCredentials() : {};
    const effectiveAppId = next.channels.feishu.app_id || envFeishu.app_id;
    const effectiveSecret = next.channels.feishu.app_secret || envFeishu.app_secret;
    const effectiveChatId = next.channels.feishu.default_chat_id || this.resolveFeishuCredentials(owner).default_chat_id;
    if (next.channels.feishu.enabled && (!effectiveAppId || !effectiveSecret || !effectiveChatId)) {
      throw new ControlPlaneApiError(400, 'channel_not_configured', 'Enabling Feishu channel requires app_id, app_secret and default_chat_id.');
    }
    if (next.channels.webhook.enabled && !next.channels.webhook.url) {
      throw new ControlPlaneApiError(400, 'channel_not_configured', 'Enabling webhook channel requires a webhook URL.');
    }

    next.revision = cur.revision + 1;
    next.updated_at = this.now().toISOString();
    this.store.putSettings(owner, next as unknown as Record<string, unknown>);
    this.control.store.emit(
      'channel.settings_updated',
      owner,
      { owner_ref: owner },
      {
        revision: next.revision,
        feishu_enabled: next.channels.feishu.enabled,
        web_push_enabled: next.channels.web_push.enabled,
        webhook_enabled: next.channels.webhook.enabled,
        quiet_hours_enabled: next.quiet_hours.enabled,
      },
      next.revision,
    );
    return this.getSettings(owner);
  }

  // ------------------------------------------------------------ 门控

  quietHours(owner: string): ChannelQuietHours {
    return { ...this.raw(owner).quiet_hours };
  }

  inQuietHours(owner: string, at = this.now()): boolean {
    const q = this.quietHours(owner);
    if (!q.enabled || q.start_hour === q.end_hour) return false;
    const hourStr = new Intl.DateTimeFormat('en-CA', { timeZone: q.timezone, hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .find((p) => p.type === 'hour')?.value;
    const hour = Number(hourStr);
    if (!Number.isFinite(hour)) return false;
    if (q.start_hour < q.end_hour) return hour >= q.start_hour && hour < q.end_hour;
    return hour >= q.start_hour || hour < q.end_hour;
  }

  /** 管家提醒的静默判定：channel_settings.quiet_hours 优先，未启用时回退管家自带 22-7。 */
  nudgeQuiet(owner: string, opts: { now?: Date; fallbackTimezone?: string } = {}): boolean {
    const q = this.quietHours(owner);
    const at = opts.now ?? this.now();
    if (q.enabled) return this.inQuietHours(owner, at);
    const tz = opts.fallbackTimezone || q.timezone;
    const hourStr = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .find((p) => p.type === 'hour')?.value;
    const hour = Number(hourStr);
    if (!Number.isFinite(hour)) return false;
    return hour >= 22 || hour < 7;
  }

  private gateExternal(owner: string, category: ChannelEventCategory | null, urgent: boolean): { allowed: boolean; reason?: string } {
    if (this.control.store.killSwitches.notification) return { allowed: false, reason: 'notification_kill_switch' };
    if (this.control.store.deviceLocked.get(owner)) return { allowed: false, reason: 'device_locked' };
    const s = this.raw(owner);
    if (category !== null && s.events[category] === false) return { allowed: false, reason: `event_disabled:${category}` };
    if (this.inQuietHours(owner) && !(urgent && s.quiet_hours.bypass_quiet_for_urgent)) return { allowed: false, reason: 'quiet_hours' };
    return { allowed: true };
  }

  /** Web Push 门控（PushSender 策略钩子；锁屏 / 熔断 / 通道开关 / 事件开关 / 免打扰统一拦下）。 */
  evaluatePush(
    owner: string,
    event: { event_type: string; aggregate_ref: string; correlation: Record<string, string>; data: Record<string, unknown> },
    urgency: PushUrgency,
  ): { ok: true } | { ok: false; reason: string } {
    if (this.control.store.killSwitches.notification) return { ok: false, reason: 'notification_kill_switch' };
    if (this.control.store.deviceLocked.get(owner)) return { ok: false, reason: 'device_locked' };
    const s = this.raw(owner);
    if (!s.channels.web_push.enabled) return { ok: false, reason: 'web_push_disabled' };
    const notice = externalNoticeFor(event);
    if (!notice) return { ok: true };
    if (s.events[notice.category] === false) return { ok: false, reason: `event_disabled:${notice.category}` };
    if (this.inQuietHours(owner) && !((notice.urgent || urgency === 'high') && s.quiet_hours.bypass_quiet_for_urgent)) {
      return { ok: false, reason: 'quiet_hours' };
    }
    return { ok: true };
  }

  /** `/v1/push/test` 门控：遵守 kill switch、锁屏、通道启用状态与 quiet hours。 */
  evaluatePushTest(owner: string): { ok: true } | { ok: false; reason: string } {
    if (this.control.store.killSwitches.notification) return { ok: false, reason: 'notification_kill_switch' };
    if (this.control.store.deviceLocked.get(owner)) return { ok: false, reason: 'device_locked' };
    const s = this.raw(owner);
    if (!s.channels.web_push.enabled) return { ok: false, reason: 'web_push_disabled' };
    if (this.inQuietHours(owner)) return { ok: false, reason: 'quiet_hours' };
    return { ok: true };
  }

  async recordPushTestBlocked(owner: string, reason: string): Promise<void> {
    this.store.appendDelivery({
      delivery_id: rid(),
      owner_ref: owner,
      channel: 'web_push',
      event_type: 'channel.test',
      dedupe_key: 'test',
      status: reason === 'device_locked' ? 'skipped' : 'suppressed',
      reason,
      created_at: this.now().toISOString(),
    });
    await this.store.settle();
  }

  /** PushSender 策略（per-ControlPlane 注册，绝不写全局回调）。 */
  pushPolicy(): PushPolicy {
    return {
      shouldSend: ({ owner, event, urgency }) => this.evaluatePush(owner, event, urgency),
      onDelivery: (ctx) => this.recordPushDelivery(ctx),
    };
  }

  private recordPushDelivery(ctx: {
    owner: string;
    event: { event_type: string };
    payload: PushPayload;
    outcome: { sent: number; removed: number; failed: number; skipped?: number; skipReason?: string } | { skipped: true; reason: string };
  }): void {
    try {
      const at = this.now().toISOString();
      if ('reason' in ctx.outcome) {
        this.store.appendDelivery({
          delivery_id: rid(),
          owner_ref: ctx.owner,
          channel: 'web_push',
          event_type: ctx.event.event_type,
          dedupe_key: ctx.payload.tag,
          status: 'skipped',
          reason: ctx.outcome.reason,
          created_at: at,
        });
        return;
      }
      const status: StoredDeliveryRecord['status'] = ctx.outcome.sent > 0 ? 'sent' : ctx.outcome.failed > 0 ? 'failed' : 'skipped';
      this.store.appendDelivery({
        delivery_id: rid(),
        owner_ref: ctx.owner,
        channel: 'web_push',
        event_type: ctx.event.event_type,
        dedupe_key: ctx.payload.tag,
        status,
        ...(status === 'failed' ? { reason: 'push_endpoint_error' } : status === 'skipped' ? { reason: ctx.outcome.skipReason ?? 'device_locked' } : {}),
        detail: `sent=${ctx.outcome.sent},removed=${ctx.outcome.removed},failed=${ctx.outcome.failed},skipped=${ctx.outcome.skipped ?? 0}`, 
        created_at: at,
      });
    } catch {
      // 审计失败绝不影响推送主流程
    }
  }

  // ------------------------------------------------------------ 投递原语

  private claim(owner: string, channel: ChannelKind, key: string): boolean {
    return this.deliverySlots.claim(`${owner}|${channel}|${key}`, this.now().getTime());
  }

  private async previousOutcome(owner: string, channel: string, key: string) {
    const previous = await this.store.findUnknownDelivery(owner, channel, key);
    if (!previous) return;
    const resolved = await this.store.center.read(owner).get('resolution', previous.delivery_id);
    if (!resolved) return previous;
    const status = resolved.outcome === 'effect_confirmed' ? 'sent' : 'failed';
    return { ...previous, status, reason: resolved.outcome, reconcile_required: false } satisfies StoredDeliveryRecord;
  }

  private async deliverToFeishu(owner: string, eventType: string, chatId: string, line: string, dedupeKey: string): Promise<StoredDeliveryRecord> {
    const at = this.now().toISOString();
    // 若同一 (owner, dedupeKey) 已有未对账的 unknown 回执（含重启后），只对账不重发。
    const priorUnknown = await this.previousOutcome(owner, 'feishu', dedupeKey);
    if (priorUnknown) {
      return priorUnknown;
    }
    const seq = await this.store.allocateFeishuSeq(owner);
    const idempotencyKey = `chfs:${owner}:${dedupeKey}:${seq}`;
    if (this.control.store.killSwitches.notification || this.control.store.deviceLocked.get(owner)) {
      const record: StoredDeliveryRecord = { delivery_id: rid(), owner_ref: owner, channel: 'feishu', event_type: eventType, dedupe_key: dedupeKey, status: 'skipped', reason: this.control.store.deviceLocked.get(owner) ? 'device_locked' : 'notification_kill_switch', feishu_seq: seq, created_at: at };
      this.store.appendDelivery(record);
      return record;
    }
    try {
      const res = await this.feishuAdapterFor(owner).sendOutbound({
        action: 'sendMessage',
        identity: 'bot_identity',
        chat_id: chatId,
        text: line.slice(0, 3500),
        idempotency_key: idempotencyKey,
      });
      const record: StoredDeliveryRecord = {
        delivery_id: res.status === 'unknown' && res.delivery_ref ? res.delivery_ref : rid(),
        owner_ref: owner,
        channel: 'feishu',
        event_type: eventType,
        dedupe_key: dedupeKey,
        status: res.status === 'sent' ? 'sent' : res.status === 'unknown' ? 'unknown' : res.status === 'denied' ? 'denied' : 'failed',
        ...(res.status === 'sent' ? { receipt_ref: res.receipt_ref } : {}),
        ...(res.status === 'unknown' ? { reconcile_required: true, reason: res.reconcile_reason } : {}),
        ...(res.status === 'denied' ? { reason: res.reason, retry_after_ms: res.retry_after_ms } : {}),
        feishu_seq: seq,
        created_at: at,
      };
      this.store.appendDelivery(record);
      return record;
    } catch (err) {
      const code = err instanceof ControlPlaneApiError ? err.code : 'feishu_send_error';
      const record: StoredDeliveryRecord = {
        delivery_id: rid(),
        owner_ref: owner,
        channel: 'feishu',
        event_type: eventType,
        dedupe_key: dedupeKey,
        status: 'failed',
        reason: code,
        feishu_seq: seq,
        created_at: at,
      };
      this.store.appendDelivery(record);
      return record;
    }
  }

  private async deliverToWebhook(owner: string, eventType: string, notice: ExternalNotice, dedupeKey: string): Promise<StoredDeliveryRecord> {
    const prior = await this.previousOutcome(owner, 'webhook', dedupeKey);
    if (prior) return prior;
    const blocked = await this.blockedEgress(owner, 'channel_webhook');
    if (blocked) {
      const receipt: StoredDeliveryRecord = { delivery_id: rid(), owner_ref: owner, channel: 'webhook', event_type: eventType,
        dedupe_key: dedupeKey, status: 'suppressed', ...blocked, created_at: this.now().toISOString() };
      this.store.appendDelivery(receipt);
      return receipt;
    }
    const receipt = await this.sendWebhookNotice(owner, eventType, notice, dedupeKey);
    await this.fenceEgress(owner, 'channel_webhook', receipt.status === 'unknown' ? receipt.delivery_id : undefined, receipt.retry_after_ms);
    return receipt;
  }

  private async sendWebhookNotice(owner: string, eventType: string, notice: ExternalNotice, dedupeKey: string): Promise<StoredDeliveryRecord> {
    const at = this.now().toISOString();
    const wh = this.raw(owner).channels.webhook;
    const mk = (status: StoredDeliveryRecord['status'], reason?: string, reconcile?: boolean): StoredDeliveryRecord => ({
      delivery_id: rid(),
      owner_ref: owner,
      channel: 'webhook',
      event_type: eventType,
      dedupe_key: dedupeKey,
      status,
      ...(reason ? { reason } : {}),
      ...(reconcile ? { reconcile_required: true } : {}),
      created_at: at,
    });
    if (!wh.url) {
      const r = mk('failed', 'webhook_not_configured');
      this.store.appendDelivery(r);
      return r;
    }
    let resolved: Awaited<ReturnType<typeof resolveSafeOutboundUrl>>;
    try {
      resolved = await resolveSafeOutboundUrl(wh.url, {
        allowPrivate: (eventType !== 'watch.changed' || !!this.testFetch) && isPrivateEgressAllowed(),
        lookupFn: this.dnsLookup,
      });
    } catch {
      const r = mk('skipped', 'webhook_blocked_target');
      this.store.appendDelivery(r);
      return r;
    }
    // Only fields selected by the notification policy reach this envelope.
    const bodyStr = JSON.stringify({
      schema: 'lares.channel_webhook.v1',
      delivery_id: `${at}-${dedupeKey}`,
      event_type: eventType,
      category: notice.category,
      title: notice.title,
      line: notice.line,
      ...(notice.counts ? { counts: notice.counts } : {}),
      url: notice.url,
      occurred_at: at,
    });
    const ts = String(Math.floor(this.now().getTime() / 1000));
    const headers: Record<string, string> = {
      'content-type': 'application/json; charset=utf-8',
      'x-pa-timestamp': ts,
    };
    if (wh.secret) {
      headers['x-pa-signature'] = `sha256=${createHmac('sha256', wh.secret).update(`${ts}.${bodyStr}`).digest('hex')}`;
    }
    if (this.control.store.killSwitches.notification || this.control.store.deviceLocked.get(owner)) {
      const r = mk('skipped', this.control.store.deviceLocked.get(owner) ? 'device_locked' : 'notification_kill_switch');
      this.store.appendDelivery(r);
      return r;
    }
    try {
      const res = await pinnedOutboundRequest(resolved.url.toString(), {
        method: 'POST',
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        redirect: 'error',
        lookupFn: this.dnsLookup,
        allowPrivate: (eventType !== 'watch.changed' || !!this.testFetch) && isPrivateEgressAllowed(),
        ...(this.testFetch ? { testFetch: this.testFetch } : {}),
        resolved,
      });
      const record = res.status === 429 ? { ...mk('denied', 'rate_limited'), retry_after_ms: retryAfterMs(res.headers, this.now().getTime()) } :
        res.ok
          ? mk('sent')
          : res.status >= 500
            ? mk('unknown', `webhook_http_${res.status}`, true)
            : mk('denied', `webhook_http_${res.status}`);
      this.store.appendDelivery(record);
      return record;
    } catch {
      const r = mk('unknown', 'webhook_network_timeout', true);
      this.store.appendDelivery(r);
      return r;
    }
  }

  private async pushWebNotice(
    owner: string,
    eventType: string,
    payload: PushPayload,
    dedupeKey: string,
  ): Promise<StoredDeliveryRecord> {
    const at = this.now().toISOString();
    try {
      const out = await pushSender.sendToOwner(owner, payload, 'normal', () => {
        if (this.control.store.deviceLocked.get(owner)) return 'device_locked';
        if (this.control.store.killSwitches.notification) return 'notification_kill_switch';
        return true;
      });
      const status: StoredDeliveryRecord['status'] = out.sent > 0 ? 'sent' : out.failed > 0 ? 'failed' : 'skipped';
      const record: StoredDeliveryRecord = {
        delivery_id: rid(),
        owner_ref: owner,
        channel: 'web_push',
        event_type: eventType,
        dedupe_key: dedupeKey,
        status,
        ...(status === 'failed' ? { reason: 'push_endpoint_error' } : status === 'skipped' ? { reason: out.skipReason ?? 'device_locked' } : {}),
        detail: `sent=${out.sent},removed=${out.removed},failed=${out.failed},skipped=${out.skipped}`,
        created_at: at,
      };
      this.store.appendDelivery(record);
      return record;
    } catch {
      const record: StoredDeliveryRecord = {
        delivery_id: rid(),
        owner_ref: owner,
        channel: 'web_push',
        event_type: eventType,
        dedupe_key: dedupeKey,
        status: 'failed',
        reason: 'push_send_error',
        created_at: at,
      };
      this.store.appendDelivery(record);
      return record;
    }
  }

  // ------------------------------------------------------------ 事件扇出

  /** Store 订阅者：fire-and-forget，绝不抛出。晨报/提醒由 deliverBrief/deliverNudge 显式扇出。 */
  onEvent = (event: Event): void => {
    try {
      const owner = event.correlation.owner_ref;
      if (!owner) return;
      if (event.event_type === 'steward.brief_delivered' || event.event_type === 'steward.nudge_sent') return;
      if (event.data.via_connector === FEISHU_CONNECTOR_REF || event.aggregate_ref === FEISHU_CONNECTOR_REF) return;
      const notice = externalNoticeFor(event);
      if (!notice) return;

      const s = this.raw(owner);
      const feishuCreds = this.resolveFeishuCredentials(owner);
      const feishuActive = s.channels.feishu.enabled && Boolean(feishuCreds.app_id && feishuCreds.app_secret && feishuCreds.default_chat_id);
      const webhookActive = s.channels.webhook.enabled && Boolean(s.channels.webhook.url);
      if (!feishuActive && !webhookActive) return;

      const gate = this.gateExternal(owner, notice.category, notice.urgent);
      if (!gate.allowed) {
        // 抑制也要留痕（含 kill switch / 锁屏），但不打扰主流程
        const mk = (channel: ChannelKind): StoredDeliveryRecord => ({
          delivery_id: rid(),
          owner_ref: owner,
          channel,
          event_type: event.event_type,
          dedupe_key: notice.dedupeKey,
          status: gate.reason === 'device_locked' ? 'skipped' : 'suppressed',
          reason: gate.reason,
          created_at: this.now().toISOString(),
        });
        if (feishuActive) this.store.appendDelivery(mk('feishu'));
        if (webhookActive) this.store.appendDelivery(mk('webhook'));
        return;
      }

      const lineFor = (kind: 'feishu' | 'webhook') => {
        const mode = s.channels[kind].dlp_mode;
        const locked = this.control.store.deviceLocked.get(owner) === true;
        let body = event.data.body ?? event.data.text;
        if (!locked && mode === 'scoped_full' && event.event_type === 'chat.message_posted' && body === undefined) {
          const thread = event.data.thread_kind;
          const profile = thread === 'bot' ? this.control.store.bots.get(event.aggregate_ref)
            : thread === 'team' ? this.control.store.agentTeams.get(event.aggregate_ref) : undefined;
          if (profile?.owner_ref === owner) {
            body = this.control.store.chatMessages.get(thread + ':' + event.aggregate_ref)?.find(m => m.message_ref === event.data.message_ref)?.body;
          }
        }
        return outboundText(mode, locked, notice.line, event.data.preview ?? event.data.summary, body);
      };
      const jobs: Promise<unknown>[] = [];
      if (feishuActive && this.claim(owner, 'feishu', notice.dedupeKey)) {
        jobs.push(this.deliverToFeishu(owner, event.event_type, feishuCreds.default_chat_id!, lineFor('feishu'), notice.dedupeKey));
      }
      if (webhookActive && this.claim(owner, 'webhook', notice.dedupeKey)) {
        jobs.push(this.deliverToWebhook(owner, event.event_type, { ...notice, line: lineFor('webhook') }, notice.dedupeKey));
      }
      if (!jobs.length) return;
      const batch = Promise.all(jobs)
        .catch(() => undefined)
        .finally(() => this.inflight.delete(batch));
      this.inflight.add(batch);
    } catch {
      // never throw from listener
    }
  };

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
    return p;
  }

  async deliverWatchChange(owner: string, channel: string, ref: string) {
    const settings = this.raw(owner);
    if (!this.gateExternal(owner, null, false).allowed) return;
    const key = 'watch:' + ref;
    const notice: ExternalNotice = {
      category: 'steward_nudge',
      urgent: false,
      title: 'A watched source changed',
      line: 'Open Lares to review the change.',
      url: '#/',
      dedupeKey: key,
    };
    if (channel === 'feishu' && settings.channels.feishu.enabled) {
      const chat = this.resolveFeishuCredentials(owner).default_chat_id;
      if (chat) return this.deliverToFeishu(owner, 'watch.changed', chat, notice.line, key);
    }
    if (channel === 'webhook' && settings.channels.webhook.enabled) {
      return this.deliverToWebhook(owner, 'watch.changed', notice, key);
    }
    if (channel === 'web_push' && settings.channels.web_push.enabled) {
      return this.pushWebNotice(owner, 'watch.changed', {
        title: notice.title,
        body: notice.line,
        url: notice.url,
        tag: key,
      }, key);
    }
  }

  /**
   * 管家晨报多通道投递（chat 之外）。外部通道只发计数级摘要；
   * 返回全部投递明细（sent 才计入 Brief.channels）。
   */
  deliverBrief(
    owner: string,
    input: { brief_ref: string; day: string; counts: BriefCounts; bot_ref?: string },
  ): Promise<StoredDeliveryRecord[]> {
    return this.track(this.doDeliverBrief(owner, input));
  }

  private async doDeliverBrief(
    owner: string,
    input: { brief_ref: string; day: string; counts: BriefCounts; bot_ref?: string },
  ): Promise<StoredDeliveryRecord[]> {
    const records: StoredDeliveryRecord[] = [];
    const s = this.raw(owner);
    const feishuCreds = this.resolveFeishuCredentials(owner);
    const feishuActive = s.channels.feishu.enabled && Boolean(feishuCreds.app_id && feishuCreds.app_secret && feishuCreds.default_chat_id);
    const webhookActive = s.channels.webhook.enabled && Boolean(s.channels.webhook.url);
    const pushActive = s.channels.web_push.enabled && pushStore.list(owner).length > 0;
    if (!feishuActive && !webhookActive && !pushActive) return records;

    const gate = this.gateExternal(owner, 'steward_brief', false);
    const dedupeKey = `steward:brief:${input.day}:${input.brief_ref}`;
    const line = briefNoticeLine(input.counts);
    const notice: ExternalNotice = {
      category: 'steward_brief',
      urgent: false,
      title: '管家晨报已送达',
      line,
      counts: {
        open_todos: input.counts.open_todos,
        approvals_pending: input.counts.approvals_pending,
        overdue: input.counts.overdue,
        needs_you: input.counts.needs_you,
      },
      url: input.bot_ref ? `#/bots/bot/${encodeURIComponent(input.bot_ref)}` : '#/',
      dedupeKey,
    };

    if (!gate.allowed) {
      const mk = (channel: ChannelKind): StoredDeliveryRecord => ({
        delivery_id: rid(),
        owner_ref: owner,
        channel,
        event_type: 'steward.brief_delivered',
        dedupe_key: dedupeKey,
        status: gate.reason === 'device_locked' ? 'skipped' : 'suppressed',
        reason: gate.reason,
        created_at: this.now().toISOString(),
      });
      if (feishuActive) {
        const rec = mk('feishu');
        this.store.appendDelivery(rec);
        records.push(rec);
      }
      if (webhookActive) {
        const rec = mk('webhook');
        this.store.appendDelivery(rec);
        records.push(rec);
      }
      // 锁屏 / 熔断 / 静默统一阻断所有外部通道（含 web_push），留痕并返还给 Brief.delivery。
      if (pushActive) {
        const rec = mk('web_push');
        this.store.appendDelivery(rec);
        records.push(rec);
      }
      await this.store.settle();
      return records;
    }

    const jobs: Promise<unknown>[] = [];
    if (pushActive && this.claim(owner, 'web_push', dedupeKey)) {
      jobs.push(
        this.pushWebNotice(owner, 'steward.brief_delivered', { title: '今日晨报已送达', body: '打开查看', url: notice.url, tag: dedupeKey }, dedupeKey).then((r) => records.push(r)),
      );
    }
    if (feishuActive && this.claim(owner, 'feishu', dedupeKey)) {
      jobs.push(this.deliverToFeishu(owner, 'steward.brief_delivered', feishuCreds.default_chat_id!, line, dedupeKey).then((r) => records.push(r)));
    }
    if (webhookActive && this.claim(owner, 'webhook', dedupeKey)) {
      jobs.push(this.deliverToWebhook(owner, 'steward.brief_delivered', notice, dedupeKey).then((r) => records.push(r)));
    }
    await Promise.all(jobs);
    await this.store.settle();
    return records;
  }

  /** 管家提醒多通道投递（计数级摘要）。 */
  deliverNudge(
    owner: string,
    input: { count: number; dedupe_key: string; bot_ref?: string },
  ): Promise<StoredDeliveryRecord[]> {
    return this.track(this.doDeliverNudge(owner, input));
  }

  private async doDeliverNudge(
    owner: string,
    input: { count: number; dedupe_key: string; bot_ref?: string },
  ): Promise<StoredDeliveryRecord[]> {
    const records: StoredDeliveryRecord[] = [];
    const s = this.raw(owner);
    const feishuCreds = this.resolveFeishuCredentials(owner);
    const feishuActive = s.channels.feishu.enabled && Boolean(feishuCreds.app_id && feishuCreds.app_secret && feishuCreds.default_chat_id);
    const webhookActive = s.channels.webhook.enabled && Boolean(s.channels.webhook.url);
    const pushActive = s.channels.web_push.enabled && pushStore.list(owner).length > 0;
    if (!feishuActive && !webhookActive && !pushActive) return records;

    const gate = this.gateExternal(owner, 'steward_nudge', false);
    const line = `管家提醒：有 ${input.count} 件事需要你留意。`;
    const notice: ExternalNotice = {
      category: 'steward_nudge',
      urgent: false,
      title: '管家提醒',
      line,
      counts: { items: input.count },
      url: input.bot_ref ? `#/bots/bot/${encodeURIComponent(input.bot_ref)}` : '#/',
      dedupeKey: input.dedupe_key,
    };

    if (!gate.allowed) {
      const mk = (channel: ChannelKind): StoredDeliveryRecord => ({
        delivery_id: rid(),
        owner_ref: owner,
        channel,
        event_type: 'steward.nudge_sent',
        dedupe_key: input.dedupe_key,
        status: gate.reason === 'device_locked' ? 'skipped' : 'suppressed',
        reason: gate.reason,
        created_at: this.now().toISOString(),
      });
      if (feishuActive) {
        const rec = mk('feishu');
        this.store.appendDelivery(rec);
        records.push(rec);
      }
      if (webhookActive) {
        const rec = mk('webhook');
        this.store.appendDelivery(rec);
        records.push(rec);
      }
      // 锁屏时提醒同样跳过 web_push，但要留痕（与 feishu/webhook 一致）；其余抑制原因也留痕。
      if (pushActive) {
        const rec = mk('web_push');
        this.store.appendDelivery(rec);
        records.push(rec);
      }
      await this.store.settle();
      return records;
    }

    const jobs: Promise<unknown>[] = [];
    if (pushActive && this.claim(owner, 'web_push', input.dedupe_key)) {
      jobs.push(
        this.pushWebNotice(owner, 'steward.nudge_sent', { title: '管家提醒', body: '打开查看', url: notice.url, tag: `steward:nudge:${input.dedupe_key}` }, input.dedupe_key).then((r) => records.push(r)),
      );
    }
    if (feishuActive && this.claim(owner, 'feishu', input.dedupe_key)) {
      jobs.push(this.deliverToFeishu(owner, 'steward.nudge_sent', feishuCreds.default_chat_id!, line, input.dedupe_key).then((r) => records.push(r)));
    }
    if (webhookActive && this.claim(owner, 'webhook', input.dedupe_key)) {
      jobs.push(this.deliverToWebhook(owner, 'steward.nudge_sent', notice, input.dedupe_key).then((r) => records.push(r)));
    }
    await Promise.all(jobs);
    await this.store.settle();
    return records;
  }

  async flush(): Promise<void> {
    while (this.inflight.size) {
      await Promise.all([...this.inflight]);
    }
    await pushSender.flush();
    await this.store.settle();
  }

  // ------------------------------------------------------------ 测试投递 & 状态

  private formatTestResult(channel: ChannelKind, record: StoredDeliveryRecord): ChannelTestResult {
    let detail: string;
    if (channel === 'in_app') {
      detail = '应用内测试通知已写入。';
    } else if (channel === 'web_push') {
      detail = record.status === 'sent' ? 'Web Push 测试通知已发送。' : `Web Push 发送失败（${record.reason ?? 'error'}）。`;
    } else if (channel === 'feishu') {
      detail =
        record.status === 'sent'
          ? '飞书测试消息已发送。'
          : record.status === 'unknown'
            ? '飞书返回状态未知，请对账核实。'
            : `飞书发送失败（${record.reason ?? 'error'}）。`;
    } else {
      detail =
        record.status === 'sent'
          ? 'Webhook 测试通知已发送。'
          : record.status === 'unknown'
            ? 'Webhook 响应超时或上游 5xx，待核对。'
            : `Webhook 发送失败（${record.reason ?? 'error'}）。`;
    }
    return {
      ok: record.status === 'sent',
      channel,
      status: record.status,
      detail,
      delivery: record,
    };
  }

  private rememberTestReceipt(cacheKey: string, res: ChannelTestResult): void {
    this.testReceipts.delete(cacheKey);
    this.testReceipts.set(cacheKey, structuredClone(res));
    while (this.testReceipts.size > DEDUPE_LRU_CAP) {
      const oldest = this.testReceipts.keys().next().value;
      if (oldest === undefined) break;
      this.testReceipts.delete(oldest);
    }
  }

  async testChannel(
    owner: string,
    channel: ChannelKind,
    input: { chat_id?: string; text?: string; idempotency_key?: string } = {},
  ): Promise<ChannelTestResult> {
    this.control.assertWritable();
    const at = this.now().toISOString();
    const callerKey = input.idempotency_key?.trim() || undefined;
    const dedupeKey = callerKey ? `test:${callerKey}` : `test:${channel}:${this.now().getTime()}:${rid()}`;

    if (callerKey) {
      const cacheKey = `${owner}|${channel}|${callerKey}`;
      // Replay is deliberately before policy checks: an idempotency key returns the original receipt.
      const cached = this.testReceipts.get(cacheKey);
      if (cached) return structuredClone(cached);
      const persisted = await this.store.findTestDelivery(owner, channel, dedupeKey);
      if (persisted) {
        const replayed = this.formatTestResult(channel, persisted);
        this.rememberTestReceipt(cacheKey, replayed);
        return structuredClone(replayed);
      }
    }

    if (channel === 'in_app') {
      // in_app 也是通知通道：锁屏（隐私）、熔断、静默、开关都必须生效。
      if (this.control.store.killSwitches.notification) {
        this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'suppressed', reason: 'notification_kill_switch', created_at: at });
        await this.store.settle();
        throw new ControlPlaneApiError(409, 'notification_kill_switch', 'Notification kill-switch is active.', false, 'disable_kill_switch');
      }
      if (this.control.store.deviceLocked.get(owner)) {
        this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'skipped', reason: 'device_locked', created_at: at });
        await this.store.settle();
        throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before testing channels.', false, 'unlock_device');
      }
      if (this.inQuietHours(owner)) {
        this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'suppressed', reason: 'quiet_hours', created_at: at });
        await this.store.settle();
        throw new ControlPlaneApiError(409, 'quiet_hours', 'Channel is in quiet hours.', false, 'wait_or_disable_quiet_hours');
      }
      if (!this.raw(owner).channels.in_app.enabled) {
        this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'suppressed', reason: 'channel_disabled', created_at: at });
        await this.store.settle();
        throw new ControlPlaneApiError(409, 'channel_disabled', 'in_app channel is disabled.', false, 'enable_channel');
      }
    } else {
      // 顺序：门禁（锁屏/熔断/静默）> 配置是否齐全 > 通道开关。
      // 「未配置」比「已禁用」更根本：没有凭据时不应把原因报成开关关闭。
      const gate = this.gateExternal(owner, null, false);
      if (!gate.allowed) {
        const reason = gate.reason ?? 'channel_blocked';
        this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: reason === 'device_locked' ? 'skipped' : 'suppressed', reason, created_at: at });
        await this.store.settle();
        if (reason === 'device_locked') throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before testing external channels.', false, 'unlock_device');
        if (reason === 'notification_kill_switch') throw new ControlPlaneApiError(409, 'notification_kill_switch', 'Notification kill-switch is active.', false, 'disable_kill_switch');
        if (reason === 'quiet_hours') throw new ControlPlaneApiError(409, 'quiet_hours', 'Channel is in quiet hours.', false, 'wait_or_disable_quiet_hours');
        throw new ControlPlaneApiError(409, reason, `External channel test blocked (${reason}).`);
      }
      if (channel === 'feishu') {
        const creds = this.resolveFeishuCredentials(owner);
        if (!creds.app_id || !creds.app_secret || !(input.chat_id?.trim() || creds.default_chat_id)) {
          this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'suppressed', reason: 'channel_not_configured', created_at: at });
          await this.store.settle();
          throw new ControlPlaneApiError(409, 'channel_not_configured', 'Feishu app_id, app_secret and chat id are not configured.', false, 'configure_credentials');
        }
      } else if (channel === 'webhook') {
        if (!this.raw(owner).channels.webhook.url) {
          this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'suppressed', reason: 'channel_not_configured', created_at: at });
          await this.store.settle();
          throw new ControlPlaneApiError(409, 'channel_not_configured', 'Webhook URL is not configured.', false, 'configure_channel');
        }
      }
      const enabled = this.raw(owner).channels[channel].enabled;
      if (!enabled) {
        this.store.appendDelivery({ delivery_id: rid(), owner_ref: owner, channel, event_type: 'channel.test', dedupe_key: dedupeKey, status: 'suppressed', reason: 'channel_disabled', created_at: at });
        await this.store.settle();
        throw new ControlPlaneApiError(409, 'channel_disabled', `${channel} channel is disabled.`, false, 'enable_channel');
      }
    }

    if (callerKey) {
      const cacheKey = `${owner}|${channel}|${callerKey}`;
      const pending = this.testInflight.get(cacheKey);
      if (pending) return structuredClone(await pending);
      const runPromise = this.executeTestChannel(owner, channel, input, dedupeKey, at)
        .then((res) => { this.rememberTestReceipt(cacheKey, res); return res; })
        .finally(() => { this.testInflight.delete(cacheKey); });
      this.testInflight.set(cacheKey, runPromise);
      return structuredClone(await runPromise);
    }
    return this.executeTestChannel(owner, channel, input, dedupeKey, at);
  }

  private async executeTestChannel(
    owner: string,
    channel: ChannelKind,
    input: { chat_id?: string; text?: string; idempotency_key?: string },
    dedupeKey: string,
    at: string,
  ): Promise<ChannelTestResult> {
    if (channel === 'in_app') {
      const nid = `ntf_test_${rid()}`;
      this.control.store.notifications.set(nid, {
        notification_id: nid,
        owner_ref: owner,
        category: 'resident_result',
        severity: 'info',
        sensitivity: 'public',
        title: '应用内通道测试通知',
        full_summary: input.text?.trim() || '应用内通知通道工作正常。',
        redacted_preview: '应用内通道测试通知',
        url: '#/',
        created_at: at,
        allowed_actions: [],
        revision: 1,
        updated_at: at,
      });
      const record: StoredDeliveryRecord = {
        delivery_id: rid(),
        owner_ref: owner,
        channel: 'in_app',
        event_type: 'channel.test',
        dedupe_key: dedupeKey,
        status: 'sent',
        detail: '已写入应用内通知',
        created_at: at,
      };
      this.store.appendDelivery(record);
      await this.store.settle();
      return this.formatTestResult(channel, record);
    }

    if (channel === 'web_push') {
      if (!this.raw(owner).channels.web_push.enabled) {
        this.store.appendDelivery({
          delivery_id: rid(),
          owner_ref: owner,
          channel: 'web_push',
          event_type: 'channel.test',
          dedupe_key: dedupeKey,
          status: 'suppressed',
          reason: 'web_push_disabled',
          created_at: at,
        });
        await this.store.settle();
        throw new ControlPlaneApiError(409, 'web_push_disabled', 'Web Push channel is disabled.', false, 'enable_channel');
      }
      if (!pushStore.list(owner).length) {
        throw new ControlPlaneApiError(409, 'no_push_subscription', 'No push subscription is registered.', false, 'subscribe_first');
      }
      // 外部通道测试只允许固定探针文案，禁止任意用户文本外发
      const record = await this.pushWebNotice(owner, 'channel.test', { title: '测试通知', body: '推送已打开', url: '#/', tag: dedupeKey }, dedupeKey);
      await this.store.settle();
      return this.formatTestResult(channel, record);
    }

    if (channel === 'feishu') {
      const creds = this.resolveFeishuCredentials(owner);
      const chatId = input.chat_id?.trim() || creds.default_chat_id;
      if (!creds.app_id || !creds.app_secret) {
        throw new ControlPlaneApiError(409, 'channel_not_configured', 'Feishu app_id and app_secret are not configured.', false, 'configure_credentials');
      }
      if (!chatId) throw invalid('Feishu test delivery requires default_chat_id or chat_id.');
      // 外部通道测试只允许固定探针文案，禁止任意用户文本外发
      const record = await this.deliverToFeishu(owner, 'channel.test', chatId, FEISHU_TEST_PROBE_TEXT, dedupeKey);
      await this.store.settle();
      return this.formatTestResult(channel, record);
    }

    // webhook
    if (!this.raw(owner).channels.webhook.url) {
      throw new ControlPlaneApiError(409, 'channel_not_configured', 'Webhook URL is not configured.', false, 'configure_channel');
    }
    // 外部通道测试只允许固定探针文案，禁止任意用户文本外发
    const record = await this.deliverToWebhook(
      owner,
      'channel.test',
      {
        category: 'steward_brief',
        urgent: false,
        title: WEBHOOK_TEST_PROBE_TITLE,
        line: WEBHOOK_TEST_PROBE_LINE,
        url: '#/',
        dedupeKey,
      },
      dedupeKey,
    );
    await this.store.settle();
    return this.formatTestResult(channel, record);
  }

  listStatuses(owner: string): ChannelStatusItem[] {
    const view = this.getSettings(owner);
    const deliveries = this.store.deliveriesFor(owner);
    const cutoff = this.now().getTime() - 24 * 3600_000;
    const killBlocked = this.control.store.killSwitches.notification;
    const pushCount = pushStore.list(owner).length;

    const buildStats = (ch: string) => {
      const items = deliveries.filter((d) => d.channel === ch);
      const recent = items.filter((d) => Date.parse(d.created_at) >= cutoff);
      const last = items[items.length - 1];
      const lastOk = [...items].reverse().find((d) => d.status === 'sent');
      const lastErr = [...items].reverse().find((d) => d.status === 'failed' || d.status === 'unknown' || d.status === 'denied');
      return {
        lastAttemptAt: last?.created_at,
        lastDeliveredAt: lastOk?.created_at,
        lastErrorCode: lastErr?.reason,
        lastStatus: last?.status,
        stats_24h: {
          sent: recent.filter((d) => d.status === 'sent').length,
          failed: recent.filter((d) => d.status === 'failed' || d.status === 'denied').length,
          unknown: recent.filter((d) => d.status === 'unknown').length,
          skipped: recent.filter((d) => d.status === 'skipped' || d.status === 'suppressed').length,
        },
      };
    };

    const statusFor = (
      channel: ChannelKind,
      display_name: string,
      enabled: boolean,
      configured: boolean,
      readyDetail: string,
      setupDetail: string,
      meta?: Record<string, unknown>,
    ): ChannelStatusItem => {
      const st = buildStats(channel);
      let state: ChannelStatusState;
      let detail = readyDetail;
      if (killBlocked) {
        state = 'blocked';
        detail = '通知熔断开关已开启';
      } else if (!enabled) {
        state = 'disabled';
        detail = '通道已关闭';
      } else if (!configured) {
        state = 'needs_setup';
        detail = setupDetail;
      } else if (st.lastStatus === 'unknown') {
        state = 'degraded';
        detail = `最近一次投递结果未知（${st.lastErrorCode ?? 'reconcile_required'}）`;
      } else if (st.lastStatus === 'failed' || st.lastStatus === 'denied') {
        state = 'error';
        detail = `最近一次投递失败（${st.lastErrorCode ?? 'delivery_failed'}）`;
      } else {
        state = 'ready';
      }
      return {
        channel,
        display_name,
        enabled,
        configured,
        state,
        detail,
        ...(st.lastAttemptAt ? { last_attempt_at: st.lastAttemptAt } : {}),
        ...(st.lastDeliveredAt ? { last_delivered_at: st.lastDeliveredAt } : {}),
        ...(st.lastErrorCode ? { last_error_code: st.lastErrorCode } : {}),
        stats_24h: st.stats_24h,
        ...(meta ? { meta } : {}),
      };
    };

    return [
      statusFor('in_app', '应用内通知', view.channels.in_app.enabled, true, '应用内通知与收件箱实时可用', ''),
      statusFor('web_push', '浏览器 Web Push', view.channels.web_push.enabled, pushCount > 0, `已绑定 ${pushCount} 台设备订阅`, '尚未在当前账号绑定浏览器推送订阅', {
        subscription_count: pushCount,
      }),
      statusFor('feishu', '飞书机器人出站', view.channels.feishu.enabled, view.channels.feishu.ready, '飞书凭证与目标会话已就绪', '需配置 App ID、App Secret 与目标 Chat ID', {
        app_id_set: view.channels.feishu.app_id_set,
        app_secret_set: view.channels.feishu.app_secret_set,
        chat_id_set: Boolean(view.channels.feishu.default_chat_id),
        user_identity_set: view.channels.feishu.user_identity_set,
      }),
      statusFor('webhook', '签名 Webhook', view.channels.webhook.enabled, view.channels.webhook.ready, 'Webhook 回调地址已就绪', '需配置 Webhook 目标 URL', {
        url_set: view.channels.webhook.url_set,
        secret_set: view.channels.webhook.secret_set,
      }),
    ];
  }

  overview(owner: string, deliveryLimit = 30) {
    return {
      schema: CHANNELS_OVERVIEW_SCHEMA,
      settings: this.getSettings(owner),
      statuses: this.listStatuses(owner),
      recent_deliveries: this.store.listDeliveries(owner, deliveryLimit),
    };
  }
}

const services = new WeakMap<ControlPlane, ChannelGateway>();
const subscribed = new WeakSet<ControlPlane>();

/** 按 ControlPlane 实例缓存通道服务（禁止全局单例覆盖）。 */
export function channelsFor(control: ControlPlane): ChannelGateway {
  let svc = services.get(control);
  if (!svc) {
    svc = new ChannelGateway(control);
    services.set(control, svc);
  }
  return svc;
}

/**
 * 按实例挂载：订阅 store 事件（幂等），并把 push 策略注册到该实例的 store
 * （`attachPushSender(control.store)` 会带上策略；绝不改写 pushSender 全局回调）。
 */
export function attachChannels(control: ControlPlane): ChannelGateway {
  const svc = channelsFor(control);
  if (!subscribed.has(control)) {
    subscribed.add(control);
    control.store.subscribers.add(svc.onEvent);
    // push 策略注册到该实例的 store（attachPushSender 会读取）；绝不改写 pushSender 全局回调。
    registerPushPolicy(control.store, svc.pushPolicy());
  }
  return svc;
}

export { ChannelGateway as ChannelDeliveryService };
