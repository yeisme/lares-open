import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Music,
  RefreshCw,
  Search,
} from 'lucide-react'
import { z } from 'zod'
import type { MediaAnnotation, VideoCutSegment } from '@pa/contracts'
import { apiRequest, isExplicitMockMode, type ApiErrorView } from '../../app/api-transport'
import { InlineError } from '../../primitives'
import { ImageViewer } from './ImageViewer'
import { VideoViewer } from './VideoViewer'
import { AudioViewer } from './AudioViewer'
import { PdfViewer, TableViewer } from './DocumentViewer'
import { OtherMediaViewer } from './OtherMediaViewer'
import { MEDIA_MOCK_ANNOTATIONS, MEDIA_MOCK_COMPARE, MEDIA_MOCK_CUT_SEGMENTS, MEDIA_MOCK_DATA, MEDIA_MOCK_EXIF, MEDIA_MOCK_ITEMS, MEDIA_MOCK_TRANSCRIPTS } from './media-mock-data'
import {
  MEDIA_TAB_HINT,
  MEDIA_TAB_LABEL,
  TOP_LEVEL_MEDIA_CATEGORIES,
  formatBytes,
  groupMediaByTab,
  mediaTabOf,
  orderedMediaTabs,
  type MediaItem,
  type MediaTabId,
} from './media-utils'

const MediaListItemSchema = z.object({
  path: z.string(),
  name: z.string(),
  category: z.enum(['image', 'video', 'audio', 'pdf', 'table', 'svg', 'html', 'model3d', 'other']),
  size_bytes: z.number().default(0),
  mtime_ms: z.number().default(0),
})

const MediaListResponseSchema = z.object({
  schema: z.string().optional(),
  root: z.string().optional(),
  items: z.array(MediaListItemSchema),
  counts: z.record(z.string(), z.number()).default({}),
  truncated: z.boolean().default(false),
})

export interface MediaWorkbenchProps {
  /** Workspace root; omitted → server default. */
  root?: string
  fetchImpl?: typeof fetch
  /** Base URL prefix for opening file bytes (defaults to the IDE file reader, which is Owner-scoped). */
  fileUrlFor?: (item: MediaItem) => string
  /** In-memory bootstrap (tests / embedding) — when set, no GET is issued. */
  initialItems?: MediaItem[]
  initialTab?: MediaTabId
  /** Optional transcripts / cut lists keyed by media path (provided by the embedding surface). */
  transcripts?: Record<string, import('@pa/contracts').AudioTranscriptCue[]>
  cutSegments?: Record<string, VideoCutSegment[]>
  /** Annotations are owned here so `@media` mentions can be attached from any tab. */
  annotations?: MediaAnnotation[]
  onAnnotationsChange?: (next: MediaAnnotation[]) => void
  /** Receives the `@media …` mention text for the Agent composer. */
  onAttachToAgent?: (mention: string) => void
  className?: string
  /** Override mock-mode detection (tests). Defaults to the `?mode=mock` URL query. */
  mockMode?: boolean
}

const TAB_ICON: Record<MediaTabId, typeof ImageIcon> = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  pdf: FileText,
  table: FileSpreadsheet,
  svg: FileCode2,
  other: Layers,
}

const DEFAULT_FILE_URL = (item: MediaItem) => `/api/v1/ide/file?path=${encodeURIComponent(item.path)}&raw=1`

export function MediaWorkbench({
  root,
  fetchImpl: fetchProp,
  fileUrlFor: fileUrlForProp,
  initialItems: initialItemsProp,
  initialTab,
  transcripts: transcriptsProp,
  cutSegments: cutSegmentsProp,
  annotations: annotationsProp,
  onAnnotationsChange,
  onAttachToAgent,
  className = '',
  mockMode,
}: MediaWorkbenchProps) {
  // `?mode=mock` → inline data-URL gallery across all 6 categories + Other. Only when not injected (tests).
  const isMock = mockMode ?? (initialItemsProp === undefined && fetchProp === undefined && isExplicitMockMode())
  const fetchImpl = fetchProp
  const initialItems = initialItemsProp ?? (isMock ? MEDIA_MOCK_ITEMS : undefined)
  const transcripts = transcriptsProp ?? (isMock ? MEDIA_MOCK_TRANSCRIPTS : {})
  const cutSegments = cutSegmentsProp ?? (isMock ? MEDIA_MOCK_CUT_SEGMENTS : {})
  const annotations = annotationsProp ?? (isMock ? MEDIA_MOCK_ANNOTATIONS : undefined)
  const fileUrlFor = fileUrlForProp ?? (isMock ? (item: MediaItem) => MEDIA_MOCK_DATA[item.path] ?? `/api/v1/ide/file?path=${encodeURIComponent(item.path)}&raw=1` : DEFAULT_FILE_URL)

  const [items, setItems] = useState<MediaItem[]>(initialItems ?? [])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(!initialItems)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const [tab, setTab] = useState<MediaTabId>(initialTab ?? 'image')
  const [activePath, setActivePath] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [localAnnotations, setLocalAnnotations] = useState<MediaAnnotation[]>(annotations ?? [])

  const load = useCallback(async () => {
    if (initialItems) return
    setLoading(true)
    setError(null)
    const params = new URLSearchParams()
    if (root) params.set('root', root)
    const qs = params.toString()
    const res = await apiRequest(`/api/v1/mira/media/list${qs ? `?${qs}` : ''}`, {
      schema: MediaListResponseSchema,
      fetchImpl: fetchProp,
    })
    setLoading(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setItems(res.data.items)
    setCounts(res.data.counts)
    setTruncated(res.data.truncated)
  }, [fetchProp, initialItems, root])

  useEffect(() => {
    void load()
  }, [load])

  const tabs = useMemo(() => orderedMediaTabs(items), [items])
  const grouped = useMemo(() => groupMediaByTab(items), [items])

  // Keep the tab valid for the item set (e.g. `other` disappears when the bucket empties).
  useEffect(() => {
    if (!tabs.some((t) => t.id === tab)) {
      setTab(tabs[0]?.id ?? 'image')
    }
  }, [tabs, tab])

  const visible = useMemo(() => {
    const list = grouped[tab] ?? []
    const q = query.trim().toLowerCase()
    return q ? list.filter((it) => it.path.toLowerCase().includes(q) || it.name.toLowerCase().includes(q)) : list
  }, [grouped, tab, query])

  // Auto-select the first item of a tab
  useEffect(() => {
    if (visible.length === 0) {
      setActivePath(null)
      return
    }
    if (!visible.some((it) => it.path === activePath)) setActivePath(visible[0]!.path)
  }, [visible, activePath])

  const active = items.find((it) => it.path === activePath) ?? null

  const annList = annotations ?? localAnnotations
  const commitAnnotations = useCallback(
    (next: MediaAnnotation[]) => {
      if (onAnnotationsChange) onAnnotationsChange(next)
      else setLocalAnnotations(next)
    },
    [onAnnotationsChange],
  )

  const addAnnotation = useCallback(
    (a: MediaAnnotation) => commitAnnotations([...annList.filter((x) => x.id !== a.id), a]),
    [annList, commitAnnotations],
  )
  const removeAnnotation = useCallback(
    (id: string) => commitAnnotations(annList.filter((x) => x.id !== id)),
    [annList, commitAnnotations],
  )

  const annotationsForActive = useMemo(
    () => (active ? annList.filter((a) => a.media_ref === active.name) : []),
    [annList, active],
  )

  const selectTab = (next: MediaTabId) => {
    setTab(next)
    setQuery('')
  }

  return (
    <section
      data-testid="media-workbench"
      data-active-tab={tab}
      data-mock={isMock || undefined}
      className={`flex h-[calc(100vh-11rem)] min-h-[520px] flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-float ${className}`}
    >
      {/* Top-level category tabs: exactly 6 + optional Other */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5">
        <nav role="tablist" aria-label="媒体分类" data-testid="media-top-level-tabs" className="flex flex-wrap items-center gap-0.5">
          {TOP_LEVEL_MEDIA_CATEGORIES.map((id) => {
            const Icon = TAB_ICON[id]
            const isActive = tab === id
            const count = grouped[id].length
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`media-tab-${id}`}
                data-category={id}
                onClick={() => selectTab(id)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isActive ? 'bg-selected text-brand ring-1 ring-brand/30' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{MEDIA_TAB_LABEL[id]}</span>
                <span className="rounded-sm bg-control px-1 font-mono text-[10px] tabular-nums text-muted-foreground">{count}</span>
              </button>
            )
          })}
          {tabs.some((t) => t.id === 'other') ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'other'}
              data-testid="media-tab-other"
              data-category="other"
              onClick={() => selectTab('other')}
              title="溢出桶：html · model3d · 其他"
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === 'other' ? 'bg-selected text-brand ring-1 ring-brand/30' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{MEDIA_TAB_LABEL.other}</span>
              <span className="rounded-sm bg-control px-1 font-mono text-[10px] tabular-nums text-muted-foreground">{grouped.other.length}</span>
            </button>
          ) : null}
        </nav>

        <div className="flex items-center gap-1.5">
          {truncated ? <span className="rounded-sm bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning">已截断</span> : null}
          <button
            type="button"
            data-testid="media-refresh"
            aria-label="刷新"
            onClick={() => void load()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {error ? <InlineError error={error} onAction={() => void load()} className="m-3" /> : null}

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* File list */}
        <aside data-testid="media-file-list" className="flex min-h-0 flex-col border-b border-hairline bg-sidebar lg:border-b-0 lg:border-r">
          <div className="flex items-center gap-2 border-b border-hairline px-2.5 py-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{MEDIA_TAB_LABEL[tab]}</span>
            <span className="font-mono text-[10px] text-muted-foreground">{visible.length}</span>
            <span className="ml-auto truncate text-[10px] text-muted-foreground" title={MEDIA_TAB_HINT[tab]}>
              {MEDIA_TAB_HINT[tab]}
            </span>
          </div>
          <label className="flex h-7 items-center gap-1.5 border-b border-hairline bg-card px-2 focus-within:ring-2 focus-within:ring-ring">
            <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <input
              data-testid="media-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选文件…"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <ul className="min-h-0 flex-1 overflow-y-auto p-1">
            {loading ? (
              <li className="px-2 py-4 text-center text-[11px] text-muted-foreground">加载中…</li>
            ) : visible.length === 0 ? (
              <li data-testid="media-empty" className="px-2 py-6 text-center text-[11px] text-muted-foreground">该分类下暂无文件</li>
            ) : (
              visible.map((it) => {
                const isActive = it.path === activePath
                const Icon = TAB_ICON[mediaTabOf(it.category)]
                return (
                  <li key={it.path}>
                    <button
                      type="button"
                      data-testid={`media-item-${it.path}`}
                      data-category={it.category}
                      aria-selected={isActive}
                      onClick={() => setActivePath(it.path)}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        isActive ? 'bg-selected text-foreground' : 'text-foreground/90 hover:bg-control-hover'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[11.5px]">{it.name}</span>
                        <span className="block truncate text-[10px] text-muted-foreground">
                          {it.path === it.name ? '' : it.path}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{formatBytes(it.size_bytes)}</span>
                    </button>
                  </li>
                )
              })
            )}
          </ul>
        </aside>

        {/* Viewer */}
        <main data-testid="media-viewer-pane" className="min-h-0 min-w-0">
          {!active ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
              <Layers className="h-8 w-8 opacity-50" aria-hidden="true" />
              <p>选择左侧文件开始审阅</p>
              <p className="text-[11px]">{MEDIA_TAB_HINT[tab]}</p>
            </div>
          ) : active.category === 'image' ? (
            <ImageViewer
              src={fileUrlFor(active)}
              name={active.name}
              compareSrc={isMock ? (MEDIA_MOCK_COMPARE[active.path] ?? null) : null}
              exif={isMock ? MEDIA_MOCK_EXIF[active.name] : undefined}
              annotations={annotationsForActive}
              onAddAnnotation={addAnnotation}
              onRemoveAnnotation={removeAnnotation}
              onAttachToAgent={(mention) => onAttachToAgent?.(mention)}
            />
          ) : active.category === 'video' ? (
            <VideoViewer
              key={active.path}
              src={fileUrlFor(active)}
              name={active.name}
              fallbackDurationSec={Math.max(cutSegments[active.path]?.reduce((m, s) => Math.max(m, s.end_sec), 0) ?? 0, 0)}
              initialSegments={cutSegments[active.path] ?? []}
            />
          ) : active.category === 'audio' ? (
            <AudioViewer key={active.path} src={fileUrlFor(active)} name={active.name} cues={transcripts[active.path] ?? []} />
          ) : active.category === 'pdf' ? (
            <PdfViewer key={active.path} src={fileUrlFor(active)} name={active.name} fetchImpl={fetchImpl} />
          ) : active.category === 'table' ? (
            <TableViewer key={active.path} src={fileUrlFor(active)} name={active.name} fetchImpl={fetchImpl} />
          ) : (
            <OtherMediaViewer key={active.path} src={fileUrlFor(active)} name={active.name} category={active.category} fetchImpl={fetchImpl} />
          )}
        </main>
      </div>

      {/* Footer summary (counts for all 9 server categories, transparent about the Other routing) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-sidebar px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
        <span>
          顶层分类 <span className="text-foreground">{TOP_LEVEL_MEDIA_CATEGORIES.length}</span> · 总计 <span className="text-foreground">{items.length}</span>
          {Object.keys(counts).length ? <span> · other 桶：html {counts.html ?? 0} / model3d {counts.model3d ?? 0} / 未分类 {counts.other ?? 0}</span> : null}
        </span>
        <span>
          标注 <span className="text-foreground">{annList.length}</span>（坐标 0..100%）
        </span>
      </div>
    </section>
  )
}

export { TOP_LEVEL_MEDIA_CATEGORIES }
export type { MediaItem }
export default MediaWorkbench
