import { isDeepStrictEqual } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { assertTransition, transition } from './lifecycle.js';
import { RunKernelError } from './errors.js';
import { assertRunEventContract } from './event-contract.js';
import { RUN_EVENT_SOURCE_PRIORITY } from './event-contract.js';
import type { GoalEvidencePort, ReceiptRepository, ReconcileEvidenceRepository, RunAuditPort, RunEventRepository, RunOutboxRepository, RunRepository, RunTransaction } from './ports.js';
import type { AdmissionResult, ExecutionReceipt, GoalEvidence, OutboxEntry, RunAdmission, RunCursor, RunEventAppend, RunSnapshot, EventAppendResult, TransitionInput } from './types.js';

const now = () => new Date().toISOString();
const clone = <T>(value: T): T => structuredClone(value);

export class InMemoryRunEventRepository implements RunEventRepository {
  readonly events = new Map<string, RunEventAppend>();
  readonly seqByOwner = new Map<string, number>();
  async append(event: RunEventAppend): Promise<EventAppendResult> {
    assertRunEventContract(event);
    const key = `${event.owner_ref}:${event.dedupe_key}`;
    const existing = this.events.get(key);
    if (existing) {
      const incomingRank = RUN_EVENT_SOURCE_PRIORITY[event.source];
      const existingRank = RUN_EVENT_SOURCE_PRIORITY[existing.source];
      const merged = { ...existing };
      let changed = false;
      for (const field of ['status', 'ended_at', 'tool', 'target', 'cwd', 'source_call_id', 'turn_id'] as const) {
        const value = event[field];
        if (value !== undefined && (merged[field] === undefined || (incomingRank > existingRank && merged[field] !== value))) {
          (merged as Record<string, unknown>)[field] = value;
          changed = true;
        }
      }
      if (event.tokens && (!merged.tokens || (event.tokens.state !== 'unknown' && merged.tokens.state === 'unknown') || (incomingRank > existingRank && event.tokens.state === 'actual'))) {
        merged.tokens = event.tokens;
        changed = true;
      }
      if (incomingRank > existingRank) { merged.source = event.source; changed = true; }
      if (changed) this.events.set(key, clone(merged));
      return { event_ref: existing.event_ref, replayed: true, event: clone(changed ? merged : existing) };
    }
    const last = this.seqByOwner.get(event.owner_ref) ?? 0;
    if (event.seq <= last) throw new RunKernelError('revision_conflict', 'event sequence must increase');
    this.seqByOwner.set(event.owner_ref, event.seq);
    this.events.set(key, clone(event));
    return { event_ref: event.event_ref, replayed: false, event: clone(event) };
  }
  async read(runRef: string, ownerRef: string, cursor?: RunCursor): Promise<RunEventAppend[]> {
    if (cursor && cursor.owner_ref !== ownerRef) return [];
    return [...this.events.values()].filter((e) => e.owner_ref === ownerRef && e.run_id === runRef && (!cursor || e.seq > cursor.seq)).sort((a, b) => a.seq - b.seq).map(clone);
  }
  async cursor(ownerRef: string): Promise<RunCursor> { return { owner_ref: ownerRef, seq: this.seqByOwner.get(ownerRef) ?? 0 }; }
}

export class InMemoryRunRepository implements RunRepository {
  readonly runs = new Map<string, RunSnapshot>();
  readonly events: InMemoryRunEventRepository;
  /** Transaction-scoped outbox is part of the same fake aggregate boundary. */
  readonly outbox: InMemoryRunOutboxRepository;
  private transactionTail: Promise<void> = Promise.resolve();
  /** Marks code running inside a transaction body, so same-stack reentry is rejected while
   *  an unrelated concurrent call queues behind the tail instead of being misread as nested. */
  private readonly transactionContext = new AsyncLocalStorage<true>();
  constructor(events = new InMemoryRunEventRepository(), outbox = new InMemoryRunOutboxRepository()) { this.events = events; this.outbox = outbox; }
  async admit(command: RunAdmission): Promise<AdmissionResult> {
    const existing = this.runs.get(`${command.owner_ref}:${command.run_ref}`);
    if (existing) {
      if (existing.command_ref !== command.command_ref || existing.payload_digest !== command.payload_digest) throw new RunKernelError('revision_conflict', 'run admission conflict');
      return { snapshot: clone(existing), replayed: true };
    }
    const stamp = now();
    const snapshot: RunSnapshot = { ...command, status: 'accepted', revision: 0, reconcile_required: false, created_at: stamp, updated_at: stamp };
    this.runs.set(`${command.owner_ref}:${command.run_ref}`, clone(snapshot));
    return { snapshot: clone(snapshot), replayed: false };
  }
  async read(runRef: string, ownerRef: string): Promise<RunSnapshot | null> {
    const run = this.runs.get(`${ownerRef}:${runRef}`);
    return run ? clone(run) : null;
  }
  async transition(input: TransitionInput): Promise<RunSnapshot> {
    const current = this.runs.get(`${input.owner_ref}:${input.run_ref}`);
    if (!current) throw new RunKernelError('owner_not_found');
    assertTransition(current, input);
    const next = transition(current, input);
    this.runs.set(`${input.owner_ref}:${input.run_ref}`, clone(next));
    return clone(next);
  }
  async appendEvent(event: RunEventAppend): Promise<EventAppendResult> { return this.events.append(event); }
  async enqueue(entry: OutboxEntry): Promise<OutboxEntry> { return this.outbox.enqueue(entry); }
  async withTransaction<T>(fn: (tx: RunTransaction) => Promise<T>): Promise<T> {
    // Serialize the fake transaction boundary. Without this queue, a rollback
    // snapshot taken by one overlapping transaction can erase another one's
    // already-committed writes.
    // Re-entering from inside a transaction body would await its own outer
    // boundary on `transactionTail` and deadlock, so it is rejected. The check
    // uses async context, not a shared flag: an unrelated concurrent call must
    // queue behind the running transaction instead of being mistaken for a
    // nested one.
    if (this.transactionContext.getStore()) throw new RunKernelError('nested_transaction');
    const run = this.transactionTail.then(async () => {
      const runBackup = new Map([...this.runs].map(([k, v]) => [k, clone(v)]));
      const eventBackup = new Map([...this.events.events].map(([k, v]) => [k, clone(v)]));
      const cursorBackup = new Map(this.events.seqByOwner);
      const outboxBackup = new Map([...this.outbox.entries].map(([k, v]) => [k, clone(v)]));
      try {
        return await this.transactionContext.run(true, () => fn(this));
      } catch (error) {
        this.runs.clear(); for (const [k, v] of runBackup) this.runs.set(k, v);
        this.events.events.clear(); for (const [k, v] of eventBackup) this.events.events.set(k, v);
        this.events.seqByOwner.clear(); for (const [k, v] of cursorBackup) this.events.seqByOwner.set(k, v);
        this.outbox.entries.clear(); for (const [k, v] of outboxBackup) this.outbox.entries.set(k, v);
        throw error;
      }
    });
    this.transactionTail = run.then(() => undefined, () => undefined);
    return run;
  }
}

export class InMemoryReceiptRepository implements ReceiptRepository {
  readonly receipts = new Map<string, ExecutionReceipt>();
  async put(receipt: ExecutionReceipt): Promise<ExecutionReceipt> {
    const key = `${receipt.owner_ref}:${receipt.receipt_ref}`;
    const prior = this.receipts.get(key);
    if (prior && !isDeepStrictEqual(prior, receipt)) throw new RunKernelError('revision_conflict');
    this.receipts.set(key, clone(receipt));
    return clone(receipt);
  }
  async read(receiptRef: string, ownerRef: string): Promise<ExecutionReceipt | null> { const r = this.receipts.get(`${ownerRef}:${receiptRef}`); return r ? clone(r) : null; }
}

export class InMemoryRunOutboxRepository implements RunOutboxRepository {
  readonly entries = new Map<string, OutboxEntry>();
  async enqueue(entry: OutboxEntry): Promise<OutboxEntry> { this.entries.set(`${entry.owner_ref}:${entry.effect_ref}`, clone(entry)); return clone(entry); }
  async read(effectRef: string, ownerRef: string): Promise<OutboxEntry | null> { const e = this.entries.get(`${ownerRef}:${effectRef}`); return e ? clone(e) : null; }
  async ack(effectRef: string, ownerRef: string, fencingToken?: string): Promise<OutboxEntry | null> {
    const e = this.entries.get(`${ownerRef}:${effectRef}`); if (!e) return null;
    if (e.fencing_token !== undefined && e.fencing_token !== fencingToken) throw new RunKernelError('worker_fenced');
    const next = { ...e, status: 'acked' as const }; this.entries.set(`${ownerRef}:${effectRef}`, next); return clone(next);
  }
}

export class InMemoryGoalEvidencePort implements GoalEvidencePort {
  readonly evidence = new Map<string, GoalEvidence[]>();
  async append(item: GoalEvidence): Promise<GoalEvidence> { const key = `${item.owner_ref}:${item.goal_ref}`; const list = this.evidence.get(key) ?? []; list.push(clone(item)); this.evidence.set(key, list); return clone(item); }
  async read(goalRef: string, ownerRef: string): Promise<GoalEvidence[]> { return (this.evidence.get(`${ownerRef}:${goalRef}`) ?? []).map(clone); }
}

export class InMemoryReconcileEvidenceRepository implements ReconcileEvidenceRepository {
  readonly evidence = new Map<string, import('./types.js').ReconcileEvidence[]>();
  async append(item: import('./types.js').ReconcileEvidence) { const key = item.owner_ref + ':' + item.run_ref; const list = this.evidence.get(key) ?? []; list.push(clone(item)); this.evidence.set(key, list); return clone(item); }
  async read(runRef: string, ownerRef: string) { return (this.evidence.get(ownerRef + ':' + runRef) ?? []).map(clone); }
}
export class InMemoryRunAuditPort implements RunAuditPort {
  readonly entries: Array<Parameters<RunAuditPort['append']>[0]> = [];
  async append(entry: Parameters<RunAuditPort['append']>[0]) { this.entries.push(clone(entry)); }
}
