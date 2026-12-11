export * from '../../../packages/contracts/src/run-kernel.js';

/** Canonical Run-kernel contracts. These types deliberately contain references and
 * digests only; provider payloads, prompts, SQL rows, and host paths stay outside. */

export const RUN_STATUSES = [
  'accepted', 'queued', 'running', 'cancelling', 'cancelled', 'succeeded', 'failed', 'unknown', 'reconciling',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export type TerminalRunStatus = 'cancelled' | 'succeeded' | 'failed';
export const TERMINAL_RUN_STATUSES = ['cancelled', 'succeeded', 'failed'] as const satisfies readonly TerminalRunStatus[];

export type RunAdmission = {
  owner_ref: string;
  run_ref: string;
  command_ref: string;
  payload_digest: string;
  source?: string;
  correlation_ref?: string;
};

export type RunSnapshot = {
  owner_ref: string;
  run_ref: string;
  command_ref: string;
  payload_digest: string;
  status: RunStatus;
  revision: number;
  fencing_token?: string;
  reconcile_required: boolean;
  created_at: string;
  updated_at: string;
};

export type RunTransitionEvent = {
  event_ref: string;
  to: RunStatus;
  reason?: string;
  receipt_ref?: string;
  /** Required when correcting one terminal state to another. */
  evidence_ref?: string;
  reconcile?: boolean;
};

export type TransitionInput = {
  owner_ref: string;
  run_ref: string;
  expected_revision: number;
  event: RunTransitionEvent;
  fencing_token?: string;
};

export type AdmissionResult = { snapshot: RunSnapshot; replayed: boolean };
import type { RunEvent as SpineRunEvent, RunEventKind } from '../spine/run-events.js';

export type RunEventV1 = SpineRunEvent;
export type RunEventAppend = {
  schema: 'assistant.run_event.v1';
  observation_kind: 'run_event';
  event_ref: string;
  owner_ref: string;
  dedupe_key: string;
  run_id: string;
  parent_run_id?: string;
  actor?: { kind: 'bot' | 'user' | 'runtime' | 'schedule'; ref: string };
  kind: RunEventKind;
  tool?: string;
  target?: string;
  cwd?: string;
  tokens?: { input?: number; output?: number; cache_read?: number; cache_write?: number; reasoning?: number; state: 'actual' | 'estimated' | 'unknown' };
  source: 'native' | 'hook' | 'transcript';
  started_at: string;
  ended_at?: string;
  status?: 'ok' | 'error' | 'denied' | 'cancelled' | 'unknown';
  evidence_ref?: string;
  source_call_id?: string;
  turn_id?: string;
  gap?: { reason: string; from: string; to?: string };
  backfill?: boolean;
  out_of_scope?: boolean;
  projected_from?: string;
  seq: number;
};

export type RunCursor = { owner_ref: string; seq: number };
export type EventAppendResult = { event_ref: string; replayed: boolean; event: RunEventAppend };

export type ReceiptDecision = 'accepted' | 'rejected' | 'reconcile_required';

export type AcceptanceCommand = { command: string; argv: string[] };
export type AcceptanceResult = { exit_code: number; stdout?: string; stderr?: string; duration_ms?: number; timed_out?: boolean };
export type ReconcileOutcome = 'effect_confirmed' | 'no_effect_proven' | 'insufficient';
export type ReconcileEvidence = {
  evidence_ref: string;
  owner_ref: string;
  run_ref: string;
  command_ref: string;
  payload_digest: string;
  revision: number;
  outcome: ReconcileOutcome;
  opaque_refs: string[];
  receipt_ref?: string;
  reason?: string;
  created_at: string;
};

export type OutboxEntry = {
  effect_ref: string;
  owner_ref: string;
  run_ref: string;
  command_ref: string;
  payload_digest: string;
  status: 'pending' | 'leased' | 'acked' | 'unknown';
  fencing_token?: string;
};

export type GoalEvidence = {
  evidence_ref: string;
  owner_ref: string;
  goal_ref: string;
  run_ref: string;
  receipt_ref?: string;
  kind: 'run_receipt' | 'completion_evidence';
  digest: string;
};
