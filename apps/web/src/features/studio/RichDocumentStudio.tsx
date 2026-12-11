import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, Download, Eye, FileText, GitBranch, Pencil, Plus, RefreshCw, Save, Code2, ListTree } from 'lucide-react'
import { z } from 'zod'
import type { MediaAnnotation, RichDocumentBlock } from '@pa/contracts'
import { apiRequest, isExplicitMockMode, type ApiErrorView } from '../../app/api-transport'
import { InlineError, Keycap } from '../../primitives'
import { buildToc, parseMarkdownToBlocks, serializeBlocksToMarkdown, type TocEntry } from './markdown-blocks'
import { RichReadMode, type SelectionFormatPayload } from './RichReadMode'
import { RichBlockEditor } from './RichBlockEditor'
import { MarkdownSourceMode } from './MarkdownSourceMode'
import { STUDIO_MOCK_DOC, STUDIO_MOCK_DOC_PATH, documentStats, downloadMarkdown, formatReadingTime } from './studio-mock-data'

export type StudioMode = 'read' | 'edit' | 'source'

const StudioDocumentResponseSchema = z.object({
  schema: z.string().optional(),
  path: z.string(),
  raw_markdown: z.string(),
  mtime_ms: z.number().int().nonnegative(),
  headings: z.array(z.object({ level: z.number(), text: z.string(), line: z.number() })).default([]),
})

const StudioWriteResponseSchema = z.object({
  schema: z.string().optional(),
  saved: z.literal(true),
  path: z.string(),
  mtime_ms: z.number().int().nonnegative(),
})

export interface StudioDocumentState {
  path: string
  rawMarkdown: string
  mtimeMs: number
  serverHeadings: Array<{ level: number; text: string; line: number }>
}

export interface MtimeConflictState {
  code: string
  message: string
  expectedMtimeMs: number
}

export interface RichDocumentStudioProps {
  /** Document path relative to the workspace root. Required for HTTP; omit in `initialDocument` mode. */
  path?: string
  root?: string
  fetchImpl?: typeof fetch
  /** In-memory bootstrap (used by tests / embedding) — when set, no GET is issued. */
  initialDocument?: { path: string; raw_markdown: string; mtime_ms?: number }
  initialMode?: StudioMode
  onApplyCode?: (payload: { code: string; language: string; fileHint: string; blockIndex: number }) => void
  onQuoteSelection?: (payload: { quote: string; headingId: string | null }) => void
  /** Called after a successful write-back. */
  onSaved?: (next: StudioDocumentState) => void
  /** Called when the user applies Bold / Italic / Code / Link from the floating selection bar. */
  onFormatSelection?: (payload: SelectionFormatPayload) => void
  className?: string
  /** Override mock-mode detection (tests). Defaults to the `?mode=mock` URL query. */
  mockMode?: boolean
}

type ModeTab = { id: StudioMode; label: string; icon: typeof Eye; keycap: string }

const MODE_TABS: ModeTab[] = [
  { id: 'read', label: '阅读', icon: BookOpen, keycap: '⌘1' },
  { id: 'edit', label: '块编辑', icon: Pencil, keycap: '⌘2' },
  { id: 'source', label: '源码', icon: Code2, keycap: '⌘3' },
]

/**
 * Zero-TipTap Rich Text Studio.
 *
 * Dual state: `raw_markdown` is the canonical source of truth on disk; `blocks` is the derived,
 * editable projection. Switching Read/Edit ⇄ Source re-derives one from the other so nothing is lost:
 *   • entering edit/read  → blocks = parse(raw)
 *   • entering source     → raw = serialize(blocks)
 * Heading IDs are stable across both (same `slugify` + dedupe), so TOC anchors never drift.
 */
export function RichDocumentStudio({
  path,
  root,
  fetchImpl,
  initialDocument,
  initialMode = 'read',
  onApplyCode,
  onQuoteSelection,
  onSaved,
  onFormatSelection,
  className = '',
  mockMode,
}: RichDocumentStudioProps) {
  // `?mode=mock` with no explicit document/path → open the interactive Architecture Spec.
  const useMockDoc = mockMode ?? (initialDocument === undefined && path === undefined && fetchImpl === undefined && isExplicitMockMode())
  const bootstrap = initialDocument ?? (useMockDoc ? { path: STUDIO_MOCK_DOC_PATH, raw_markdown: STUDIO_MOCK_DOC, mtime_ms: 1700000000000 } : undefined)

  const [doc, setDoc] = useState<StudioDocumentState | null>(
    bootstrap
      ? {
          path: bootstrap.path,
          rawMarkdown: bootstrap.raw_markdown,
          mtimeMs: bootstrap.mtime_ms ?? 0,
          serverHeadings: [],
        }
      : null,
  )
  const [loading, setLoading] = useState(!bootstrap)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const [mode, setMode] = useState<StudioMode>(initialMode)
  const [exported, setExported] = useState(false)

  // blocks are the live state while in edit mode; raw is live in source mode.
  const [blocks, setBlocks] = useState<RichDocumentBlock[]>(() => parseMarkdownToBlocks(bootstrap?.raw_markdown ?? ''))
  const [draftRaw, setDraftRaw] = useState(bootstrap?.raw_markdown ?? '')
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState<MtimeConflictState | null>(null)
  const [selectedBlock, setSelectedBlock] = useState<number | null>(null)
  const [tocOpen, setTocOpen] = useState(true)

  // Tracks which side is "dirty" relative to the last synced snapshot.
  const lastSyncedRaw = useRef(bootstrap?.raw_markdown ?? '')

  const load = useCallback(async () => {
    if (bootstrap) return
    if (!path) {
      setError({ status: 0, code: 'missing_path', message: '未指定文档路径', recovery: '请先在媒体/文件列表中选择一个 .md 文档。', correlation_id: 'studio_path' })
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    setConflict(null)
    setSaveNotice(null)
    const params = new URLSearchParams({ path })
    if (root) params.set('root', root)
    const res = await apiRequest(`/api/v1/mira/studio/document?${params.toString()}`, {
      schema: StudioDocumentResponseSchema,
      fetchImpl,
    })
    setLoading(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    const next: StudioDocumentState = {
      path: res.data.path,
      rawMarkdown: res.data.raw_markdown,
      mtimeMs: res.data.mtime_ms,
      serverHeadings: res.data.headings,
    }
    setDoc(next)
    setDraftRaw(next.rawMarkdown)
    setBlocks(parseMarkdownToBlocks(next.rawMarkdown))
    lastSyncedRaw.current = next.rawMarkdown
  }, [fetchImpl, bootstrap, path, root])

  useEffect(() => {
    void load()
  }, [load])

  // Compared on every render (not memoised): `lastSyncedRaw` is a ref, so a memo keyed on the raw
  // strings would go stale right after a successful save that leaves them unchanged.
  const dirty = mode === 'source' ? draftRaw !== lastSyncedRaw.current : serializeBlocksToMarkdown(blocks) !== lastSyncedRaw.current

  /** Serialise current blocks → raw (used on mode switch and save). */
  const rawFromBlocks = useCallback(() => serializeBlocksToMarkdown(blocks).replace(/\n$/, ''), [blocks])

  const switchMode = useCallback(
    (next: StudioMode) => {
      if (next === mode) return
      // Leaving source (or edit) → commit edits into the other projection so nothing is lost.
      if (mode === 'source') {
        setBlocks(parseMarkdownToBlocks(draftRaw))
      } else if (next === 'source') {
        setDraftRaw(rawFromBlocks())
      }
      setMode(next)
      setSelectedBlock(null)
      setConflict(null)
    },
    [mode, rawFromBlocks, draftRaw],
  )

  const save = useCallback(async () => {
    const current = doc
    if (!current || saving) return
    // Always save from the canonical raw representation of the current mode.
    const raw = mode === 'source' ? draftRaw : rawFromBlocks()
    setSaving(true)
    setSaveNotice(null)
    setConflict(null)
    const body: Record<string, unknown> = {
      path: current.path,
      raw_markdown: raw,
      expected_mtime_ms: current.mtimeMs,
    }
    if (root) body.root = root
    const res = await apiRequest('/api/v1/mira/studio/document', {
      method: 'POST',
      body,
      schema: StudioWriteResponseSchema,
      fetchImpl,
    })
    setSaving(false)
    if (res.ok) {
      const next: StudioDocumentState = { ...current, rawMarkdown: raw, mtimeMs: res.data.mtime_ms }
      setDoc(next)
      setDraftRaw(raw)
      if (mode !== 'source') setBlocks(parseMarkdownToBlocks(raw))
      lastSyncedRaw.current = raw
      setSaveNotice(`已写回磁盘 · mtime ${res.data.mtime_ms}`)
      onSaved?.(next)
      return
    }
    if (res.error.status === 409 || res.error.code === 'mtime_conflict') {
      setConflict({ code: res.error.code, message: res.error.message, expectedMtimeMs: current.mtimeMs })
      return
    }
    setError(res.error)
  }, [doc, saving, mode, draftRaw, rawFromBlocks, root, fetchImpl, onSaved])

  // ⌘S write-back, ⌘1/2/3 mode switch
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k === 's') {
        e.preventDefault()
        if (doc) void save()
      } else if (k === '1' || k === '2' || k === '3') {
        if (e.shiftKey) return
        e.preventDefault()
        switchMode(k === '1' ? 'read' : k === '2' ? 'edit' : 'source')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [doc, save, switchMode])

  const toc: TocEntry[] = useMemo(() => buildToc(blocks), [blocks])

  // Live document stats (word count / reading time) computed from the canonical raw of the current mode.
  const liveRaw = mode === 'source' ? draftRaw : serializeBlocksToMarkdown(blocks)
  const stats = useMemo(() => documentStats(liveRaw, blocks.length), [liveRaw, blocks.length])

  const handleExport = useCallback(() => {
    if (!doc) return
    downloadMarkdown(liveRaw, doc.path)
    setExported(true)
    window.setTimeout(() => setExported(false), 1400)
  }, [doc, liveRaw])

  // Floating-bar formatting: hand off to the host, and in Read Mode also copy the Markdown to the clipboard.
  const handleFormatSelection = useCallback(
    (payload: SelectionFormatPayload) => {
      onFormatSelection?.(payload)
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        void navigator.clipboard.writeText(payload.markdown).catch(() => undefined)
      }
    },
    [onFormatSelection],
  )

  const handleBlocksChange = useCallback((next: RichDocumentBlock[]) => {
    setBlocks(next)
    setSaveNotice(null)
  }, [])

  if (loading) {
    return (
      <section data-testid="rich-document-studio" className={`flex h-[calc(100vh-11rem)] min-h-[520px] flex-col ${className}`}>
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在读取文档…
        </div>
      </section>
    )
  }

  if (error && !doc) {
    return (
      <section data-testid="rich-document-studio" className={className}>
        <InlineError error={error} onAction={() => void load()} />
      </section>
    )
  }

  return (
    <section
      data-testid="rich-document-studio"
      data-mode={mode}
      data-mock={useMockDoc || undefined}
      className={`flex h-[calc(100vh-11rem)] min-h-[520px] flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-float ${className}`}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span data-testid="studio-doc-path" className="truncate font-mono text-xs text-foreground" title={doc?.path}>
            {doc?.path ?? path ?? '未选择文档'}
          </span>
          {dirty ? (
            <span data-testid="studio-dirty" className="rounded-sm bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
              未保存
            </span>
          ) : (
            <span data-testid="studio-clean" className="rounded-sm bg-control px-1.5 py-0.5 text-[10px] text-muted-foreground">
              已同步
            </span>
          )}
          {saveNotice ? (
            <span data-testid="studio-save-notice" className="truncate font-mono text-[10px] text-success">
              {saveNotice}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1" role="tablist" aria-label="模式">
          {MODE_TABS.map((t) => {
            const Icon = t.icon
            const active = mode === t.id
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`studio-mode-${t.id}`}
                onClick={() => switchMode(t.id)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active ? 'bg-selected text-brand ring-1 ring-brand/30' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="studio-toggle-toc"
            onClick={() => setTocOpen((v) => !v)}
            aria-pressed={tocOpen}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover lg:hidden"
          >
            <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
            目录
          </button>
          <button
            type="button"
            data-testid="studio-export-md"
            onClick={handleExport}
            disabled={!doc}
            title="导出为 .md（当前模式的规范 Markdown）"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {exported ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Download className="h-3.5 w-3.5" aria-hidden="true" />}
            {exported ? '已导出' : '导出 .md'}
          </button>
          <button
            type="button"
            data-testid="studio-save"
            onClick={() => void save()}
            disabled={saving || !doc}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            {saving ? '写回中…' : '写回'}
            <Keycap className="bg-brand-foreground/20 text-brand-foreground shadow-none">⌘S</Keycap>
          </button>
        </div>
      </div>

      {/* Secondary: mode keycaps hint + new block */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-card px-3 py-1.5 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-2">
          <span>模式切换：</span>
          {MODE_TABS.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1">
              <Keycap>{t.keycap}</Keycap>
              <span>{t.label}</span>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {mode === 'edit' ? (
            <span className="inline-flex items-center gap-1">
              <Keycap>/</Keycap>
              <span>插入内容块</span>
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <Keycap>{mode === 'source' ? 'Tab' : 'Esc'}</Keycap>
            <span>{mode === 'source' ? '缩进两格' : '清除选中'}</span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono" title="乐观锁：写回必须携带读取时的 mtime">
            <GitBranch className="h-3 w-3" aria-hidden="true" />
            mtime {doc?.mtimeMs ?? '—'}
          </span>
          <span className="mx-1 h-3 w-px bg-hairline" aria-hidden="true" />
          <span
            data-testid="studio-doc-stats"
            data-words={stats.words}
            data-reading-minutes={stats.readingTimeMin.toFixed(2)}
            className="inline-flex items-center gap-2 font-mono tabular-nums"
            title={`${stats.chars} 字符 · ${stats.lines} 行 · ${stats.headings} 标题 · ${stats.blocks} 块`}
          >
            <span className="text-foreground">{stats.words.toLocaleString()}</span> 词
            <span className="text-muted-foreground">·</span>
            阅读约 <span className="text-foreground">{formatReadingTime(stats.readingTimeMin)}</span>
          </span>
        </div>
      </div>

      {error ? <InlineError error={error} className="mx-3 mt-2" /> : null}
      {conflict ? (
        <div
          role="alert"
          data-testid="studio-mtime-conflict"
          className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground"
        >
          <div className="flex min-w-0 items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium text-warning">mtime 冲突：文档已被其他写入方更新，已阻断覆盖</p>
              <p className="truncate font-mono text-[11px] text-muted-foreground" title={conflict.message}>
                {conflict.code} · 期望 {conflict.expectedMtimeMs} · {conflict.message}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="studio-conflict-reload"
            onClick={() => void load()}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            重新读取磁盘版本
          </button>
        </div>
      ) : null}

      {/* Body */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_224px]">
        <main className="min-h-0 min-w-0 overflow-hidden">
          {mode === 'read' ? (
            <div className="h-full overflow-y-auto">
              <RichReadMode
                blocks={blocks}
                activeHeadingId={activeHeadingId}
                onQuoteSelection={onQuoteSelection}
                onFormatSelection={handleFormatSelection}
                onApplyCode={onApplyCode}
              />
            </div>
          ) : null}
          {mode === 'edit' ? (
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-1.5">
                <span className="text-[11px] text-muted-foreground">
                  <span className="font-mono text-foreground">{blocks.length}</span> 个内容块 · 选中后可上移/下移/复制/删除
                </span>
                <button
                  type="button"
                  data-testid="studio-append-block"
                  onClick={() => {
                    setBlocks((prev) => [...prev, { type: 'paragraph', text: '' }])
                    setSelectedBlock(blocks.length)
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  末尾追加段落
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <RichBlockEditor
                  blocks={blocks}
                  onChange={handleBlocksChange}
                  selectedIndex={selectedBlock}
                  onSelect={setSelectedBlock}
                />
              </div>
            </div>
          ) : null}
          {mode === 'source' ? (
            <MarkdownSourceMode
              value={draftRaw}
              onChange={(v) => {
                setDraftRaw(v)
                setSaveNotice(null)
              }}
              onSave={() => void save()}
              saving={saving}
              dirty={dirty}
              mtimeMs={doc?.mtimeMs ?? null}
              path={doc?.path ?? null}
            />
          ) : null}
        </main>

        {/* TOC */}
        {tocOpen ? (
          <aside data-testid="studio-toc" className="hidden min-h-0 flex-col border-l border-hairline bg-sidebar lg:flex">
            <div className="flex items-center justify-between border-b border-hairline px-2.5 py-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">目录 TOC</span>
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">{toc.length}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {toc.length === 0 ? (
                <p className="px-2 py-4 text-xs text-muted-foreground">无标题；在源码中添加 <span className="font-mono">## 标题</span></p>
              ) : (
                <ul className="space-y-0.5">
                  {toc.map((t, i) => (
                    <li key={`${t.id}-${i}`}>
                      <button
                        type="button"
                        data-testid={`toc-item-${t.id}`}
                        onClick={() => {
                          setActiveHeadingId(t.id)
                          if (mode === 'read') {
                            const el = document.getElementById(t.id)
                            el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
                          }
                        }}
                        style={{ paddingLeft: 8 + Math.max(0, t.level - 1) * 10 }}
                        className="flex w-full items-center gap-1.5 rounded-sm py-1 pr-2 text-left text-xs text-foreground hover:bg-control-hover"
                      >
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{t.level}</span>
                        <span className="truncate" title={t.id}>{t.text}</span>
                        {/* Duplicate headings get a dedupe suffix; surface the anchor so the two entries are distinguishable. */}
                        {/-\d+$/u.test(t.id) ? (
                          <span data-testid={`toc-anchor-${t.id}`} className="shrink-0 rounded-sm bg-control px-1 font-mono text-[10px] text-muted-foreground">
                            {t.id.slice(t.id.lastIndexOf('-'))}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="border-t border-hairline px-2.5 py-2">
              <p className="text-[10px] leading-4 text-muted-foreground">
                标题 ID 稳定：同一文本在任何模式下均解析为相同锚点（如 <span className="font-mono">{toc[0]?.id ?? 'section'}</span>）。
              </p>
            </div>
          </aside>
        ) : null}
      </div>
    </section>
  )
}

/** Re-exported so embedders can attach `@media` annotations to quoted text without importing contracts twice. */
export type { MediaAnnotation }

export default RichDocumentStudio
