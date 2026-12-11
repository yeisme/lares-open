import { eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  laresCommerceEntitlements,
  laresCrewSessions,
  laresHostedSites,
  laresMediaJobs,
  laresProactiveDrafts,
} from './schema.js';

export type LaresV4Collection = 'media_job' | 'entitlement' | 'hosted_site' | 'crew_session' | 'proactive_draft';

export interface LaresV4Record {
  ref: string;
  owner_ref: string;
  revision: number;
  [k: string]: unknown;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

async function migrateMediaJobs(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lares_media_jobs (
      job_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      kind text NOT NULL,
      route text NOT NULL,
      status text NOT NULL DEFAULT 'queued',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS lares_media_jobs_owner_status_idx ON lares_media_jobs (owner_ref, status, updated_at)`);
}

async function migratePaneTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lares_commerce_entitlements (
      owner_ref text PRIMARY KEY,
      billing_mode text NOT NULL DEFAULT 'self_hosted_byok',
      tier text NOT NULL DEFAULT 'free',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lares_hosted_sites (
      site_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      thread_key text,
      state text NOT NULL DEFAULT 'active',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS lares_hosted_sites_owner_state_idx ON lares_hosted_sites (owner_ref, state, updated_at)`);
}

async function migrateScenarios(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lares_crew_sessions (
      session_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      scenario_id text NOT NULL,
      playbook_id text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS lares_crew_sessions_owner_idx ON lares_crew_sessions (owner_ref, updated_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS lares_proactive_drafts (
      draft_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS lares_proactive_drafts_owner_status_idx ON lares_proactive_drafts (owner_ref, status, updated_at)`);
}

export async function migrateLaresV4Db(db: AssistantDb): Promise<void> {
  await migratePaneTables(db);
  await migrateMediaJobs(db);
  await migrateScenarios(db);
}

/**
 * Memory-first isomorphic store with Drizzle write-through for PGlite and PostgreSQL.
 */
export class LaresV4Store {
  private readonly maps = new Map<LaresV4Collection, Map<string, LaresV4Record>>();
  private readonly idempotency = new Map<string, { digest: string; result: unknown }>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];

  private map(collection: LaresV4Collection): Map<string, LaresV4Record> {
    let m = this.maps.get(collection);
    if (!m) {
      m = new Map();
      this.maps.set(collection, m);
    }
    return m;
  }

  private mediaReady?: Promise<void>;

  // Hosted panes and their quota ledger are also used by the core workbench.
  async attachPaneDb(db: AssistantDb): Promise<void> {
    await migratePaneTables(db);
    const [ents, sites] = await Promise.all([
      db.select().from(laresCommerceEntitlements),
      db.select().from(laresHostedSites),
    ]);
    this.db = db;
    this.mediaReady = undefined;
    for (const r of ents) {
      const data = parseJsonObject(r.dataJson);
      this.map('entitlement').set(r.ownerRef, { ...data, ref: r.ownerRef, owner_ref: r.ownerRef, revision: r.revision });
    }
    for (const r of sites) {
      const data = parseJsonObject(r.dataJson);
      this.map('hosted_site').set(r.siteRef, { ...data, ref: r.siteRef, owner_ref: r.ownerRef, revision: r.revision });
    }
  }

  async ensureMediaJobs(): Promise<void> {
    if (!this.db) return;
    this.mediaReady ??= this.loadMediaJobs(this.db).catch((err) => {
      this.mediaReady = undefined;
      throw err;
    });
    await this.mediaReady;
  }

  private async loadMediaJobs(db: AssistantDb): Promise<void> {
    await migrateMediaJobs(db);
    const jobs = await db.select().from(laresMediaJobs);
    for (const r of jobs) {
      const data = parseJsonObject(r.dataJson);
      this.map('media_job').set(r.jobRef, { ...data, ref: r.jobRef, owner_ref: r.ownerRef, revision: r.revision });
    }
  }

  async attach(db: AssistantDb, { vertical_media = true, vertical_scenarios = true } = {}): Promise<void> {
    await this.attachPaneDb(db);
    if (vertical_media) await this.ensureMediaJobs();
    if (!vertical_scenarios) return;
    await migrateScenarios(db);
    const [crews, drafts] = await Promise.all([
      db.select().from(laresCrewSessions),
      db.select().from(laresProactiveDrafts),
    ]);
    for (const r of crews) {
      const data = parseJsonObject(r.dataJson);
      this.map('crew_session').set(r.sessionRef, { ...data, ref: r.sessionRef, owner_ref: r.ownerRef, revision: r.revision });
    }
    for (const r of drafts) {
      const data = parseJsonObject(r.dataJson);
      this.map('proactive_draft').set(r.draftRef, { ...data, ref: r.draftRef, owner_ref: r.ownerRef, revision: r.revision });
    }
  }

  reset(): void {
    this.maps.clear();
    this.idempotency.clear();
    this.db = undefined;
    this.mediaReady = undefined;
    this.pending = [];
  }

  async settle(): Promise<void> {
    const p = this.pending;
    this.pending = [];
    await Promise.all(p);
  }

  get<T extends LaresV4Record>(collection: LaresV4Collection, ref: string, owner?: string): T | undefined {
    const rec = this.map(collection).get(ref);
    if (!rec) return undefined;
    if (owner !== undefined && rec.owner_ref !== owner) return undefined;
    return structuredClone(rec) as T;
  }

  list<T extends LaresV4Record>(collection: LaresV4Collection, owner: string, filter?: (r: T) => boolean): T[] {
    const out: T[] = [];
    for (const rec of this.map(collection).values()) {
      if (rec.owner_ref !== owner) continue;
      const cloned = structuredClone(rec) as T;
      if (!filter || filter(cloned)) out.push(cloned);
    }
    return out;
  }

  putIfRevision<T extends LaresV4Record>(collection: LaresV4Collection, record: T, expectedRevision: number): T {
    const current = this.map(collection).get(record.ref);
    if (current && current.revision !== expectedRevision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', `Concurrent revision conflict on ${collection}:${record.ref}.`);
    }
    return this.put(collection, record);
  }

  put<T extends LaresV4Record>(collection: LaresV4Collection, record: T): T {
    const copy = structuredClone(record);
    this.map(collection).set(copy.ref, copy);
    if (this.db) {
      const now = new Date();
      if (collection === 'media_job') {
        const kind = String(copy.kind ?? 'image');
        const route = String(copy.route ?? 'eikona');
        const status = String(copy.status ?? 'queued');
        this.pending.push(
          this.db.insert(laresMediaJobs)
            .values({ jobRef: copy.ref, ownerRef: copy.owner_ref, kind, route, status, revision: copy.revision, dataJson: copy, updatedAt: now })
            .onConflictDoUpdate({ target: laresMediaJobs.jobRef, set: { status, revision: copy.revision, dataJson: copy, updatedAt: now } }),
        );
      } else if (collection === 'entitlement') {
        const billingMode = String(copy.billing_mode ?? 'self_hosted_byok');
        const tier = String(copy.tier ?? 'free');
        this.pending.push(
          this.db.insert(laresCommerceEntitlements)
            .values({ ownerRef: copy.owner_ref, billingMode, tier, revision: copy.revision, dataJson: copy, updatedAt: now })
            .onConflictDoUpdate({ target: laresCommerceEntitlements.ownerRef, set: { billingMode, tier, revision: copy.revision, dataJson: copy, updatedAt: now } }),
        );
      } else if (collection === 'hosted_site') {
        const threadKey = typeof copy.thread_key === 'string' ? copy.thread_key : null;
        const state = String(copy.state ?? 'active');
        this.pending.push(
          this.db.insert(laresHostedSites)
            .values({ siteRef: copy.ref, ownerRef: copy.owner_ref, threadKey, state, revision: copy.revision, dataJson: copy, updatedAt: now })
            .onConflictDoUpdate({ target: laresHostedSites.siteRef, set: { threadKey, state, revision: copy.revision, dataJson: copy, updatedAt: now } }),
        );
      } else if (collection === 'crew_session') {
        const scenarioId = String(copy.scenario_id ?? 'lares-scenario-manga-drama');
        const playbookId = String(copy.playbook_id ?? 'manga-drama-crew');
        const status = String(copy.status ?? 'active');
        this.pending.push(
          this.db.insert(laresCrewSessions)
            .values({ sessionRef: copy.ref, ownerRef: copy.owner_ref, scenarioId, playbookId, status, revision: copy.revision, dataJson: copy, updatedAt: now })
            .onConflictDoUpdate({ target: laresCrewSessions.sessionRef, set: { status, revision: copy.revision, dataJson: copy, updatedAt: now } }),
        );
      } else if (collection === 'proactive_draft') {
        const status = String(copy.status ?? 'pending');
        this.pending.push(
          this.db.insert(laresProactiveDrafts)
            .values({ draftRef: copy.ref, ownerRef: copy.owner_ref, status, revision: copy.revision, dataJson: copy, updatedAt: now })
            .onConflictDoUpdate({ target: laresProactiveDrafts.draftRef, set: { status, revision: copy.revision, dataJson: copy, updatedAt: now } }),
        );
      }
    }
    return structuredClone(copy) as T;
  }

  remove(collection: LaresV4Collection, ref: string, owner: string): boolean {
    const existing = this.map(collection).get(ref);
    if (!existing || existing.owner_ref !== owner) return false;
    this.map(collection).delete(ref);
    if (this.db) {
      if (collection === 'hosted_site') {
        this.pending.push(this.db.delete(laresHostedSites).where(eq(laresHostedSites.siteRef, ref)));
      }
    }
    return true;
  }

  checkIdempotency<T>(scope: string, digest: string): { hit: true; conflict: boolean; result?: T } | { hit: false } {
    const prior = this.idempotency.get(scope);
    if (!prior) return { hit: false };
    if (prior.digest !== digest) return { hit: true, conflict: true };
    return { hit: true, conflict: false, result: structuredClone(prior.result) as T };
  }

  saveIdempotency(scope: string, digest: string, result: unknown): void {
    this.idempotency.set(scope, { digest, result: structuredClone(result) });
  }
}
