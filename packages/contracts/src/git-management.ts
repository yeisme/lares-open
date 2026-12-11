import { z } from 'zod'

export const GIT_FILE_STATUSES = ['M', 'A', 'D', 'R', 'C', 'U', '?'] as const
export type GitFileStatus = (typeof GIT_FILE_STATUSES)[number]

export const GitHunkLineSchema = z.object({
  kind: z.enum(['context', 'add', 'del']),
  old_line: z.number().int().positive().optional(),
  new_line: z.number().int().positive().optional(),
  text: z.string(),
})
export type GitHunkLine = z.infer<typeof GitHunkLineSchema>

export const GitHunkPatchSchema = z.object({
  hunk_id: z.string().min(1),
  header: z.string().min(1),
  old_start: z.number().int().nonnegative(),
  old_count: z.number().int().nonnegative(),
  new_start: z.number().int().nonnegative(),
  new_count: z.number().int().nonnegative(),
  patch_text: z.string().min(1),
  lines: z.array(GitHunkLineSchema),
})
export type GitHunkPatch = z.infer<typeof GitHunkPatchSchema>

export const GitFileChangeSchema = z.object({
  path: z.string().min(1),
  old_path: z.string().min(1).optional(),
  status: z.enum(GIT_FILE_STATUSES),
  staged: z.boolean(),
  conflicted: z.boolean().default(false),
  insertions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  hunks: z.array(GitHunkPatchSchema).default([]),
})
export type GitFileChange = z.infer<typeof GitFileChangeSchema>

export const GitCommitGraphNodeSchema = z.object({
  sha: z.string().min(7),
  short_sha: z.string().min(7),
  parents: z.array(z.string()).default([]),
  lane: z.number().int().nonnegative().default(0),
  refs: z.array(z.string()).default([]),
  subject: z.string(),
  author: z.string(),
  authored_at: z.string(),
})
export type GitCommitGraphNode = z.infer<typeof GitCommitGraphNodeSchema>

export const GitBranchItemSchema = z.object({
  name: z.string().min(1),
  is_current: z.boolean().default(false),
  is_remote: z.boolean().default(false),
  upstream: z.string().optional(),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  worktree_path: z.string().optional(),
})
export type GitBranchItem = z.infer<typeof GitBranchItemSchema>

export const GitStashEntrySchema = z.object({
  ref: z.string().min(1),
  branch: z.string().default(''),
  message: z.string(),
  created_at: z.string().optional(),
})
export type GitStashEntry = z.infer<typeof GitStashEntrySchema>

export const GitMergeTreePreviewSchema = z.object({
  base_branch: z.string().min(1),
  source_branch: z.string().min(1),
  clean: z.boolean(),
  tree_sha: z.string().optional(),
  conflict_files: z.array(z.string()).default([]),
})
export type GitMergeTreePreview = z.infer<typeof GitMergeTreePreviewSchema>

export const GitDangerousActionConfirmSchema = z.object({
  action: z.enum(['force_push', 'reset_hard', 'force_discard_dirty_worktree', 'delete_unmerged_branch']),
  target: z.string().min(1),
  confirmed_by_owner: z.literal(true),
  reason: z.string().min(1).optional(),
})
export type GitDangerousActionConfirm = z.infer<typeof GitDangerousActionConfirmSchema>

export const GitWorktreeOverviewSchema = z.object({
  branch: z.string().min(1),
  path_label: z.string().min(1),
  is_primary: z.boolean().default(false),
  lease_status: z.enum(['active', 'released', 'dirty_held', 'pruned', 'unmanaged']).default('unmanaged'),
  bound_agent_label: z.string().optional(),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  dirty_count: z.number().int().nonnegative().default(0),
  latest_checkpoint_ref: z.string().optional(),
  checkpoint_count: z.number().int().nonnegative().default(0),
})
export type GitWorktreeOverview = z.infer<typeof GitWorktreeOverviewSchema>

export const GitChangesSnapshotSchema = z.object({
  schema: z.literal('lares.git_changes.v1'),
  repo_root_label: z.string(),
  branch: z.string(),
  head_sha: z.string(),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  staged: z.array(GitFileChangeSchema),
  unstaged: z.array(GitFileChangeSchema),
  conflicted: z.array(GitFileChangeSchema).default([]),
})
export type GitChangesSnapshot = z.infer<typeof GitChangesSnapshotSchema>
