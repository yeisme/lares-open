import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent, type WheelEvent } from 'react'
import { AtSign, Crosshair, Grid3x3, Info, Maximize2, Minus, Plus, RotateCcw, Scan, X } from 'lucide-react'
import type { MediaAnnotation } from '@pa/contracts'
import { AnnotationLayer, ANNOTATION_TOOL_META, type AnnotationTool } from './AnnotationLayer'
import { formatMediaMention, isAnnotationInBounds } from './media-utils'

export interface ImageViewerProps {
  src: string
  name: string
  /** Optional "before" variant for the drag-compare slider (same dimensions expected). */
  compareSrc?: string | null
  /** Controlled annotation list (parent owns state). When omitted, the viewer keeps local state. */
  annotations?: MediaAnnotation[]
  onAddAnnotation?: (a: MediaAnnotation) => void
  onRemoveAnnotation?: (id: string) => void
  /** Emits the `@media …` text to attach to the Agent composer. */
  onAttachToAgent?: (mention: string, annotation: MediaAnnotation) => void
  initialAnnotations?: MediaAnnotation[]
  /** Optional EXIF / metadata rows shown in a collapsible strip under the stage. */
  exif?: Array<[string, string]>
  className?: string
}

const ZOOM_MIN = 0.25
const ZOOM_MAX = 8
const ZOOM_STEP = 1.25

/**
 * Image viewer: wheel zoom (around cursor), drag pan, checkerboard (transparency) surface, Before/After
 * drag-compare slider, and percentage-space `rect`/`arrow`/`point` annotations that become `@media`
 * mentions. Native DOM + SVG only — no canvas / annotation libraries.
 */
export function ImageViewer({
  src,
  name,
  compareSrc = null,
  annotations,
  onAddAnnotation,
  onRemoveAnnotation,
  onAttachToAgent,
  initialAnnotations = [],
  exif,
  className = '',
}: ImageViewerProps) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [checker, setChecker] = useState(true)
  const [tool, setTool] = useState<AnnotationTool>('none')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [localAnnotations, setLocalAnnotations] = useState<MediaAnnotation[]>(initialAnnotations)
  const [compare, setCompare] = useState(compareSrc !== null)
  const [split, setSplit] = useState(50)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [exifOpen, setExifOpen] = useState(false)

  const controlled = annotations !== undefined
  const list = controlled ? annotations : localAnnotations

  const stageRef = useRef<HTMLDivElement>(null)
  const panning = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const draggingSplit = useRef(false)

  const mediaRef = name

  const addAnnotation = useCallback(
    (a: MediaAnnotation) => {
      if (!isAnnotationInBounds(a)) return // contract: every coordinate must be 0..100
      if (onAddAnnotation) onAddAnnotation(a)
      else setLocalAnnotations((prev) => [...prev, a])
      setSelectedId(a.id)
      setTool('none')
    },
    [onAddAnnotation],
  )

  const removeAnnotation = useCallback(
    (id: string) => {
      if (onRemoveAnnotation) onRemoveAnnotation(id)
      else setLocalAnnotations((prev) => prev.filter((x) => x.id !== id))
      setSelectedId((cur) => (cur === id ? null : cur))
    },
    [onRemoveAnnotation],
  )

  const zoomBy = useCallback((f: number) => {
    setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +(z * f).toFixed(3))))
  }, [])

  const resetView = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  const onWheel = useCallback((e: WheelEvent<HTMLDivElement>) => {
    // Wheel zooms around the cursor (Ctrl/⌘+wheel also works; the stage never scrolls).
    e.preventDefault()
    const stage = stageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    const cx = e.clientX - rect.left - rect.width / 2
    const cy = e.clientY - rect.top - rect.height / 2
    const factor = e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP
    setZoom((z) => {
      const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +(z * factor).toFixed(3)))
      if (next === z) return z
      // Keep the point under the cursor fixed: pan' = pan + (cursor - pan) * (1 - z/next)
      const ratio = 1 - z / next
      setPan((p) => ({ x: p.x + (cx - p.x) * ratio, y: p.y + (cy - p.y) * ratio }))
      return next
    })
  }, [])

  const onStagePointerDown = useCallback(
    (e: RPointerEvent<HTMLDivElement>) => {
      if (tool !== 'none') return // annotation layer handles its own pointers
      if (e.button !== 0 && e.pointerType === 'mouse') return
      const stage = stageRef.current
      if (!stage) return
      stage.setPointerCapture?.(e.pointerId)
      panning.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y }
    },
    [tool, pan],
  )

  const onStagePointerMove = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    const p = panning.current
    if (!p) return
    setPan({ x: p.ox + (e.clientX - p.sx), y: p.oy + (e.clientY - p.sy) })
  }, [])

  const onStagePointerUp = useCallback(() => {
    panning.current = null
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTool('none')
        setSelectedId(null)
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault()
        resetView()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [resetView])

  const onSplitPointerDown = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    draggingSplit.current = true
  }, [])
  const onSplitPointerMove = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    if (!draggingSplit.current) return
    const stage = stageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    setSplit(Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100)))
  }, [])
  const onSplitPointerUp = useCallback(() => {
    draggingSplit.current = false
  }, [])

  const checkerStyle = checker
    ? {
        backgroundImage:
          'linear-gradient(45deg, var(--bg-control) 25%, transparent 25%, transparent 75%, var(--bg-control) 75%), linear-gradient(45deg, var(--bg-control) 25%, transparent 25%, transparent 75%, var(--bg-control) 75%)',
        backgroundSize: '16px 16px',
        backgroundPosition: '0 0, 8px 8px',
      }
    : {}

  const renderImage = (s: string, alt: string, testid: string) => (
    <img
      src={s}
      alt={alt}
      draggable={false}
      data-testid={testid}
      onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
      className="pointer-events-none max-h-full max-w-full select-none object-contain"
      style={{ imageRendering: zoom >= 3 ? 'pixelated' : 'auto' }}
    />
  )

  return (
    <div data-testid="image-viewer" className={`flex h-full min-h-0 flex-col ${className}`}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5">
        <div className="flex items-center gap-1">
          <button type="button" data-testid="img-zoom-out" aria-label="缩小" onClick={() => zoomBy(1 / ZOOM_STEP)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span data-testid="img-zoom-level" className="w-14 text-center font-mono text-[11px] tabular-nums text-foreground">
            {Math.round(zoom * 100)}%
          </span>
          <button type="button" data-testid="img-zoom-in" aria-label="放大" onClick={() => zoomBy(ZOOM_STEP)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="img-fit" aria-label="适应窗口" title="适应窗口 ⌘0" onClick={resetView} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="img-reset" aria-label="重置视图" onClick={resetView} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground">
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="mx-1 h-4 w-px bg-hairline" aria-hidden="true" />
          <button
            type="button"
            data-testid="img-toggle-checker"
            aria-pressed={checker}
            title="透明棋盘格"
            onClick={() => setChecker((v) => !v)}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md ${checker ? 'bg-selected text-brand' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'}`}
          >
            <Grid3x3 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {compareSrc ? (
            <button
              type="button"
              data-testid="img-toggle-compare"
              aria-pressed={compare}
              title="Before / After 拖动对比"
              onClick={() => setCompare((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium ${compare ? 'bg-selected text-brand' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'}`}
            >
              <Scan className="h-3.5 w-3.5" aria-hidden="true" />
              对比
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-1" role="toolbar" aria-label="标注工具">
          <span className="mr-1 text-[11px] text-muted-foreground">标注</span>
          {ANNOTATION_TOOL_META.map((t) => {
            const Icon = t.icon
            const active = tool === t.id
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`img-tool-${t.id}`}
                aria-pressed={active}
                title={`${t.label}：${t.hint}`}
                onClick={() => {
                  setTool((cur) => (cur === t.id ? 'none' : t.id))
                  setSelectedId(null)
                }}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] ${active ? 'bg-selected text-brand ring-1 ring-brand/30' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'}`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{t.label}</span>
              </button>
            )
          })}
          <span className="ml-1 font-mono text-[10px] text-muted-foreground" title="标注坐标存储为相对媒体框的百分比（0..100）">
            {list.length} · pct 0..100
          </span>
        </div>
      </div>

      {/* Stage */}
      <div
        ref={stageRef}
        data-testid="image-stage"
        onWheel={onWheel}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerUp}
        className={`relative min-h-0 flex-1 overflow-hidden bg-surface-sunken ${tool === 'none' ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        <div data-testid="image-checkerboard" className="absolute inset-0" style={checkerStyle} aria-hidden="true" />

        {/* Transform wrapper: pan + zoom */}
        <div
          className="absolute inset-0 flex items-center justify-center"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, willChange: 'transform' }}
        >
          {/* The media box — the 100%×100% coordinate space for annotations */}
          <div data-testid="image-media-box" className="relative" style={{ maxWidth: 'none' }}>
            {compare && compareSrc ? (
              <>
                {renderImage(src, name, 'img-after')}
                <div className="absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} data-testid="img-before-clip">
                  {renderImage(compareSrc, `${name} (before)`, 'img-before')}
                </div>
                {/* drag handle */}
                <div
                  data-testid="img-compare-handle"
                  role="slider"
                  aria-label="Before / After 分割线"
                  aria-valuenow={Math.round(split)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  onPointerDown={onSplitPointerDown}
                  onPointerMove={onSplitPointerMove}
                  onPointerUp={onSplitPointerUp}
                  className="absolute inset-y-0 w-6 -translate-x-1/2 cursor-ew-resize"
                  style={{ left: `${split}%` }}
                >
                  <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-brand shadow-hud-float" />
                  <div className="absolute left-1/2 top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-hairline bg-card shadow-hud-lift">
                    <Crosshair className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                  </div>
                </div>
                <span className="absolute left-2 top-2 rounded-sm bg-overlay px-1.5 py-0.5 text-[10px] text-foreground/90">Before</span>
                <span className="absolute right-2 top-2 rounded-sm bg-overlay px-1.5 py-0.5 text-[10px] text-foreground/90">After</span>
              </>
            ) : (
              renderImage(src, name, 'img-main')
            )}

            {/* Annotation overlay (percentage space, scales with the image) */}
            <AnnotationLayer
              annotations={list}
              mediaRef={mediaRef}
              tool={tool}
              width={natural?.w ?? 0}
              height={natural?.h ?? 0}
              onAdd={addAnnotation}
              onRemove={removeAnnotation}
              onSelect={setSelectedId}
              selectedId={selectedId}
              disabled={compare}
            />
          </div>
        </div>

        {/* Status bar */}
        <div className="pointer-events-none absolute bottom-1.5 left-2 flex items-center gap-2 rounded-sm bg-overlay px-1.5 py-0.5 font-mono text-[10px] text-foreground/90">
          <span data-testid="img-status-zoom">{Math.round(zoom * 100)}%</span>
          <span>
            pan {Math.round(pan.x)},{Math.round(pan.y)}
          </span>
          {natural ? (
            <span>
              {natural.w}×{natural.h}
            </span>
          ) : null}
          {compare ? <span>split {Math.round(split)}%</span> : null}
        </div>
      </div>

      {/* EXIF / metadata strip (collapsible) */}
      {exif && exif.length > 0 ? (
        <div data-testid="image-exif-strip" className="border-t border-hairline bg-sidebar">
          <button
            type="button"
            data-testid="image-exif-toggle"
            aria-expanded={exifOpen}
            onClick={() => setExifOpen((v) => !v)}
            className="flex w-full items-center gap-2 px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            <span>元数据</span>
            <span className="font-mono">{exif.length}</span>
            <span className="ml-auto font-mono">{exifOpen ? '收起' : '展开'}</span>
          </button>
          {exifOpen ? (
            <dl data-testid="image-exif-rows" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-2.5 pb-2 font-mono text-[11px]">
              {exif.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd data-testid={`image-exif-${k}`} className="truncate text-foreground">{v}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}

      {/* Annotation list + attach */}
      <div data-testid="image-annotation-list" className="border-t border-hairline bg-card px-2.5 py-1.5">
        {list.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            暂无标注。选择上方「矩形 / 箭头 / 点」后在图上拖拽或单击，坐标以百分比（0..100）记录。
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {list.map((a) => {
              const active = selectedId === a.id
              return (
                <li key={a.id} className={`flex items-center gap-2 rounded-md px-1.5 py-0.5 text-[11px] ${active ? 'bg-selected' : 'hover:bg-control-hover'}`}>
                  <button type="button" data-testid={`annotation-row-${a.id}`} onClick={() => setSelectedId(a.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                    <span className="w-10 shrink-0 rounded-sm bg-control px-1 text-center font-mono uppercase text-muted-foreground">{a.kind}</span>
                    <span className="min-w-0 flex-1 truncate text-foreground">{a.note}</span>
                    <span className="shrink-0 font-mono tabular-nums text-muted-foreground" data-testid={`annotation-coords-${a.id}`}>
                      {a.x_pct}%,{a.y_pct}%{a.w_pct !== undefined ? ` ${a.w_pct}%×${a.h_pct}%` : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid={`annotation-attach-${a.id}`}
                    title="作为 @media 附着给 Agent"
                    onClick={() => onAttachToAgent?.(formatMediaMention(a, name), a)}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-brand hover:bg-brand-soft"
                  >
                    <AtSign className="h-3 w-3" aria-hidden="true" />
                    @media
                  </button>
                  <button type="button" data-testid={`annotation-remove-${a.id}`} aria-label="删除标注" onClick={() => removeAnnotation(a.id)} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-destructive">
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

export default ImageViewer
