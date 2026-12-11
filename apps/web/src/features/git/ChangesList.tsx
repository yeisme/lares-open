import { useState } from 'react'
import type { GitChangesSnapshot, GitFileChange, GitFileStatus } from '@pa/contracts'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react'
import { COMMIT_PREFIX_META, QUICK_COMMIT_PREFIXES, generateCommitMessage, type CommitPrefix } from './git-mock-data'

const STATUS_STYLE: Record<GitFileStatus, string> = {
  M: 'text-warning',
  A: 'text-success',
  D: 'text-destructive',
  R: 'text-info',
  C: 'text-info',
  U: 'text-destructive',
  '?': 'text-muted-foreground',
}

export interface ChangesListProps {
  snapshot: GitChangesSnapshot | null
  selectedFile: { path: string; staged: boolean } | null
  busy?: boolean
  onSelectFile: (file: GitFileChange) => void
  onStageFile: (path: string) => void
  onUnstageFile: (path: string) => void
  onCommit: (message: string, amend: boolean) => void
  onSync: (action: 'fetch' | 'pull' | 'push') => void
  onRequestForcePush: () => void
  onRequestResetHard: () => void
}

export function ChangesList({
  snapshot,
  selectedFile,
  busy = false,
  onSelectFile,
  onStageFile,
  onUnstageFile,
  onCommit,
  onSync,
  onRequestForcePush,
  onRequestResetHard,
}: ChangesListProps) {
  const [message, setMessage] = useState('')
  const [amend, setAmend] = useState(false)
  const [generatedRationale, setGeneratedRationale] = useState<string | null>(null)

  const staged = snapshot?.staged ?? []

  /** Prefix chips: prepend a missing prefix (or swap an existing one); clicking the active prefix removes it. */
  const applyPrefix = (prefix: CommitPrefix) => {
    setGeneratedRationale(null)
    const re = /^(\w+)(\([^)]*\))?(!)?:\s*/
    const m = re.exec(message)
    const currentPrefix = m ? (m[1]!.toLowerCase() as CommitPrefix) : null
    if (currentPrefix === prefix) {
      setMessage(message.replace(re, ''))
      return
    }
    const rest = m ? message.replace(re, '') : message
    setMessage(`${COMMIT_PREFIX_META[prefix].label} ${rest.trimStart()}`)
  }

  const detectPrefix = (): CommitPrefix | null => {
    const m = /^(\w+)(?:\([^)]*\))?!?:\s*/.exec(message)
    return m ? ((m[1]!.toLowerCase() as CommitPrefix) in COMMIT_PREFIX_META ? (m[1]!.toLowerCase() as CommitPrefix) : null) : null
  }

  const handleGenerate = () => {
    if (staged.length === 0) return
    const gen = generateCommitMessage(staged)
    const full = [gen.subject, ...gen.body].join('\n')
    setMessage(full)
    setGeneratedRationale(gen.rationale)
  }

  const activePrefix = detectPrefix()

  const handleSubmitCommit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = message.trim()
    if (!trimmed) return
    onCommit(trimmed, amend)
    setMessage('')
    setAmend(false)
  }

  const renderSection = (
    title: string,
    sectionId: 'staged' | 'unstaged' | 'conflicted',
    items: GitFileChange[],
  ) => (
    <div data-testid={`git-changes-section-${sectionId}`} className="space-y-1">
      <div className="flex items-center justify-between px-2 py-1">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {items.length}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">无变更</p>
      ) : (
        <ul className="space-y-0.5">
          {items.map((item) => {
            const isSelected =
              selectedFile !== null &&
              selectedFile.path === item.path &&
              selectedFile.staged === item.staged
            return (
              <li
                key={`${sectionId}:${item.path}`}
                className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors ${
                  isSelected ? 'bg-selected text-brand' : 'hover:bg-control-hover'
                }`}
              >
                <button
                  type="button"
                  data-testid={`git-change-item-${sectionId}-${item.path}`}
                  onClick={() => onSelectFile(item)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none"
                >
                  <span
                    className={`w-3 shrink-0 font-mono text-[11px] font-semibold ${STATUS_STYLE[item.status]}`}
                  >
                    {item.status}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                    {item.path}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums">
                    {item.insertions > 0 ? (
                      <span className="text-success">+{item.insertions}</span>
                    ) : null}
                    {item.deletions > 0 ? (
                      <span className="ml-1 text-destructive">-{item.deletions}</span>
                    ) : null}
                  </span>
                </button>

                {sectionId === 'staged' ? (
                  <button
                    type="button"
                    data-testid={`git-unstage-file-${item.path}`}
                    disabled={busy}
                    onClick={() => onUnstageFile(item.path)}
                    title="取消暂存"
                    aria-label={`取消暂存 ${item.path}`}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-active hover:text-foreground disabled:opacity-50"
                  >
                    <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid={`git-stage-file-${item.path}`}
                    disabled={busy}
                    onClick={() => onStageFile(item.path)}
                    title="暂存文件"
                    aria-label={`暂存 ${item.path}`}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-active hover:text-foreground disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )

  return (
    <div data-testid="git-changes-list" className="flex flex-col gap-3">
      {/* Commit composer */}
      <form
        onSubmit={handleSubmitCommit}
        data-testid="git-commit-composer"
        className="space-y-2 rounded-md border border-hairline bg-sidebar p-3"
      >
        {/* Conventional Commit prefix chips + AI generator */}
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-[11px] text-muted-foreground">前缀</span>
          {QUICK_COMMIT_PREFIXES.map((p) => {
            const active = activePrefix === p
            return (
              <button
                key={p}
                type="button"
                data-testid={`git-commit-prefix-${p}`}
                aria-pressed={active}
                title={`${COMMIT_PREFIX_META[p].label} ${COMMIT_PREFIX_META[p].hint}`}
                onClick={() => applyPrefix(p)}
                className={`h-6 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors ${
                  active ? 'border-brand bg-brand-soft text-brand' : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                {COMMIT_PREFIX_META[p].label}
              </button>
            )
          })}
          <button
            type="button"
            data-testid="git-commit-generate"
            onClick={handleGenerate}
            disabled={staged.length === 0}
            title={staged.length === 0 ? '先暂存文件再生成' : '从暂存 Diff 生成 Conventional Commit 说明'}
            className="ml-auto inline-flex h-6 items-center gap-1 rounded-md bg-brand px-2 text-[11px] font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            AI 生成
          </button>
        </div>
        <textarea
          data-testid="git-commit-message-input"
          value={message}
          onChange={(e) => {
            setMessage(e.target.value)
            setGeneratedRationale(null)
          }}
          placeholder="输入提交说明（Commit message）..."
          rows={3}
          className="w-full resize-none rounded-md border border-hairline bg-surface-sunken px-2.5 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {generatedRationale ? (
          <p data-testid="git-commit-rationale" className="truncate font-mono text-[10px] text-muted-foreground" title={generatedRationale}>
            依据：{generatedRationale}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={amend}
              onChange={(e) => setAmend(e.target.checked)}
              className="rounded-sm border-hairline"
            />
            <span>Amend 上次提交</span>
          </label>
          <button
            type="submit"
            data-testid="git-commit-submit"
            disabled={busy || !message.trim() || (!amend && (snapshot?.staged.length ?? 0) === 0)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            <span>提交（{snapshot?.staged.length ?? 0}）</span>
          </button>
        </div>
      </form>

      {/* Sync toolbar + dangerous owner-confirmed actions */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-hairline bg-sidebar p-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onSync('fetch')}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover disabled:opacity-50"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          <span>Fetch</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onSync('pull')}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover disabled:opacity-50"
        >
          <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
          <span>Pull {snapshot?.behind ? `(${snapshot.behind})` : ''}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onSync('push')}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover disabled:opacity-50"
        >
          <ArrowUpFromLine className="h-3 w-3" aria-hidden="true" />
          <span>Push {snapshot?.ahead ? `(${snapshot.ahead})` : ''}</span>
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            data-testid="git-force-push-button"
            disabled={busy}
            onClick={onRequestForcePush}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-destructive/40 bg-control px-2 text-xs text-destructive hover:bg-control-hover disabled:opacity-50"
          >
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            <span>Force Push</span>
          </button>
          <button
            type="button"
            data-testid="git-reset-hard-button"
            disabled={busy}
            onClick={onRequestResetHard}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-destructive/40 bg-control px-2 text-xs text-destructive hover:bg-control-hover disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>Reset --hard</span>
          </button>
        </div>
      </div>

      {/* Conflicted / Staged / Unstaged lists */}
      <div className="space-y-3 rounded-md border border-hairline bg-sidebar p-2.5">
        {(snapshot?.conflicted.length ?? 0) > 0
          ? renderSection('Conflicted 冲突文件', 'conflicted', snapshot?.conflicted ?? [])
          : null}
        {renderSection('Staged 已暂存', 'staged', snapshot?.staged ?? [])}
        {renderSection('Unstaged 未暂存', 'unstaged', snapshot?.unstaged ?? [])}
      </div>
    </div>
  )
}
