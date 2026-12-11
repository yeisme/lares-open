import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { clamp, readStorage, writeStorage } from './dom-utils'

/** `horizontal` = panes side by side (primary left); `vertical` = stacked (primary on top). */
export type SplitDirection = 'horizontal' | 'vertical'

export interface SplitPaneProps {
  left: ReactNode
  right: ReactNode
  direction?: SplitDirection
  /** Primary pane size as a percentage of the container. Default 50. */
  defaultSize?: number
  minSize?: number
  maxSize?: number
  /** Arrow-key step in percentage points. Default 2. */
  step?: number
  /** Persists the size under this localStorage key. */
  storageKey?: string
  onSizeChange?: (size: number) => void
  ariaLabel?: string
  leftClassName?: string
  rightClassName?: string
  className?: string
}

interface DragState {
  pointerId: number
  /** Pointer coordinate (clientX / clientY) where the drag began. */
  start: number
  /** Primary pane size (percent) when the drag began; deltas are always measured from here. */
  startSize: number
  /** Live size, committed once on pointer-up. */
  size: number
}

function readStoredSize(key: string | undefined, min: number, max: number): number | null {
  if (!key) return null
  const raw = readStorage(key)
  if (raw === null) return null
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) ? clamp(parsed, min, max) : null
}

/**
 * Hairline resizable split pane: pointer drag, arrow keys (`←`/`→` or `↑`/`↓`, Home / End),
 * `Enter` or double-click resets to `defaultSize`, optional `localStorage` persistence.
 */
export function SplitPane({
  left,
  right,
  direction = 'horizontal',
  defaultSize = 50,
  minSize = 20,
  maxSize = 80,
  step = 2,
  storageKey,
  onSizeChange,
  ariaLabel = '调整分栏比例',
  leftClassName = '',
  rightClassName = '',
  className = '',
}: SplitPaneProps) {
  const bounds = { min: minSize, max: Math.max(minSize, maxSize) }
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [size, setSize] = useState(() =>
    clamp(readStoredSize(storageKey, bounds.min, bounds.max) ?? defaultSize, bounds.min, bounds.max),
  )
  const [resizing, setResizing] = useState(false)

  const commit = useCallback(
    (next: number) => {
      const bounded = clamp(next, bounds.min, bounds.max)
      setSize(bounded)
      if (storageKey) writeStorage(storageKey, String(bounded))
      onSizeChange?.(bounded)
    },
    [bounds.min, bounds.max, storageKey, onSizeChange],
  )

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    dragRef.current = {
      pointerId: event.pointerId,
      start: direction === 'horizontal' ? event.clientX : event.clientY,
      startSize: size,
      size,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setResizing(true)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const rect = containerRef.current?.getBoundingClientRect()
    const total = direction === 'horizontal' ? (rect?.width ?? 0) : (rect?.height ?? 0)
    if (total <= 0) return
    const cursor = direction === 'horizontal' ? event.clientX : event.clientY
    const next = clamp(drag.startSize + ((cursor - drag.start) / total) * 100, bounds.min, bounds.max)
    drag.size = next
    setSize(next)
  }

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setResizing(false)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    commit(drag.size)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const grows = direction === 'horizontal' ? 'ArrowRight' : 'ArrowUp'
    const shrinks = direction === 'horizontal' ? 'ArrowLeft' : 'ArrowDown'
    let next: number | null = null
    if (event.key === grows) next = size + step
    else if (event.key === shrinks) next = size - step
    else if (event.key === 'Home') next = bounds.min
    else if (event.key === 'End') next = bounds.max
    else if (event.key === 'Enter') next = defaultSize
    if (next === null) return
    event.preventDefault()
    commit(next)
  }

  const horizontal = direction === 'horizontal'

  return (
    <div
      ref={containerRef}
      data-testid="split-pane"
      data-direction={direction}
      data-resizing={resizing ? 'true' : undefined}
      className={`flex h-full min-h-0 w-full ${horizontal ? 'flex-row' : 'flex-col'} ${className}`}
    >
      <div
        className={`min-h-0 min-w-0 shrink-0 overflow-auto ${leftClassName}`}
        style={{
          [horizontal ? 'width' : 'height']: `${size}%`,
          pointerEvents: resizing ? 'none' : undefined,
        }}
      >
        {left}
      </div>
      <div
        role="separator"
        tabIndex={0}
        data-testid="split-pane-divider"
        aria-orientation={horizontal ? 'vertical' : 'horizontal'}
        aria-label={ariaLabel}
        aria-valuemin={Math.round(bounds.min)}
        aria-valuemax={Math.round(bounds.max)}
        aria-valuenow={Math.round(size)}
        aria-valuetext={`${Math.round(size)}%`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => commit(defaultSize)}
        onKeyDown={onKeyDown}
        className={`group relative flex shrink-0 touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
          horizontal ? 'w-2.5 cursor-col-resize' : 'h-2.5 cursor-row-resize'
        }`}
      >
        <span
          aria-hidden="true"
          className={`block bg-hairline transition-colors duration-150 group-hover:bg-brand group-focus-visible:bg-brand group-data-[resizing=true]:bg-brand motion-reduce:transition-none ${
            horizontal ? 'h-full w-px' : 'h-px w-full'
          }`}
        />
      </div>
      <div
        className={`min-h-0 min-w-0 flex-1 overflow-auto ${rightClassName}`}
        style={{ pointerEvents: resizing ? 'none' : undefined }}
      >
        {right}
      </div>
    </div>
  )
}
