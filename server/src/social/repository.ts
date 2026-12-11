import { sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { AssistantDb } from '../db/client.js';
import {
  approvalLeases,
  botGenomes,
  browserCopilots,
  canvasDocs,
  canvasHunks,
  federationBridges,
  canvasWritebacks,
  groupOrchestrationState,
  groupThreads,
  marketInstalls,
  missions,
  orgSpaces,
  rhythmBriefs,
  serendipityLedger,
  socialMemory,
  tasteRules,
  verifierReceipts,
  watcherEvents,
  type SocialKind,
} from './schema.js';

export const SOCIAL_SCHEMA_VERSION = 'assistant.social_workos.v2';

const TABLES = {
  space: orgSpaces,
  genome: botGenomes,
  group: groupThreads,
  orch: groupOrchestrationState,
  install: marketInstalls,
  canvas_doc: canvasDocs,
  hunk: canvasHunks,
  mission: missions,
  lease: approvalLeases,
  brief: rhythmBriefs,
  taste: tasteRules,
  spark: serendipityLedger,
  memory: socialMemory,
  verifier: verifierReceipts,
  watcher: watcherEvents,
  copilot: browserCopilots,
  federation: federationBridges,
  writeback: canvasWritebacks,
} as const satisfies Record<SocialKind, PgTable>;

/** DDL is static. Business reads and writes use Drizzle. */
export async function migrateSocialDb(db: AssistantDb): Promise<void> {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS org_spaces (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS org_spaces_owner_idx ON org_spaces (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS bot_genomes (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS bot_genomes_owner_idx ON bot_genomes (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS group_threads (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS group_threads_owner_idx ON group_threads (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS group_orchestration_state (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS group_orchestration_state_owner_idx ON group_orchestration_state (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS market_installs (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS market_installs_owner_idx ON market_installs (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS canvas_docs (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS canvas_docs_owner_idx ON canvas_docs (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS canvas_hunks (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS canvas_hunks_owner_idx ON canvas_hunks (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS missions (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS missions_owner_idx ON missions (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS approval_leases (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS approval_leases_owner_idx ON approval_leases (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS rhythm_briefs (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS rhythm_briefs_owner_idx ON rhythm_briefs (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS taste_rules (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS taste_rules_owner_idx ON taste_rules (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS serendipity_ledger (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS serendipity_ledger_owner_idx ON serendipity_ledger (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS social_memory_items (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS social_memory_items_owner_idx ON social_memory_items (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS verifier_receipts (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS verifier_receipts_owner_idx ON verifier_receipts (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS watcher_events (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS watcher_events_owner_idx ON watcher_events (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS browser_copilots (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS browser_copilots_owner_idx ON browser_copilots (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS federation_bridges (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS federation_bridges_owner_idx ON federation_bridges (owner_ref, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS canvas_writebacks (ref text PRIMARY KEY, owner_ref text NOT NULL, space_ref text, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS canvas_writebacks_owner_idx ON canvas_writebacks (owner_ref, updated_at)`);
}

export type SocialRecord = { ref: string; owner_ref: string; space_ref?: string; revision: number; [k: string]: unknown };

type SocialRow = {
  ref: string;
  ownerRef: string;
  spaceRef: string | null;
  revision: number;
  dataJson: unknown;
  updatedAt: Date;
};

function parseRowData(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') {
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Memory-first document repository with optional write-through to Drizzle tables
 * (PGlite or PostgreSQL). Reads never hit the database after `attach` loads state.
 */
export class SocialRepository {
  private readonly maps = new Map<SocialKind, Map<string, SocialRecord>>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];

  private map(kind: SocialKind) {
    let m = this.maps.get(kind);
    if (!m) { m = new Map(); this.maps.set(kind, m); }
    return m;
  }

  async attach(db: AssistantDb): Promise<void> {
    await migrateSocialDb(db);
    this.db = db;
    for (const kind of Object.keys(TABLES) as SocialKind[]) {
      const rows = await db.select().from(TABLES[kind]) as SocialRow[];
      for (const row of rows) {
        const data = parseRowData(row.dataJson);
        this.map(kind).set(row.ref, {
          ...data,
          // Older group documents only carry the table's last recorded timestamp.
          ...(kind === 'group' ? {
            created_at: data.created_at ?? row.updatedAt.toISOString(),
            updated_at: data.updated_at ?? row.updatedAt.toISOString(),
          } : {}),
          ref: row.ref,
          owner_ref: row.ownerRef,
          revision: row.revision,
          ...(row.spaceRef ? { space_ref: row.spaceRef } : {}),
        });
      }
    }
  }

  get<T extends SocialRecord = SocialRecord>(kind: SocialKind, ref: string, owner: string): T | undefined {
    const rec = this.map(kind).get(ref);
    return rec && rec.owner_ref === owner ? (rec as T) : undefined;
  }
  list<T extends SocialRecord = SocialRecord>(kind: SocialKind, owner: string, filter?: (r: T) => boolean): T[] {
    return [...this.map(kind).values()].filter((r) => r.owner_ref === owner && (!filter || filter(r as T))) as T[];
  }
  count(): number {
    let n = 0;
    for (const m of this.maps.values()) n += m.size;
    return n;
  }
  put<T extends SocialRecord>(kind: SocialKind, rec: T): T {
    if (kind === 'group') {
      const at = new Date().toISOString();
      const group: SocialRecord = rec;
      group.created_at ??= at;
      group.updated_at = at;
    }
    this.map(kind).set(rec.ref, rec);
    if (this.db) {
      const table = TABLES[kind];
      const { ref, owner_ref, space_ref, revision, ...data } = rec;
      const row = {
        ref,
        ownerRef: owner_ref,
        spaceRef: space_ref ?? null,
        revision,
        dataJson: data,
      };
      this.pending.push(
        this.db.insert(table).values(row).onConflictDoUpdate({
          target: table.ref,
          set: { revision: row.revision, dataJson: row.dataJson, spaceRef: row.spaceRef, updatedAt: new Date() },
        }),
      );
    }
    return rec;
  }
  async settle(): Promise<void> {
    const p = this.pending;
    this.pending = [];
    await Promise.all(p);
  }
}
