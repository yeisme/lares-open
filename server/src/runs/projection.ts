import type { ArtifactService } from '../artifacts.js';
import { ControlPlaneApiError } from '../errors.js';
import { evaluateAttention, type AttentionReason } from '../triage.js';
import { runtimeKindFromRef } from '../agents-audit.js';
import type { AsyncAdmissionResponse, Run } from './types.js';
import type { Store } from '../goals/store.js';

export interface RunProjectionPorts extends Pick<RunProjection, 'projectAsyncAdmission'> {
  readonly artifacts: ArtifactService;
  readonly store: Store;
}

export class RunProjection {
  constructor(private readonly ports: RunProjectionPorts) {}

  rawReasonForRun(run: Run): AttentionReason | undefined {
    if (run.status === 'waiting_approval') return 'approval_pending';
    if (run.status === 'unknown' || run.status === 'reconcile_required') return 'reconcile_required';
    if (run.status === 'completed') return 'unseen_done';
    return undefined;
  }

  projectAsyncAdmission(run: Run, receiptRef = run.receipt_ref ?? run.idempotency_key) {
    const queueState = run.queue_state ?? (
      run.status === 'accepted' ? 'queued' :
        run.status === 'running' || run.status === 'waiting_approval' ? 'claimed' :
          run.status === 'unknown' || run.status === 'reconcile_required' ? 'unknown' :
            run.status === 'completed' ? 'completed' : run.status === 'failed' || run.status === 'permission_denied' ? 'failed' :
              run.status === 'cancelled' ? 'cancelled' : 'claimed'
    );
    return {
      admission_status: queueState === 'queued' ? 'queued' as const : 'claimed' as const,
      run_ref: run.ref,
      queue_state: queueState,
      accepted_at: run.queue_enqueued_at ?? run.created_at,
      receipt_ref: receiptRef,
      poll_url: `/v1/runs/${encodeURIComponent(run.ref)}`,
      events_url: `/v1/runs/${encodeURIComponent(run.ref)}/events`,
      retry_after_ms: queueState === 'queued' ? Number(process.env.PA_ASYNC_RETRY_AFTER_MS ?? 1000) : 0,
    } satisfies AsyncAdmissionResponse;
  }

  projectRun(run: Run) {
    const step_summary = this.ports.artifacts.summary(run.ref);
    const queue_state = run.queue_state ?? (
      run.status === 'accepted' ? 'queued'
        : run.status === 'running' || run.status === 'waiting_approval' ? 'claimed'
          : run.status === 'unknown' || run.status === 'reconcile_required' ? 'unknown'
            : run.status === 'completed' ? 'completed'
              : run.status === 'cancelled' ? 'cancelled' : 'failed'
    );
    const key = `run:${run.ref}`;
    const existing = this.ports.store.triageStates.get(key) ?? run.attention;
    const { attention } = evaluateAttention({
      rawReason: this.rawReasonForRun(run),
      turnSeq: run.turn_seq ?? run.revision ?? 1,
      existing,
    });
    const runtime_kind = runtimeKindFromRef(run.runtime_ref);
    return {
      ...run,
      ...(runtime_kind ? { runtime_kind } : {}),
      ...this.ports.projectAsyncAdmission(run),
      queue_state,
      attention,
      ...(step_summary ? { step_summary } : {}),
    };
  }

  listRunSteps(owner: string, runRef: string) {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    return {
      run_ref: runRef,
      steps: this.ports.artifacts.steps(runRef).map((s) => ({ ...s, artifact_refs: [...s.artifact_refs] })),
      step_summary: this.ports.artifacts.summary(runRef) ?? null,
    };
  }
}
