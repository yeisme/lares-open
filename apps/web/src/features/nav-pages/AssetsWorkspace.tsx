import { useMemo, useState } from 'react'
import { Archive, ArrowRight, FileText, Film } from 'lucide-react'
import { appStore } from '../../app/app-store'
import { StatusPill, type SemanticStatus } from '../../primitives'
import {
  ASSET_CATEGORIES,
  MOCK_ASSETS,
  type AssetCategory,
  type AssetEntryModel,
  type EvidenceStatus,
} from './mock-data'
import {
  Card,
  Chip,
  FailClosedNotice,
  SearchInput,
  btnOutlineClass,
  formatStamp,
  matchesQuery,
  useMockMode,
} from './nav-pages-shared'

export interface AssetsWorkspaceProps {
  className?: string
  /** Test-only override; defaults to `isExplicitMockMode()`. */
  mockMode?: boolean
}

const CATEGORY_SPEC: Record<AssetCategory, { label: string; tone: string }> = {
  evidence: { label: '证据', tone: 'text-info' },
  artifact: { label: '产物', tone: 'text-foreground' },
  doc: { label: '文档', tone: 'text-warning' },
  media: { label: '媒体', tone: 'text-success' },
}

const EVIDENCE_SPEC: Record<EvidenceStatus, { status: SemanticStatus; label: string }> = {
  passed: { status: 'done', label: 'passed' },
  failed: { status: 'failed', label: 'failed' },
  running: { status: 'working', label: 'running' },
}

function QuickOpenNav() {
  return (
    <nav aria-label="快速打开工具" className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="asset-quicknav-studio"
        onClick={() => appStore.selectTool('studio')}
        className={btnOutlineClass}
      >
        <FileText className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
        <span>打开文档工作室</span>
        <ArrowRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="asset-quicknav-media"
        onClick={() => appStore.selectTool('media')}
        className={btnOutlineClass}
      >
        <Film className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
        <span>打开媒体审阅台</span>
        <ArrowRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
      </button>
    </nav>
  )
}

export function AssetsWorkspace({ className = '', mockMode }: AssetsWorkspaceProps) {
  const mock = useMockMode(mockMode)
  const [category, setCategory] = useState<'all' | AssetCategory>('all')
  const [activeTags, setActiveTags] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')

  const categoryCounts = useMemo(() => {
    const acc: Record<string, number> = { all: MOCK_ASSETS.length }
    for (const a of MOCK_ASSETS) acc[a.category] = (acc[a.category] ?? 0) + 1
    return acc
  }, [])

  const allTags = useMemo(() => {
    const freq = new Map<string, number>()
    for (const a of MOCK_ASSETS) for (const t of a.tags) freq.set(t, (freq.get(t) ?? 0) + 1)
    return Array.from(freq.entries()).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([t]) => t)
  }, [])

  const filtered = useMemo(
    () =>
      MOCK_ASSETS.filter((asset) => {
        if (category !== 'all' && asset.category !== category) return false
        if (activeTags.size > 0 && !Array.from(activeTags).every((t) => asset.tags.includes(t))) return false
        return matchesQuery(query, asset.title, asset.path, asset.tags.join(' '), asset.id)
      }),
    [category, activeTags, query],
  )

  const toggleTag = (tag: string) => {
    setActiveTags((prev) => {
      const next = new Set(prev)
      if (next.has(tag)) next.delete(tag)
      else next.add(tag)
      return next
    })
  }

  if (!mock) {
    return (
      <FailClosedNotice
        testId="assets-workspace"
        title="资产保险库等待控制面索引"
        description="严格 Fail-Closed 实时模式：未展示任何模拟集成证据、产物、文档或媒体条目。"
      >
        <QuickOpenNav />
      </FailClosedNotice>
    )
  }

  return (
    <section
      data-testid="assets-workspace"
      aria-label="只读资产与集成证据保险库"
      className={`flex flex-col gap-4 ${className}`}
    >
      <QuickOpenNav />

      <Card
        testId="asset-vault-card"
        title={
          <span className="inline-flex items-center gap-1.5">
            <Archive className="h-4 w-4 text-brand" aria-hidden="true" />
            资产 & 集成证据保险库
          </span>
        }
        subtitle="统一只读：temp/integration-test-runs/ · artifacts · docs · media"
        right={
          <span data-testid="asset-count" className="font-mono text-[11px] text-muted-foreground">
            {filtered.length} / {MOCK_ASSETS.length}
          </span>
        }
        bodyClassName="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-2">
          <div role="group" aria-label="按分类筛选" className="flex flex-wrap items-center gap-1.5">
            {ASSET_CATEGORIES.map((c) => (
              <Chip
                key={c.id}
                active={category === c.id}
                onClick={() => setCategory(c.id)}
                count={categoryCounts[c.id] ?? 0}
                testId={`asset-category-${c.id}`}
              >
                {c.label}
              </Chip>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="搜索标题、路径或标签…"
              ariaLabel="搜索资产"
              testId="asset-search"
            />
            <div role="group" aria-label="按标签筛选" className="flex flex-wrap items-center gap-1.5">
              {allTags.map((tag) => (
                <Chip key={tag} active={activeTags.has(tag)} onClick={() => toggleTag(tag)} testId={`asset-tag-${tag}`}>
                  <span className="font-mono">{tag}</span>
                </Chip>
              ))}
            </div>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div data-testid="asset-empty" className="rounded-md border border-dashed border-hairline bg-surface-sunken px-4 py-8 text-center text-xs text-muted-foreground">
            没有匹配的资产；试试清空搜索或取消部分标签。
          </div>
        ) : null}

        <ul aria-label="资产条目" className="flex flex-col divide-y divide-hairline overflow-hidden rounded-md border border-hairline bg-surface-sunken">
          {filtered.map((asset) => (
            <AssetRow key={asset.id} asset={asset} />
          ))}
        </ul>
      </Card>
    </section>
  )
}

function AssetRow({ asset }: { asset: AssetEntryModel }) {
  const spec = CATEGORY_SPEC[asset.category]
  const openIn = asset.openIn
  const openLabel = openIn === 'studio' ? '在文档工作室打开' : openIn === 'media' ? '在媒体审阅台打开' : null
  return (
    <li
      data-testid={`asset-entry-${asset.id}`}
      data-category={asset.category}
      className="flex flex-wrap items-center gap-3 bg-card px-3 py-2 text-xs"
    >
      <span className={`w-10 shrink-0 rounded-sm bg-control px-1.5 py-0.5 text-center font-mono text-[10px] ${spec.tone}`}>
        {spec.label}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-foreground">{asset.title}</span>
        <span className="truncate font-mono text-[11px] text-muted-foreground">{asset.path}</span>
        <span className="flex flex-wrap gap-1">
          {asset.tags.map((tag) => (
            <span key={tag} className="rounded-sm border border-hairline bg-control px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {tag}
            </span>
          ))}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] text-muted-foreground">
        {asset.status ? <StatusPill status={EVIDENCE_SPEC[asset.status].status} label={EVIDENCE_SPEC[asset.status].label} /> : null}
        <span>{asset.size}</span>
        <span>{formatStamp(asset.updated_at)}</span>
      </div>
      {openLabel && openIn ? (
        <button
          type="button"
          data-testid={`asset-open-${asset.id}`}
          onClick={() => appStore.selectTool(openIn)}
          className="rounded-md bg-control px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {openLabel}
        </button>
      ) : null}
    </li>
  )
}
