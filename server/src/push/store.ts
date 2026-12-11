import { eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { generateVapidKeys, type VapidKeys } from './webpush.js';
import { pushSubscriptions, pushVapidKeys } from './schema.js';

export type PushSub = { endpoint: string; owner_ref: string; device_id?: string; p256dh: string; auth: string; created_at: number };
export const MAX_SUBS_PER_OWNER = 10;

/** Memory-first push state with optional write-through to Drizzle tables (same pattern as AuthStore). */
export class PushStore {
  private keys?: VapidKeys;
  private persisted = false;
  private subs = new Map<string, PushSub>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];

  async attach(db: AssistantDb): Promise<void> {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS push_vapid_keys (id text PRIMARY KEY, public_key text NOT NULL, private_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint text PRIMARY KEY, owner_ref text NOT NULL, device_id text, p256dh text NOT NULL, auth text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
    this.db = db;
    const row = (await db.select().from(pushVapidKeys))[0];
    if (row) { this.keys = { publicKey: row.publicKey, privateKey: row.privateKey }; this.persisted = true; }
    for (const r of await db.select().from(pushSubscriptions)) {
      this.subs.set(r.endpoint, { endpoint: r.endpoint, owner_ref: r.ownerRef, ...(r.deviceId ? { device_id: r.deviceId } : {}), p256dh: r.p256dh, auth: r.auth, created_at: r.createdAt.getTime() });
    }
  }

  reset(): void { this.keys = undefined; this.persisted = false; this.subs.clear(); this.db = undefined; this.pending = []; }
  async settle(): Promise<void> { const p = this.pending; this.pending = []; await Promise.all(p); }

  /** Env override wins; otherwise generate once and persist (memory-only without a db). Never logged. */
  vapid(): VapidKeys {
    const pub = process.env.PA_VAPID_PUBLIC_KEY?.trim(); const priv = process.env.PA_VAPID_PRIVATE_KEY?.trim();
    if (pub && priv) return { publicKey: pub, privateKey: priv };
    this.keys ??= generateVapidKeys();
    if (this.db && !this.persisted) {
      this.persisted = true;
      this.pending.push(this.db.insert(pushVapidKeys).values({ id: 'default', publicKey: this.keys.publicKey, privateKey: this.keys.privateKey }).onConflictDoNothing());
    }
    return this.keys;
  }
  subject(): string { return process.env.PA_VAPID_SUBJECT?.trim() || 'mailto:owner@localhost'; }

  hasAny(): boolean { return this.subs.size > 0; }
  list(owner: string): PushSub[] { return [...this.subs.values()].filter((s) => s.owner_ref === owner); }

  /** Idempotent by endpoint. Returns undefined when the owner is at the cap. */
  upsert(sub: Omit<PushSub, 'created_at'>): PushSub | undefined {
    const existing = this.subs.get(sub.endpoint);
    if (!existing && this.list(sub.owner_ref).length >= MAX_SUBS_PER_OWNER) return undefined;
    if (existing && existing.owner_ref !== sub.owner_ref) return undefined;
    const rec: PushSub = { ...sub, created_at: existing?.created_at ?? Date.now() };
    this.subs.set(rec.endpoint, rec);
    if (this.db) {
      const v = { endpoint: rec.endpoint, ownerRef: rec.owner_ref, deviceId: rec.device_id ?? null, p256dh: rec.p256dh, auth: rec.auth };
      this.pending.push(this.db.insert(pushSubscriptions).values(v).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { deviceId: v.deviceId, p256dh: v.p256dh, auth: v.auth } }));
    }
    return rec;
  }

  remove(endpoint: string, owner?: string): boolean {
    const s = this.subs.get(endpoint);
    if (!s || (owner !== undefined && s.owner_ref !== owner)) return false;
    this.subs.delete(endpoint);
    if (this.db) this.pending.push(this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)));
    return true;
  }

  removeForDevice(owner: string, deviceId: string): number {
    let n = 0;
    for (const s of [...this.subs.values()]) if (s.owner_ref === owner && s.device_id === deviceId && this.remove(s.endpoint)) n++;
    return n;
  }
}

export const pushStore = new PushStore();
export async function attachPushDb(db: AssistantDb): Promise<void> { await pushStore.attach(db); }
