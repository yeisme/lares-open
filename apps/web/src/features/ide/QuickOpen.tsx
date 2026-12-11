import { useEffect, useRef, useState } from 'react'
import { QuickOpenEntrySchema, type QuickOpenEntry } from '@pa/contracts'
import { FileCode2, Search, Shield, X } from 'lucide-react'
import { z } from 'zod'
import { apiRequest, type ApiErrorView } from '../../app/api-transport'
import { InlineError, Keycap } from '../../primitives'
import { isSensitiveOwnerConfigPath } from './SensitiveFileMask'

const QuickOpenResponseSchema = z.object({
  entries: z.array(QuickOpenEntrySchema),
})

export interface QuickOpenProps {
  open: boolean
  cwd?: string
  fetchImpl?: typeof fetch
  onSelect: (path: string) => void
  onClose: () => void
}

export function QuickOpen({ open, cwd, fetchImpl, onSelect, onClose }: QuickOpenProps) {
  const [query, setQuery] = useState('')
  const [entries, setEntries] = useState<QuickOpenEntry[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setActiveIndex(0)
    inputRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    setError(null)

    const params = new URLSearchParams()
    if (query.trim()) params.set('query', query.trim())
    params.set('limit', '100')
    if (cwd) params.set('root', cwd)

    void apiRequest(`/api/v1/ide/quick-open?${params.toString()}`, {
      schema: QuickOpenResponseSchema,
      fetchImpl,
      signal: controller.signal,
    }).then((res) => {
      if (cancelled) return
      setLoading(false)
      if (res.ok) {
        setEntries(res.data.entries)
        setActiveIndex(0)
      } else if (res.error.status !== 499) {
        setError(res.error)
      }
    })

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [open, query, cwd, fetchImpl])

  if (!open) return null

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((prev) => (entries.length === 0 ? 0 : (prev + 1) % entries.length))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((prev) => (entries.length === 0 ? 0 : (prev - 1 + entries.length) % entries.length))
    } else if (e.key === 'Enter' && entries[activeIndex]) {
      e.preventDefault()
      onSelect(entries[activeIndex].path)
      onClose()
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="快速打开文件"
      data-testid="ide-quick-open-modal"
      className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-4 pt-16"
    >
      <div className="w-full max-w-xl overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-lift">
        <div className="flex items-center gap-2 border-b border-hairline px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            data-testid="ide-quick-open-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入文件名或路径快速跳转（⌘P）..."
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Keycap>Esc</Keycap>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快速打开"
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {error ? <InlineError error={error} className="m-1.5" /> : null}
          {loading && entries.length === 0 ? (
            <p className="px-3 py-4 text-xs text-muted-foreground">正在检索工作区文件...</p>
          ) : entries.length === 0 ? (
            <p className="px-3 py-4 text-xs text-muted-foreground">未找到匹配文件</p>
          ) : (
            <ul className="space-y-0.5">
              {entries.map((entry, idx) => {
                const isSelected = idx === activeIndex
                const isSensitive = entry.is_sensitive_config || isSensitiveOwnerConfigPath(entry.path)
                return (
                  <li key={`${entry.machine_ref}:${entry.path}`}>
                    <button
                      type="button"
                      data-testid={`quick-open-entry-${entry.path}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        onSelect(entry.path)
                        onClose()
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? 'bg-selected text-brand'
                          : 'text-foreground hover:bg-control-hover'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="truncate font-mono font-medium">{entry.name}</span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {entry.path}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {isSensitive ? (
                          <span className="inline-flex items-center gap-1 rounded-sm bg-surface-raised px-1.5 py-0.5 text-[10px] text-warning">
                            <Shield className="h-3 w-3" aria-hidden="true" />
                            <span>遮罩</span>
                          </span>
                        ) : null}
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {entry.size_bytes} B
                        </span>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
