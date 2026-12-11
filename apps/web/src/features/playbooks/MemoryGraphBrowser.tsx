import { useMemo, useState } from 'react'
import { Brain, Search } from 'lucide-react'
import { EmptyLiveState } from '../../primitives'
import {
  MOCK_MEMORY_ENTRIES,
  isPlaybookMockMode,
  type MemoryEntry,
  type MemoryNamespace,
} from './playbooks-mock-data'

export interface MemoryGraphBrowserProps {
  mockMode?: boolean
  queryOverride?: string
  entries?: MemoryEntry[]
  className?: string
}

const NAMESPACES: readonly (MemoryNamespace | 'all')[] = [
  'all',
  'decisions',
  'conventions',
  'incidents',
  'preferences',
]

export function MemoryGraphBrowser({
  mockMode,
  queryOverride,
  entries,
  className = '',
}: MemoryGraphBrowserProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const items = entries ?? (isMock ? MOCK_MEMORY_ENTRIES : [])
  const [namespace, setNamespace] = useState<MemoryNamespace | 'all'>('all')
  const [search, setSearch] = useState('')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter((entry) => {
      if (namespace !== 'all' && entry.namespace !== namespace) return false
      if (!q) return true
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        entry.citations.some((c) => c.toLowerCase().includes(q))
      )
    })
  }, [items, namespace, search])

  if (!isMock && !entries) {
    return (
      <EmptyLiveState
        title="长期记忆图谱（Live Mode 未连接）"
        description="Fail-Closed：未连接持久化 Memory 存储，绝不捏造记忆条目；追加 ?mode=mock 可预览。"
        className={className}
      />
    )
  }

  return (
    <section
      data-testid="memory-graph-browser"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Brain className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              长期记忆图谱浏览器
            </h2>
            <p className="text-xs text-muted-foreground">
              按命名空间分组检索决策、规范、故障复盘与偏好，含引用来源与置信度。
            </p>
          </div>
        </div>

        <label className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索长期记忆"
            data-testid="memory-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索记忆条目或引用..."
            className="h-8 rounded-md border border-hairline bg-surface-raised pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {NAMESPACES.map((ns) => (
          <button
            key={ns}
            type="button"
            data-testid={`memory-ns-${ns}`}
            onClick={() => setNamespace(ns)}
            className={`rounded-md border px-2.5 py-1 font-mono text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              namespace === ns
                ? 'border-brand/40 bg-brand-soft text-brand'
                : 'border-hairline bg-surface-sunken text-muted-foreground hover:text-foreground'
            }`}
          >
            {ns}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-md border border-hairline bg-surface-sunken px-3 py-6 text-center text-xs text-muted-foreground">
          当前命名空间下暂无匹配的记忆条目。
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {filtered.map((entry) => {
            const pct = Math.round(entry.confidence * 100)
            return (
              <li
                key={entry.id}
                data-testid={`memory-entry-${entry.id}`}
                className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded border border-hairline bg-control px-1.5 py-0.5 font-mono text-xs text-brand">
                      {entry.namespace}
                    </span>
                    <h3 className="text-xs font-semibold text-foreground">{entry.title}</h3>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-success">
                    置信度 {pct}%
                  </span>
                </div>

                <p className="text-xs text-muted-foreground">{entry.summary}</p>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">引用:</span>
                  {entry.citations.map((cite) => (
                    <span
                      key={cite}
                      className="rounded border border-hairline bg-surface-sunken px-1.5 py-0.5 font-mono text-xs text-foreground"
                    >
                      {cite}
                    </span>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
