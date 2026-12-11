import type {
  ExecutionLease, AcceptanceCommand, AcceptanceResult, AdmissionResult, ExecutionReceipt, GoalEvidence, OutboxEntry, ReconcileEvidence, RunAdmission, RunCursor, RunEventAppend,
  RunSnapshot, RunTransitionEvent, TransitionInput, EventAppendResult,
} from './types.js';

/** Transaction-scoped lifecycle writes. Outbox admission is included so a worker
 * can atomically publish the effect that corresponds to a canonical revision. */
export type RunTransaction = Pick<RunRepository, 'admit' | 'transition' | 'appendEvent'> & Pick<RunOutboxRepository, 'enqueue'>;
export interface RunRepository {
  admit(command: RunAdmission): Promise<AdmissionResult>;
  transition(input: TransitionInput): Promise<RunSnapshot>;
  appendEvent(event: RunEventAppend): Promise<EventAppendResult>;
  read(runRef: string, ownerRef: string): Promise<RunSnapshot | null>;
  withTransaction<T>(fn: (tx: RunTransaction) => Promise<T>): Promise<T>;
}

export interface RunEventRepository {
  append(event: RunEventAppend): Promise<EventAppendResult>;
  read(runRef: string, ownerRef: string, cursor?: RunCursor): Promise<RunEventAppend[]>;
  cursor(ownerRef: string): Promise<RunCursor>;
}

export interface ReceiptRepository {
  /** Durable adapters commit the receipt and its run CAS in one transaction. */
  settle?(receipt: ExecutionReceipt, transition: TransitionInput): Promise<RunSnapshot>;
  put(receipt: ExecutionReceipt): Promise<ExecutionReceipt>;
  read(receiptRef: string, ownerRef: string): Promise<ExecutionReceipt | null>;
}

export interface RunOutboxRepository {
  enqueue(entry: OutboxEntry): Promise<OutboxEntry>;
  read(effectRef: string, ownerRef: string): Promise<OutboxEntry | null>;
  ack(effectRef: string, ownerRef: string, fencingToken?: string): Promise<OutboxEntry | null>;
}

export interface GoalEvidencePort {
  append(evidence: GoalEvidence): Promise<GoalEvidence>;
  read(goalRef: string, ownerRef: string): Promise<GoalEvidence[]>;
}

export type WorktreeLease = { worktree_ref: string; owner_ref: string; local_dir?: string; revision: number; lease_status: string; active_writer_run_ref?: string };
export interface WorktreeLeasePort { read(worktreeRef: string, ownerRef: string): Promise<WorktreeLease | null> }
export interface ExecutionLeasePort { read(leaseRef: string, ownerRef: string): Promise<ExecutionLease | null> }
export type EvidenceVerifier = (run: RunSnapshot, lease: ExecutionLease) => Promise<AcceptanceResult>;
export interface AcceptanceRunner { run(input: { command: AcceptanceCommand; cwd: string; timeout_ms?: number }): Promise<AcceptanceResult> }
export interface ReconcilePort {
  inspect(input: { owner_ref: string; run_ref: string; command_ref: string; payload_digest: string; revision: number; opaque_refs: string[] }): Promise<Omit<ReconcileEvidence, 'evidence_ref' | 'created_at'>>;
}
export interface ReconcileEvidenceRepository { append(evidence: ReconcileEvidence): Promise<ReconcileEvidence>; read(runRef: string, ownerRef: string): Promise<ReconcileEvidence[]> }
export interface RunAuditPort { append(entry: { audit_ref: string; owner_ref: string; run_ref: string; action: string; detail: Record<string, unknown>; at: string }): Promise<void> }

// Kept as a named type so adapters can accept an event transition without exposing
// provider/SQL details in their public surface.
export type LifecycleTransition = { run_ref: string; owner_ref: string; event: RunTransitionEvent };
