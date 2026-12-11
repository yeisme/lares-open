import * as React from 'react'
import { createPortal } from 'react-dom'
import { cn } from './primitives'

export interface FloatRect {
  x: number
  y: number
  w: number
  h: number
}

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const EDGES: { id: Edge; cls: string }[] = [
  { id: 'n', cls: 'left-3 right-3 top-0 h-1.5 cursor-ns-resize' },
  { id: 's', cls: 'bottom-0 left-3 right-3 h-1.5 cursor-ns-resize' },
  { id: 'w', cls: 'bottom-3 left-0 top-3 w-1.5 cursor-ew-resize' },
  { id: 'e', cls: 'bottom-3 right-0 top-3 w-1.5 cursor-ew-resize' },
  { id: 'nw', cls: 'left-0 top-0 h-3 w-3 cursor-nwse-resize' },
  { id: 'ne', cls: 'right-0 top-0 h-3 w-3 cursor-nesw-resize' },
  { id: 'sw', cls: 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize' },
  { id: 'se', cls: 'bottom-0 right-0 h-3 w-3 cursor-nwse-resize' },
]

export const FLOAT_MIN = { w: 260, h: 220 }

export function clampRect(r: FloatRect, vw: number, vh: number): FloatRect {
  const w = Math.round(Math.min(Math.max(r.w, FLOAT_MIN.w), Math.max(FLOAT_MIN.w, vw - 8)))
  const h = Math.round(Math.min(Math.max(r.h, FLOAT_MIN.h), Math.max(FLOAT_MIN.h, vh - 8)))
  const x = Math.round(Math.min(Math.max(r.x, 4), Math.max(4, vw - w - 4)))
  const y = Math.round(Math.min(Math.max(r.y, 4), Math.max(4, vh - h - 4)))
  return { x, y, w, h }
}

export function resizeRect(start: FloatRect, edge: Edge, dx: number, dy: number): FloatRect {
  let { x, y, w, h } = start
  if (edge.includes('e')) w = start.w + dx
  if (edge.includes('s')) h = start.h + dy
  if (edge.includes('w')) {
    w = start.w - dx
    x = start.x + dx
  }
  if (edge.includes('n')) {
    h = start.h - dy
    y = start.y + dy
  }
  if (w < FLOAT_MIN.w) {
    if (edge.includes('w')) x -= FLOAT_MIN.w - w
    w = FLOAT_MIN.w
  }
  if (h < FLOAT_MIN.h) {
    if (edge.includes('n')) y -= FLOAT_MIN.h - h
    h = FLOAT_MIN.h
  }
  return { x, y, w, h }
}

/**
 * 浮窗：标题栏可拖动，四边四角可调整大小。拖动期间只改本地状态，松手时 onRect 提交一次。
 * 键盘：标题栏聚焦后方向键移动 16px，Alt+方向键调整大小。
 */
export function FloatingWindow({
  rect,
  onRect,
  title,
  actions,
  onTitleDoubleClick,
  children,
  label,
  className,
  testId,
}: {
  rect: FloatRect
  onRect: (r: FloatRect) => void
  title: React.ReactNode
  actions?: React.ReactNode
  /** 双击标题栏（按钮区除外），例如铺满 / 还原 */
  onTitleDoubleClick?: () => void
  children: React.ReactNode
  label: string
  className?: string
  testId?: string
}) {
  const [live, setLive] = React.useState<FloatRect | null>(null)
  const lastRef = React.useRef<FloatRect | null>(null)
  const op = React.useRef<{ kind: 'move' | Edge; px: number; py: number; start: FloatRect } | null>(null)
  const vp = () => ({ w: window.innerWidth, h: window.innerHeight })
  const shown = clampRect(live ?? rect, vp().w, vp().h)

  const begin = (kind: 'move' | Edge) => (e: React.PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button,a,input,select')) return
    op.current = { kind, px: e.clientX, py: e.clientY, start: shown }
    e.currentTarget.setPointerCapture(e.pointerId)
    e.preventDefault()
  }
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const o = op.current
    if (!o) return
    const dx = e.clientX - o.px
    const dy = e.clientY - o.py
    const { w, h } = vp()
    const next = clampRect(o.kind === 'move' ? { ...o.start, x: o.start.x + dx, y: o.start.y + dy } : resizeRect(o.start, o.kind, dx, dy), w, h)
    lastRef.current = next
    setLive(next)
  }
  const end = (e: React.PointerEvent<HTMLElement>) => {
    const o = op.current
    op.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (!o) return
    const last = lastRef.current
    lastRef.current = null
    setLive(null)
    if (last) onRect(last)
  }
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key
    const d = k === 'ArrowLeft' ? [-1, 0] : k === 'ArrowRight' ? [1, 0] : k === 'ArrowUp' ? [0, -1] : k === 'ArrowDown' ? [0, 1] : null
    if (!d) return
    e.preventDefault()
    const { w, h } = vp()
    const step = 16
    onRect(clampRect(e.altKey ? { ...shown, w: shown.w + d[0]! * step, h: shown.h + d[1]! * step } : { ...shown, x: shown.x + d[0]! * step, y: shown.y + d[1]! * step }, w, h))
  }

  return createPortal(
    <div
      role="dialog"
      aria-label={label}
      data-testid={testId}
      style={{ left: shown.x, top: shown.y, width: shown.w, height: shown.h }}
      className={cn('fixed z-40 flex flex-col overflow-hidden rounded-float bg-card shadow-lift ring-1 ring-border', className)}
    >
      <div
        tabIndex={0}
        aria-label={`${label}：拖动移动，方向键移动，Alt+方向键调整大小`}
        data-testid={testId ? `${testId}-titlebar` : undefined}
        onPointerDown={begin('move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={onKey}
        onDoubleClick={(e) => {
          if (onTitleDoubleClick && !(e.target as HTMLElement).closest('button')) onTitleDoubleClick()
        }}
        className="flex min-h-10 shrink-0 cursor-grab touch-none select-none items-center justify-between gap-2 px-4 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
      >
        <span className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</span>
        <span className="flex shrink-0 items-center gap-1">{actions}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {EDGES.map((ed) => (
        <span
          key={ed.id}
          aria-hidden="true"
          data-testid={testId ? `${testId}-resize-${ed.id}` : undefined}
          onPointerDown={begin(ed.id)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          className={cn('absolute z-10 touch-none', ed.cls)}
        />
      ))}
    </div>,
    document.body,
  )
}
