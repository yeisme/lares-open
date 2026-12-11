import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  GitBranchItemSchema,
  GitChangesSnapshotSchema,
  GitCommitGraphNodeSchema,
  GitDangerousActionConfirmSchema,
  GitHunkPatchSchema,
  GitMergeTreePreviewSchema,
  GitStashEntrySchema,
  GitWorktreeOverviewSchema,
  type GitBranchItem,
  type GitChangesSnapshot,
  type GitCommitGraphNode,
  type GitDangerousActionConfirm,
  type GitFileChange,
  type GitHunkPatch,
  type GitMergeTreePreview,
  type GitStashEntry,
  type GitWorktreeOverview,
} from '@pa/contracts'
import {
  Archive,
  CheckCircle2,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  Layers,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { z } from 'zod'
import { apiRequest, isExplicitMockMode, type ApiErrorView } from '../../app/api-transport'
import { ConfirmDialog, InlineError } from '../../primitives'
import { ChangesList } from './ChangesList'
import { CommitLaneGraph, type CommitFileChange } from './CommitLaneGraph'
import { DiffReview } from './DiffReview'
import { WorktreeLeases } from './WorktreeLeases'
import { createGitMockFetch } from './git-mock-data'

const GraphResponseSchema = z.object({ nodes: z.array(GitCommitGraphNodeSchema) })
const BranchesResponseSchema = z.object({ branches: z.array(GitBranchItemSchema) })
const StashesResponseSchema = z.object({ stashes: z.array(GitStashEntrySchema) })
const WorktreesResponseSchema = z.object({
  overview: z.array(GitWorktreeOverviewSchema),
  worktrees: z.array(z.object({ path: z.string(), branch: z.string().optional() })).optional(),
})
const HunksResponseSchema = z.object({ hunks: z.array(GitHunkPatchSchema) })
/** Commit detail (files changed) — optional endpoint; Live Mode is Fail-Closed when it is absent. */
const CommitDetailResponseSchema = z.object({
  sha: z.string(),
  short_sha: z.string(),
  files: z.array(z.object({ path: z.string(), status: z.enum(['M', 'A', 'D', 'R', 'C', 'U', '?']), insertions: z.number().default(0), deletions: z.number().default(0) })).default([]),
})

export type GitSectionTab = 'changes' | 'review' | 'history'
export type GitHistorySubTab = 'graph' | 'branches' | 'stashes' | 'worktrees'

interface PendingDangerousAction {
  action: GitDangerousActionConfirm['action']
  target: string
  title: string
  description: string
  confirmLabel: string
  worktreePath?: string
}

export interface GitWorkbenchProps {
  cwd?: string
  fetchImpl?: typeof fetch
  initialSection?: GitSectionTab
  initialHistorySubTab?: GitHistorySubTab
  /** Override mock-mode detection (tests). Defaults to the `?mode=mock` URL query. */
  mockMode?: boolean
}

export function GitWorkbench({
  cwd,
  fetchImpl: fetchProp,
  initialSection = 'changes',
  initialHistorySubTab = 'graph',
  mockMode,
}: GitWorkbenchProps) {
  // `?mode=mock` → fixture-backed transport. Only when the caller did NOT inject a fetch (tests).
  const isMock = mockMode ?? (fetchProp === undefined && isExplicitMockMode())
  const fetchImpl = useMemo(
    () => fetchProp ?? (isMock ? createGitMockFetch() : undefined),
    [fetchProp, isMock],
  )
  const [section, setSection] = useState<GitSectionTab>(initialSection)
  const [historySubTab, setHistorySubTab] = useState<GitHistorySubTab>(initialHistorySubTab)

  const [snapshot, setSnapshot] = useState<GitChangesSnapshot | null>(null)
  const [graphNodes, setGraphNodes] = useState<GitCommitGraphNode[]>([])
  const [branches, setBranches] = useState<GitBranchItem[]>([])
  const [stashes, setStashes] = useState<GitStashEntry[]>([])
  const [worktrees, setWorktrees] = useState<GitWorktreeOverview[]>([])
  const [worktreePathsByBranch, setWorktreePathsByBranch] = useState<Record<string, string>>({})

  const [selectedFile, setSelectedFile] = useState<{ path: string; staged: boolean } | null>(null)
  const [hunks, setHunks] = useState<GitHunkPatch[]>([])
  const [hunksLoading, setHunksLoading] = useState(false)
  const [mergePreview, setMergePreview] = useState<GitMergeTreePreview | null>(null)
  const [mergeLoading, setMergeLoading] = useState(false)
  const [selectedCommitSha, setSelectedCommitSha] = useState<string | null>(null)
  const [commitFiles, setCommitFiles] = useState<CommitFileChange[] | null>(null)
  const [commitFilesLoading, setCommitFilesLoading] = useState(false)
  const [commitFilesUnavailable, setCommitFilesUnavailable] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [newBranchName, setNewBranchName] = useState('')
  const [stashMessage, setStashMessage] = useState('')

  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const [pendingDanger, setPendingDanger] = useState<PendingDangerousAction | null>(null)

  const qs = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)

    const [changesRes, graphRes, branchesRes, stashesRes, wtRes] = await Promise.all([
      apiRequest(`/api/v1/git/changes${qs}`, {
        schema: GitChangesSnapshotSchema,
        fetchImpl,
      }),
      apiRequest(`/api/v1/git/graph?limit=120${cwd ? `&cwd=${encodeURIComponent(cwd)}` : ''}`, {
        schema: GraphResponseSchema,
        fetchImpl,
      }),
      apiRequest(`/api/v1/git/branches${qs}`, {
        schema: BranchesResponseSchema,
        fetchImpl,
      }),
      apiRequest(`/api/v1/git/stashes${qs}`, {
        schema: StashesResponseSchema,
        fetchImpl,
      }),
      apiRequest(`/api/v1/git/worktrees${qs}`, {
        schema: WorktreesResponseSchema,
        fetchImpl,
      }),
    ])

    setLoading(false)

    if (!changesRes.ok) {
      setError(changesRes.error)
      return
    }
    setSnapshot(changesRes.data)
    if (graphRes.ok) setGraphNodes(graphRes.data.nodes)
    if (branchesRes.ok) setBranches(branchesRes.data.branches)
    if (stashesRes.ok) setStashes(stashesRes.data.stashes)
    if (wtRes.ok) {
      setWorktrees(wtRes.data.overview)
      const pathMap: Record<string, string> = {}
      for (const raw of wtRes.data.worktrees ?? []) {
        if (raw.branch) pathMap[raw.branch] = raw.path
      }
      setWorktreePathsByBranch(pathMap)
    }
  }, [cwd, fetchImpl, qs])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const loadHunks = useCallback(
    async (path: string, staged: boolean) => {
      setHunksLoading(true)
      const params = new URLSearchParams({ path, staged: staged ? '1' : '0' })
      if (cwd) params.set('cwd', cwd)
      const res = await apiRequest(`/api/v1/git/hunks?${params.toString()}`, {
        schema: HunksResponseSchema,
        fetchImpl,
      })
      setHunksLoading(false)
      if (res.ok) {
        setHunks(res.data.hunks)
      } else {
        setError(res.error)
      }
    },
    [cwd, fetchImpl],
  )

  const handleSelectFile = (file: GitFileChange) => {
    setSelectedFile({ path: file.path, staged: file.staged })
    setSection('review')
    if (file.hunks.length > 0) {
      setHunks(file.hunks)
    } else {
      void loadHunks(file.path, file.staged)
    }
  }

  const mutateAndRefresh = async (
    endpoint: string,
    method: 'POST' | 'DELETE',
    body: Record<string, unknown>,
  ) => {
    setBusy(true)
    setError(null)
    const res = await apiRequest(endpoint, {
      method,
      body: { ...(cwd ? { cwd } : {}), ...body },
      fetchImpl,
    })
    setBusy(false)
    if (!res.ok) {
      setError(res.error)
      return false
    }
    await loadAll()
    if (selectedFile) {
      void loadHunks(selectedFile.path, selectedFile.staged)
    }
    return true
  }

  const handleRunMergeTree = async (baseRef: string, headRef: string) => {
    setMergeLoading(true)
    setError(null)
    const res = await apiRequest('/api/v1/git/merge-tree', {
      method: 'POST',
      body: { ...(cwd ? { cwd } : {}), base_ref: baseRef, head_ref: headRef },
      schema: GitMergeTreePreviewSchema,
      fetchImpl,
    })
    setMergeLoading(false)
    if (res.ok) {
      setMergePreview(res.data)
    } else {
      setError(res.error)
    }
  }

  // Commit node inspector: fetch files for the selected sha (Fail-Closed on 404/5xx).
  const loadCommitFiles = useCallback(
    async (sha: string) => {
      setCommitFiles(null)
      setCommitFilesUnavailable(false)
      setCommitFilesLoading(true)
      const params = new URLSearchParams({ sha })
      if (cwd) params.set('cwd', cwd)
      const res = await apiRequest(`/api/v1/git/commit-detail?${params.toString()}`, {
        schema: CommitDetailResponseSchema,
        fetchImpl,
      })
      setCommitFilesLoading(false)
      if (res.ok) setCommitFiles(res.data.files)
      else setCommitFilesUnavailable(true)
    },
    [cwd, fetchImpl],
  )

  const handleSelectCommit = useCallback(
    (node: GitCommitGraphNode) => {
      setSelectedCommitSha(node.sha)
      void loadCommitFiles(node.sha)
    },
    [loadCommitFiles],
  )

  const handleCherryPick = async (sha: string) => {
    setNotice(null)
    const ok = await mutateAndRefresh('/api/v1/git/cherry-pick', 'POST', { sha })
    if (ok) setNotice(`已将 ${sha.slice(0, 7)} cherry-pick 到 ${snapshot?.branch ?? '当前分支'}`)
  }

  const handleCreateWorktreeFromCommit = async (sha: string) => {
    setNotice(null)
    const branch = `wt/${sha.slice(0, 7)}`
    const ok = await mutateAndRefresh('/api/v1/git/worktrees', 'POST', { action: 'add', branch, start_point: sha })
    if (ok) {
      setNotice(`已从 ${sha.slice(0, 7)} 创建 Worktree ${branch}`)
      setSection('history')
      setHistorySubTab('worktrees')
    }
  }

  const handleConfirmDanger = async () => {
    if (!pendingDanger) return
    const payload = GitDangerousActionConfirmSchema.parse({
      action: pendingDanger.action,
      target: pendingDanger.target,
      confirmed_by_owner: true,
    })
    const current = pendingDanger
    setPendingDanger(null)

    if (payload.action === 'force_push') {
      await mutateAndRefresh('/api/v1/git/sync', 'POST', {
        action: 'force_push',
        confirm_destructive: true,
        confirmed_by_owner: payload.confirmed_by_owner,
      })
    } else if (payload.action === 'reset_hard') {
      await mutateAndRefresh('/api/v1/git/sync', 'POST', {
        action: 'reset_hard',
        confirm_destructive: true,
        confirmed_by_owner: payload.confirmed_by_owner,
      })
    } else if (payload.action === 'force_discard_dirty_worktree') {
      await mutateAndRefresh('/api/v1/git/worktrees', 'DELETE', {
        branch: payload.target,
        ...(current.worktreePath ? { path: current.worktreePath } : {}),
        confirm_destructive: true,
        confirmed_by_owner: payload.confirmed_by_owner,
      })
    } else if (payload.action === 'delete_unmerged_branch') {
      await mutateAndRefresh('/api/v1/git/branches', 'POST', {
        action: 'delete',
        name: payload.target,
        force: true,
        confirm_destructive: true,
        confirmed_by_owner: payload.confirmed_by_owner,
      })
    }
  }

  const totalChanges =
    (snapshot?.staged.length ?? 0) +
    (snapshot?.unstaged.length ?? 0) +
    (snapshot?.conflicted.length ?? 0)

  return (
    <section
      data-testid="git-workbench"
      data-mock={isMock || undefined}
      className="flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float"
    >
      {/* Workbench Header + 3 internal section tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-brand-soft px-2.5 py-1 font-mono text-xs font-semibold text-brand">
            <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{snapshot?.branch ?? 'HEAD'}</span>
          </span>
          {snapshot?.head_sha ? (
            <span className="font-mono text-xs text-muted-foreground">
              {snapshot.head_sha.slice(0, 7)}
            </span>
          ) : null}
          {snapshot?.repo_root_label ? (
            <span className="font-mono text-xs text-muted-foreground">
              · {snapshot.repo_root_label}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Git 工作台分区"
            className="inline-flex rounded-md border border-hairline bg-sidebar p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              data-testid="git-tab-changes"
              aria-selected={section === 'changes'}
              onClick={() => setSection('changes')}
              className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${
                section === 'changes'
                  ? 'bg-selected text-brand'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              变更 ({totalChanges})
            </button>
            <button
              type="button"
              role="tab"
              data-testid="git-tab-review"
              aria-selected={section === 'review'}
              onClick={() => setSection('review')}
              className={`inline-flex items-center gap-1 rounded-sm px-2.5 py-1 font-medium transition-colors ${
                section === 'review'
                  ? 'bg-selected text-brand'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <GitCompareArrows className="h-3.5 w-3.5" aria-hidden="true" />
              <span>审阅与预检</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="git-tab-history"
              aria-selected={section === 'history'}
              onClick={() => setSection('history')}
              className={`inline-flex items-center gap-1 rounded-sm px-2.5 py-1 font-medium transition-colors ${
                section === 'history'
                  ? 'bg-selected text-brand'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>提交图 &amp; Worktree</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading || busy}
            title="刷新 Git 状态"
            aria-label="刷新 Git 状态"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error ? <InlineError error={error} onAction={() => void loadAll()} /> : null}
      {notice ? (
        <div data-testid="git-notice" role="status" className="flex items-start gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-xs text-foreground">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      ) : null}

      {/* Section 1: Changes */}
      {section === 'changes' ? (
        <ChangesList
          snapshot={snapshot}
          selectedFile={selectedFile}
          busy={busy}
          onSelectFile={handleSelectFile}
          onStageFile={(path) => void mutateAndRefresh('/api/v1/git/stage', 'POST', { path })}
          onUnstageFile={(path) => void mutateAndRefresh('/api/v1/git/unstage', 'POST', { path })}
          onCommit={(message, amend) =>
            void mutateAndRefresh('/api/v1/git/commit', 'POST', { message, amend })
          }
          onSync={(action) => void mutateAndRefresh('/api/v1/git/sync', 'POST', { action })}
          onRequestForcePush={() =>
            setPendingDanger({
              action: 'force_push',
              target: snapshot?.branch ?? 'HEAD',
              title: '确认强制推送（Force Push）？',
              description: `此操作将覆盖远端分支 ${snapshot?.branch ?? 'HEAD'} 的提交历史，必须由 Owner 明确确认（confirmed_by_owner）。`,
              confirmLabel: '确认 Force Push',
            })
          }
          onRequestResetHard={() =>
            setPendingDanger({
              action: 'reset_hard',
              target: snapshot?.branch ?? 'HEAD',
              title: '确认执行 git reset --hard？',
              description: '此操作将不可逆丢弃当前工作区所有未提交变更，必须由 Owner 明确确认（confirmed_by_owner）。',
              confirmLabel: '确认 Reset --hard',
            })
          }
        />
      ) : null}

      {/* Section 2: Diff Review + hunk_id stage/unstage + merge-tree preview */}
      {section === 'review' ? (
        <DiffReview
          filePath={selectedFile?.path ?? null}
          staged={selectedFile?.staged ?? false}
          hunks={hunks}
          loading={hunksLoading}
          busy={busy}
          branches={branches}
          currentBranch={snapshot?.branch ?? 'HEAD'}
          mergePreview={mergePreview}
          mergeLoading={mergeLoading}
          onStageHunk={(path, hunkId) =>
            void mutateAndRefresh('/api/v1/git/stage', 'POST', { path, hunk_id: hunkId })
          }
          onUnstageHunk={(path, hunkId) =>
            void mutateAndRefresh('/api/v1/git/unstage', 'POST', { path, hunk_id: hunkId })
          }
          onRunMergeTree={(baseRef, headRef) => void handleRunMergeTree(baseRef, headRef)}
          onCopyPatch={(patch, hunk) => setNotice(`已复制 Hunk #${hunk.hunk_id}（${patch.split('\n').length} 行 unified diff）`)}
        />
      ) : null}
      {/* Section 3: History (CommitLaneGraph + Branches + Stashes + Worktrees) */}
      {section === 'history' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'graph', label: `提交图 (${graphNodes.length})`, icon: GitCommitHorizontal },
                { id: 'branches', label: `分支 (${branches.length})`, icon: GitBranch },
                { id: 'stashes', label: `Stash (${stashes.length})`, icon: Archive },
                { id: 'worktrees', label: `Worktrees (${worktrees.length})`, icon: Layers },
              ] as const
            ).map((sub) => {
              const Icon = sub.icon
              return (
                <button
                  key={sub.id}
                  type="button"
                  data-testid={`git-history-subtab-${sub.id}`}
                  onClick={() => setHistorySubTab(sub.id)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline px-2.5 text-xs font-medium transition-colors ${
                    historySubTab === sub.id
                      ? 'bg-selected text-brand'
                      : 'bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{sub.label}</span>
                </button>
              )
            })}
          </div>

          {historySubTab === 'graph' ? (
            <CommitLaneGraph
              nodes={graphNodes}
              selectedSha={selectedCommitSha}
              onSelectCommit={handleSelectCommit}
              commitFiles={commitFiles}
              commitFilesLoading={commitFilesLoading}
              commitFilesUnavailable={commitFilesUnavailable}
              currentBranch={snapshot?.branch ?? null}
              busy={busy}
              onCherryPick={handleCherryPick}
              onCreateWorktree={handleCreateWorktreeFromCommit}
            />
          ) : null}

          {historySubTab === 'branches' ? (
            <div data-testid="git-branches-panel" className="space-y-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = newBranchName.trim()
                  if (!name) return
                  setNewBranchName('')
                  void mutateAndRefresh('/api/v1/git/branches', 'POST', {
                    action: 'create',
                    name,
                    checkout: true,
                  })
                }}
                className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-sidebar p-3"
              >
                <input
                  type="text"
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  placeholder="新建分支名..."
                  className="h-7 min-w-[200px] flex-1 rounded-md border border-hairline bg-surface-sunken px-2.5 font-mono text-xs text-foreground"
                />
                <button
                  type="submit"
                  disabled={busy || !newBranchName.trim()}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>创建并切换</span>
                </button>
              </form>

              <ul className="divide-y divide-hairline rounded-md border border-hairline bg-sidebar">
                {branches.map((branch) => (
                  <li
                    key={branch.name}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono font-medium text-foreground">
                        {branch.name}
                      </span>
                      {branch.is_current ? (
                        <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">
                          当前
                        </span>
                      ) : null}
                      {branch.ahead > 0 || branch.behind > 0 ? (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          ↑{branch.ahead} ↓{branch.behind}
                        </span>
                      ) : null}
                    </div>

                    {!branch.is_current && !branch.is_remote ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void mutateAndRefresh('/api/v1/git/branches', 'POST', {
                              action: 'checkout',
                              name: branch.name,
                            })
                          }
                          className="h-6 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover"
                        >
                          切换
                        </button>
                        <button
                          type="button"
                          data-testid={`git-delete-branch-${branch.name}`}
                          disabled={busy}
                          onClick={() => {
                            if (branch.ahead > 0) {
                              setPendingDanger({
                                action: 'delete_unmerged_branch',
                                target: branch.name,
                                title: `强制删除未合并分支 ${branch.name}？`,
                                description: `分支 ${branch.name} 领先 ${branch.ahead} 个提交，强制删除会丢失未合并提交，需 Owner 确认（confirmed_by_owner）。`,
                                confirmLabel: '确认强制删除分支',
                              })
                            } else {
                              void mutateAndRefresh('/api/v1/git/branches', 'POST', {
                                action: 'delete',
                                name: branch.name,
                                force: false,
                              })
                            }
                          }}
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-destructive/40 bg-control px-2 text-[11px] text-destructive hover:bg-control-hover"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          <span>删除</span>
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {historySubTab === 'stashes' ? (
            <div data-testid="git-stashes-panel" className="space-y-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const msg = stashMessage.trim()
                  setStashMessage('')
                  void mutateAndRefresh('/api/v1/git/stashes', 'POST', {
                    action: 'push',
                    message: msg,
                  })
                }}
                className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-sidebar p-3"
              >
                <input
                  type="text"
                  value={stashMessage}
                  onChange={(e) => setStashMessage(e.target.value)}
                  placeholder="Stash 备注（可选）..."
                  className="h-7 min-w-[200px] flex-1 rounded-md border border-hairline bg-surface-sunken px-2.5 text-xs text-foreground"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="h-7 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
                >
                  保存 Stash
                </button>
              </form>

              {stashes.length === 0 ? (
                <p className="rounded-md border border-hairline bg-sidebar p-4 text-xs text-muted-foreground">
                  暂无 Stash 记录
                </p>
              ) : (
                <ul className="divide-y divide-hairline rounded-md border border-hairline bg-sidebar">
                  {stashes.map((st) => (
                    <li
                      key={st.ref}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-medium text-brand">{st.ref}</span>
                        <span className="ml-2 text-foreground">{st.message}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void mutateAndRefresh('/api/v1/git/stashes', 'POST', {
                              action: 'apply',
                              ref: st.ref,
                            })
                          }
                          className="h-6 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover"
                        >
                          Apply
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void mutateAndRefresh('/api/v1/git/stashes', 'POST', {
                              action: 'pop',
                              ref: st.ref,
                            })
                          }
                          className="h-6 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover"
                        >
                          Pop
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void mutateAndRefresh('/api/v1/git/stashes', 'POST', {
                              action: 'drop',
                              ref: st.ref,
                            })
                          }
                          className="h-6 rounded-md border border-destructive/40 bg-control px-2 text-[11px] text-destructive hover:bg-control-hover"
                        >
                          Drop
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {historySubTab === 'worktrees' ? (
            <WorktreeLeases
              worktrees={worktrees}
              busy={busy}
              onCreateWorktree={(branch, startPoint) =>
                void mutateAndRefresh('/api/v1/git/worktrees', 'POST', {
                  action: 'add',
                  branch,
                  ...(startPoint ? { start_point: startPoint } : {}),
                })
              }
              onDeleteCleanWorktree={(wt) =>
                void mutateAndRefresh('/api/v1/git/worktrees', 'DELETE', {
                  branch: wt.branch,
                  ...(worktreePathsByBranch[wt.branch]
                    ? { path: worktreePathsByBranch[wt.branch] }
                    : {}),
                })
              }
              onRequestDeleteDirtyWorktree={(wt) =>
                setPendingDanger({
                  action: 'force_discard_dirty_worktree',
                  target: wt.branch,
                  worktreePath: worktreePathsByBranch[wt.branch],
                  title: `确认销毁脏 Worktree（${wt.branch}）？`,
                  description: `Worktree ${wt.branch} 包含 ${wt.dirty_count} 个未提交脏文件。继续操作将携带 confirm_destructive: true 与 confirmed_by_owner: true 永久丢弃这些变更。`,
                  confirmLabel: '确认销毁脏工作区',
                })
              }
            />
          ) : null}
        </div>
      ) : null}

      {/* Owner-confirmed dangerous action dialog */}
      <ConfirmDialog
        open={pendingDanger !== null}
        title={pendingDanger?.title ?? ''}
        description={pendingDanger?.description ?? ''}
        confirmLabel={pendingDanger?.confirmLabel ?? '确认执行'}
        destructive
        onConfirm={() => void handleConfirmDanger()}
        onCancel={() => setPendingDanger(null)}
      />
    </section>
  )
}
