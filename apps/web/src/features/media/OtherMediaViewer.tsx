import { useEffect, useMemo, useState } from 'react'
import { Box, Code2, Eye, FileCode2, ShieldAlert, Shrink, ZoomIn, ZoomOut } from 'lucide-react'
import { inspectSvg } from './media-utils'
import { sanitizeSvg } from '../studio/markdown-blocks'

export interface OtherMediaViewerProps {
  src: string
  name: string
  /** Server category: `svg` | `html` | `model3d` | `other`. */
  category: string
  fetchImpl?: typeof fetch
  className?: string
}

type PreviewMode = 'preview' | 'source'

/**
 * SVG viewer (source info + viewBox + sanitized preview), and the `Other` bucket:
 * `html` is rendered only as *source* (never executed — the studio forbids arbitrary script execution),
 * `model3d` shows file metadata + download. The SVG preview is injected only after `sanitizeSvg`.
 */
export function OtherMediaViewer({ src, name, category, fetchImpl, className = '' }: OtherMediaViewerProps) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<PreviewMode>('preview')
  const [zoom, setZoom] = useState(1)
  const isSvg = category === 'svg' || name.toLowerCase().endsWith('.svg')
  const isHtml = category === 'html'
  const is3d = category === 'model3d'

  useEffect(() => {
    if (!isSvg && !isHtml) return
    let cancelled = false
    setText(null)
    setError(null)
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
  }, [src, isSvg, isHtml, fetchImpl])

  const info = useMemo(() => (isSvg && text !== null ? inspectSvg(text) : null), [isSvg, text])
  const sanitized = useMemo(() => (isSvg && text !== null ? sanitizeSvg(text) : null), [isSvg, text])

  if (is3d) {
    return (
      <div data-testid="other-media-viewer" data-kind="model3d" className={`flex h-full min-h-0 flex-col ${className}`}>
        <div className="flex items-center gap-2 border-b border-hairline bg-sidebar px-3 py-1.5">
          <Box className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="font-mono text-xs text-foreground">{name}</span>
          <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">model3d</span>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted-foreground">
          <Box className="h-10 w-10 opacity-60" aria-hidden="true" />
          <p>3D 模型（glb / gltf / obj / fbx / stl / usdz）暂不内嵌渲染；按需下载后用本地工具打开。</p>
          <a data-testid="model3d-download" href={src} download={name} className="inline-flex h-7 items-center rounded-md border border-hairline bg-control px-3 text-xs text-foreground hover:bg-control-hover">
            下载模型
          </a>
        </div>
      </div>
    )
  }

  if (isHtml) {
    return (
      <div data-testid="other-media-viewer" data-kind="html" className={`flex h-full min-h-0 flex-col ${className}`}>
        <div className="flex items-center gap-2 border-b border-hairline bg-sidebar px-3 py-1.5">
          <FileCode2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="font-mono text-xs text-foreground">{name}</span>
          <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">html</span>
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-warning">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            仅源码展示（不执行脚本）
          </span>
        </div>
        <pre data-testid="html-source" className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[12px] leading-5 text-foreground">
          <code>{error ? `读取失败：${error}` : text ?? '加载中…'}</code>
        </pre>
      </div>
    )
  }

  // SVG
  return (
    <div data-testid="other-media-viewer" data-kind="svg" className={`flex h-full min-h-0 flex-col ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="truncate font-mono text-xs text-foreground" title={name}>{name}</span>
          <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">svg</span>
          {info ? (
            <span data-testid="svg-meta" className="truncate font-mono text-[11px] text-muted-foreground">
              viewBox <span className="text-foreground">{info.viewBox ?? '—'}</span> · {info.width ?? 'auto'} × {info.height ?? 'auto'} · {info.bytes} B
            </span>
          ) : null}
          {info?.hasScript ? (
            <span data-testid="svg-script-warning" className="inline-flex items-center gap-1 text-[11px] text-destructive">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              源含 &lt;script&gt;，预览已剥离
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" data-testid="svg-zoom-out" aria-label="缩小" onClick={() => setZoom((z) => Math.max(0.25, +(z / 1.25).toFixed(3)))} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span data-testid="svg-zoom-level" className="w-12 text-center font-mono text-[11px] tabular-nums text-foreground">{Math.round(zoom * 100)}%</span>
          <button type="button" data-testid="svg-zoom-in" aria-label="放大" onClick={() => setZoom((z) => Math.min(8, +(z * 1.25).toFixed(3)))} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="svg-fit" aria-label="适应" onClick={() => setZoom(1)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <Shrink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="mx-1 h-4 w-px bg-hairline" aria-hidden="true" />
          <div role="tablist" aria-label="SVG 视图" className="flex items-center gap-0.5 rounded-md bg-control p-0.5">
            {(['preview', 'source'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                data-testid={`svg-mode-${m}`}
                onClick={() => setMode(m)}
                className={`inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[11px] font-medium ${mode === m ? 'bg-card text-foreground shadow-hud-control' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {m === 'preview' ? <Eye className="h-3 w-3" aria-hidden="true" /> : <Code2 className="h-3 w-3" aria-hidden="true" />}
                {m === 'preview' ? '预览' : '源码'}
              </button>
            ))}
          </div>
          <a data-testid="svg-download" href={src} download={name} className="ml-1 inline-flex h-7 items-center rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
            下载
          </a>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_224px]">
        <div className="relative min-h-0 overflow-auto bg-surface-sunken" style={{ backgroundImage: 'linear-gradient(45deg, var(--bg-control) 25%, transparent 25%, transparent 75%, var(--bg-control) 75%), linear-gradient(45deg, var(--bg-control) 25%, transparent 25%, transparent 75%, var(--bg-control) 75%)', backgroundSize: '16px 16px', backgroundPosition: '0 0, 8px 8px' }}>
          {mode === 'preview' ? (
            sanitized ? (
              // Whitelist-sanitised SVG only: no <script>, no on*, no remote hrefs.
              <div
                data-testid="svg-preview"
                data-svg-sanitized={sanitized.removed.length > 0 || undefined}
                className="flex h-full w-full items-center justify-center p-6 [&_svg]:max-w-full [&_svg]:h-auto"
                style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                dangerouslySetInnerHTML={{ __html: sanitizeSvg(sanitized.svg).svg }}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">{error ? `读取失败：${error}` : '加载中…'}</div>
            )
          ) : (
            <pre data-testid="svg-source" className="h-full overflow-auto px-3 py-2 font-mono text-[12px] leading-5 text-foreground">
              <code>{error ? `读取失败：${error}` : text ?? '加载中…'}</code>
            </pre>
          )}
        </div>

        {info ? (
          <aside data-testid="svg-inspector" className="hidden min-h-0 overflow-y-auto border-l border-hairline bg-sidebar lg:block">
            <div className="border-b border-hairline px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">源码信息</div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 px-2.5 py-2 font-mono text-[11px]">
              <dt className="text-muted-foreground">viewBox</dt>
              <dd data-testid="svg-viewbox" className="truncate text-foreground">{info.viewBox ?? '—'}</dd>
              <dt className="text-muted-foreground">width</dt>
              <dd className="text-foreground">{info.width ?? 'auto'}</dd>
              <dt className="text-muted-foreground">height</dt>
              <dd className="text-foreground">{info.height ?? 'auto'}</dd>
              <dt className="text-muted-foreground">bytes</dt>
              <dd className="text-foreground">{info.bytes}</dd>
            </dl>
            <div className="border-b border-hairline px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">元素统计</div>
            <ul className="px-2.5 pb-2 font-mono text-[11px]">
              {Object.entries(info.elements)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 24)
                .map(([tag, n]) => (
                  <li key={tag} data-testid={`svg-element-${tag}`} className="flex items-center justify-between py-0.5">
                    <span className="text-foreground">&lt;{tag}&gt;</span>
                    <span className="tabular-nums text-muted-foreground">{n}</span>
                  </li>
                ))}
            </ul>
          </aside>
        ) : null}
      </div>
    </div>
  )
}

export default OtherMediaViewer
