import type { AcceptanceCommand, BriefFrontMatter, BriefSection } from './contract.js';

export const EXECUTION_RECEIPT_SCHEMA = 'assistant.execution_receipt.v1';
export const MAX_RED_ROUNDS = 3;
export const MAX_BYPASS_TTL_S = 3600;

export type BriefState =
  | 'draft' | 'pending_approval' | 'approved' | 'running' | 'delivered' | 'accepted' | 'merged'
  | 'unknown' | 'red' | 'needs_owner' | 'rejected' | 'failed' | 'cancelled';
export const TERMINAL_BRIEF_STATES: ReadonlySet<BriefState> = new Set(['merged', 'rejected', 'failed', 'cancelled']);

export type ReceiptCheck = {
  command: string;
  exit_code: number;
  duration_ms: number;
  stdout_ref: string;
  stderr_ref: string;
  ran_by: 'control_plane';
  cwd: '$WT';
  /** what the executor said; reference only, never used for the verdict */
  executor_claimed_exit_code?: number;
};

export type ExecutionReceipt = {
  schema: typeof EXECUTION_RECEIPT_SCHEMA;
  receipt_ref: string;
  run_ref: string;
  brief_ref: string;
  round: number;
  checks: ReceiptCheck[];
  all_green: boolean;
  checkpoint_ref?: string;
  diff_stats: { files: number; added: number; removed: number };
  created_at: string;
};

export type BriefApprovalSlot = {
  approval_ref: string;
  payload_digest: string;
  intent_revision: number;
  state: 'pending' | 'approved' | 'denied' | 'cancelled';
};

export type Brief = {
  schema: 'assistant.brief.v1';
  brief_ref: string;
  owner_ref: string;
  state: BriefState;
  revision: number;
  title: string;
  front: BriefFrontMatter;
  sections: Record<BriefSection, string>;
  file_globs: string[];
  checks: AcceptanceCommand[];
  digest_sha256: string;
  markdown_ref: string;
  goal_ref: string;
  parent_run_ref?: string;
  team_ref?: string;
  depth: number;
  branch: string;
  workspace_ref: string;
  run_ref?: string;
  run_refs: string[];
  worktree_ref?: string;
  red_rounds: number;
  receipts: ExecutionReceipt[];
  executor_claims: Record<string, number>;
  budget_reservation_ref?: string;
  dispatch?: BriefApprovalSlot;
  merge?: BriefApprovalSlot & { merge_commit?: string };
  bypass?: BriefApprovalSlot & { ttl_s: number; expires_at?: string };
  last_error?: { code: string; message: string };
  feedback?: string;
  history: { state: BriefState; at: string; reason?: string }[];
  created_at: string;
  updated_at: string;
};
