import {
  type CheckpointItemView,
  type RestoreCheckpointResult,
  type RunCheckpointList,
  type TriageState,
  type TriageTargetKind,
  type WorktreeLeaseItem,
  normalizeCheckpoint,
  normalizeRestoreResult,
  normalizeRunCheckpoints,
  normalizeTriageState,
  normalizeWorktree,
} from '@pa/contracts'

export { normalizeCheckpoint, normalizeRestoreResult, normalizeRunCheckpoints, normalizeTriageState, normalizeWorktree }

/**
 * herdr / worktree / checkpoint / triage 的传输接口。
 * 写入只返回实体或状态，调用方随后重拉快照，不做乐观更新；缺 capability 时 mock 与 live 一致地拒绝。
 */
export interface SessionsTransport {
  settleTriage(input: { kind: TriageTargetKind; ref: string; settled: boolean }): Promise<TriageState>
  /** until 与 minutes 都缺省 = 取消暂缓 */
  snoozeTriage(input: { kind: TriageTargetKind; ref: string; minutes?: number; until?: string | null }): Promise<TriageState>
  steerRun(input: { runRef: string; message: string; idempotencyKey: string }): Promise<{ replayed: boolean }>
  waitRun(input: { runRef: string; mode?: 'self' | 'children_any' | 'children_all' }): Promise<Record<string, unknown>>
  listWorktrees(): Promise<WorktreeLeaseItem[]>
  createWorktree(input: { branch: string; workspaceRef?: string; baseBranch?: string; writerRunRef?: string; teamRef?: string; idempotencyKey: string }): Promise<{ worktree: WorktreeLeaseItem; replayed: boolean }>
  listRunCheckpoints(runRef: string): Promise<RunCheckpointList>
  createRunCheckpoint(input: { runRef: string; label?: string; changedFiles?: string[]; insertions?: number; deletions?: number; idempotencyKey: string }): Promise<{ checkpoint: CheckpointItemView; replayed: boolean }>
  restoreCheckpoint(input: { checkpointRef: string; confirmDigest?: string; idempotencyKey: string }): Promise<RestoreCheckpointResult>
}
