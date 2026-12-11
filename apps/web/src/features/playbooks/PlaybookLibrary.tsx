import { useMemo, useState } from 'react'
import { BookOpen, Clock, Play, Search } from 'lucide-react'
import { EmptyLiveState } from '../../primitives'
import {
  MOCK_PLAYBOOKS,
  isPlaybookMockMode,
  type PlaybookCategory,
  type PlaybookDefinition,
} from './playbooks-mock-data'

export interface PlaybookLibraryProps {
  mockMode?: boolean
  queryOverride?: string
  playbooks?: PlaybookDefinition[]
  onLaunchPlaybook?: (playbook: PlaybookDefinition) => void
  className?: string
}

const CATEGORY_LABELS: Record<PlaybookCategory | 'all', string> = {
  all: '全部分类',
  'code-review': 'Code Review',
  debugging: 'Debugging',
  release: 'Release',
  security: 'Security',
  docs: 'Docs',
  qa: 'Visual QA',
  maintenance: 'Dependencies',
  incident: 'Incident',
}

export function PlaybookLibrary({
  mockMode,
  queryOverride,
  playbooks,
  onLaunchPlaybook,
  className = '',
}: PlaybookLibraryProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const items = playbooks ?? (isMock ? MOCK_PLAYBOOKS : [])
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<PlaybookCategory | 'all'>('all')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter((pb) => {
      if (category !== 'all' && pb.category !== category) return false
      if (!q) return true
      return (
        pb.name.toLowerCase().includes(q) ||
        pb.description.toLowerCase().includes(q) ||
        pb.category.toLowerCase().includes(q)
      )
    })
  }, [items, search, category])

  if (!isMock && !playbooks) {
    return (
      <EmptyLiveState
        title="工程剧本库（Live Mode 未连接）"
        description="Fail-Closed：未连接实时剧本目录服务，绝不捏造内置剧本；追加 ?mode=mock 可预览 8 套精选工程剧本。"
        className={className}
      />
    )
  }

  return (
    <section
      data-testid="playbook-library"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              精选开源工程剧本库 ({items.length})
            </h2>
            <p className="text-xs text-muted-foreground">
              支持按类别筛选、关键词检索与参数化一键启动。
            </p>
          </div>
        </div>

        <label className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索工程剧本"
            data-testid="playbook-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索 PR Review、Security..."
            className="h-8 rounded-md border border-hairline bg-surface-raised pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(CATEGORY_LABELS) as Array<PlaybookCategory | 'all'>).map((cat) => (
          <button
            key={cat}
            type="button"
            data-testid={`playbook-category-${cat}`}
            onClick={() => setCategory(cat)}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              category === cat
                ? 'border-brand/40 bg-brand-soft text-brand'
                : 'border-hairline bg-surface-sunken text-muted-foreground hover:text-foreground'
            }`}
          >
            {CATEGORY_LABELS[cat]}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="rounded-md border border-hairline bg-surface-sunken px-3 py-6 text-center text-xs text-muted-foreground">
          没有匹配的工程剧本。
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filtered.map((pb) => (
            <article
              key={pb.id}
              data-testid={`playbook-card-${pb.id}`}
              className="flex flex-col justify-between gap-3 rounded-md border border-hairline bg-surface-raised p-3"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground">{pb.name}</h3>
                  <span className="rounded border border-hairline bg-control px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                    {CATEGORY_LABELS[pb.category]}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{pb.description}</p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2.5">
                <div className="flex items-center gap-3 font-mono text-xs text-muted-foreground">
                  <span>{pb.defaultRuntime}</span>
                  <span>{pb.defaultWorkspaceMode}</span>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    {pb.estimatedMinutes}m
                  </span>
                </div>

                <button
                  type="button"
                  data-testid={`playbook-launch-${pb.id}`}
                  onClick={() => onLaunchPlaybook?.(pb)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Play className="h-3 w-3" aria-hidden="true" />
                  <span>启动</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
