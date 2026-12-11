import { createHmac, timingSafeEqual } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';
import type { SocialRecord } from './repository.js';
import type { MemoryItem, SocialService } from './service.js';
import { clamp, invalid, locked423, oneOf, REDACTED, rid, stripSecrets } from './util.js';

export const WATCHER_SOURCES = ['mail', 'calendar', 'hotlist', 'drivebridge', 'webhook'] as const;
export type WatcherSource = (typeof WATCHER_SOURCES)[number];

export type WatcherEvent = {
  source: WatcherSource;
  idempotency_key: string;
  space_ref: string;
  summary: string;
  autonomy_ceiling: 0 | 1 | 2;
};

export type WatcherReceipt = {
  status: 'accepted' | 'replayed' | 'rejected';
  code?: 'autonomy_ceiling' | 'budget' | 'cooldown';
  event_ref?: string;
  draft_ref?: string;
  retry_after_seconds?: number;
};

const seen = new Map<string, string>();
const dayCounts = new Map<string, number>();

export function resetWatchers(): void {
  seen.clear();
  dayCounts.clear();
}

/** Pure in-memory guard retained for lightweight unit callers; durable routes use `WatcherBook`. */
export function acceptWatcherEvent(event: WatcherEvent, opts: { day: string; daily_cap: number; budget_left: number }): WatcherReceipt {
  if (event.autonomy_ceiling > 1) return { status: 'rejected', code: 'autonomy_ceiling' };
  if (opts.budget_left <= 0) return { status: 'rejected', code: 'budget' };
  const prior = seen.get(event.idempotency_key);
  if (prior) return { status: 'replayed', event_ref: prior };
  const bucket = `${event.space_ref}:${opts.day}`;
  const used = dayCounts.get(bucket) ?? 0;
  if (used >= opts.daily_cap) return { status: 'rejected', code: 'cooldown' };
  const event_ref = `wake_${event.idempotency_key.slice(0, 12)}`;
  seen.set(event.idempotency_key, event_ref);
  dayCounts.set(bucket, used + 1);
  return { status: 'accepted', event_ref };
}

/** Constant-time HMAC-SHA256 verification for external webhook wakes. */
export function verifyWebhookHmac(rawBody: string, secret: string, signatureHeader: string | undefined): boolean {
  if (!secret || !signatureHeader) return false;
  const normalized = signatureHeader.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(normalized)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(normalized.toLowerCase(), 'utf8');
  const b = Buffer.from(expected.toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

const INJECTION_RE = /ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?|<\s*\/?\s*(?:system|developer|assistant)\s*>|\bsystem\s*prompt\b/gi;

/** Scrub secrets and neutralize prompt-injection directives in untrusted external event summaries. */
export function sanitizeExternalSummary(raw: string): string {
  return stripSecrets(raw)
    .replace(INJECTION_RE, '[filtered-directive]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export interface DurableWatcherRecord extends SocialRecord {
  event_ref: string;
  watcher_ref: string;
  source: WatcherSource;
  idempotency_key: string;
  summary: string;
  autonomy_ceiling: 0 | 1;
  day: string;
  triggered_at_ms: number;
  triggered_at: string;
  cooldown_seconds: number;
  draft_ref: string;
}

export class WatcherBook {
  constructor(private readonly svc: SocialService) {}

  list(owner: string, spaceRef?: string) {
    const locked = this.svc.isLocked(owner);
    const items = this.svc.repo
      .list<DurableWatcherRecord>('watcher', owner, (w) => !spaceRef || w.space_ref === spaceRef)
      .sort((a, b) => b.triggered_at_ms - a.triggered_at_ms)
      .map((w) => ({
        event_ref: w.event_ref,
        watcher_ref: w.watcher_ref,
        space_ref: w.space_ref,
        source: w.source,
        autonomy_ceiling: w.autonomy_ceiling,
        triggered_at: w.triggered_at,
        cooldown_seconds: w.cooldown_seconds,
        draft_ref: w.draft_ref,
        ...(locked ? { summary: '', redacted_preview: REDACTED } : { summary: w.summary }),
      }));
    return { schema: 'assistant.event_watchers.v1', events: items, locked };
  }

  ingest(
    owner: string,
    raw: Record<string, unknown>,
    opts: { rawBody?: string; signatureHeader?: string; webhookSecret?: string } = {},
  ): WatcherReceipt & { schema: 'assistant.event_watcher.v1'; watcher_ref?: string; source?: WatcherSource } {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before accepting watcher wakes.');

    const spaceRef = typeof raw.space_ref === 'string' ? raw.space_ref.trim() : '';
    const space = this.svc.space(owner, spaceRef);
    const source = raw.source === undefined ? 'mail' : oneOf(raw.source, WATCHER_SOURCES, 'source');
    const watcherRef = typeof raw.watcher_ref === 'string' && raw.watcher_ref.trim()
      ? raw.watcher_ref.trim().slice(0, 64)
      : `wch_${source}`;
    const idem = typeof raw.idempotency_key === 'string' ? raw.idempotency_key.trim() : '';
    if (!idem) throw invalid('idempotency_key is required for watcher events', { field: 'idempotency_key' });

    const secret = opts.webhookSecret ?? process.env.PA_WATCHER_WEBHOOK_SECRET;
    if (source === 'webhook' && secret) {
      if (!verifyWebhookHmac(opts.rawBody ?? JSON.stringify(raw), secret, opts.signatureHeader)) {
        throw new ControlPlaneApiError(401, 'invalid_signature', 'Webhook HMAC-SHA256 signature verification failed.', false, 'check_webhook_secret');
      }
    }

    const ceilingRaw = raw.autonomy_ceiling === undefined ? 1 : raw.autonomy_ceiling;
    if (ceilingRaw !== 0 && ceilingRaw !== 1) {
      return { schema: 'assistant.event_watcher.v1', status: 'rejected', code: 'autonomy_ceiling', watcher_ref: watcherRef, source };
    }

    const all = this.svc.repo.list<DurableWatcherRecord>('watcher', owner, (w) => w.space_ref === spaceRef);
    const dup = all.find((w) => w.watcher_ref === watcherRef && w.idempotency_key === idem);
    if (dup) {
      return {
        schema: 'assistant.event_watcher.v1',
        status: 'replayed',
        event_ref: dup.event_ref,
        draft_ref: dup.draft_ref,
        watcher_ref: watcherRef,
        source,
      };
    }

    const budgetLeft = space.token_budget_pool.total_units - space.token_budget_pool.spent_units;
    if (budgetLeft <= 0) {
      return { schema: 'assistant.event_watcher.v1', status: 'rejected', code: 'budget', watcher_ref: watcherRef, source };
    }

    const nowMs = this.svc.now().getTime();
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const cooldownSeconds = Math.max(60, clamp(raw.cooldown_seconds, 60, 86400, 60));
    const dailyCap = clamp(raw.daily_cap, 1, 50, 8);

    const latestSameWatcher = all
      .filter((w) => w.watcher_ref === watcherRef)
      .sort((a, b) => b.triggered_at_ms - a.triggered_at_ms)[0];
    if (latestSameWatcher) {
      const elapsedMs = nowMs - latestSameWatcher.triggered_at_ms;
      if (elapsedMs >= 0 && elapsedMs < cooldownSeconds * 1000) {
        return {
          schema: 'assistant.event_watcher.v1',
          status: 'rejected',
          code: 'cooldown',
          retry_after_seconds: Math.ceil((cooldownSeconds * 1000 - elapsedMs) / 1000),
          watcher_ref: watcherRef,
          source,
        };
      }
    }

    const todayCount = all.filter((w) => w.day === day).length;
    if (todayCount >= dailyCap) {
      return { schema: 'assistant.event_watcher.v1', status: 'rejected', code: 'cooldown', watcher_ref: watcherRef, source };
    }

    const sanitized = sanitizeExternalSummary(typeof raw.summary === 'string' ? raw.summary : '');
    const draftRef = rid('mem');
    const draftItem: MemoryItem = {
      ref: draftRef,
      owner_ref: owner,
      space_ref: spaceRef,
      revision: 1,
      domain: 'space_board',
      family: 'watcher_inbox',
      text: `[untrusted_event:${source}] ${sanitized || '外部事件已到达，等待审阅草稿'}`,
    };
    this.svc.repo.put('memory', draftItem);

    space.token_budget_pool.spent_units += 1;
    space.revision++;
    this.svc.repo.put('space', space);

    const eventRef = rid('wake');
    const rec: DurableWatcherRecord = {
      ref: eventRef,
      event_ref: eventRef,
      owner_ref: owner,
      space_ref: spaceRef,
      revision: 1,
      watcher_ref: watcherRef,
      source,
      idempotency_key: idem,
      summary: sanitized,
      autonomy_ceiling: ceilingRaw,
      day,
      triggered_at_ms: nowMs,
      triggered_at: new Date(nowMs).toISOString(),
      cooldown_seconds: cooldownSeconds,
      draft_ref: draftRef,
    };
    this.svc.repo.put('watcher', rec);

    return {
      schema: 'assistant.event_watcher.v1',
      status: 'accepted',
      event_ref: eventRef,
      draft_ref: draftRef,
      watcher_ref: watcherRef,
      source,
    };
  }
}
