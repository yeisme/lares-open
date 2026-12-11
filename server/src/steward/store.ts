import { sql } from 'drizzle-orm';
import { stewardDocs } from './schema.js';
import type { AssistantDb } from '../db/client.js';

/**
 * Steward documents: one JSON row per (kind, ref). Memory-first with write-through, same shape as PushStore.
 * kinds: `settings` (ref = owner), `spend` (ref = owner|day), `brief` (ref = brief id), `nudge` (ref = owner|key|day).
 */
export type StewardDocKind = 'settings' | 'spend' | 'brief' | 'nudge' | 'queue_settings' | 'verified';
type Doc = { kind: StewardDocKind; ref: string; owner_ref: string; data: Record<string, unknown> };

export class StewardStore {
  private docs = new Map<string, Doc>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];

  async attach(db: AssistantDb): Promise<void> {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS steward_docs (kind text NOT NULL, ref text NOT NULL, owner_ref text NOT NULL, data_json jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, ref))`);
    this.db = db;
    for (const r of await db.select().from(stewardDocs)) {
      const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      this.docs.set(`${r.kind}|${r.ref}`, { kind: r.kind as StewardDocKind, ref: r.ref, owner_ref: r.ownerRef, data: data as Record<string, unknown> });
    }
  }

  reset(): void { this.docs.clear(); this.db = undefined; this.pending = []; }
  async settle(): Promise<void> { const p = this.pending; this.pending = []; await Promise.all(p); }

  get<T>(kind: StewardDocKind, ref: string): T | undefined {
    return this.docs.get(`${kind}|${ref}`)?.data as T | undefined;
  }

  list<T>(kind: StewardDocKind, owner: string): T[] {
    return [...this.docs.values()].filter((d) => d.kind === kind && d.owner_ref === owner).map((d) => d.data as T);
  }

  put(kind: StewardDocKind, ref: string, owner: string, data: object): void {
    const doc: Doc = { kind, ref, owner_ref: owner, data: structuredClone(data) as Record<string, unknown> };
    this.docs.set(`${kind}|${ref}`, doc);
    if (this.db) {
      const now = new Date();
      this.pending.push(this.db.insert(stewardDocs).values({ kind, ref, ownerRef: owner, data: doc.data, updatedAt: now })
        .onConflictDoUpdate({ target: [stewardDocs.kind, stewardDocs.ref], set: { data: doc.data, updatedAt: now } }));
    }
  }
}

export const stewardStore = new StewardStore();
export async function attachStewardDb(db: AssistantDb): Promise<void> { await stewardStore.attach(db); }
