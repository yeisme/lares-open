/**
 * assistant.triage.v1 / worktree_lease.v1 / checkpoint.v1 的客户端投影。
 * 未知枚举 fail-closed：不认识的原因 / 状态一律按 unsupported 处理，不当成可操作。
 */

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d)
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

export const TRIAGE_TARGET_KINDS = ['run', 'bot', 'pane', 'team'] as const
export type TriageTargetKind = (typeof TRIAGE_TARGET_KINDS)[number]
export const ATTENTION_REASONS = ['approval_pending', 'herdr_blocked', 'reconcile_required', 'review_needed', 'unseen_done', 'team_attention'] as const
export type AttentionReason = (typeof ATTENTION_REASONS)[number] | 'unsupported'

export interface InboxTriageItem {
  target_kind: TriageTargetKind
  target_ref: string
  title: string
  subtitle: string
  needs_you: boolean
  reason?: AttentionReason
  turn_seq: number
  settled_at?: string
  snoozed_until?: string
  herdr_terminal_id?: string
  worktree_ref?: string
  updated_at: string
}

export function normalizeTriageItem(raw: unknown): InboxTriageItem | undefined {
  const r = rec(raw)
  const kind = TRIAGE_TARGET_KINDS.find((k) => k === r.target_kind)
  const ref = str(r.target_ref)
  if (!kind || !ref) return undefined
  const reason =
    r.reason === undefined || r.reason === null
      ? undefined
      : (ATTENTION_REASONS.find((x) => x === r.reason) ?? ('unsupported' as const))
  return {
    target_kind: kind,
    target_ref: ref,
    title: str(r.title),
    subtitle: str(r.subtitle),
    needs_you: r.needs_you === true,
    reason,
    turn_seq: Number(r.turn_seq ?? 0) || 0,
    settled_at: optStr(r.settled_at),
    snoozed_until: optStr(r.snoozed_until),
    herdr_terminal_id: optStr(r.herdr_terminal_id),
    worktree_ref: optStr(r.worktree_ref),
    updated_at: str(r.updated_at, new Date(0).toISOString()),
  }
}

export const WORKTREE_LEASE_STATUSES = ['provisioning', 'active', 'released', 'dirty_held', 'pruned', 'error'] as const
export type WorktreeLeaseStatus = (typeof WORKTREE_LEASE_STATUSES)[number] | 'unsupported'

export interface WorktreeLeaseItem {
  worktree_ref: string
  workspace_ref: string
  repo_name: string
  branch: string
  base_branch: string
  worktree_path_label: string
  lease_status: WorktreeLeaseStatus
  active_writer_run_ref?: string
  readonly_run_refs: string[]
  team_ref?: string
  ahead_count: number
  behind_count: number
  dirty_file_count: number
  latest_checkpoint_ref?: string
  revision: number
  updated_at: string
}

export function normalizeWorktree(raw: unknown): WorktreeLeaseItem {
  const r = rec(raw)
  return {
    worktree_ref: str(r.worktree_ref),
    workspace_ref: str(r.workspace_ref),
    repo_name: str(r.repo_name),
    branch: str(r.branch),
    base_branch: str(r.base_branch),
    worktree_path_label: str(r.worktree_path_label),
    lease_status: WORKTREE_LEASE_STATUSES.find((s) => s === r.lease_status) ?? 'unsupported',
    active_writer_run_ref: optStr(r.active_writer_run_ref),
    readonly_run_refs: Array.isArray(r.readonly_run_refs) ? r.readonly_run_refs.map(String) : [],
    team_ref: optStr(r.team_ref),
    ahead_count: Number(r.ahead_count ?? 0) || 0,
    behind_count: Number(r.behind_count ?? 0) || 0,
    dirty_file_count: Number(r.dirty_file_count ?? 0) || 0,
    latest_checkpoint_ref: optStr(r.latest_checkpoint_ref),
    revision: Number(r.revision ?? 1) || 1,
    updated_at: str(r.updated_at, new Date(0).toISOString()),
  }
}

export interface DiffSummary {
  changed_files: string[]
  insertions: number
  deletions: number
  summary_text: string
}

export interface CheckpointItemView {
  checkpoint_ref: string
  worktree_ref: string
  run_ref: string
  seq: number
  git_ref: string
  label: string
  diff_summary: DiffSummary
  artifact_ref?: string
  created_at: string
}

export function normalizeCheckpoint(raw: unknown): CheckpointItemView {
  const r = rec(raw)
  const d = rec(r.diff_summary)
  return {
    checkpoint_ref: str(r.checkpoint_ref),
    worktree_ref: str(r.worktree_ref),
    run_ref: str(r.run_ref),
    seq: Number(r.seq ?? 0) || 0,
    git_ref: str(r.git_ref),
    label: str(r.label),
    diff_summary: {
      changed_files: Array.isArray(d.changed_files) ? d.changed_files.map(String) : [],
      insertions: Number(d.insertions ?? 0) || 0,
      deletions: Number(d.deletions ?? 0) || 0,
      summary_text: str(d.summary_text),
    },
    artifact_ref: optStr(r.artifact_ref),
    created_at: str(r.created_at, new Date(0).toISOString()),
  }
}

/** POST /v1/checkpoints/{ref}/restore：先拿确认摘要，再带 confirm_digest 恢复 */
export type RestoreCheckpointResult =
  | { status: 'needs_confirmation'; confirmDigest: string; notice: string }
  | { status: 'restored'; checkpoint: CheckpointItemView; worktree?: WorktreeLeaseItem }

export function normalizeRestoreResult(raw: unknown): RestoreCheckpointResult {
  const r = rec(raw)
  if (r.status === 'needs_confirmation') {
    return { status: 'needs_confirmation', confirmDigest: str(r.confirm_digest), notice: str(r.notice) }
  }
  return { status: 'restored', checkpoint: normalizeCheckpoint(r.checkpoint), worktree: r.worktree ? normalizeWorktree(r.worktree) : undefined }
}

export interface RunCheckpointList {
  run_ref: string
  worktree_ref?: string
  checkpoints: CheckpointItemView[]
}

export function normalizeRunCheckpoints(raw: unknown): RunCheckpointList {
  const r = rec(raw)
  return {
    run_ref: str(r.run_ref),
    worktree_ref: optStr(r.worktree_ref),
    checkpoints: (Array.isArray(r.checkpoints) ? r.checkpoints : []).map(normalizeCheckpoint).filter((c) => c.checkpoint_ref),
  }
}

export interface TriageState {
  settled_at?: string
  snoozed_until?: string
  needs_you: boolean
  turn_seq: number
}

export function normalizeTriageState(raw: unknown): TriageState {
  const a = rec(rec(raw).attention)
  return {
    needs_you: a.needs_you === true,
    turn_seq: Number(a.turn_seq ?? 0) || 0,
    settled_at: optStr(a.settled_at),
    snoozed_until: optStr(a.snoozed_until),
  }
}
