import { useState } from 'react'
import type { GitBranchItem, GitHunkPatch, GitMergeTreePreview } from '@pa/contracts'
import { AlertTriangle, Check, CheckCircle2, ClipboardCopy, GitMerge, Minus, Plus } from 'lucide-react'

export interface DiffReviewProps {
  filePath: string | null
  staged: boolean
  hunks: GitHunkPatch[]
  loading?: boolean
  busy?: boolean
  branches: GitBranchItem[]
  currentBranch: string
  mergePreview: GitMergeTreePreview | null
  mergeLoading?: boolean
  onStageHunk: (path: string, hunkId: string) => void
  onUnstageHunk: (path: string, hunkId: string) => void
  onRunMergeTree: (baseRef: string, headRef: string) => void
  /** Receives the unified-diff text of a hunk when the user clicks "Copy Patch". */
  onCopyPatch?: (patch: string, hunk: GitHunkPatch) => void
}

export function DiffReview({
  filePath,
  staged,
  hunks,
  loading = false,
  busy = false,
  branches,
  currentBranch,
  mergePreview,
  mergeLoading = false,
  onStageHunk,
  onUnstageHunk,
  onRunMergeTree,
  onCopyPatch,
}: DiffReviewProps) {
  const localBranches = branches.filter((b) => !b.is_remote)
  const [baseRef, setBaseRef] = useState('main')
  const [headRef, setHeadRef] = useState(currentBranch || 'HEAD')
  const [copiedHunk, setCopiedHunk] = useState<string | null>(null)

  /** Serialises a hunk to a unified-diff patch (header + body) so it can be pasted into `git apply`. */
  const copyPatch = async (hunk: GitHunkPatch) => {
    const header = `--- a/${filePath}\n+++ b/${filePath}\n`
    const text = header + (hunk.patch_text || [hunk.header, ...hunk.lines.map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`)].join('\n')) + '\n'
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(text)
    } catch {
      /* clipboard unavailable */
    }
    setCopiedHunk(hunk.hunk_id)
    window.setTimeout(() => setCopiedHunk((c) => (c === hunk.hunk_id ? null : c)), 1400)
    onCopyPatch?.(text, hunk)
  }

  const handleRunMergeTree = (e: React.FormEvent) => {
    e.preventDefault()
    if (!baseRef.trim() || !headRef.trim()) return
    onRunMergeTree(baseRef.trim(), headRef.trim())
  }

  return (
    <div data-testid="git-diff-review" className="flex flex-col gap-4">
      {/* merge-tree dry-run preview */}
      <form
        onSubmit={handleRunMergeTree}
        data-testid="git-merge-tree-panel"
        className="space-y-2.5 rounded-md border border-hairline bg-sidebar p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <GitMerge className="h-4 w-4 text-brand" aria-hidden="true" />
            <span>git merge-tree 无副作用合并预检</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid="merge-tree-base-input"
              list="git-local-branch-list"
              value={baseRef}
              onChange={(e) => setBaseRef(e.target.value)}
              placeholder="base ref (如 main)"
              className="h-7 w-36 rounded-md border border-hairline bg-surface-sunken px-2 font-mono text-xs text-foreground"
            />
            <span className="text-xs text-muted-foreground">←</span>
            <input
              type="text"
              data-testid="merge-tree-head-input"
              list="git-local-branch-list"
              value={headRef}
              onChange={(e) => setHeadRef(e.target.value)}
              placeholder="head ref"
              className="h-7 w-40 rounded-md border border-hairline bg-surface-sunken px-2 font-mono text-xs text-foreground"
            />
            <datalist id="git-local-branch-list">
              {localBranches.map((b) => (
                <option key={b.name} value={b.name} />
              ))}
            </datalist>
            <button
              type="submit"
              data-testid="merge-tree-run-button"
              disabled={mergeLoading || !baseRef.trim() || !headRef.trim()}
              className="h-7 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
            >
              {mergeLoading ? '预检中...' : '运行预检'}
            </button>
          </div>
        </div>

        {mergePreview ? (
          <div
            data-testid="merge-tree-result"
            className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-hairline bg-card px-3 py-2 text-xs"
          >
            {mergePreview.clean ? (
              <div className="flex items-center gap-2 text-success">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  合并干净无冲突（{mergePreview.base_branch} ← {mergePreview.source_branch}）
                  {mergePreview.tree_sha ? (
                    <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                      tree {mergePreview.tree_sha.slice(0, 10)}
                    </span>
                  ) : null}
                </span>
              </div>
            ) : (
              <div className="space-y-1 text-destructive">
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    检测到 {mergePreview.conflict_files.length} 个合并冲突文件：
                  </span>
                </div>
                <ul className="list-disc pl-5 font-mono text-[11px] text-foreground">
                  {mergePreview.conflict_files.map((cf) => (
                    <li key={cf}>{cf}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </form>

      {/* File hunk diff viewer */}
      <div className="overflow-hidden rounded-md border border-hairline bg-surface-sunken">
        <div className="flex items-center justify-between border-b border-hairline bg-sidebar px-3 py-2 text-xs">
          <span className="truncate font-mono font-medium text-foreground">
            {filePath ?? '未选择变更文件'}
          </span>
          {filePath ? (
            <span className="rounded-sm bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {staged ? 'Staged Diff' : 'Working Tree Diff'} · {hunks.length} hunk(s)
            </span>
          ) : null}
        </div>

        {loading ? (
          <p className="p-4 text-xs text-muted-foreground">正在加载 Diff Hunks...</p>
        ) : !filePath ? (
          <p className="p-4 text-xs text-muted-foreground">
            在「变更」列表中点击任意文件查看 Diff 并执行 hunk_id 级暂存/取消暂存。
          </p>
        ) : hunks.length === 0 ? (
          <p className="p-4 text-xs text-muted-foreground">当前文件无文本 Hunk 变更。</p>
        ) : (
          <div className="divide-y divide-hairline">
            {hunks.map((hunk) => (
              <div key={hunk.hunk_id} data-testid={`git-hunk-${hunk.hunk_id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 bg-card px-3 py-1.5 text-xs">
                  <div className="flex items-center gap-2 font-mono text-[11px] text-info">
                    <span>{hunk.header}</span>
                    <span className="text-muted-foreground">#{hunk.hunk_id}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`git-copy-hunk-${hunk.hunk_id}`}
                      onClick={() => void copyPatch(hunk)}
                      title="复制为 unified diff（可直接 git apply）"
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] font-medium text-foreground hover:bg-control-hover"
                    >
                      {copiedHunk === hunk.hunk_id ? <Check className="h-3 w-3 text-success" aria-hidden="true" /> : <ClipboardCopy className="h-3 w-3" aria-hidden="true" />}
                      <span>{copiedHunk === hunk.hunk_id ? '已复制' : 'Copy Patch'}</span>
                    </button>
                    {staged ? (
                    <button
                      type="button"
                      data-testid={`git-unstage-hunk-${hunk.hunk_id}`}
                      disabled={busy}
                      onClick={() => onUnstageHunk(filePath, hunk.hunk_id)}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] font-medium text-foreground hover:bg-control-hover disabled:opacity-50"
                    >
                      <Minus className="h-3 w-3" aria-hidden="true" />
                      <span>Unstage Hunk</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`git-stage-hunk-${hunk.hunk_id}`}
                      disabled={busy}
                      onClick={() => onStageHunk(filePath, hunk.hunk_id)}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] font-medium text-foreground hover:bg-control-hover disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>Stage Hunk</span>
                    </button>
                  )}
                  </div>
                </div>

                <pre className="m-0 overflow-x-auto py-1 font-mono text-xs leading-5">
                  <code>
                    {hunk.lines.map((line, idx) => (
                      <div
                        key={`${hunk.hunk_id}:${idx}`}
                        className={`flex min-w-full px-2 ${
                          line.kind === 'add'
                            ? 'bg-success/10 text-success'
                            : line.kind === 'del'
                              ? 'bg-destructive/10 text-destructive'
                              : 'text-foreground'
                        }`}
                      >
                        <span className="w-9 shrink-0 select-none pr-2 text-right tabular-nums text-muted-foreground">
                          {line.old_line ?? ''}
                        </span>
                        <span className="w-9 shrink-0 select-none pr-2 text-right tabular-nums text-muted-foreground">
                          {line.new_line ?? ''}
                        </span>
                        <span className="w-4 shrink-0 select-none text-center">
                          {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                        </span>
                        <span className="min-w-0 flex-1 whitespace-pre">{line.text}</span>
                      </div>
                    ))}
                  </code>
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
