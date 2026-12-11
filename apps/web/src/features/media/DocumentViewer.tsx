import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileSpreadsheet, FileText, Filter, Search } from 'lucide-react'
import { parseDelimited } from './media-utils'

// ---------------------------------------------------------------------------
// PDF — paged reader. Native `<iframe>`/`<embed>` would execute PDF JS in some engines, so the reader
// renders page *placeholders* over the browser's own PDF viewer via `<object>` and offers open/download
// escape hatches. Page count is best-effort (parsed from the file when fetched as text).
// ---------------------------------------------------------------------------

export interface PdfViewerProps {
  src: string
  name: string
  /** Pre-known page count; otherwise detected with a cheap `/Type /Page` scan. */
  pageCount?: number
  fetchImpl?: typeof fetch
  className?: string
}

export function PdfViewer({ src, name, pageCount, fetchImpl, className = '' }: PdfViewerProps) {
  const [pages, setPages] = useState(pageCount ?? 0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(!pageCount)

  useEffect(() => {
    if (pageCount) {
      setPages(pageCount)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const f = fetchImpl ?? globalThis.fetch
    f(src)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => {
        if (cancelled) return
        const bytes = new Uint8Array(buf)
        // Count "/Type /Page" (not "/Pages"). Works on most non-compressed object streams.
        let count = 0
        const needle = '/Type /Page'
        const nlen = needle.length
        for (let i = 0; i < bytes.length - nlen; i++) {
          let ok = true
          for (let j = 0; j < nlen; j++) {
            if (bytes[i + j] !== needle.charCodeAt(j)) {
              ok = false
              break
            }
          }
          if (ok && bytes[i + nlen] !== 0x73 /* 's' */) count++
          if (ok) i += nlen
        }
        setPages(count || 1)
        setLoading(false)
      })
      .catch(() => {
        if (!cancelled) {
          setPages(1)
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [src, pageCount, fetchImpl])

  const go = useCallback((d: -1 | 1) => setPage((p) => Math.min(Math.max(1, pages), Math.max(1, p + d))), [pages])

  // `#page=N` fragment is honoured by Chromium/WebKit/Firefox built-in PDF viewers.
  const srcWithPage = useMemo(() => `${src}${src.includes('#') ? '&' : '#'}page=${page}&view=FitH`, [src, page])

  return (
    <div data-testid="pdf-viewer" className={`flex h-full min-h-0 flex-col ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5">
        <div className="flex items-center gap-1">
          <button type="button" data-testid="pdf-prev" aria-label="上一页" disabled={page <= 1} onClick={() => go(-1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-40">
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="font-mono text-[11px] tabular-nums text-foreground">
            第 <span data-testid="pdf-page">{page}</span> / <span data-testid="pdf-pages">{loading ? '…' : pages}</span> 页
          </span>
          <button type="button" data-testid="pdf-next" aria-label="下一页" disabled={page >= pages} onClick={() => go(1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-40">
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <input
            type="range"
            min={1}
            max={Math.max(1, pages)}
            value={page}
            data-testid="pdf-page-slider"
            onChange={(e) => setPage(Number(e.target.value))}
            aria-label="页码"
            className="ml-2 w-40 accent-[var(--bg-brand)]"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <a data-testid="pdf-open-external" href={srcWithPage} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
            新窗口打开
          </a>
          <a data-testid="pdf-download" href={src} download={name} className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
            <Download className="h-3 w-3" aria-hidden="true" />
            下载
          </a>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 bg-surface-sunken">
        <object data={srcWithPage} type="application/pdf" data-testid="pdf-object" className="h-full w-full" aria-label={name}>
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
            <FileText className="h-6 w-6" aria-hidden="true" />
            当前浏览器不支持内嵌 PDF 预览。
            <a href={srcWithPage} target="_blank" rel="noreferrer" className="text-brand underline-offset-2 hover:underline">
              在新窗口中打开 {name}
            </a>
          </div>
        </object>
        {/* Page strip (visual index) */}
        <div data-testid="pdf-page-strip" className="absolute bottom-2 left-1/2 flex max-w-[80%] -translate-x-1/2 gap-1 overflow-x-auto rounded-md border border-hairline bg-card/90 px-1.5 py-1 shadow-hud-float">
          {Array.from({ length: Math.min(pages, 60) }, (_, i) => (
            <button
              key={i}
              type="button"
              data-testid={`pdf-thumb-${i + 1}`}
              data-active={page === i + 1 || undefined}
              onClick={() => setPage(i + 1)}
              className={`flex h-9 w-7 shrink-0 items-center justify-center rounded-sm border font-mono text-[10px] ${
                page === i + 1 ? 'border-brand bg-selected text-brand' : 'border-hairline bg-surface-raised text-muted-foreground hover:bg-control-hover'
              }`}
              aria-label={`第 ${i + 1} 页`}
            >
              {i + 1}
            </button>
          ))}
          {pages > 60 ? <span className="self-center px-1 font-mono text-[10px] text-muted-foreground">+{pages - 60}</span> : null}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Table — filterable native `<table>` for csv / tsv (xlsx/parquet show as metadata + download).
// ---------------------------------------------------------------------------

export interface TableViewerProps {
  src: string
  name: string
  fetchImpl?: typeof fetch
  className?: string
}

type SortDir = 1 | -1

export function TableViewer({ src, name, fetchImpl, className = '' }: TableViewerProps) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [colFilters, setColFilters] = useState<Record<number, string>>({})
  const [sort, setSort] = useState<{ col: number; dir: SortDir } | null>(null)
  const [page, setPage] = useState(0)
  const pageSize = 50
  const ext = name.toLowerCase().split('.').pop() ?? ''

  useEffect(() => {
    if (ext !== 'csv' && ext !== 'tsv') return
    let cancelled = false
    const f = fetchImpl ?? globalThis.fetch
    f(src)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((t) => {
        if (!cancelled) setText(t)
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [src, ext, fetchImpl])

  const parsed = useMemo(() => (text === null ? null : parseDelimited(text, ext === 'tsv' ? '\t' : ',')), [text, ext])

  const filtered = useMemo(() => {
    if (!parsed) return { headers: [] as string[], rows: [] as string[][] }
    const q = query.trim().toLowerCase()
    let rows = parsed.rows
    if (q) rows = rows.filter((r) => r.some((c) => c.toLowerCase().includes(q)))
    for (const [k, v] of Object.entries(colFilters)) {
      if (!v.trim()) continue
      const c = Number(k)
      const vf = v.trim().toLowerCase()
      rows = rows.filter((r) => (r[c] ?? '').toLowerCase().includes(vf))
    }
    if (sort) {
      const { col, dir } = sort
      rows = [...rows].sort((a, b) => {
        const av = a[col] ?? ''
        const bv = b[col] ?? ''
        const an = Number(av)
        const bn = Number(bv)
        const cmp = av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn) ? an - bn : av.localeCompare(bv, 'zh-Hans-CN')
        return cmp * dir
      })
    }
    return { headers: parsed.headers, rows }
  }, [parsed, query, colFilters, sort])

  const pages = Math.max(1, Math.ceil(filtered.rows.length / pageSize))
  const safePage = Math.min(page, pages - 1)
  const slice = filtered.rows.slice(safePage * pageSize, safePage * pageSize + pageSize)

  const toggleSort = useCallback(
    (col: number) => setSort((s) => (s && s.col === col ? { col, dir: s.dir === 1 ? -1 : 1 } : { col, dir: 1 })),
    [],
  )

  const isBinary = ext === 'xlsx' || ext === 'xls' || ext === 'parquet'

  return (
    <div data-testid="table-viewer" className={`flex h-full min-h-0 flex-col ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="font-mono text-xs text-foreground">{name}</span>
          <span data-testid="table-summary" className="font-mono text-[11px] text-muted-foreground">
            {parsed ? `${filtered.rows.length} 行 · ${parsed.headers.length} 列` : isBinary ? '二进制表格（请下载后用本地工具打开）' : '加载中…'}
          </span>
        </div>
        {isBinary ? (
          <a data-testid="table-download" href={src} download={name} className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
            <Download className="h-3 w-3" aria-hidden="true" />
            下载
          </a>
        ) : (
          <label className="flex h-7 w-56 items-center gap-1.5 rounded-md border border-hairline bg-control px-2 focus-within:ring-2 focus-within:ring-ring">
            <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <input
              data-testid="table-search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(0)
              }}
              placeholder="全表搜索…"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
        )}
      </div>

      {error ? (
        <div className="p-3 text-xs text-destructive" role="alert">读取失败：{error}</div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        {parsed ? (
          <table data-testid="table-native" className="w-full border-collapse text-[12px]">
            <thead className="sticky top-0 z-10 bg-sidebar">
              <tr>
                {filtered.headers.map((h, c) => {
                  const active = colFilters[c]?.trim()
                  const sorted = sort?.col === c
                  return (
                    <th key={c} scope="col" className="border-b border-r border-hairline px-2 py-1 text-left align-top">
                      <div className="flex items-center gap-1">
                        <button type="button" data-testid={`table-sort-${c}`} onClick={() => toggleSort(c)} className="inline-flex items-center gap-1 font-semibold text-foreground hover:text-brand">
                          {h}
                          <span className="font-mono text-[10px] text-muted-foreground">{sorted ? (sort?.dir === 1 ? '▲' : '▼') : '↕'}</span>
                        </button>
                        <span className={`ml-auto rounded-sm px-1 font-mono text-[9px] ${active ? 'bg-brand-soft text-brand' : 'text-muted-foreground'}`}>
                          <Filter className="h-3 w-3" aria-hidden="true" />
                        </span>
                      </div>
                      <input
                        data-testid={`table-filter-${c}`}
                        value={colFilters[c] ?? ''}
                        onChange={(e) => {
                          setColFilters((f) => ({ ...f, [c]: e.target.value }))
                          setPage(0)
                        }}
                        placeholder="筛选…"
                        aria-label={`筛选 ${h}`}
                        className="mt-1 h-6 w-full rounded-sm border border-hairline bg-card px-1.5 text-[11px] text-foreground outline-none focus:border-brand"
                      />
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {slice.length === 0 ? (
                <tr>
                  <td colSpan={filtered.headers.length} className="px-3 py-6 text-center text-xs text-muted-foreground">
                    无匹配行
                  </td>
                </tr>
              ) : (
                slice.map((row, r) => (
                  <tr key={r} data-testid={`table-row-${safePage * pageSize + r}`} className="odd:bg-card even:bg-surface-sunken hover:bg-selected">
                    {filtered.headers.map((_, c) => (
                      <td key={c} className="border-b border-r border-hairline px-2 py-1 font-mono text-[11.5px] text-foreground">
                        {row[c] ?? ''}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : null}
      </div>

      {parsed ? (
        <div className="flex items-center justify-between gap-2 border-t border-hairline bg-sidebar px-2.5 py-1 text-[11px] text-muted-foreground">
          <span>
            第 {safePage + 1} / {pages} 页 · 每页 {pageSize}
          </span>
          <div className="flex items-center gap-1">
            <button type="button" data-testid="table-prev-page" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} className="inline-flex h-6 items-center gap-1 rounded-sm border border-hairline bg-control px-2 hover:bg-control-hover disabled:opacity-40">
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
              上一页
            </button>
            <button type="button" data-testid="table-next-page" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)} className="inline-flex h-6 items-center gap-1 rounded-sm border border-hairline bg-control px-2 hover:bg-control-hover disabled:opacity-40">
              下一页
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export default PdfViewer
