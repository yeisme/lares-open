import { randomUUID } from 'node:crypto';
import type { ApplicationCommand, CanonicalResult } from './contracts.js';
import { uncertainRecovery } from './recovery.js';
import type { ReconcileEvidenceRepository, ReconcilePort, RunAuditPort, RunRepository } from '../run-kernel/ports.js';
import type { ReconcileEvidence, ReconcileOutcome, RunSnapshot } from '../run-kernel/types.js';

export type ReconcileIdentity = {
  owner_ref: string;
  run_ref: string;
  command_ref: string;
  payload_digest: string;
  revision: number;
};

export type ApplicationReconcileRequest = ReconcileIdentity & {
  opaque_refs?: string[];
  /** The original action is retained for a safe replacement command. */
  action: string;
  /** A replacement may only be explicitly requested after no-effect evidence. */
  create_new_command?: boolean;
};

export type ApplicationReconcileEvidence = Omit<ReconcileEvidence, 'evidence_ref' | 'created_at'> & {
  /** A provider-independent digest of the inspection evidence, not provider data. */
  evidence_digest?: string;
};

export type NewCommandFactory = (input: {
  original: ApplicationReconcileRequest;
  evidence: ReconcileEvidence;
  idempotency_key: string;
}) => Promise<ApplicationCommand> | ApplicationCommand;

export type ApplicationReconcileResult = {
  outcome: ReconcileOutcome;
  status: 'succeeded' | 'failed' | 'unknown' | 'reconcile_required';
  evidence: ReconcileEvidence;
  new_command?: ApplicationCommand;
  error?: { code: 'reconcile_identity_conflict'; message: string; retryable: false; recovery: { kind: 'ask_owner'; action: 'run.reconcile' } };
};

export type ApplicationReconcilerOptions = {
  reconcile: ReconcilePort;
  evidence?: ReconcileEvidenceRepository;
  audit?: RunAuditPort;
  now?: () => string;
  create_new_command?: NewCommandFactory;
  /** Optional kernel repository. If present, successful/failed/unknown transitions are fenced by revision. */
  runs?: Pick<RunRepository, 'read' | 'transition'>;
};

const ref = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;
const safeReason = (reason?: string) => reason
  ?.replaceAll(/https?:\/\/[^\s]+/gi, '[redacted-url]')
  .replaceAll(/(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s]+/gi, '[redacted-secret]')
  .replaceAll(/(?:^|[\s])\/(?:home|Users|private|tmp)\/[^\s]+/g, ' [redacted-path]')
  .slice(0, 500);

function identityError(): ApplicationReconcileResult['error'] {
  return {
    code: 'reconcile_identity_conflict',
    message: 'The reconcile identity does not match the original command.',
    retryable: false,
    recovery: { kind: 'ask_owner', action: 'run.reconcile' },
  };
}

function sameIdentity(expected: ReconcileIdentity, actual: Pick<ReconcileIdentity, 'owner_ref' | 'run_ref' | 'command_ref' | 'payload_digest' | 'revision'>): boolean {
  return expected.owner_ref === actual.owner_ref && expected.run_ref === actual.run_ref && expected.command_ref === actual.command_ref && expected.payload_digest === actual.payload_digest && expected.revision === actual.revision;
}

/**
 * Reconcile the original effect, never a client-supplied replacement payload.
 * Evidence is persisted before a replacement command is exposed. No evidence
 * is converted into `no_effect_proven`; the absence of authoritative evidence
 * remains `insufficient` and the original effect stays reconcile-only.
 */
export class ApplicationReconciler {
  private readonly clock: () => string;
  constructor(private readonly options: ApplicationReconcilerOptions) {
    this.clock = options.now ?? (() => new Date().toISOString());
  }

  async reconcile(request: ApplicationReconcileRequest): Promise<ApplicationReconcileResult> {
    const run = this.options.runs ? await this.options.runs.read(request.run_ref, request.owner_ref) : null;
    if (this.options.runs && (!run || !sameIdentity(request, run))) return this.conflict(request);
    if (run && (!sameIdentity(request, run) || run.status !== 'unknown')) return this.conflict(request);

    const opaque_refs = [...new Set((request.opaque_refs ?? []).filter((ref) => ref.length > 0).slice(0, 32))];
    let inspected: Omit<ReconcileEvidence, 'evidence_ref' | 'created_at'>;
    try {
      inspected = await this.options.reconcile.inspect({
        owner_ref: request.owner_ref, run_ref: request.run_ref, command_ref: request.command_ref,
        payload_digest: request.payload_digest, revision: request.revision, opaque_refs,
      });
    } catch {
      inspected = {
        owner_ref: request.owner_ref, run_ref: request.run_ref, command_ref: request.command_ref,
        payload_digest: request.payload_digest, revision: request.revision,
        outcome: 'insufficient', opaque_refs, reason: 'reconcile_inspection_unavailable',
      };
    }

    // An inspector is untrusted at the boundary: its identity must exactly
    // match the original command. Do not persist or act on mismatched evidence.
    if (!sameIdentity(request, inspected as ReconcileIdentity) || inspected.owner_ref !== request.owner_ref) return this.conflict(request);
    const evidence: ReconcileEvidence = {
      ...inspected,
      opaque_refs: [...new Set(inspected.opaque_refs.filter((opaque: string) => opaque.length > 0).slice(0, 32))],
      reason: safeReason(inspected.reason), evidence_ref: ref('evidence'), created_at: this.clock(),
    };
    await this.options.evidence?.append(evidence);
    await this.options.audit?.append({
      audit_ref: ref('audit'), owner_ref: request.owner_ref, run_ref: request.run_ref,
      action: 'application.reconciled', at: this.clock(),
      detail: {
        outcome: evidence.outcome, evidence_ref: evidence.evidence_ref,
        command_ref: evidence.command_ref, payload_digest: evidence.payload_digest,
        revision: evidence.revision, opaque_refs: evidence.opaque_refs,
      },
    });

    if (evidence.outcome === 'effect_confirmed') {
      await this.transition(run, request, 'succeeded', evidence.evidence_ref);
      return { outcome: evidence.outcome, status: 'succeeded', evidence };
    }
    if (evidence.outcome !== 'no_effect_proven') {
      // Insufficient evidence cannot be made terminal and cannot authorize a retry.
      await this.transition(run, request, 'unknown', evidence.evidence_ref);
      return { outcome: 'insufficient', status: 'unknown', evidence };
    }

    await this.transition(run, request, 'failed', evidence.evidence_ref);
    if (!request.create_new_command) return { outcome: evidence.outcome, status: 'failed', evidence };
    if (!this.options.create_new_command) return { outcome: evidence.outcome, status: 'failed', evidence };
    const idempotency_key = `reconcile_${randomUUID().replaceAll('-', '')}`;
    const replacement = await this.options.create_new_command({ original: request, evidence, idempotency_key });
    // A replacement reuses no original command identity and must be fenced by a
    // new idempotency key. Returning a malformed replacement would make a safe
    // no-effect proof indistinguishable from a replay.
    if (replacement.command_ref === request.command_ref || replacement.idempotency.key !== idempotency_key) {
      return { outcome: evidence.outcome, status: 'failed', evidence, error: identityError() };
    }
    return { outcome: evidence.outcome, status: 'failed', evidence, new_command: replacement };
  }

  private async transition(run: RunSnapshot | null, request: ApplicationReconcileRequest, status: 'succeeded' | 'failed' | 'unknown', evidence_ref: string): Promise<void> {
    if (!run || !this.options.runs) return;
    await this.options.runs.transition({
      owner_ref: request.owner_ref, run_ref: request.run_ref, expected_revision: run.revision,
      event: { event_ref: ref('evt_reconciled'), to: status, evidence_ref, reconcile: true },
    });
  }

  private async conflict(request: ApplicationReconcileRequest): Promise<ApplicationReconcileResult> {
    const evidence: ReconcileEvidence = {
      owner_ref: request.owner_ref, run_ref: request.run_ref, command_ref: request.command_ref,
      payload_digest: request.payload_digest, revision: request.revision, outcome: 'insufficient',
      opaque_refs: [], reason: 'reconcile_identity_conflict', evidence_ref: ref('evidence'), created_at: this.clock(),
    };
    await this.options.audit?.append({
      audit_ref: ref('audit'), owner_ref: request.owner_ref, run_ref: request.run_ref,
      action: 'application.reconcile_identity_conflict', at: this.clock(),
      detail: { command_ref: request.command_ref, payload_digest: request.payload_digest, revision: request.revision },
    });
    return { outcome: 'insufficient', status: 'reconcile_required', evidence, error: identityError() };
  }
}

export function reconcileApplication(options: ApplicationReconcilerOptions, request: ApplicationReconcileRequest): Promise<ApplicationReconcileResult> {
  return new ApplicationReconciler(options).reconcile(request);
}

/** Build the canonical unknown result presented while reconciliation is pending. */
export function reconcileRequiredResult(command: Pick<ApplicationCommand, 'command_ref' | 'action'>, accepted_at = new Date().toISOString()): CanonicalResult {
  const recovery = uncertainRecovery('effect_uncertain');
  return {
    schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action,
    status: 'reconcile_required', outcome: 'uncertain', resource: null, receipt_ref: null, events: null,
    error: { code: 'effect_uncertain', message: 'The request outcome is uncertain (effect uncertain).', retryable: false, recovery },
    recovery, replayed: false, accepted_at,
  };
}
