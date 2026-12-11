import * as React from 'react'
import { MinusIcon, PlusIcon, RotateCcwIcon } from 'lucide-react'
import { FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'

export function formatClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 波形：peaks 为 0–1；没有 peaks 时画一条平直的占位线，不伪造波形。 */
export function Waveform({
  peaks,
  progress = 0,
  className,
  barClassName,
}: {
  peaks?: number[]
  progress?: number
  className?: string
  barClassName?: string
}) {
  const data = peaks && peaks.length ? peaks : Array.from({ length: 32 }, () => 0.08)
  const cut = Math.round(data.length * Math.min(1, Math.max(0, progress)))
  return (
    <div aria-hidden="true" className={cn('flex h-full w-full items-center gap-px', className)} data-testid="waveform">
      {data.map((p, i) => (
        <span
          key={i}
          className={cn('min-w-px flex-1 rounded-sm', i < cut ? 'bg-foreground' : 'bg-foreground/25', barClassName)}
          style={{ height: `${Math.max(6, Math.round(p * 100))}%` }}
        />
      ))}
    </div>
  )
}

const MIN_Z = 1
const MAX_Z = 6

export function ImageZoom({ url, alt }: { url: string; alt: string }) {
  const [z, setZ] = React.useState(1)
  const [off, setOff] = React.useState({ x: 0, y: 0 })
  const drag = React.useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const apply = (next: number) => {
    const c = Math.min(MAX_Z, Math.max(MIN_Z, next))
    setZ(c)
    if (c === 1) setOff({ x: 0, y: 0 })
  }
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden" data-testid="image-zoom">
      <div
        className={cn('flex h-full w-full touch-none items-center justify-center', z > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in')}
        onWheel={(e) => apply(z - e.deltaY / 400)}
        onDoubleClick={() => apply(z > 1 ? 1 : 2.5)}
        onPointerDown={(e) => {
          if (z <= 1) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, ox: off.x, oy: off.y }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d) setOff({ x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })
        }}
        onPointerUp={() => {
          drag.current = null
        }}
      >
        <img
          src={url}
          alt={alt}
          draggable={false}
          className="max-h-full max-w-full select-none object-contain"
          style={{ transform: `translate(${off.x}px, ${off.y}px) scale(${z})` }}
        />
      </div>
      <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-md border border-hairline bg-card p-1 shadow-float">
        <button type="button" aria-label="缩小" onClick={() => apply(z - 0.5)} className={zoomBtn}>
          <MinusIcon className="h-3.5 w-3.5" />
        </button>
        <span className="w-12 text-center text-xs tabular-nums text-foreground" data-testid="zoom-level">
          {Math.round(z * 100)}%
        </span>
        <button type="button" aria-label="放大" onClick={() => apply(z + 0.5)} className={zoomBtn}>
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
        <button type="button" aria-label="还原" onClick={() => apply(1)} className={zoomBtn}>
          <RotateCcwIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}

const zoomBtn =
  `inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground ${TRANSITION_FAST} ${HOVER_SURFACE} hover:text-foreground ${FOCUS_RING}`
