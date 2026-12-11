import { isDeepStrictEqual } from 'node:util'
import { sql } from 'drizzle-orm'
import type { AssistantDb } from '../db/client.js'
import { RunKernelError } from './errors.js'
import { assertTransition, transition } from './lifecycle.js'
import { assertRunEventContract } from './event-contract.js'
import type { AdmissionResult, ExecutionReceipt, ReconcileEvidence, RunAdmission, RunCursor, RunEventAppend, RunSnapshot, TransitionInput, EventAppendResult, OutboxEntry } from './types.js'
import type { ReconcileEvidenceRepository, ReceiptRepository, RunAuditPort, RunEventRepository, RunOutboxRepository, RunRepository, RunTransaction, WorktreeLeasePort, WorktreeLease } from './ports.js'

type Exec = Pick<AssistantDb, 'execute'>
type TransactionalExec = Exec & { transaction: (fn: (tx: Exec) => Promise<unknown>) => Promise<unknown> }
const row = <T>(v: unknown): T | undefined => (v as T[])[0]
const count = (v: unknown): number => Number((v as { count?: number })?.count ?? 0)
const parse = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T
const json = (v: unknown) => sql`${JSON.stringify(v ?? {})}::jsonb`

function snapshot(r: Record<string, unknown>): RunSnapshot {
  return {
    owner_ref: String(r.owner_ref), run_ref: String(r.run_ref), command_ref: String(r.command_ref), payload_digest: String(r.payload_digest),
    status: r.status as RunSnapshot['status'], revision: Number(r.revision),
    ...(r.fencing_token ? { fencing_token: String(r.fencing_token) } : {}), reconcile_required: Number(r.reconcile_required) === 1,
    created_at: new Date(String(r.created_at)).toISOString(), updated_at: new Date(String(r.updated_at)).toISOString(),
  }
}

/**
 * Canonical run persistence. Every transaction callback receives repositories
 * backed by the same Drizzle transaction handle; it cannot accidentally fall
 * back to the pool and commit only part of an admission/settlement.
 */
export class KernelRunRepository implements RunRepository {
  constructor(private readonly db: Exec) {}

  async admit(c: RunAdmission): Promise<AdmissionResult> {
    const old = await this.read(c.run_ref, c.owner_ref)
    if (old) {
      if (old.command_ref !== c.command_ref || old.payload_digest !== c.payload_digest) throw new RunKernelError('revision_conflict')
      return { snapshot: old, replayed: true }
    }
    const result = await this.db.execute(sql`
      INSERT INTO assistant_kernel_runs (run_ref, owner_ref, command_ref, payload_digest, status, revision, reconcile_required)
      VALUES (${c.run_ref}, ${c.owner_ref}, ${c.command_ref}, ${c.payload_digest}, 'accepted', 0, 0)
      ON CONFLICT (run_ref) DO NOTHING
    `)
    if (!count(result)) return { snapshot: (await this.read(c.run_ref, c.owner_ref))!, replayed: true }
    return { snapshot: (await this.read(c.run_ref, c.owner_ref))!, replayed: false }
  }

  async read(ref: string, owner: string): Promise<RunSnapshot | null> {
    const r = row<Record<string, unknown>>(await this.db.execute(sql`
      SELECT * FROM assistant_kernel_runs WHERE run_ref = ${ref} AND owner_ref = ${owner}
    `))
    return r ? snapshot(r) : null
  }

  async transition(i: TransitionInput): Promise<RunSnapshot> {
    const current = await this.read(i.run_ref, i.owner_ref)
    if (!current) throw new RunKernelError('owner_not_found')
    assertTransition(current, i)
    const next = transition(current, i)
    const result = await this.db.execute(sql`
      UPDATE assistant_kernel_runs
      SET status = ${next.status}, revision = ${next.revision},
          reconcile_required = ${next.reconcile_required ? 1 : 0},
          fencing_token = COALESCE(${i.fencing_token ?? null}, fencing_token), updated_at = now()
      WHERE run_ref = ${i.run_ref} AND owner_ref = ${i.owner_ref} AND revision = ${i.expected_revision}
    `)
    if (!count(result)) throw new RunKernelError('revision_conflict')
    const events = new KernelEventRepository(this.db)
    const seq = await events.nextSeq(i.owner_ref)
    await events.append({
      schema: 'assistant.run_event.v1', observation_kind: 'run_event', event_ref: i.event.event_ref,
      owner_ref: i.owner_ref, dedupe_key: i.event.event_ref, run_id: i.run_ref, kind: 'turn.finished', source: 'native',
      started_at: new Date().toISOString(), status: next.status === 'unknown' ? 'unknown' : next.status === 'failed' ? 'error' : next.status === 'succeeded' ? 'ok' : undefined,
      evidence_ref: i.event.evidence_ref, seq,
    })
    return (await this.read(i.run_ref, i.owner_ref))!
  }

  async appendEvent(event: RunEventAppend): Promise<EventAppendResult> { return new KernelEventRepository(this.db).append(event) }
  async enqueue(entry: OutboxEntry): Promise<OutboxEntry> { return new KernelOutboxRepository(this.db).enqueue(entry) }

  async withTransaction<T>(fn: (tx: RunTransaction) => Promise<T>): Promise<T> {
    // Drizzle's transaction handle is used for PGlite and postgres alike. The
    // callback repositories are deliberately constructed from `tx`, not `this`:
    // run CAS, event append and outbox enqueue therefore commit/rollback as one.
    const transactional = this.db as TransactionalExec
    if (typeof transactional.transaction !== 'function') throw new Error('durable run repository requires a transactional Drizzle handle')
    return await transactional.transaction(async (tx) => fn(new KernelRunRepository(tx))) as T
  }
}

export class KernelEventRepository implements RunEventRepository {
  constructor(private readonly db: Exec) {}
  async append(e: RunEventAppend): Promise<EventAppendResult> {
    assertRunEventContract(e)
    const old = row<{ event_json: unknown }>(await this.db.execute(sql`
      SELECT event_json FROM assistant_kernel_events WHERE owner_ref = ${e.owner_ref} AND dedupe_key = ${e.dedupe_key}
    `))
    if (old) return { event_ref: e.event_ref, replayed: true, event: parse<RunEventAppend>(old.event_json) }
    await this.db.execute(sql`
      INSERT INTO assistant_kernel_events (event_ref, owner_ref, run_ref, dedupe_key, seq, event_json)
      VALUES (${e.event_ref}, ${e.owner_ref}, ${e.run_id}, ${e.dedupe_key}, ${e.seq}, ${json(e)})
    `)
    // Keep allocator state aligned with events appended by callers that already
    // have a cursor. This is part of the surrounding transaction when present.
    await this.db.execute(sql`
      INSERT INTO assistant_kernel_event_sequences (owner_ref, next_seq) VALUES (${e.owner_ref}, ${e.seq})
      ON CONFLICT (owner_ref) DO UPDATE SET next_seq = GREATEST(assistant_kernel_event_sequences.next_seq, EXCLUDED.next_seq)
    `)
    return { event_ref: e.event_ref, replayed: false, event: e }
  }
  async read(run: string, owner: string, cursor?: RunCursor): Promise<RunEventAppend[]> {
    const rows = await this.db.execute(sql`
      SELECT event_json FROM assistant_kernel_events
      WHERE owner_ref = ${owner} AND run_ref = ${run} ${cursor ? sql`AND seq > ${cursor.seq}` : sql``} ORDER BY seq
    `)
    return (rows as unknown as Array<{ event_json: unknown }>).map((r) => parse<RunEventAppend>(r.event_json))
  }
  async cursor(owner: string): Promise<RunCursor> {
    const r = row<{ seq: number }>(await this.db.execute(sql`SELECT COALESCE(MAX(seq), 0) AS seq FROM assistant_kernel_events WHERE owner_ref = ${owner}`))
    return { owner_ref: owner, seq: Number(r?.seq ?? 0) }
  }
  /** Allocate a sequence inside the current transaction. A row-level update
   * prevents concurrent runs for one owner from choosing the same event seq. */
  async nextSeq(owner: string): Promise<number> {
    const r = row<{ seq: number }>(await this.db.execute(sql`
      INSERT INTO assistant_kernel_event_sequences (owner_ref, next_seq) VALUES (${owner}, 1)
      ON CONFLICT (owner_ref) DO UPDATE SET next_seq = assistant_kernel_event_sequences.next_seq + 1
      RETURNING next_seq AS seq
    `))
    if (!r) throw new Error('kernel event sequence allocation failed')
    return Number(r.seq)
  }
}

export class KernelReceiptRepository implements ReceiptRepository {
  constructor(private readonly db: Exec) {}
  async settle(receipt: ExecutionReceipt, input: TransitionInput): Promise<RunSnapshot> {
    return await (this.db as TransactionalExec).transaction(async tx => {
      const next = await new KernelRunRepository(tx).transition(input)
      await new KernelReceiptRepository(tx).put(receipt)
      return next
    }) as RunSnapshot
  }
  async put(r: ExecutionReceipt) {
    const saved = await this.db.execute(sql`INSERT INTO assistant_kernel_receipts (receipt_ref, owner_ref, run_ref, receipt_json)
      VALUES (${r.receipt_ref}, ${r.owner_ref}, ${r.run_ref}, ${json(r)}) ON CONFLICT DO NOTHING`)
    if (!count(saved) && !isDeepStrictEqual(await this.read(r.receipt_ref, r.owner_ref), r)) throw new RunKernelError('revision_conflict')
    return r
  }
  async read(ref: string, owner: string) { const r = row<{ receipt_json: unknown }>(await this.db.execute(sql`SELECT receipt_json FROM assistant_kernel_receipts WHERE receipt_ref = ${ref} AND owner_ref = ${owner}`)); return r ? parse<ExecutionReceipt>(r.receipt_json) : null }
}

export class KernelOutboxRepository implements RunOutboxRepository {
  constructor(private readonly db: Exec) {}
  async enqueue(e: OutboxEntry) {
    await this.db.execute(sql`INSERT INTO assistant_kernel_outbox (effect_ref, owner_ref, run_ref, command_ref, payload_digest, status, fencing_token) VALUES (${e.effect_ref}, ${e.owner_ref}, ${e.run_ref}, ${e.command_ref}, ${e.payload_digest}, ${e.status}, ${e.fencing_token ?? null}) ON CONFLICT DO NOTHING`)
    return (await this.read(e.effect_ref, e.owner_ref))!
  }
  async read(ref: string, owner: string) {
    const r = row<Record<string, unknown>>(await this.db.execute(sql`SELECT * FROM assistant_kernel_outbox WHERE effect_ref = ${ref} AND owner_ref = ${owner}`))
    return r ? { effect_ref: String(r.effect_ref), owner_ref: String(r.owner_ref), run_ref: String(r.run_ref), command_ref: String(r.command_ref), payload_digest: String(r.payload_digest), status: r.status as OutboxEntry['status'], ...(r.fencing_token ? { fencing_token: String(r.fencing_token) } : {}) } : null
  }
  async ack(ref: string, owner: string, token?: string) {
    const existing = await this.read(ref, owner)
    if (!existing) return null
    if (existing.fencing_token !== undefined && existing.fencing_token !== token) throw new RunKernelError('worker_fenced')
    if (existing.status === 'acked') return existing
    const result = await this.db.execute(sql`UPDATE assistant_kernel_outbox SET status = 'acked', updated_at = now() WHERE effect_ref = ${ref} AND owner_ref = ${owner} AND (fencing_token IS NULL OR fencing_token = ${token ?? ''})`)
    if (!count(result)) return null
    return this.read(ref, owner)
  }
}

export class KernelEvidenceRepository implements ReconcileEvidenceRepository {
  constructor(private readonly db: Exec) {}
  async append(e: ReconcileEvidence) { await this.db.execute(sql`INSERT INTO assistant_kernel_evidence (evidence_ref, owner_ref, run_ref, evidence_json) VALUES (${e.evidence_ref}, ${e.owner_ref}, ${e.run_ref}, ${json(e)}) ON CONFLICT DO NOTHING`); return e }
  async read(run: string, owner: string) { const rows = await this.db.execute(sql`SELECT evidence_json FROM assistant_kernel_evidence WHERE run_ref = ${run} AND owner_ref = ${owner} ORDER BY created_at`); return (rows as unknown as Array<{ evidence_json: unknown }>).map((r) => parse<ReconcileEvidence>(r.evidence_json)) }
}

export class KernelWorktreeLeasePort implements WorktreeLeasePort {
  constructor(private readonly db: Exec) {}
  async read(ref: string, owner: string): Promise<WorktreeLease | null> {
    const r = row<Record<string, unknown>>(await this.db.execute(sql`SELECT worktree_ref, owner_ref, lease_status, revision, active_writer_run_ref, state_json FROM assistant_worktree_leases WHERE worktree_ref = ${ref} AND owner_ref = ${owner}`))
    if (!r) return null
    const state = parse<Record<string, unknown>>(r.state_json)
    return { worktree_ref: String(r.worktree_ref), owner_ref: String(r.owner_ref), revision: Number(r.revision), lease_status: String(r.lease_status), ...(r.active_writer_run_ref ? { active_writer_run_ref: String(r.active_writer_run_ref) } : {}), ...(typeof state.local_dir === 'string' ? { local_dir: state.local_dir } : {}) }
  }
}

export class KernelAuditPort implements RunAuditPort {
  constructor(private readonly db: Exec) {}
  async append(entry: Parameters<RunAuditPort['append']>[0]) {
    const events = new KernelEventRepository(this.db)
    const seq = await events.nextSeq(entry.owner_ref)
    await this.db.execute(sql`INSERT INTO assistant_kernel_events (event_ref, owner_ref, run_ref, dedupe_key, seq, event_json) VALUES (${entry.audit_ref}, ${entry.owner_ref}, ${entry.run_ref}, ${entry.audit_ref}, ${seq}, ${json(entry)}) ON CONFLICT DO NOTHING`)
  }
}

export type KernelDbPorts = { runs: KernelRunRepository; events: KernelEventRepository; receipts: KernelReceiptRepository; outbox: KernelOutboxRepository; evidence: KernelEvidenceRepository; worktrees: KernelWorktreeLeasePort; audit: KernelAuditPort }
export type ShadowRun = { runRef: string; status: string }
export type ShadowDiff = { equal: boolean; canonical_count: number; legacy_count: number; mismatches: string[] }
export async function shadowDiffRuns(db: Exec, owner: string, legacy: { listRuns(ownerRef: string): Promise<ShadowRun[]> }): Promise<ShadowDiff> {
  const rows = await db.execute(sql`SELECT run_ref, status FROM assistant_kernel_runs WHERE owner_ref = ${owner} ORDER BY run_ref`) as unknown as Array<{ run_ref: string; status: string }>
  const old = await legacy.listRuns(owner)
  const legacyByRef = new Map(old.map((r) => [r.runRef, r.status]))
  const mismatches = rows.filter((r) => { const expected = r.status === 'accepted' ? 'admitted' : r.status; return legacyByRef.get(r.run_ref) !== expected }).map((r) => r.run_ref)
  return { equal: mismatches.length === 0 && rows.length === old.length, canonical_count: rows.length, legacy_count: old.length, mismatches }
}
export function createKernelDbPorts(db: AssistantDb): KernelDbPorts { return { runs: new KernelRunRepository(db), events: new KernelEventRepository(db), receipts: new KernelReceiptRepository(db), outbox: new KernelOutboxRepository(db), evidence: new KernelEvidenceRepository(db), worktrees: new KernelWorktreeLeasePort(db), audit: new KernelAuditPort(db) } }
