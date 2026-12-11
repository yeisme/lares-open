import { approvalGuards, consumeCard, issueCard } from './approval-cards.js';
import { pinnedOutboundRequest } from './egress.js';
import { retryAfterMs } from './policy.js';
import { healthRecord } from './health.js';
import { denied, conflict } from './connector-types.js';
import { publicConnectorWebhook } from './connector-routes.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { ControlPlane, Event } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { ensureTelegramBridgeTables } from '../db/migrate.js';
import { assistantTelegramBridge } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { assetHubFor } from '../http/server.js';
import { errorResponse, jsonWithCors } from '../http/responses.js';
import { hiringFor } from '../hiring/index.js';
import { routinesFor } from '../routines/service.js';
import { stewardFor } from '../steward/service.js';
import { channelsFor } from './service.js';

export const TELEGRAM_BRIDGE_SCHEMA = 'lares.telegram_bridge.v1' as const;
export const TELEGRAM_PUSH_CATEGORIES = ['approval', 'steward_alert', 'budget', 'daily_brief'] as const;
export type TelegramPushCategory = (typeof TELEGRAM_PUSH_CATEGORIES)[number];

export const TELEGRAM_SUPPORTED_COMMANDS = ['/status', '/brief', '/approve', '/deny', '/ask'] as const;
const TELEGRAM_API_BASE = 'https://api.telegram.org';
const TELEGRAM_REQUEST_TIMEOUT_MS = 10_000;
const MAX_DELIVERIES_PER_OWNER = 100;
const ASK_REPLY_TTL_MS = 5 * 60 * 1000;
const ASK_REPLY_MAX_ENTRIES = 200;
const ASK_REPLY_MAX_CHARS = 3500;

export interface TelegramPollingRuntimeState {
  polling_active: boolean;
  last_poll_at: string | null;
  last_poll_error: string | null;
  last_update_id: number;
}

export type TelegramDeliveryStatus = 'sent' | 'failed' | 'unknown' | 'denied' | 'skipped' | 'suppressed';

export interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

export interface TelegramReplyMarkup {
  inline_keyboard: TelegramInlineButton[][];
}

export interface TelegramDeliveryRecord {
  delivery_id: string;
  owner_ref: string;
  direction: 'outbound' | 'inbound';
  category: TelegramPushCategory | 'test' | 'command' | 'callback';
  chat_id?: string;
  status: TelegramDeliveryStatus;
  reason?: string;
  reconcile_required?: boolean;
  retry_after_ms?: number;
  message_id?: number;
  detail?: string;
  created_at: string;
}

export interface TelegramBridgeStoredRow {
  owner_ref: string;
  enabled: boolean;
  bot_token: string;
  allowed_chat_ids: string[];
  webhook_secret: string;
  polling_enabled: boolean;
  quiet_hours_respect: boolean;
  push_categories: TelegramPushCategory[];
  deliveries: TelegramDeliveryRecord[];
  bot_username: string;
  revision: number;
  updated_at: string;
}

export interface TelegramBridgeSettingsView {
  schema: typeof TELEGRAM_BRIDGE_SCHEMA;
  enabled: boolean;
  has_token: boolean;
  token_tail: string | null;
  allowed_chat_ids: string[];
  has_webhook_secret: boolean;
  webhook_secret_tail: string | null;
  polling_enabled: boolean;
  quiet_hours_respect: boolean;
  push_categories: TelegramPushCategory[];
  bot_username: string | null;
  revision: number;
  updated_at: string;
}

export interface TelegramSendNoticeOptions {
  chatId?: string;
  urgent?: boolean;
  hardStop?: boolean;
  forceCategory?: boolean;
  approvalRef?: string;
  inlineKeyboard?: TelegramInlineButton[][];
  replyMarkup?: TelegramReplyMarkup;
}

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    chat?: { id?: number | string; type?: string };
    from?: { id?: number | string; username?: string };
    text?: string;
  };
  callback_query?: {
    id?: string;
    from?: { id?: number | string; username?: string };
    message?: {
      message_id?: number;
      chat?: { id?: number | string; type?: string };
    };
    data?: string;
  };
}

export interface TelegramInboundResult {
  ok: true;
  chat_id: string;
  command: 'status' | 'brief' | 'approve' | 'deny' | 'ask' | 'help';
  reply_text: string;
  target_ref?: string;
  target_kind?: 'steward_proposal' | 'chief_of_staff_plan' | 'approval' | 'proposal' | 'bot';
  bot_ref?: string;
  message_ref?: string;
  status_counts?: {
    pending_approvals: number;
    running_agents: number;
    asset_warnings: number;
    enabled_routines: number;
  };
  delivery?: TelegramDeliveryRecord;
}

export interface TelegramTestResult {
  ok: boolean;
  status: 'ok' | 'failed' | 'unknown';
  bot_username: string | null;
  chat_id: string;
  message_id?: number;
  reconcile_required?: boolean;
  error?: string;
  delivery: TelegramDeliveryRecord;
}

const rid = (prefix = 'tg') => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const invalid = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);

function maskSecret(secret?: string | null): string | null {
  const trimmed = typeof secret === 'string' ? secret.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '••••';
  return `…${trimmed.slice(-4)}`;
}

function safeSecretEqual(expected: string, provided: string | null | undefined): boolean {
  if (typeof provided !== 'string' || !provided) return false;
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(a, b);
}

const GENERIC_SECRET_RE =
  /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{12,}|bot\d+:[A-Za-z0-9_-]{16,})/g;
const KEY_VALUE_SECRET_RE = /(?:api[_-]?key|bot_token|webhook_secret|token|secret|password)\s*[:=]\s*[^\s,;]+/gi;

function redactSecrets(text: string, token?: string): string {
  let out = text.replace(GENERIC_SECRET_RE, '[REDACTED]').replace(KEY_VALUE_SECRET_RE, '[REDACTED]');
  const trimmed = token?.trim();
  if (trimmed) {
    out = out.split(trimmed).join('[REDACTED]');
  }
  return out;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    (timer as { unref?: () => void }).unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseJsonArray<T>(raw: unknown, fallback: T[]): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as T[]) : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function normalizeChatIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw invalid('allowed_chat_ids must be an array of chat IDs.');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') {
      throw invalid('allowed_chat_ids entries must be strings or numbers.');
    }
    const s = String(item).trim();
    if (!s) continue;
    if (s.length > 64 || !/^-?\d+$|^[a-zA-Z0-9_@.-]{1,64}$/.test(s)) {
      throw invalid(`Invalid chat_id in allowed_chat_ids: ${s}`);
    }
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  if (out.length > 64) throw invalid('allowed_chat_ids supports at most 64 entries.');
  return out;
}

function normalizePushCategories(raw: unknown): TelegramPushCategory[] {
  if (!Array.isArray(raw)) throw invalid('push_categories must be an array.');
  const seen = new Set<TelegramPushCategory>();
  const out: TelegramPushCategory[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !(TELEGRAM_PUSH_CATEGORIES as readonly string[]).includes(item)) {
      throw invalid(`Invalid push category: ${String(item)}`);
    }
    const cat = item as TelegramPushCategory;
    if (!seen.has(cat)) {
      seen.add(cat);
      out.push(cat);
    }
  }
  return out;
}

function defaultRow(owner: string, nowIso: string): TelegramBridgeStoredRow {
  return {
    owner_ref: owner,
    enabled: false,
    bot_token: '',
    allowed_chat_ids: [],
    webhook_secret: '',
    polling_enabled: false,
    quiet_hours_respect: true,
    push_categories: [...TELEGRAM_PUSH_CATEGORIES],
    deliveries: [],
    bot_username: '',
    revision: 0,
    updated_at: nowIso,
  };
}

export class TelegramBoardBridge {
  private rows = new Map<string, TelegramBridgeStoredRow>();
  private db?: AssistantDb;
  private queues = new Map<string, Promise<unknown>>();
  private pendingErrors: unknown[] = [];
  private runtimeStates = new Map<string, TelegramPollingRuntimeState>();
  private pollWorkers = new Map<string, { controller: AbortController; done: Promise<void>; token: string }>();
  private pendingAskReplies = new Map<string, { owner: string; botRef: string; chatId: string; requestedAt: number }>();
  private inflightRuntimeTasks = new Set<Promise<unknown>>();
  private runtimeActive = false;
  private defaultOwner?: string;
  private runtimeOpts = {
    enablePolling: true,
    pollTimeoutSec: 25,
    errorBackoffMs: 2000,
    maxBackoffMs: 60_000,
  };
  private eventListener?: (event: Event) => void;
  private assetProposalUnsub?: () => void;
  private readonly now: () => Date;
  private readonly apiBaseUrl: string;
  private fetchImpl?: typeof fetch;

  constructor(
    private readonly control: ControlPlane,
    opts: { fetchImpl?: typeof fetch; now?: () => Date; apiBaseUrl?: string } = {},
  ) {
    this.fetchImpl = opts.fetchImpl;
    this.now = opts.now ?? (() => new Date());
    this.apiBaseUrl = (opts.apiBaseUrl ?? TELEGRAM_API_BASE).replace(/\/+$/, '');
  }

  setFetchImpl(fetchImpl?: typeof fetch): void {
    this.fetchImpl = fetchImpl;
  }

  async attach(db: AssistantDb): Promise<void> {
    await ensureTelegramBridgeTables(db);
    await channelsFor(this.control).store.center.attach(db);
    this.db = db;
    const loaded = await db.select().from(assistantTelegramBridge);
    for (const r of loaded) {
      const chatIds = parseJsonArray<string>(r.allowedChatIdsJson, []).map((v) => String(v).trim()).filter(Boolean);
      const categories = parseJsonArray<string>(r.pushCategoriesJson, [...TELEGRAM_PUSH_CATEGORIES]).filter(
        (c): c is TelegramPushCategory => (TELEGRAM_PUSH_CATEGORIES as readonly string[]).includes(c),
      );
      const deliveries = parseJsonArray<TelegramDeliveryRecord>(r.deliveriesJson, []).slice(-MAX_DELIVERIES_PER_OWNER);
      this.rows.set(r.ownerRef, {
        owner_ref: r.ownerRef,
        enabled: r.enabled === 1,
        bot_token: r.botToken,
        allowed_chat_ids: chatIds,
        webhook_secret: r.webhookSecret,
        polling_enabled: r.pollingEnabled === 1,
        quiet_hours_respect: r.quietHoursRespect === 1,
        push_categories: categories,
        deliveries,
        bot_username: r.botUsername,
        revision: r.revision,
        updated_at: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
      });
    }
    if (this.runtimeActive) {
      this.syncAllPolling();
    }
  }

  reset(): void {
    this.runtimeActive = false;
    if (this.eventListener) {
      this.control.store.subscribers.delete(this.eventListener);
      this.eventListener = undefined;
    }
    if (this.assetProposalUnsub) {
      this.assetProposalUnsub();
      this.assetProposalUnsub = undefined;
    }
    for (const w of this.pollWorkers.values()) {
      w.controller.abort();
    }
    this.pollWorkers.clear();
    this.runtimeStates.clear();
    this.pendingAskReplies.clear();
    this.inflightRuntimeTasks.clear();
    this.rows.clear();
    this.db = undefined;
    this.queues.clear();
    this.pendingErrors = [];
  }

  async settle(): Promise<void> {
    while (this.inflightRuntimeTasks.size > 0 || this.queues.size > 0) {
      if (this.inflightRuntimeTasks.size > 0) {
        await Promise.allSettled([...this.inflightRuntimeTasks]);
      }
      if (this.queues.size > 0) {
        await Promise.all([...this.queues.values()]);
      }
    }
    if (this.pendingErrors.length > 0) {
      const first = this.pendingErrors.splice(0, this.pendingErrors.length)[0];
      throw first instanceof Error ? first : new Error(String(first));
    }
  }

  private persistRow(row: TelegramBridgeStoredRow): void {
    const copy = structuredClone(row);
    this.rows.set(row.owner_ref, copy);
    if (!this.db) return;
    const db = this.db;
    const owner = row.owner_ref;
    const prev = this.queues.get(owner) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        const now = new Date(copy.updated_at);
        const values = {
          ownerRef: owner,
          enabled: copy.enabled ? 1 : 0,
          botToken: copy.bot_token,
          allowedChatIdsJson: copy.allowed_chat_ids,
          webhookSecret: copy.webhook_secret,
          pollingEnabled: copy.polling_enabled ? 1 : 0,
          quietHoursRespect: copy.quiet_hours_respect ? 1 : 0,
          pushCategoriesJson: copy.push_categories,
          deliveriesJson: copy.deliveries.slice(-MAX_DELIVERIES_PER_OWNER),
          botUsername: copy.bot_username,
          revision: copy.revision,
          updatedAt: Number.isNaN(now.getTime()) ? new Date() : now,
        };
        await db
          .insert(assistantTelegramBridge)
          .values(values)
          .onConflictDoUpdate({
            target: assistantTelegramBridge.ownerRef,
            set: {
              enabled: values.enabled,
              botToken: values.botToken,
              allowedChatIdsJson: values.allowedChatIdsJson,
              webhookSecret: values.webhookSecret,
              pollingEnabled: values.pollingEnabled,
              quietHoursRespect: values.quietHoursRespect,
              pushCategoriesJson: values.pushCategoriesJson,
              deliveriesJson: values.deliveriesJson,
              botUsername: values.botUsername,
              revision: values.revision,
              updatedAt: values.updatedAt,
            },
          });
      })
      .catch((err) => {
        this.pendingErrors.push(err);
      });
    this.queues.set(owner, next);
    void next.finally(() => {
      if (this.queues.get(owner) === next) {
        this.queues.delete(owner);
      }
    });
  }

  private raw(owner: string): TelegramBridgeStoredRow {
    const existing = this.rows.get(owner);
    return existing ? structuredClone(existing) : defaultRow(owner, this.now().toISOString());
  }

  private toView(row: TelegramBridgeStoredRow): TelegramBridgeSettingsView {
    const hasToken = row.bot_token.trim().length > 0;
    const hasSecret = row.webhook_secret.trim().length > 0;
    return {
      schema: TELEGRAM_BRIDGE_SCHEMA,
      enabled: row.enabled,
      has_token: hasToken,
      token_tail: maskSecret(row.bot_token),
      allowed_chat_ids: [...row.allowed_chat_ids],
      has_webhook_secret: hasSecret,
      webhook_secret_tail: maskSecret(row.webhook_secret),
      polling_enabled: row.polling_enabled,
      quiet_hours_respect: row.quiet_hours_respect,
      push_categories: [...row.push_categories],
      bot_username: row.bot_username.trim() || null,
      revision: row.revision,
      updated_at: row.updated_at,
    };
  }

  getSettings(owner: string): TelegramBridgeSettingsView {
    return this.toView(this.raw(owner));
  }

  async connectorRecord(owner: string) {
    const settings = this.getSettings(owner);
    const blocked = await channelsFor(this.control).blockedEgress(owner, 'channel_telegram');
    const state = !settings.enabled ? 'disabled' : blocked ? blocked.reason
      : !settings.has_token || !settings.allowed_chat_ids.length ? 'unconfigured' : settings.bot_username ? 'ready' : 'unknown';
    const row = healthRecord({ id: 'channel_telegram', kind: 'telegram', name: 'Telegram Board', enabled: settings.enabled,
      status: state === 'ready' ? 'connected' : 'disconnected', config_summary: { bot_token_configured: settings.has_token },
      messages_24h: 0, routes: [] }, state, settings.updated_at);
    row.revision = settings.revision;
    if (blocked?.retry_after_ms) row.diagnostic.retry_after_ms = blocked.retry_after_ms;
    if (blocked?.reconcile_required) row.diagnostic.unknown_delivery_refs =
      (await channelsFor(this.control).store.center.read(owner).get('fence', row.id))?.unknown_delivery_refs;
    for (const d of this.listDeliveries(owner, MAX_DELIVERIES_PER_OWNER)) {
      if (Date.parse(d.created_at) < this.now().getTime() - 86_400_000) continue;
      if (d.status === 'sent') row.stats_24h[d.direction === 'inbound' ? 'received' : 'sent']++;
      if (d.status === 'failed' || d.status === 'unknown') row.stats_24h[d.status]++;
    }
    return row;
  }

  listDeliveries(owner: string, limit = 50): TelegramDeliveryRecord[] {
    const row = this.rows.get(owner);
    if (!row) return [];
    const n = Math.max(1, Math.min(MAX_DELIVERIES_PER_OWNER, Math.floor(limit) || 50));
    return row.deliveries.slice(-n).reverse().map((d) => structuredClone(d));
  }

  getRuntimeState(owner: string): TelegramPollingRuntimeState {
    const existing = this.runtimeStates.get(owner);
    return existing
      ? { ...existing }
      : {
          polling_active: false,
          last_poll_at: null,
          last_poll_error: null,
          last_update_id: 0,
        };
  }

  private ensureRuntimeState(owner: string): TelegramPollingRuntimeState {
    let st = this.runtimeStates.get(owner);
    if (!st) {
      st = {
        polling_active: false,
        last_poll_at: null,
        last_poll_error: null,
        last_update_id: 0,
      };
      this.runtimeStates.set(owner, st);
    }
    return st;
  }

  getOverview(owner: string, limit = 50) {
    const view = this.getSettings(owner);
    return {
      ...view,
      settings: view,
      deliveries: this.listDeliveries(owner, limit),
      supported_commands: [...TELEGRAM_SUPPORTED_COMMANDS],
      runtime: this.getRuntimeState(owner),
    };
  }

  updateSettings(owner: string, input: Record<string, unknown>): TelegramBridgeSettingsView {
    this.control.assertWritable();
    const cur = this.raw(owner);
    const next: TelegramBridgeStoredRow = {
      ...cur,
      revision: cur.revision + 1,
      updated_at: this.now().toISOString(),
    };

    if ('enabled' in input) {
      if (typeof input.enabled !== 'boolean') throw invalid('enabled must be a boolean.');
      next.enabled = input.enabled;
    }
    if ('polling_enabled' in input) {
      if (typeof input.polling_enabled !== 'boolean') throw invalid('polling_enabled must be a boolean.');
      next.polling_enabled = input.polling_enabled;
    }
    if ('quiet_hours_respect' in input) {
      if (typeof input.quiet_hours_respect !== 'boolean') throw invalid('quiet_hours_respect must be a boolean.');
      next.quiet_hours_respect = input.quiet_hours_respect;
    }
    if ('allowed_chat_ids' in input) {
      next.allowed_chat_ids = normalizeChatIds(input.allowed_chat_ids);
    }
    if ('push_categories' in input) {
      next.push_categories = normalizePushCategories(input.push_categories);
    }
    if ('bot_token' in input) {
      if (input.bot_token === null || input.bot_token === '') {
        next.bot_token = '';
        next.bot_username = '';
      } else if (typeof input.bot_token === 'string') {
        const trimmed = input.bot_token.trim();
        if (trimmed.length > 512) throw invalid('bot_token is too long.');
        if (trimmed !== next.bot_token) {
          next.bot_token = trimmed;
          next.bot_username = '';
        }
      } else {
        throw invalid('bot_token must be a string or null.');
      }
    }
    if ('webhook_secret' in input) {
      if (input.webhook_secret === null || input.webhook_secret === '') {
        next.webhook_secret = '';
      } else if (typeof input.webhook_secret === 'string') {
        const trimmed = input.webhook_secret.trim();
        if (trimmed.length > 256) throw invalid('webhook_secret is too long.');
        if (!/^[A-Za-z0-9_-]*$/.test(trimmed)) {
          throw invalid('webhook_secret may only contain A-Z, a-z, 0-9, _ and -.');
        }
        next.webhook_secret = trimmed;
      } else {
        throw invalid('webhook_secret must be a string or null.');
      }
    }

    this.persistRow(next);
    this.control.store.emit(
      'telegram.settings_updated',
      owner,
      { owner_ref: owner },
      {
        enabled: next.enabled,
        has_token: Boolean(next.bot_token),
        allowed_chat_count: next.allowed_chat_ids.length,
        has_webhook_secret: Boolean(next.webhook_secret),
        polling_enabled: next.polling_enabled,
        quiet_hours_respect: next.quiet_hours_respect,
        push_categories: next.push_categories,
      },
      next.revision,
    );
    if (this.runtimeActive) {
      this.syncPollingForOwner(owner);
    }
    return this.toView(next);
  }

  private recordDelivery(owner: string, record: TelegramDeliveryRecord): TelegramDeliveryRecord {
    const cur = this.raw(owner);
    const deliveries = [...cur.deliveries, structuredClone(record)].slice(-MAX_DELIVERIES_PER_OWNER);
    this.persistRow({ ...cur, deliveries });
    return record;
  }

  private emitAudit(
    owner: string,
    eventType: string,
    aggregateRef: string,
    data: Record<string, unknown>,
  ): void {
    this.control.store.emit(eventType, aggregateRef, { owner_ref: owner }, data);
  }

  private async callTelegramApi<T = Record<string, unknown>>(
    token: string,
    method: string,
    body?: Record<string, unknown>,
    fetchOverride?: typeof fetch,
    signal?: AbortSignal,
    timeoutMs = TELEGRAM_REQUEST_TIMEOUT_MS,
  ): Promise<{ kind: 'ok'; result: T } | { kind: 'http_error'; status: number; message: string; retry_after_ms?: number } | { kind: 'unknown'; reason: string }> {
    const testFetch = fetchOverride ?? this.fetchImpl;
    const url = `${this.apiBaseUrl}/bot${token}/${method}`;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    try {
      const init: RequestInit = {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json; charset=utf-8' } : undefined,
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: combinedSignal,
      };
      const res = testFetch ? await testFetch(url, init) : await pinnedOutboundRequest(url, init);
      if (res.status >= 500) {
        return { kind: 'unknown', reason: `telegram_http_${res.status}` };
      }
      const parsed = (await res.json().catch(() => undefined)) as
        | { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }
        | undefined;
      if (!res.ok || (parsed && parsed.ok === false)) {
        const errCode = parsed?.error_code ?? res.status;
        if (errCode >= 500) {
          return { kind: 'unknown', reason: `telegram_http_${errCode}` };
        }
        return {
          kind: 'http_error',
          status: errCode,
          ...(errCode === 429 ? { retry_after_ms: typeof parsed?.parameters?.retry_after === 'number' && parsed.parameters.retry_after > 0
            ? parsed.parameters.retry_after * 1000 : retryAfterMs(res.headers) } : {}),
          message: parsed?.description ?? `Telegram API returned HTTP ${res.status}`,
        };
      }
      return { kind: 'ok', result: (parsed?.result ?? {}) as T };
    } catch (err) {
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      return { kind: 'unknown', reason: isAbort ? 'telegram_network_timeout' : 'telegram_network_error' };
    }
  }

  private async dispatchSendMessage(
    owner: string,
    token: string,
    chatId: string,
    text: string,
    category: TelegramDeliveryRecord['category'],
    replyMarkup?: TelegramReplyMarkup,
    fetchOverride?: typeof fetch,
  ): Promise<TelegramDeliveryRecord> {
    const at = this.now().toISOString();
    const gateway = channelsFor(this.control);
    const blocked = await gateway.blockedEgress(owner, 'channel_telegram');
    if (blocked) return this.recordDelivery(owner, { delivery_id: rid('tg_dlv'), owner_ref: owner, direction: 'outbound',
      category, chat_id: chatId, status: 'suppressed', ...blocked, created_at: at });
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text: text.slice(0, 4000),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    };
    const apiRes = await this.callTelegramApi<{ message_id?: number }>(token, 'sendMessage', payload, fetchOverride);
    if (apiRes.kind === 'ok') {
      const rec: TelegramDeliveryRecord = {
        delivery_id: rid('tg_dlv'),
        owner_ref: owner,
        direction: 'outbound',
        category,
        chat_id: chatId,
        status: 'sent',
        ...(typeof apiRes.result?.message_id === 'number' ? { message_id: apiRes.result.message_id } : {}),
        detail: text.slice(0, 120),
        created_at: at,
      };
      this.recordDelivery(owner, rec);
      this.emitAudit(owner, 'telegram.delivery_sent', rec.delivery_id, {
        category,
        chat_id: chatId,
        status: 'sent',
        ...(rec.message_id !== undefined ? { message_id: rec.message_id } : {}),
      });
      return rec;
    }
    if (apiRes.kind === 'unknown') {
      // Never blind retry on 5xx or network timeout: map to unknown + reconcile_required.
      const rec: TelegramDeliveryRecord = {
        delivery_id: rid('tg_dlv'),
        owner_ref: owner,
        direction: 'outbound',
        category,
        chat_id: chatId,
        status: 'unknown',
        reason: apiRes.reason,
        reconcile_required: true,
        detail: text.slice(0, 120),
        created_at: at,
      };
      this.recordDelivery(owner, rec);
      await gateway.fenceEgress(owner, 'channel_telegram', rec.delivery_id);
      this.emitAudit(owner, 'telegram.delivery_unknown', rec.delivery_id, {
        category,
        chat_id: chatId,
        status: 'unknown',
        reason: apiRes.reason,
        reconcile_required: true,
      });
      return rec;
    }
    const rec: TelegramDeliveryRecord = {
      delivery_id: rid('tg_dlv'),
      owner_ref: owner,
      direction: 'outbound',
      category,
      chat_id: chatId,
      status: 'failed',
      reason: apiRes.status === 429 ? 'rate_limited' : `telegram_http_${apiRes.status}`,
      ...(apiRes.retry_after_ms ? { retry_after_ms: apiRes.retry_after_ms } : {}),
      detail: apiRes.message.slice(0, 160),
      created_at: at,
    };
    this.recordDelivery(owner, rec);
    await gateway.fenceEgress(owner, 'channel_telegram', undefined, apiRes.retry_after_ms);
    this.emitAudit(owner, 'telegram.delivery_failed', rec.delivery_id, {
      category,
      chat_id: chatId,
      status: 'failed',
      reason: rec.reason,
    });
    return rec;
  }

  /**
   * Outbound notice push (fail-closed on deviceLocked, respects quiet hours unless urgent Hard-Stop,
   * maps 5xx/network timeout to `unknown` + `reconcile_required: true` with zero blind retry).
   */
  async sendTelegramNotice(
    owner: string,
    category: TelegramPushCategory,
    summaryText: string,
    opts: TelegramSendNoticeOptions = {},
  ): Promise<TelegramDeliveryRecord> {
    const at = this.now().toISOString();
    const row = this.raw(owner);

    const recordSkipped = (status: 'skipped' | 'suppressed' | 'denied', reason: string, chatId?: string): TelegramDeliveryRecord => {
      const rec: TelegramDeliveryRecord = {
        delivery_id: rid('tg_dlv'),
        owner_ref: owner,
        direction: 'outbound',
        category,
        ...(chatId ? { chat_id: chatId } : {}),
        status,
        reason,
        created_at: at,
      };
      this.recordDelivery(owner, rec);
      this.emitAudit(owner, `telegram.delivery_${status}`, rec.delivery_id, {
        category,
        status,
        reason,
        ...(chatId ? { chat_id: chatId } : {}),
      });
      return rec;
    };

    if (this.control.store.deviceLocked.get(owner)) {
      return recordSkipped('skipped', 'device_locked');
    }
    if (this.control.store.killSwitches.notification) {
      return recordSkipped('suppressed', 'notification_kill_switch');
    }
    if (!row.enabled) {
      return recordSkipped('suppressed', 'channel_disabled');
    }
    if (!row.bot_token.trim()) {
      return recordSkipped('suppressed', 'missing_bot_token');
    }
    if (row.allowed_chat_ids.length === 0) {
      return recordSkipped('suppressed', 'no_allowed_chat_ids');
    }
    if (!opts.forceCategory && !row.push_categories.includes(category)) {
      return recordSkipped('suppressed', `category_disabled:${category}`);
    }

    if (opts.chatId !== undefined && !row.allowed_chat_ids.includes(String(opts.chatId))) {
      return recordSkipped('denied', 'chat_not_allowed', String(opts.chatId));
    }

    const isUrgentHardStop = Boolean(opts.urgent || opts.hardStop);
    if (row.quiet_hours_respect && !isUrgentHardStop && channelsFor(this.control).inQuietHours(owner, this.now())) {
      return recordSkipped('suppressed', 'quiet_hours');
    }

    const targets = opts.chatId ? [String(opts.chatId)] : row.allowed_chat_ids;
    const results: TelegramDeliveryRecord[] = [];
    for (const chatId of targets) {
      let markup = opts.replyMarkup ?? (opts.inlineKeyboard ? { inline_keyboard: opts.inlineKeyboard } : undefined);
      if (!markup && opts.approvalRef && /^[1-9]\d*$/.test(chatId)) {
        const buttons = await this.approvalButtons(owner, chatId, opts.approvalRef);
        markup = { inline_keyboard: [[{ text: '批准 Approve', callback_data: buttons.approve }, { text: '拒绝 Deny', callback_data: buttons.deny }]] };
      }
      results.push(await this.dispatchSendMessage(owner, row.bot_token, chatId, summaryText, category, markup));
    }
    const unknownRec = results.find((r) => r.status === 'unknown');
    if (unknownRec) return unknownRec;
    const sentRec = results.find((r) => r.status === 'sent');
    return sentRec ?? results[0]!;
  }

  async testConnection(
    owner: string,
    opts: { chatId?: string; text?: string; fetchImpl?: typeof fetch } = {},
  ): Promise<TelegramTestResult> {
    this.control.assertWritable();
    const at = this.now().toISOString();
    const row = this.raw(owner);

    if (this.control.store.deviceLocked.get(owner)) {
      const rec: TelegramDeliveryRecord = {
        delivery_id: rid('tg_dlv'),
        owner_ref: owner,
        direction: 'outbound',
        category: 'test',
        status: 'skipped',
        reason: 'device_locked',
        created_at: at,
      };
      this.recordDelivery(owner, rec);
      this.emitAudit(owner, 'telegram.delivery_skipped', rec.delivery_id, {
        category: 'test',
        status: 'skipped',
        reason: 'device_locked',
      });
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before testing Telegram bridge.', false, 'unlock_device');
    }

    if (!row.bot_token.trim()) {
      throw new ControlPlaneApiError(400, 'channel_not_configured', 'Telegram bot_token is not configured.', false, 'configure_token');
    }
    if (row.allowed_chat_ids.length === 0) {
      throw new ControlPlaneApiError(400, 'channel_not_configured', 'At least one allowed_chat_id is required.', false, 'configure_chat_ids');
    }

    const targetChatId = opts.chatId?.trim() || row.allowed_chat_ids[0]!;
    if (!row.allowed_chat_ids.includes(targetChatId)) {
      throw new ControlPlaneApiError(403, 'chat_not_allowed', 'Target chat_id is not in allowed_chat_ids.');
    }

    const meRes = await this.callTelegramApi<{ username?: string; first_name?: string }>(
      row.bot_token,
      'getMe',
      undefined,
      opts.fetchImpl,
    );

    if (meRes.kind === 'unknown') {
      const rec = this.recordDelivery(owner, {
        delivery_id: rid('tg_dlv'),
        owner_ref: owner,
        direction: 'outbound',
        category: 'test',
        chat_id: targetChatId,
        status: 'unknown',
        reason: meRes.reason,
        reconcile_required: true,
        created_at: at,
      });
      return {
        ok: false,
        status: 'unknown',
        bot_username: row.bot_username.trim() || null,
        chat_id: targetChatId,
        reconcile_required: true,
        error: `getMe failed (${meRes.reason}); reconcile required.`,
        delivery: rec,
      };
    }

    if (meRes.kind === 'http_error') {
      const rec = this.recordDelivery(owner, {
        delivery_id: rid('tg_dlv'),
        owner_ref: owner,
        direction: 'outbound',
        category: 'test',
        chat_id: targetChatId,
        status: 'failed',
        reason: `telegram_http_${meRes.status}`,
        detail: meRes.message.slice(0, 160),
        created_at: at,
      });
      return {
        ok: false,
        status: 'failed',
        bot_username: row.bot_username.trim() || null,
        chat_id: targetChatId,
        error: meRes.message,
        delivery: rec,
      };
    }

    const botUsername = typeof meRes.result?.username === 'string' && meRes.result.username.trim()
      ? meRes.result.username.trim()
      : row.bot_username.trim();
    if (botUsername && botUsername !== row.bot_username) {
      const latest = this.raw(owner);
      this.persistRow({ ...latest, bot_username: botUsername, updated_at: this.now().toISOString() });
    }

    const testText =
      opts.text?.trim() ||
      `Lares 远程董事会连接测试成功${botUsername ? ` (@${botUsername})` : ''}。\n支持命令：/status /brief /approve /deny /ask`;
    const sendRec = await this.dispatchSendMessage(
      owner,
      row.bot_token,
      targetChatId,
      testText,
      'test',
      undefined,
      opts.fetchImpl,
    );

    if (sendRec.status === 'sent') {
      return {
        ok: true,
        status: 'ok',
        bot_username: botUsername || null,
        chat_id: targetChatId,
        ...(sendRec.message_id !== undefined ? { message_id: sendRec.message_id } : {}),
        delivery: sendRec,
      };
    }

    return {
      ok: false,
      status: sendRec.status === 'unknown' ? 'unknown' : 'failed',
      bot_username: botUsername || null,
      chat_id: targetChatId,
      ...(sendRec.reconcile_required ? { reconcile_required: true } : {}),
      error: sendRec.detail || sendRec.reason || 'Telegram test sendMessage failed.',
      delivery: sendRec,
    };
  }

  private computeStatusCounts(owner: string) {
    const runApprovals = [...this.control.store.approvals.values()].filter(
      (a) => a.owner_ref === owner && a.status === 'pending',
    ).length;
    const stewardProposals = assetHubFor(this.control).steward.listProposals(owner, {
      status: 'pending_approval',
      limit: 200,
    }).total;
    const pendingPlans = [...hiringFor(this.control).store.plans.values()].filter(
      (p) => p.owner_ref === owner && p.draft.status === 'pending_board_approval',
    ).length;
    const legacyProposals = this.control.listProposals(owner, 'pending').length;
    const pending_approvals = runApprovals + stewardProposals + pendingPlans + legacyProposals;

    const running_agents = [...this.control.store.runs.values()].filter(
      (r) => r.owner_ref === owner && (r.status === 'running' || r.status === 'accepted'),
    ).length;

    const assetRecords = assetHubFor(this.control).registry.listRecords(owner, { limit: 200, offset: 0 }).items;
    const asset_warnings = assetRecords.filter((r) => r.health_state !== 'healthy').length;

    const enabled_routines = routinesFor(this.control).list(owner, { state: 'active' }).total;

    return { pending_approvals, running_agents, asset_warnings, enabled_routines };
  }

  private buildLiveBrief(owner: string): string {
    const steward = stewardFor(this.control);
    const settings = steward.settings(owner);
    const facts = steward.facts(owner);
    if (this.control.store.deviceLocked.get(owner)) {
      return `已锁屏：当前待办 ${facts.open_todos} 项，待审批 ${facts.approvals_pending} 项（详情已保护）。`;
    }
    const base = steward.templateBrief(facts, settings.timezone, this.now());
    const assetRecords = assetHubFor(this.control).registry.listRecords(owner, { limit: 200, offset: 0 }).items;
    const warnings = assetRecords.filter((r) => r.health_state !== 'healthy').length;
    return warnings > 0 ? `${base}\n资产巡检提醒：${warnings} 项资产处于告警/异常状态。` : base;
  }

  private resolvePrimaryBotRef(owner: string): string {
    const hiring = hiringFor(this.control);
    for (const emp of hiring.store.employees.values()) {
      if (emp.owner_ref === owner && emp.employee_status === 'active' && emp.role_id === 'role_chief_of_staff') {
        const b = this.control.store.bots.get(emp.bot_ref);
        if (b && b.owner_ref === owner && !b.archived_at) return b.bot_ref;
      }
    }
    const stewardBot = stewardFor(this.control).stewardBotRef(owner);
    if (stewardBot) {
      const b = this.control.store.bots.get(stewardBot);
      if (b && !b.archived_at) return b.bot_ref;
    }
    const bots = [...this.control.store.bots.values()].filter((b) => b.owner_ref === owner && !b.archived_at);
    const primary =
      bots.find((b) => b.job === 'chief_of_staff') ??
      bots[0];
    if (primary) return primary.bot_ref;
    return stewardFor(this.control).ensureStewardBot(owner);
  }

  async approvalButtons(owner: string, chatId: string, ref: string) {
    const row = this.raw(owner);
    if (!row.enabled || !row.allowed_chat_ids.includes(chatId) || !/^[1-9]\d*$/.test(chatId)) throw denied();
    const guards = approvalGuards(this.control, owner, ref);
    return channelsFor(this.control).store.center.write(owner, rows => issueCard(rows, row.bot_token, {
      connector_id: 'telegram_board', thread: chatId, actor: chatId, ref, ...guards,
      revision: this.control.store.approvals.get(ref)?.revision,
      expected_digest: guards.expected_digest ?? this.proposalDigest(owner, ref),
    }, this.now().getTime()));
  }

  private proposalDigest(owner: string, ref: string) {
    const plan = hiringFor(this.control).store.plans.get(ref);
    if (plan?.owner_ref === owner) return plan.draft.approval_digest;
    const proposal = this.control.store.proposals.get(ref);
    if (proposal?.owner_ref === owner) return String(proposal.revision);
    try { return assetHubFor(this.control).steward.getProposal(owner, ref).proposal_digest; } catch { return undefined; }
  }

  private async decideTarget(
    owner: string,
    action: 'approve' | 'deny',
    ref: string,
    reason?: string,
  ): Promise<{
    reply_text: string;
    target_kind: 'steward_proposal' | 'chief_of_staff_plan' | 'approval' | 'proposal';
  }> {
    if (!ref) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Target ref is required.');
    }

    // 1. Steward CleanupProposal (via AssetHub StewardPatrolService, using stored proposal_digest)
    const hub = assetHubFor(this.control);
    let stewardProposal: ReturnType<typeof hub.steward.getProposal> | undefined;
    try {
      stewardProposal = hub.steward.getProposal(owner, ref, this.now().toISOString());
    } catch {
      stewardProposal = undefined;
    }
    if (stewardProposal) {
      const decided = await hub.steward.decideProposal(
        owner,
        ref,
        {
          decision: action === 'approve' ? 'approve' : 'reject',
          proposal_digest: stewardProposal.proposal_digest,
          ...(reason ? { note: reason } : {}),
        },
        owner,
        this.now().toISOString(),
      );
      await hub.persistence.settle();
      const verb = action === 'approve' ? '已批准' : '已拒绝';
      return {
        target_kind: 'steward_proposal',
        reply_text: `${verb} Steward 清理提案 ${decided.proposal_ref}（状态：${decided.status}）${reason ? `，原因：${reason}` : ''}。`,
      };
    }

    // 2. Chief of Staff Intent Contract Plan Draft (using stored approval_digest)
    const hiring = hiringFor(this.control);
    const planRec = hiring.store.plans.get(ref);
    if (planRec && planRec.owner_ref === owner) {
      if (action === 'approve') {
        const approved = hiring.org.approveChiefOfStaffPlan(owner, ref, planRec.draft.approval_digest);
        return {
          target_kind: 'chief_of_staff_plan',
          reply_text: `已批准参谋长计划 ${approved.plan.plan_ref}：已落地 ${approved.created_routines.length} 个例行任务与 ${approved.created_playbooks.length} 个剧本。`,
        };
      }
      const rejected = hiring.org.rejectChiefOfStaffPlan(owner, ref);
      return {
        target_kind: 'chief_of_staff_plan',
        reply_text: `已拒绝参谋长计划 ${rejected.plan_ref}${reason ? `，反馈：${reason}` : ''}。`,
      };
    }

    // 3. Run / ActionIntent Approval
    const approval = this.control.store.approvals.get(ref);
    if (approval && approval.owner_ref === owner) {
      const guards = action === 'approve' ? approvalGuards(this.control, owner, ref) : undefined;
      const decided = this.control.decideApproval(
        owner,
        ref,
        action === 'approve' ? 'approved' : 'denied',
        reason,
        guards,
      );
      if (!decided) {
        throw new ControlPlaneApiError(409, 'resource_terminal', `Approval ${ref} is no longer pending.`);
      }
      const verb = action === 'approve' ? '已批准' : '已拒绝';
      return {
        target_kind: 'approval',
        reply_text: `${verb}审批 ${decided.ref}（Run: ${decided.run_ref}，状态：${decided.status}）${reason ? `，反馈：${reason}` : ''}。`,
      };
    }

    // 4. Legacy control-plane proposal fallback
    const legacy = this.control.store.proposals.get(ref);
    if (legacy && legacy.owner_ref === owner) {
      const optionId = legacy.options.find((o) => o.recommended)?.option_id ?? legacy.options[0]?.option_id;
      const res = await this.control.decideProposal(
        owner,
        ref,
        action === 'approve'
          ? { kind: 'accept', option_id: optionId }
          : { kind: 'reject', reason: reason || 'Denied via Telegram Board' },
        `tg:${ref}:${action}:${this.now().getTime()}`,
        String(legacy.revision),
      );
      return {
        target_kind: 'proposal',
        reply_text: `${action === 'approve' ? '已批准' : '已拒绝'}提案 ${res.proposal.proposal_ref}（状态：${res.proposal.status}）。`,
      };
    }

    throw new ControlPlaneApiError(404, 'not_found', `No matching pending approval or proposal found for "${ref}".`);
  }

  private trackRuntimeTask(promise: Promise<unknown>): void {
    this.inflightRuntimeTasks.add(promise);
    void promise
      .catch(() => undefined)
      .finally(() => {
        this.inflightRuntimeTasks.delete(promise);
      });
  }

  private recordPendingAskReply(owner: string, botRef: string, chatId: string): void {
    const nowMs = this.now().getTime();
    if (this.pendingAskReplies.size >= ASK_REPLY_MAX_ENTRIES) {
      for (const [k, entry] of this.pendingAskReplies.entries()) {
        if (nowMs - entry.requestedAt > ASK_REPLY_TTL_MS) {
          this.pendingAskReplies.delete(k);
        }
      }
      while (this.pendingAskReplies.size >= ASK_REPLY_MAX_ENTRIES) {
        const oldestKey = this.pendingAskReplies.keys().next().value;
        if (oldestKey === undefined) break;
        this.pendingAskReplies.delete(oldestKey);
      }
    }
    const key = `${owner}:${botRef}`;
    this.pendingAskReplies.delete(key);
    this.pendingAskReplies.set(key, { owner, botRef, chatId, requestedAt: nowMs });
  }

  private handleStoreEvent(event: Event): void {
    const owner = event.correlation?.owner_ref || this.defaultOwner;
    if (!owner) return;
    const row = this.rows.get(owner);
    if (!row || !row.enabled || !row.bot_token.trim() || row.allowed_chat_ids.length === 0) {
      return;
    }

    switch (event.event_type) {
      case 'approval.created': {
        const approval = this.control.store.approvals.get(event.aggregate_ref);
        const label =
          typeof event.data.kind === 'string' && event.data.kind
            ? event.data.kind
            : approval?.subagent_label ||
              (event.correlation?.run_ref ? `Run ${event.correlation.run_ref}` : '高风险操作');
        const summary = redactSecrets(`待审批：${label}（${event.aggregate_ref}）`, row.bot_token).slice(0, 1000);
        this.trackRuntimeTask(
          this.sendTelegramNotice(owner, 'approval', summary, { approvalRef: event.aggregate_ref }),
        );
        break;
      }

      case 'budget.warning':
      case 'budget.paused': {
        const isPaused = event.event_type === 'budget.paused';
        const scope = event.data.scope as { kind?: string; ref?: string } | undefined;
        const scopeLabel = scope?.kind && scope?.ref ? `${scope.kind}:${scope.ref}` : event.aggregate_ref;
        const rawSummary = isPaused
          ? `预算硬停止：${scopeLabel} 已达到运行上限并自动暂停。`
          : `预算预警：${scopeLabel} 运行预算接近上限，请留意。`;
        const summary = redactSecrets(rawSummary, row.bot_token).slice(0, 1000);
        this.trackRuntimeTask(
          this.sendTelegramNotice(owner, 'budget', summary, { urgent: isPaused, hardStop: isPaused }),
        );
        break;
      }

      case 'asset_steward.proposal_created': {
        const proposalRef =
          (typeof event.data.proposal_ref === 'string' && event.data.proposal_ref) || event.aggregate_ref;
        const title = typeof event.data.title === 'string' && event.data.title ? event.data.title : proposalRef;
        const severity =
          typeof event.data.severity === 'string' && event.data.severity ? ` [${event.data.severity}]` : '';
        const summary = redactSecrets(`管家清理提案：${title}${severity}（${proposalRef}）`, row.bot_token).slice(0, 1000);
        this.trackRuntimeTask(
          this.sendTelegramNotice(
            owner,
            'steward_alert',
            summary,
            proposalRef ? { approvalRef: proposalRef } : {},
          ),
        );
        break;
      }

      case 'steward.alert': {
        const proposalRef =
          typeof event.data.proposal_ref === 'string' && event.data.proposal_ref
            ? event.data.proposal_ref
            : undefined;
        const rawMsg =
          typeof event.data.summary === 'string' && event.data.summary
            ? event.data.summary
            : typeof event.data.title === 'string' && event.data.title
              ? event.data.title
              : event.aggregate_ref;
        const prefixed = rawMsg.startsWith('提醒') || rawMsg.startsWith('管家') ? rawMsg : `管家告警：${rawMsg}`;
        const summary = redactSecrets(prefixed, row.bot_token).slice(0, 1000);
        this.trackRuntimeTask(
          this.sendTelegramNotice(
            owner,
            'steward_alert',
            summary,
            proposalRef ? { approvalRef: proposalRef } : {},
          ),
        );
        break;
      }

      case 'steward.daily_brief_sent': {
        const rawSummary =
          typeof event.data.summary === 'string' && event.data.summary
            ? event.data.summary
            : '每日简报已生成';
        const summary = redactSecrets(rawSummary, row.bot_token).slice(0, 1500);
        this.trackRuntimeTask(this.sendTelegramNotice(owner, 'daily_brief', summary));
        break;
      }

      case 'chat.message_posted': {
        if (event.data.author_kind !== 'bot') break;
        if (event.data.thread_kind !== undefined && event.data.thread_kind !== 'bot') break;
        if (event.data.silent_push === true) break;
        const botRef =
          (typeof event.correlation?.bot_ref === 'string' && event.correlation.bot_ref) || event.aggregate_ref;
        if (!botRef) break;
        const key = `${owner}:${botRef}`;
        const pending = this.pendingAskReplies.get(key);
        if (!pending) break;
        this.pendingAskReplies.delete(key);
        if (this.now().getTime() - pending.requestedAt > ASK_REPLY_TTL_MS) break;
        if (!row.allowed_chat_ids.includes(pending.chatId)) break;

        if (this.control.store.deviceLocked.get(owner)) {
          const rec: TelegramDeliveryRecord = {
            delivery_id: rid('tg_dlv'),
            owner_ref: owner,
            direction: 'outbound',
            category: 'command',
            chat_id: pending.chatId,
            status: 'skipped',
            reason: 'device_locked',
            created_at: this.now().toISOString(),
          };
          this.recordDelivery(owner, rec);
          this.emitAudit(owner, 'telegram.delivery_skipped', rec.delivery_id, {
            category: 'command',
            chat_id: pending.chatId,
            status: 'skipped',
            reason: 'device_locked',
          });
          break;
        }

        const messages = this.control.store.chatMessages.get(`bot:${botRef}`) ?? [];
        const msgRef = typeof event.data.message_ref === 'string' ? event.data.message_ref : undefined;
        const msg =
          (msgRef ? messages.find((m) => m.message_ref === msgRef) : undefined) ??
          [...messages].reverse().find((m) => m.author.kind === 'bot');
        const rawBody = (msg?.body ?? (typeof event.data.preview === 'string' ? event.data.preview : '')).trim();
        if (!rawBody) break;
        const text = redactSecrets(rawBody, row.bot_token).slice(0, ASK_REPLY_MAX_CHARS);
        this.trackRuntimeTask(this.dispatchSendMessage(owner, row.bot_token, pending.chatId, text, 'command'));
        break;
      }
    }
  }

  private syncAllPolling(): void {
    const owners = new Set<string>(this.rows.keys());
    if (this.defaultOwner) owners.add(this.defaultOwner);
    for (const owner of owners) {
      this.syncPollingForOwner(owner);
    }
  }

  private syncPollingForOwner(owner: string): void {
    const row = this.rows.get(owner);
    const shouldRun =
      this.runtimeActive &&
      this.runtimeOpts.enablePolling &&
      Boolean(row && row.enabled && row.polling_enabled && row.bot_token.trim().length > 0);

    const existing = this.pollWorkers.get(owner);
    if (!shouldRun || !row) {
      if (existing) {
        existing.controller.abort();
        this.pollWorkers.delete(owner);
      }
      const st = this.runtimeStates.get(owner);
      if (st) st.polling_active = false;
      return;
    }

    if (existing && existing.token === row.bot_token && !existing.controller.signal.aborted) {
      return;
    }
    if (existing) {
      existing.controller.abort();
      this.pollWorkers.delete(owner);
    }

    const controller = new AbortController();
    const state = this.ensureRuntimeState(owner);
    state.polling_active = true;
    state.last_poll_error = null;

    const entry = {
      controller,
      token: row.bot_token,
      done: Promise.resolve(),
    };
    this.pollWorkers.set(owner, entry);
    entry.done = this.runPollingLoop(owner, controller, row.bot_token).finally(() => {
      if (this.pollWorkers.get(owner) === entry) {
        this.pollWorkers.delete(owner);
        const st = this.runtimeStates.get(owner);
        if (st) st.polling_active = false;
      }
    });
  }

  private async runPollingLoop(owner: string, controller: AbortController, token: string): Promise<void> {
    let backoffMs = this.runtimeOpts.errorBackoffMs;
    const state = this.ensureRuntimeState(owner);

    while (!controller.signal.aborted && this.runtimeActive) {
      const row = this.rows.get(owner);
      if (!row || !row.enabled || !row.polling_enabled || row.bot_token !== token || !row.bot_token.trim()) {
        break;
      }

      const timeoutSec = this.runtimeOpts.pollTimeoutSec;
      const requestTimeoutMs = Math.max(TELEGRAM_REQUEST_TIMEOUT_MS, (timeoutSec + 10) * 1000);
      const res = await this.callTelegramApi<TelegramUpdate[]>(
        token,
        'getUpdates',
        {
          offset: state.last_update_id + 1,
          timeout: timeoutSec,
          allowed_updates: ['message', 'callback_query'],
        },
        undefined,
        controller.signal,
        requestTimeoutMs,
      );

      if (controller.signal.aborted || !this.runtimeActive) {
        break;
      }

      state.last_poll_at = this.now().toISOString();

      if (res.kind !== 'ok') {
        const rawErr = res.kind === 'http_error' ? `HTTP ${res.status}: ${res.message}` : res.reason;
        state.last_poll_error = redactSecrets(rawErr, token).slice(0, 200);
        await sleepAbortable(backoffMs, controller.signal);
        backoffMs = Math.min(this.runtimeOpts.maxBackoffMs, backoffMs * 2);
        continue;
      }

      backoffMs = this.runtimeOpts.errorBackoffMs;
      state.last_poll_error = null;

      const updates = Array.isArray(res.result) ? res.result : [];
      for (const update of updates) {
        if (controller.signal.aborted || !this.runtimeActive) break;
        if (typeof update.update_id === 'number' && update.update_id > state.last_update_id) {
          state.last_update_id = update.update_id;
        }
        try {
          await this.handleTelegramUpdate(owner, update, null, { skipWebhookSecret: true });
          if (update.callback_query?.id) {
            await this.callTelegramApi(
              token,
              'answerCallbackQuery',
              { callback_query_id: update.callback_query.id },
              undefined,
              controller.signal,
            );
          }
        } catch {
          // Unauthorized chats (403) or handler errors are already audited; keep polling loop alive.
        }
      }

      if (updates.length === 0 && !controller.signal.aborted && this.runtimeActive) {
        await sleepAbortable(5, controller.signal);
      }
    }
  }

  startRuntime(
    defaultOwner?: string,
    opts?: {
      enablePolling?: boolean;
      pollTimeoutSec?: number;
      errorBackoffMs?: number;
      maxBackoffMs?: number;
    },
  ): void {
    this.runtimeActive = true;
    if (defaultOwner) {
      this.defaultOwner = defaultOwner;
    }
    const baseBackoff = Math.max(1, opts?.errorBackoffMs ?? 2000);
    this.runtimeOpts = {
      enablePolling: opts?.enablePolling ?? true,
      pollTimeoutSec: Math.max(0, opts?.pollTimeoutSec ?? 25),
      errorBackoffMs: baseBackoff,
      maxBackoffMs: Math.max(baseBackoff, opts?.maxBackoffMs ?? 60_000),
    };

    if (!this.eventListener) {
      this.eventListener = (event: Event) => {
        this.handleStoreEvent(event);
      };
      this.control.store.subscribers.add(this.eventListener);
    }

    if (!this.assetProposalUnsub) {
      this.assetProposalUnsub = assetHubFor(this.control).steward.onProposalCreated((proposal) => {
        const severity = proposal.risk_score >= 80 ? 'critical' : proposal.risk_score >= 50 ? 'warning' : 'info';
        this.control.store.emit(
          'asset_steward.proposal_created',
          proposal.proposal_ref,
          { owner_ref: proposal.owner_ref },
          {
            proposal_ref: proposal.proposal_ref,
            title: proposal.title,
            severity,
          },
        );
      });
    }

    this.syncAllPolling();
  }

  async stopRuntime(): Promise<void> {
    this.runtimeActive = false;
    if (this.eventListener) {
      this.control.store.subscribers.delete(this.eventListener);
      this.eventListener = undefined;
    }
    if (this.assetProposalUnsub) {
      this.assetProposalUnsub();
      this.assetProposalUnsub = undefined;
    }
    const workers = [...this.pollWorkers.values()];
    for (const w of workers) {
      w.controller.abort();
    }
    await Promise.allSettled(workers.map((w) => w.done));
    this.pollWorkers.clear();
    for (const st of this.runtimeStates.values()) {
      st.polling_active = false;
    }
    await Promise.allSettled([...this.inflightRuntimeTasks]);
    this.inflightRuntimeTasks.clear();
    this.pendingAskReplies.clear();
  }

  /**
   * Inbound Telegram webhook / polling update handler:
   * - Verifies `webhook_secret` with `timingSafeEqual` when configured (unless `skipWebhookSecret` is true for polling)
   * - Strictly enforces `allowed_chat_ids` (403 + audit on unauthorized chats)
   * - Dispatches `/status`, `/brief`, `/approve`, `/deny`, `/ask`, callback queries, and plain text
   */
  async handleTelegramUpdate(
    owner: string,
    update: TelegramUpdate,
    secretHeader?: string | null,
    opts?: { skipWebhookSecret?: boolean },
  ): Promise<TelegramInboundResult> {
    const at = this.now().toISOString();
    const row = this.raw(owner);

    if (!opts?.skipWebhookSecret && row.webhook_secret.trim().length > 0 && !safeSecretEqual(row.webhook_secret.trim(), secretHeader)) {
      this.emitAudit(owner, 'telegram.webhook_unauthorized', owner, {
        direction: 'inbound',
        outcome: 'denied',
        reason: 'webhook_secret_invalid',
      });
      throw new ControlPlaneApiError(401, 'webhook_secret_invalid', 'Invalid Telegram webhook secret token.');
    }

    const rawChatId =
      update.callback_query?.message?.chat?.id ??
      update.message?.chat?.id ??
      update.callback_query?.from?.id;
    const chatId = rawChatId !== undefined && rawChatId !== null ? String(rawChatId).trim() : '';

    if (!chatId || !row.allowed_chat_ids.includes(chatId)) {
      this.recordDelivery(owner, {
        delivery_id: rid('tg_in'),
        owner_ref: owner,
        direction: 'inbound',
        category: update.callback_query ? 'callback' : 'command',
        ...(chatId ? { chat_id: chatId } : {}),
        status: 'denied',
        reason: 'chat_not_allowed',
        created_at: at,
      });
      this.emitAudit(owner, 'telegram.inbound_denied', chatId || 'unknown_chat', {
        direction: 'inbound',
        ...(chatId ? { chat_id: chatId } : {}),
        outcome: 'denied',
        reason: 'chat_not_allowed',
      });
      throw new ControlPlaneApiError(403, 'chat_not_allowed', 'Telegram chat is not in allowed_chat_ids.');
    }

    if (!row.enabled) {
      throw new ControlPlaneApiError(403, 'channel_disabled', 'Telegram bridge is disabled for this owner.');
    }

    const rawInput = (update.callback_query?.data ?? update.message?.text ?? '').trim();
    const category: TelegramDeliveryRecord['category'] = update.callback_query ? 'callback' : 'command';

    let command: TelegramInboundResult['command'] = 'help';
    let replyText = '';
    let targetRef: string | undefined;
    let targetKind: TelegramInboundResult['target_kind'];
    let botRef: string | undefined;
    let messageRef: string | undefined;
    let statusCounts: TelegramInboundResult['status_counts'];

    try {
      if (update.callback_query?.data) {
        if (!opts?.skipWebhookSecret && !row.webhook_secret.trim()) throw denied();
        const claimed = await channelsFor(this.control).store.center.write(owner, rows => consumeCard(rows, row.bot_token,
          { connector_id: 'telegram_board', thread: chatId, actor: String(update.callback_query?.from?.id ?? '') },
          update.callback_query!.data!, this.now().getTime()));
        targetRef = claimed.card.ref;
        const guards = approvalGuards(this.control, owner, targetRef);
        if (claimed.card.revision !== this.control.store.approvals.get(targetRef)?.revision ||
            claimed.card.expected_revision !== guards.expected_revision ||
            claimed.card.expected_digest !== (guards.expected_digest ?? this.proposalDigest(owner, targetRef))) throw conflict('revision_conflict');
        command = claimed.action;
        const res = await this.decideTarget(owner, command, targetRef);
        targetKind = res.target_kind;
        replyText = res.reply_text;
      } else if (rawInput.startsWith('/')) {
        const firstSpace = rawInput.search(/\s/);
        const headRaw = firstSpace >= 0 ? rawInput.slice(0, firstSpace) : rawInput;
        const tail = firstSpace >= 0 ? rawInput.slice(firstSpace + 1).trim() : '';
        const head = headRaw.split('@')[0]!.toLowerCase();

        if (head === '/status') {
          command = 'status';
          statusCounts = this.computeStatusCounts(owner);
          replyText = [
            'Lares 运行态概览：',
            `· 待审批：${statusCounts.pending_approvals}`,
            `· 运行中 Agent：${statusCounts.running_agents}`,
            `· 资产告警：${statusCounts.asset_warnings}`,
            `· 启用例行任务：${statusCounts.enabled_routines}`,
          ].join('\n');
        } else if (head === '/brief') {
          command = 'brief';
          replyText = this.buildLiveBrief(owner);
        } else if (head === '/approve') {
          command = 'approve';
          targetRef = tail.split(/\s+/)[0] ?? '';
          const res = await this.decideTarget(owner, 'approve', targetRef);
          targetKind = res.target_kind;
          replyText = res.reply_text;
        } else if (head === '/deny') {
          command = 'deny';
          const match = tail.match(/^(\S+)(?:\s+([\s\S]+))?$/);
          targetRef = match?.[1] ?? '';
          const reason = match?.[2]?.trim() || undefined;
          const res = await this.decideTarget(owner, 'deny', targetRef, reason);
          targetKind = res.target_kind;
          replyText = res.reply_text;
        } else if (head === '/ask') {
          command = 'ask';
          if (!tail) {
            replyText = '用法：/ask <要交代给参谋长/主助手的内容>';
          } else if (this.control.store.deviceLocked.get(owner)) {
            replyText = '设备已锁屏，请解锁后再向助手派发指令。';
          } else {
            botRef = this.resolvePrimaryBotRef(owner);
            this.recordPendingAskReply(owner, botRef, chatId);
            let sent: ReturnType<ControlPlane['sendBotMessage']>;
            try {
              sent = this.control.sendBotMessage(owner, botRef, { body: tail });
            } catch (err) {
              this.pendingAskReplies.delete(`${owner}:${botRef}`);
              throw err;
            }
            targetKind = 'bot';
            targetRef = botRef;
            messageRef = sent.message.message_ref;
            replyText = `已转交「${sent.bot.display_name}」（${botRef}）处理，消息 ${sent.message.message_ref} 已入队。`;
          }
        } else {
          command = 'help';
          replyText = '可用命令：/status、/brief、/approve <ref>、/deny <ref> [原因]、/ask <内容>';
        }
      } else if (rawInput) {
        command = 'ask';
        if (this.control.store.deviceLocked.get(owner)) {
          replyText = '设备已锁屏，请解锁后再向助手派发指令。';
        } else {
          botRef = this.resolvePrimaryBotRef(owner);
          this.recordPendingAskReply(owner, botRef, chatId);
          let sent: ReturnType<ControlPlane['sendBotMessage']>;
          try {
            sent = this.control.sendBotMessage(owner, botRef, { body: rawInput });
          } catch (err) {
            this.pendingAskReplies.delete(`${owner}:${botRef}`);
            throw err;
          }
          targetKind = 'bot';
          targetRef = botRef;
          messageRef = sent.message.message_ref;
          replyText = `已转交「${sent.bot.display_name}」（${botRef}）处理，消息 ${sent.message.message_ref} 已入队。`;
        }
      } else {
        command = 'help';
        replyText = '可用命令：/status、/brief、/approve <ref>、/deny <ref> [原因]、/ask <内容>';
      }
    } catch (err) {
      if (err instanceof ControlPlaneApiError) {
        if (update.callback_query && err.code === 'invalid_signature') throw err;
        replyText = `操作未完成（${err.code}）：${err.message}`;
      } else {
        throw err;
      }
    }

    let delivery: TelegramDeliveryRecord | undefined;
    if (row.bot_token.trim()) {
      delivery = await this.dispatchSendMessage(owner, row.bot_token, chatId, replyText, category);
    }

    this.emitAudit(owner, 'telegram.inbound_handled', targetRef ?? chatId, {
      direction: 'inbound',
      chat_id: chatId,
      command,
      ...(targetKind ? { target_kind: targetKind } : {}),
      ...(targetRef ? { target_ref: targetRef } : {}),
    });

    return {
      ok: true,
      chat_id: chatId,
      command,
      reply_text: replyText,
      ...(targetRef ? { target_ref: targetRef } : {}),
      ...(targetKind ? { target_kind: targetKind } : {}),
      ...(botRef ? { bot_ref: botRef } : {}),
      ...(messageRef ? { message_ref: messageRef } : {}),
      ...(statusCounts ? { status_counts: statusCounts } : {}),
      ...(delivery ? { delivery } : {}),
    };
  }
}

const telegramBridges = new WeakMap<ControlPlane, TelegramBoardBridge>();

export function telegramBridgeFor(control: ControlPlane): TelegramBoardBridge {
  let bridge = telegramBridges.get(control);
  if (!bridge) {
    bridge = new TelegramBoardBridge(control);
    telegramBridges.set(control, bridge);
  }
  return bridge;
}

export async function attachTelegramDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await telegramBridgeFor(control).attach(db);
}

const WEBHOOK_ROUTE = /^\/v1\/im\/telegram\/webhook\/([^/]+)$/;

/**
 * Unauthenticated Telegram webhook route (must be mounted BEFORE session/owner auth gate).
 * Authenticates strictly via `X-Telegram-Bot-Api-Secret-Token` (`timingSafeEqual`) + `allowed_chat_ids`.
 */
export async function handleTelegramWebhookRoute(
  request: Request,
  url: URL,
  control: ControlPlane,
): Promise<Response | undefined> {
  if (url.pathname.startsWith('/v1/channels/')) return publicConnectorWebhook(request, url, control);
  const m = WEBHOOK_ROUTE.exec(url.pathname);
  if (!m) return undefined;
  if (request.method.toUpperCase() !== 'POST') {
    return errorResponse(new ControlPlaneApiError(405, 'method_not_allowed', 'Webhook only accepts POST.'));
  }
  const owner = decodeURIComponent(m[1]!);
  let payload: TelegramUpdate;
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return errorResponse(new ControlPlaneApiError(400, 'invalid_argument', 'Webhook payload must be a JSON object.'));
    }
    payload = raw as TelegramUpdate;
  } catch {
    return errorResponse(new ControlPlaneApiError(400, 'invalid_argument', 'Invalid JSON body in Telegram webhook.'));
  }

  const secretHeader = request.headers.get('x-telegram-bot-api-secret-token');
  const bridge = telegramBridgeFor(control);
  try {
    const result = await bridge.handleTelegramUpdate(owner, payload, secretHeader);
    await bridge.settle();
    return jsonWithCors(result);
  } catch (err) {
    await bridge.settle().catch(() => undefined);
    if (err instanceof ControlPlaneApiError) return errorResponse(err);
    throw err;
  }
}

/**
 * Owner-scoped Telegram Board IM bridge management routes (`/v1/im/telegram*`).
 */
export async function dispatchTelegramRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/im/telegram' && !p.startsWith('/v1/im/telegram/')) return undefined;
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return undefined;

  const bridge = telegramBridgeFor(control);

  if (method === 'GET' && p === '/v1/im/telegram') {
    const limit = Number(url.searchParams.get('limit') ?? 50);
    return jsonWithCors(bridge.getOverview(owner, Number.isFinite(limit) ? limit : 50));
  }

  if (method === 'PUT' && p === '/v1/im/telegram') {
    const raw: unknown = await request.json().catch(() => ({}));
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    bridge.updateSettings(owner, input);
    await bridge.settle();
    return jsonWithCors(bridge.getOverview(owner));
  }

  if (method === 'POST' && p === '/v1/im/telegram/test') {
    const raw: unknown = await request.json().catch(() => ({}));
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const result = await bridge.testConnection(owner, {
      chatId: typeof input.chat_id === 'string' ? input.chat_id : undefined,
      text: typeof input.text === 'string' ? input.text : undefined,
    });
    await bridge.settle();
    return jsonWithCors(result);
  }

  throw new ControlPlaneApiError(404, 'not_found', 'Unknown Telegram IM route.');
}
