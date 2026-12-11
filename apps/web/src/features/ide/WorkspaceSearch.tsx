import { useState } from 'react'
import { WorkspaceSearchHitSchema, type WorkspaceSearchHit } from '@pa/contracts'
import { Regex, Search, X } from 'lucide-react'
import { z } from 'zod'
import { apiRequest, type ApiErrorView } from '../../app/api-transport'
import { InlineError, Keycap } from '../../primitives'

const MAX_SEARCH_RESULTS = 500

const WorkspaceSearchResponseSchema = z.object({
  hits: z.array(WorkspaceSearchHitSchema),
  engine: z.string().optional(),
  truncated: z.boolean().optional(),
})

export interface WorkspaceSearchProps {
  open: boolean
  cwd?: string
  fetchImpl?: typeof fetch
  onJumpToHit: (path: string, line: number) => void
  onClose: () => void
}

export function WorkspaceSearch({
  open,
  cwd,
  fetchImpl,
  onJumpToHit,
  onClose,
}: WorkspaceSearchProps) {
  const [query, setQuery] = useState('')
  const [regex, setRegex] = useState(true)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [includeGlob, setIncludeGlob] = useState('')
  const [hits, setHits] = useState<WorkspaceSearchHit[]>([])
  const [truncated, setTruncated] = useState(false)
  const [engine, setEngine] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const [hasSearched, setHasSearched] = useState(false)

  if (!open) return null

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const trimmed = query.trim()
    if (!trimmed) return

    setLoading(true)
    setError(null)
    setHasSearched(true)

    const params = new URLSearchParams()
    params.set('query', trimmed)
    params.set('regex', regex ? '1' : '0')
    params.set('case_sensitive', caseSensitive ? '1' : '0')
    params.set('max_results', String(MAX_SEARCH_RESULTS))
    if (includeGlob.trim()) params.set('include_glob', includeGlob.trim())
    if (cwd) params.set('root', cwd)

    const res = await apiRequest(`/api/v1/ide/search?${params.toString()}`, {
      schema: WorkspaceSearchResponseSchema,
      fetchImpl,
    })

    setLoading(false)
    if (res.ok) {
      const capped = res.data.hits.slice(0, MAX_SEARCH_RESULTS)
      setHits(capped)
      setTruncated(Boolean(res.data.truncated) || res.data.hits.length >= MAX_SEARCH_RESULTS)
      setEngine(res.data.engine ?? null)
    } else {
      setError(res.error)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全局正则搜索"
      data-testid="ide-workspace-search-modal"
      className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-4 pt-12"
    >
      <div className="flex max-h-[78vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-lift">
        <div className="flex items-center justify-between gap-2 border-b border-hairline px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-brand" aria-hidden="true" />
            <span className="text-xs font-semibold text-foreground">工作区搜索（上限 500 条）</span>
            <Keycap>⌘⇧F</Keycap>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭工作区搜索"
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void runSearch(e)} className="space-y-2 border-b border-hairline bg-sidebar p-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid="ide-search-query-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入搜索关键字或正则表达式..."
              className="h-8 min-w-[200px] flex-1 rounded-md border border-hairline bg-surface-sunken px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <button
              type="button"
              data-testid="ide-search-regex-toggle"
              aria-pressed={regex}
              onClick={() => setRegex((v) => !v)}
              title="切换正则表达式"
              className={`inline-flex h-8 items-center gap-1 rounded-md border border-hairline px-2 text-xs font-medium ${
                regex ? 'bg-selected text-brand' : 'bg-control text-muted-foreground hover:bg-control-hover'
              }`}
            >
              <Regex className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Regex</span>
            </button>
            <button
              type="button"
              data-testid="ide-search-case-toggle"
              aria-pressed={caseSensitive}
              onClick={() => setCaseSensitive((v) => !v)}
              title="区分大小写"
              className={`inline-flex h-8 items-center rounded-md border border-hairline px-2 font-mono text-xs font-medium ${
                caseSensitive ? 'bg-selected text-brand' : 'bg-control text-muted-foreground hover:bg-control-hover'
              }`}
            >
              Aa
            </button>
            <button
              type="submit"
              data-testid="ide-search-submit"
              disabled={loading || !query.trim()}
              className="h-8 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
            >
              {loading ? '搜索中...' : '搜索'}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <input
              type="text"
              value={includeGlob}
              onChange={(e) => setIncludeGlob(e.target.value)}
              placeholder="包含 Glob（如 *.ts, apps/web/**）"
              className="h-7 w-64 rounded-md border border-hairline bg-surface-sunken px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <div className="flex items-center gap-2 font-mono">
              {engine ? <span>engine: {engine}</span> : null}
              <span>
                {hits.length} / {MAX_SEARCH_RESULTS}
              </span>
              {truncated ? <span className="text-warning">已截断至上限 500 条</span> : null}
            </div>
          </div>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {error ? <InlineError error={error} className="mb-2" /> : null}
          {!hasSearched ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              输入表达式后按回车开始检索工作区源码
            </p>
          ) : hits.length === 0 && !loading ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">未找到匹配结果</p>
          ) : (
            <ul className="divide-y divide-hairline">
              {hits.map((hit, idx) => (
                <li key={`${hit.path}:${hit.line}:${hit.column}:${idx}`}>
                  <button
                    type="button"
                    data-testid={`search-hit-${idx}`}
                    onClick={() => {
                      onJumpToHit(hit.path, hit.line)
                      onClose()
                    }}
                    className="flex w-full flex-col gap-0.5 px-2.5 py-2 text-left hover:bg-control-hover"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="truncate font-medium text-brand">{hit.path}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        L{hit.line}:{hit.column}
                      </span>
                    </div>
                    <p className="truncate font-mono text-xs text-foreground">{hit.preview}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
