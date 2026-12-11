import { eq, and } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { ensureRoutineTables } from '../db/migrate.js';
import { assistantRoutineFirings, assistantRoutines } from '../db/schema.js';
import type { FiringRecord, RoutineRecord } from './types.js';

const parseJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

/**
 * Memory-first routine state with write-through to `assistant_routines` / `assistant_routine_firings`
 * (same shape as StewardStore / PushStore). Works unattached, which is how most tests run.
 * One instance per RoutineService (i.e. per ControlPlane), so tests do not share state.
 */
export class RoutineStore {
  readonly routines = new Map<string, RoutineRecord>();
  readonly firings = new Map<string, FiringRecord>();
  /** `(owner_ref, routine_ref, slot_key)` -> firing_ref; mirrors the unique index so dedupe survives restarts. */
  private readonly slots = new Map<string, string>();
  private readonly byRun = new Map<string, string>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  /** Last write-through failure; surfaced to operators/tests, never swallowed silently. */
  lastWriteError?: unknown;

  async attach(db: AssistantDb): Promise<void> {
    await ensureRoutineTables(db);
    this.db = db;
    for (const r of await db.select().from(assistantRoutines)) {
      const rec = parseJson<RoutineRecord>(r.dataJson);
      this.routines.set(r.routineRef, { ...rec, owner_ref: r.ownerRef, revision: r.revision });
    }
    for (const r of await db.select().from(assistantRoutineFirings)) {
      const rec = parseJson<FiringRecord>(r.dataJson);
      this.firings.set(r.firingRef, { ...rec, owner_ref: r.ownerRef });
      this.slots.set(slotId(r.ownerRef, r.routineRef, r.slotKey), r.firingRef);
      if (r.runRef) this.byRun.set(r.runRef, r.firingRef);
    }
  }

  reset(): void { this.routines.clear(); this.firings.clear(); this.slots.clear(); this.byRun.clear(); this.db = undefined; this.pending = []; }
  async settle(): Promise<void> { const p = this.pending; this.pending = []; await Promise.all(p); }

  private write(op: Promise<unknown>): void {
    this.pending.push(op.catch((err) => { this.lastWriteError = err; console.error('routine store write failed', err); }));
  }

  putRoutine(rec: RoutineRecord): void {
    this.routines.set(rec.routine_ref, rec);
    if (!this.db) return;
    const data = structuredClone(rec);
    const values = {
      routineRef: rec.routine_ref, ownerRef: rec.owner_ref, state: rec.state,
      nextFireAt: rec.next_fire_at ? new Date(rec.next_fire_at) : null,
      revision: rec.revision, dataJson: data, createdAt: new Date(rec.created_at), updatedAt: new Date(rec.updated_at),
    };
    this.write(this.db.insert(assistantRoutines).values(values).onConflictDoUpdate({
      target: assistantRoutines.routineRef,
      set: { state: values.state, nextFireAt: values.nextFireAt, revision: values.revision, dataJson: data, updatedAt: values.updatedAt },
    }));
  }

  deleteRoutine(owner: string, routineRef: string): void {
    this.routines.delete(routineRef);
    for (const [ref, f] of [...this.firings]) {
      if (f.owner_ref === owner && f.routine_ref === routineRef) {
        this.firings.delete(ref);
        this.slots.delete(slotId(owner, routineRef, f.slot_key));
        if (f.run_ref) this.byRun.delete(f.run_ref);
      }
    }
    if (!this.db) return;
    this.write(this.db.delete(assistantRoutineFirings).where(and(eq(assistantRoutineFirings.ownerRef, owner), eq(assistantRoutineFirings.routineRef, routineRef))));
    this.write(this.db.delete(assistantRoutines).where(and(eq(assistantRoutines.ownerRef, owner), eq(assistantRoutines.routineRef, routineRef))));
  }

  slotTaken(owner: string, routineRef: string, slotKey: string): FiringRecord | undefined {
    const ref = this.slots.get(slotId(owner, routineRef, slotKey));
    return ref ? this.firings.get(ref) : undefined;
  }

  putFiring(rec: FiringRecord): void {
    this.firings.set(rec.firing_ref, rec);
    this.slots.set(slotId(rec.owner_ref, rec.routine_ref, rec.slot_key), rec.firing_ref);
    if (rec.run_ref) this.byRun.set(rec.run_ref, rec.firing_ref);
    if (!this.db) return;
    const data = structuredClone(rec);
    const values = {
      firingRef: rec.firing_ref, ownerRef: rec.owner_ref, routineRef: rec.routine_ref, slotKey: rec.slot_key,
      decision: rec.decision, outcome: rec.outcome ?? null, runRef: rec.run_ref ?? null,
      firedAt: new Date(rec.fired_at), finishedAt: rec.finished_at ? new Date(rec.finished_at) : null, dataJson: data,
    };
    this.write(this.db.insert(assistantRoutineFirings).values(values).onConflictDoUpdate({
      target: assistantRoutineFirings.firingRef,
      set: { decision: values.decision, outcome: values.outcome, runRef: values.runRef, finishedAt: values.finishedAt, dataJson: data },
    }));
  }

  firingForRun(runRef: string): FiringRecord | undefined {
    const ref = this.byRun.get(runRef);
    return ref ? this.firings.get(ref) : undefined;
  }

  firingsFor(owner: string, routineRef: string): FiringRecord[] {
    return [...this.firings.values()]
      .filter((f) => f.owner_ref === owner && f.routine_ref === routineRef)
      .sort((a, b) => b.fired_at.localeCompare(a.fired_at) || b.firing_ref.localeCompare(a.firing_ref));
  }
}

const slotId = (owner: string, routine: string, slot: string) => `${owner}\u0000${routine}\u0000${slot}`;
