import { z } from 'zod'

export const EXECUTION_LEASE_KINDS = ['control_plane_memory', 'artifact_sandbox', 'connector_session', 'remote_pty', 'host_worktree'] as const
export type ExecutionLeaseKind = typeof EXECUTION_LEASE_KINDS[number]
export const VERIFICATION_STRATEGIES = ['structured_output_schema', 'tool_receipt', 'api_assertion', 'human_attestation', 'worktree_command'] as const
export type VerificationStrategy = typeof VERIFICATION_STRATEGIES[number]

/** The control plane chooses the verifier and its expected evidence when issuing the lease. */
export type ExecutionLease = {
  lease_ref: string
  owner_ref: string
  lease_kind: ExecutionLeaseKind
  lease_status: string
  revision: number
  active_writer_run_ref?: string
  expires_at?: string
  verification_strategy: VerificationStrategy
  output_schema?: z.core.JSONSchema.JSONSchema
  evidence_ref?: string
  acceptance?: { command: string; argv: string[] }
  local_dir?: string
  sandbox_dir?: string
  connector_id?: string
  channel_binding_ref?: string
  node_id?: string
  terminal_id?: string
  pty_mode?: string
}

export function matchesRunOutputSchema(schema: NonNullable<ExecutionLease['output_schema']>, output: unknown): boolean {
  return z.fromJSONSchema(schema).safeParse(output).success
}

export type ExecutionReceipt = {
  /** Stable additive schema marker for control-plane receipts. */
  schema?: 'assistant.execution_receipt.v1';
  receipt_ref: string;
  owner_ref: string;
  run_ref: string;
  command_ref: string;
  payload_digest: string;
  acceptance_ref: string;
  verification: 'passed' | 'failed' | 'unknown';
  digest: string;
  signature?: { algorithm: 'Ed25519'; public_key: string; value: string };
  lease_kind?: ExecutionLeaseKind;
  verification_strategy?: VerificationStrategy;
  lease_ref?: string;
  lease_revision?: number;
  acceptance_command?: string;
  acceptance_exit_code?: number;
  executor_claimed_exit_code?: number;
  worktree_ref?: string;
  worktree_revision?: number;
  run_revision?: number;
  created_at?: string;
};
