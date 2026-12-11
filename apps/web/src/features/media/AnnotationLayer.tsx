import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import { MousePointer2, MoveUpRight, Square, Trash2 } from 'lucide-react'
import type { MediaAnnotation } from '@pa/contracts'
import { annotationFromDrag, clampPct, pixelToPct, roundPct, type PctPoint } from './media-utils'

export type AnnotationTool = 'rect' | 'arrow' | 'point' | 'none'

export interface AnnotationLayerProps {
  annotations: MediaAnnotation[]
  mediaRef: string
  tool: AnnotationTool
  /** Displayed media box in CSS px (the overlay exactly covers it). */
  width: number
  height: number
  onAdd: (a: MediaAnnotation) => void
  onRemove: (id: string) => void
  onSelect?: (id: string | null) => void
  selectedId?: string | null
  /** While dragging, the user types a note in the prompt; `onDraft` reports the in-progress shape. */
  onDraftChange?: (draft: { kind: MediaAnnotation['kind']; start: PctPoint; end: PctPoint } | null) => void
  disabled?: boolean
  className?: string
}

export const ANNOTATION_TOOL_META: Array<{ id: Exclude<AnnotationTool, 'none'>; label: string; icon: typeof Square; hint: string }> = [
  { id: 'rect', label: '矩形', icon: Square, hint: '拖拽框选区域' },
  { id: 'arrow', label: '箭头', icon: MoveUpRight, hint: '拖拽指向' },
  { id: 'point', label: '点', icon: MousePointer2, hint: '单击标记' },
]

let seq = 0
function nextId(): string {
  seq = (seq + 1) % 1_000_000
  return `ann-${Date.now().toString(36)}-${seq}`
}

/**
 * SVG overlay in *percentage space*: the viewBox is `0 0 100 100` with `preserveAspectRatio="none"`,
 * so every stored coordinate is exactly what the contract requires (`0..100`), independent of zoom.
 */
export function AnnotationLayer({
  annotations,
  mediaRef,
  tool,
  width,
  height,
  onAdd,
  onRemove,
  onSelect,
  selectedId = null,
  onDraftChange,
  disabled = false,
  className = '',
}: AnnotationLayerProps) {
  const ref = useRef<SVGSVGElement>(null)
  const [draft, setDraft] = useState<{ kind: MediaAnnotation['kind']; start: PctPoint; end: PctPoint } | null>(null)
  const [noteFor, setNoteFor] = useState<MediaAnnotation | null>(null)
  const [note, setNote] = useState('')

  useEffect(() => {
    onDraftChange?.(draft)
  }, [draft, onDraftChange])

  const toPct = useCallback(
    (e: PointerEvent<SVGSVGElement>): PctPoint => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return { x: 0, y: 0 }
      return pixelToPct(e.clientX - r.left, e.clientY - r.top, { width: r.width, height: r.height })
    },
    [],
  )

  const onPointerDown = useCallback(
    (e: PointerEvent<SVGSVGElement>) => {
      if (disabled || tool === 'none') return
      e.preventDefault()
      e.currentTarget.setPointerCapture?.(e.pointerId)
      const p = toPct(e)
      if (tool === 'point') {
        const ann = annotationFromDrag('point', p, p, '', mediaRef, nextId())
        setNoteFor(ann)
        return
      }
      setDraft({ kind: tool, start: p, end: p })
    },
    [disabled, tool, toPct, mediaRef],
  )

  const onPointerMove = useCallback(
    (e: PointerEvent<SVGSVGElement>) => {
      if (!draft) return
      setDraft((d) => (d ? { ...d, end: toPct(e) } : d))
    },
    [draft, toPct],
  )

  const onPointerUp = useCallback(
    (e: PointerEvent<SVGSVGElement>) => {
      if (!draft) return
      const end = toPct(e)
      const ann = annotationFromDrag(draft.kind, draft.start, end, '', mediaRef, nextId())
      setDraft(null)
      // Minimum size for rect/arrow: 1% in either axis, else treat as a point
      const tooSmall = (ann.w_pct ?? 0) < 1 && (ann.h_pct ?? 0) < 1
      setNoteFor(tooSmall ? { ...ann, kind: 'point', w_pct: undefined, h_pct: undefined } : ann)
    },
    [draft, toPct, mediaRef],
  )

  const commitNote = useCallback(() => {
    if (!noteFor) return
    const text = note.trim()
    if (text) onAdd({ ...noteFor, note: text })
    setNoteFor(null)
    setNote('')
  }, [noteFor, note, onAdd])

  void width
  void height

  return (
    <>
      <svg
        ref={ref}
        data-testid="annotation-layer"
        data-tool={tool}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        className={`absolute inset-0 h-full w-full touch-none select-none ${tool === 'none' || disabled ? 'pointer-events-none' : 'cursor-crosshair'} ${className}`}
        aria-label="标注层"
      >
        {annotations.map((a) => {
          const selected = selectedId === a.id
          const stroke = selected ? 'var(--bg-brand)' : 'var(--bg-attention)'
          const common = {
            vectorEffect: 'non-scaling-stroke' as const,
            stroke,
            strokeWidth: selected ? 2.5 : 1.75,
            fill: 'transparent',
            strokeLinecap: 'round' as const,
            strokeLinejoin: 'round' as const,
            'data-testid': `annotation-${a.kind}-${a.id}`,
            'data-x-pct': String(a.x_pct),
            'data-y-pct': String(a.y_pct),
            'data-w-pct': a.w_pct === undefined ? undefined : String(a.w_pct),
            'data-h-pct': a.h_pct === undefined ? undefined : String(a.h_pct),
            style: { pointerEvents: disabled ? ('none' as const) : ('auto' as const) },
            onPointerDown: (e: PointerEvent<SVGElement>) => {
              if (tool !== 'none') return
              e.stopPropagation()
              onSelect?.(a.id)
            },
          }
          if (a.kind === 'point') {
            return (
              <g key={a.id} {...common}>
                <circle cx={a.x_pct} cy={a.y_pct} r={1.4} fill={stroke} fillOpacity={0.9} stroke="none" vectorEffect="non-scaling-stroke" />
                <circle cx={a.x_pct} cy={a.y_pct} r={3.2} fill="transparent" vectorEffect="non-scaling-stroke" />
              </g>
            )
          }
          if (a.kind === 'rect') {
            return <rect key={a.id} x={a.x_pct} y={a.y_pct} width={a.w_pct ?? 0} height={a.h_pct ?? 0} {...common} />
          }
          // arrow: line + head (head drawn in pct with non-scaling stroke)
          const x2 = clampPct(a.x_pct + (a.w_pct ?? 0))
          const y2 = clampPct(a.y_pct + (a.h_pct ?? 0))
          const dx = x2 - a.x_pct
          const dy = y2 - a.y_pct
          const len = Math.hypot(dx, dy) || 1
          const hx = x2 - (dx / len) * 2.5
          const hy = y2 - (dy / len) * 2.5
          const nx = -(dy / len) * 1.4
          const ny = (dx / len) * 1.4
          return (
            <g key={a.id} {...common}>
              <line x1={a.x_pct} y1={a.y_pct} x2={hx} y2={hy} />
              <polygon points={`${x2},${y2} ${hx + nx},${hy + ny} ${hx - nx},${hy - ny}`} fill={stroke} stroke="none" vectorEffect="non-scaling-stroke" />
            </g>
          )
        })}
        {draft ? (
          <g data-testid="annotation-draft" style={{ pointerEvents: 'none' }} fill="var(--bg-brand)" fillOpacity={0.08} stroke="var(--bg-brand)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeDasharray="4 3">
            {draft.kind === 'rect' ? (
              <rect x={Math.min(draft.start.x, draft.end.x)} y={Math.min(draft.start.y, draft.end.y)} width={Math.abs(draft.end.x - draft.start.x)} height={Math.abs(draft.end.y - draft.start.y)} />
            ) : (
              <line x1={draft.start.x} y1={draft.start.y} x2={draft.end.x} y2={draft.end.y} />
            )}
          </g>
        ) : null}
      </svg>

      {noteFor ? (
        <div
          role="dialog"
          aria-label="标注说明"
          data-testid="annotation-note-dialog"
          className="absolute left-1/2 top-2 z-20 flex w-72 -translate-x-1/2 items-center gap-1.5 rounded-md border border-hairline bg-card p-1.5 shadow-hud-lift"
        >
          <span className="shrink-0 rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">{noteFor.kind}</span>
          <input
            autoFocus
            data-testid="annotation-note-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitNote()
              } else if (e.key === 'Escape') {
                setNoteFor(null)
                setNote('')
              }
            }}
            placeholder="说明（必填），Enter 提交"
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            data-testid="annotation-note-cancel"
            aria-label="取消"
            onClick={() => {
              setNoteFor(null)
              setNote('')
            }}
            className="rounded-sm p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* Selected-annotation chip: note + delete */}
      {(() => {
        const sel = annotations.find((a) => a.id === selectedId)
        if (!sel) return null
        return (
          <div
            data-testid={`annotation-chip-${sel.id}`}
            className="absolute left-2 top-2 z-20 flex max-w-[70%] items-center gap-1.5 rounded-md border border-hairline bg-card px-2 py-1 shadow-hud-float"
          >
            <span className="shrink-0 rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">{sel.kind}</span>
            <span className="min-w-0 truncate text-xs text-foreground">{sel.note}</span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
              {sel.x_pct}%,{sel.y_pct}%{sel.w_pct !== undefined ? ` · ${sel.w_pct}%×${sel.h_pct}%` : ''}
            </span>
            <button
              type="button"
              data-testid={`annotation-delete-${sel.id}`}
              aria-label="删除标注"
              onClick={() => {
                onRemove(sel.id)
                onSelect?.(null)
              }}
              className="ml-1 rounded-sm p-1 text-muted-foreground hover:bg-control-hover hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )
      })()}

      {/* Live coordinate readout (always in percent) */}
      <div
        data-testid="annotation-coords"
        className="pointer-events-none absolute bottom-1.5 right-2 rounded-sm bg-overlay px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-foreground/90"
      >
        {draft
          ? `${roundPct(Math.min(draft.start.x, draft.end.x), 1)},${roundPct(Math.min(draft.start.y, draft.end.y), 1)} % · ${roundPct(Math.abs(draft.end.x - draft.start.x), 1)}×${roundPct(Math.abs(draft.end.y - draft.start.y), 1)} %`
          : tool === 'none'
            ? `${annotations.length} 条标注`
            : ANNOTATION_TOOL_META.find((t) => t.id === tool)?.hint}
      </div>
    </>
  )
}

export default AnnotationLayer
