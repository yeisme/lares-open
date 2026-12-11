import { and, eq, sql } from 'drizzle-orm';
import { fleetDocs } from './schema.js';
import type { AssistantDb } from '../db/client.js';
import type { HostStatsPoint } from '../../../packages/contracts/src/fleet-direct.js';
import type { Sample } from './types.js';

export type FleetDocKind = 'machine' | 'probe' | 'thread' | 'quota' | 'audit' | 'forward' | 'direct' | 'stats_day' | 'execution';
type Doc = { kind: FleetDocKind; ref: string; owner_ref: string; data: Record<string, unknown> };
export type StatsPoint = HostStatsPoint & { disk_pct: number };
export const STATS_BUCKET_MS = 10 * 60_000;
const DAY = 86_400_000;
export const SAMPLE_RING = 360;

/** Memory-first doc store with write-through (same shape as StewardStore) plus an in-memory sample ring. */
export class FleetStore {
  private docs = new Map<string, Doc>();
  private latestStats = new Map<string, StatsPoint>();
  private db?: AssistantDb;
  private writes = new Map<string, Promise<unknown>>();
  private writeError?: unknown;
  private samples = new Map<string, Sample[]>();

  private track(key: string, query: Promise<unknown>): void {
    // Drizzle queries are lazy thenables. Execute each once and preserve per-document order.
    const write = (this.writes.get(key) ?? Promise.resolve()).then(() => query);
    this.writes.set(key, write);
    void write.catch(error => { this.writeError = error; }).finally(() => {
      if (this.writes.get(key) === write) this.writes.delete(key);
    });
  }

  async attach(db: AssistantDb): Promise<void> {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS fleet_docs (kind text NOT NULL, ref text NOT NULL, owner_ref text NOT NULL, data_json jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, ref))`);
    this.db = db;
    for (const r of await db.select().from(fleetDocs)) {
      const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      this.docs.set(`${r.kind}|${r.ref}`, { kind: r.kind as FleetDocKind, ref: r.ref, owner_ref: r.ownerRef, data: data as Record<string, unknown> });
    }
  }

  reset(): void { this.docs.clear(); this.db = undefined; this.writes.clear(); this.writeError = undefined; this.samples.clear(); this.latestStats.clear(); }
  async settle(): Promise<void> {
    while (this.writes.size) await Promise.allSettled([...this.writes.values()]);
    if (this.writeError) {
      const error = this.writeError;
      this.writeError = undefined;
      throw error;
    }
  }

  get<T>(kind: FleetDocKind, ref: string): T | undefined { return this.docs.get(`${kind}|${ref}`)?.data as T | undefined; }
  ownerOf(kind: FleetDocKind, ref: string): string | undefined { return this.docs.get(`${kind}|${ref}`)?.owner_ref; }
  list<T>(kind: FleetDocKind, owner?: string, includeShared = true): T[] {
    return [...this.docs.values()].filter((d) => d.kind === kind && (owner === undefined || d.owner_ref === owner || (includeShared && d.owner_ref === '*'))).map((d) => d.data as T);
  }

  put(kind: FleetDocKind, ref: string, owner: string, data: object, persist = true): void {
    const doc: Doc = { kind, ref, owner_ref: owner, data: structuredClone(data) as Record<string, unknown> };
    this.docs.set(`${kind}|${ref}`, doc);
    if (this.db && persist) {
      const now = new Date();
      this.track(kind + '|' + ref, this.db.insert(fleetDocs).values({ kind, ref, ownerRef: owner, data: doc.data, updatedAt: now })
        .onConflictDoUpdate({ target: [fleetDocs.kind, fleetDocs.ref], set: { data: doc.data, updatedAt: now } }));
    }
  }

  delete(kind: FleetDocKind, ref: string): void {
    this.docs.delete(`${kind}|${ref}`);
    if (this.db) this.track(kind + '|' + ref, this.db.delete(fleetDocs).where(and(eq(fleetDocs.kind, kind), eq(fleetDocs.ref, ref))));
  }

  pushSample(machineRef: string, s: Sample): void {
    const ring = this.samples.get(machineRef) ?? [];
    ring.push(s);
    if (ring.length > SAMPLE_RING) ring.splice(0, ring.length - SAMPLE_RING);
    this.samples.set(machineRef, ring);
  }
  seriesFor(machineRef: string): Sample[] { return this.samples.get(machineRef) ?? []; }
  // One observation per ten minutes, eight rotating UTC days cover a rolling seven-day query.
  recordStats(owner: string, ref: string, s: Sample, ptys: number, agents: number): void {
    const at = Date.parse(s.at);
    const now = Date.now();
    if (!Number.isFinite(at) || at < now - 7 * DAY || at > now) return;
    const point = { timestamp: s.at, cpu_pct: s.cpu_pct, mem_pct: s.mem_pct ?? -1, disk_pct: s.disk_pct ?? -1, active_ptys: ptys, active_agents: agents };
    const latest = this.latestStats.get(JSON.stringify([owner, ref]));
    if (!latest || Date.parse(latest.timestamp) <= at) this.latestStats.set(JSON.stringify([owner, ref]), point);
    const day = Math.floor(at / DAY);
    const key = JSON.stringify([owner, ref, day % 8]);
    const saved = this.get<{ day: number; points: Record<number, StatsPoint> }>('stats_day', key);
    const points = saved?.day === day ? saved.points : {};
    const bucket = Math.floor(at / STATS_BUCKET_MS);
    if (!points[bucket]) this.put('stats_day', key, owner, { day, points: { ...points, [bucket]: point } });
  }

  statsPoints(owner: string, ref: string, since: number, until: number): StatsPoint[] {
    const points = new Map<number, StatsPoint>();
    for (let day = Math.floor(since / DAY); day <= Math.floor(until / DAY); day++) {
      const saved = this.get<{ day: number; points: Record<number, StatsPoint> }>('stats_day', JSON.stringify([owner, ref, day % 8]));
      if (saved?.day === day) for (const point of Object.values(saved.points)) {
        const at = Date.parse(point.timestamp);
        if (at >= since && at <= until) points.set(Math.floor(at / STATS_BUCKET_MS), point);
      }
    }
    const latest = this.latestStats.get(JSON.stringify([owner, ref]));
    const at = Date.parse(latest?.timestamp ?? '');
    if (latest && at >= since && at <= until) points.set(Math.floor(at / STATS_BUCKET_MS), latest);
    return [...points.values()].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  }

  dropSamples(machineRef: string, owner: string): void {
    this.samples.delete(machineRef);
    this.latestStats.delete(JSON.stringify([owner, machineRef]));
    for (let slot = 0; slot < 8; slot++) this.delete('stats_day', JSON.stringify([owner, machineRef, slot]));
  }
}
