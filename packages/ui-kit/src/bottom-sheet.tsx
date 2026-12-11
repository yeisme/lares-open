import * as React from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { cn } from './primitives'
import { MOTION, prefersReducedMotion } from './motion'

export type SheetSnap = 'half' | 'full'

/** 半屏占可视高度的比例；全屏留出顶部一条缝，让人看得出这是浮在页面上的一层 */
export const SHEET_HALF_RATIO = 0.55
export const SHEET_FULL_GAP = 12
/** 向下甩得比这个快（px/ms）就算「想收起」 */
export const SHEET_FLING = 0.7
/** 松手时可见高度低于半屏的这个比例就收起 */
export const SHEET_CLOSE_RATIO = 0.6
/** 位移不到这个像素数算点按，不算拖动 */
export const SHEET_TAP_SLOP = 4

export function sheetHeights(viewport: number): { half: number; full: number } {
  const full = Math.max(160, Math.round(viewport - SHEET_FULL_GAP))
  const half = Math.min(full, Math.round(viewport * SHEET_HALF_RATIO))
  return { half, full }
}

/**
 * 纯函数：松手后去哪。dy 是手指相对按下点向下的位移（向上为负），velocity 是松手瞬间的向下速度（px/ms，向上为负）。
 * 规则：可见高度不足半屏的 60% 或向下快甩 → 半屏时收起、全屏时先落回半屏；向上快甩 → 全屏；否则就近吸附。
 */
export function settleSheet(a: { snap: SheetSnap; dy: number; velocity: number; half: number; full: number }): 'close' | SheetSnap {
  const base = a.snap === 'full' ? a.full : a.half
  const visible = Math.min(a.full, base - a.dy)
  if (a.velocity > SHEET_FLING) return a.snap === 'full' && visible > a.half * SHEET_CLOSE_RATIO ? 'half' : 'close'
  if (a.velocity < -SHEET_FLING) return 'full'
  if (visible < a.half * SHEET_CLOSE_RATIO) return 'close'
  return visible > (a.half + a.full) / 2 ? 'full' : 'half'
}

function useViewportHeight(): number {
  const read = () => (typeof window === 'undefined' ? 800 : Math.round(window.visualViewport?.height ?? window.innerHeight))
  const [h, setH] = React.useState(read)
  React.useEffect(() => {
    const on = () => setH(read())
    window.addEventListener('resize', on)
    window.visualViewport?.addEventListener('resize', on)
    return () => {
      window.removeEventListener('resize', on)
      window.visualViewport?.removeEventListener('resize', on)
    }
  }, [])
  return h
}

export interface BottomSheetProps {
  open: boolean
  /** 点遮罩、Esc、拖下收起时调用 */
  onClose: () => void
  /** 可访问名（对话框标题，视觉上隐藏；真正的标题放在 children 里） */
  label: string
  children: React.ReactNode
  initialSnap?: SheetSnap
  testId?: string
  className?: string
}

/**
 * 底部抽屉（手机）：顶部一条把手，手指拖动时跟手（pointer 事件，只动 transform），
 * 两档吸附（半屏 / 全屏），松手越过阈值收起；点按把手在两档间切换，键盘 Enter / 空格同效。
 * 焦点由 Radix 对话框接管（进入时聚焦、Tab 循环、关闭后还给触发处），Esc 与遮罩点击收起。
 * 减少动效时没有滑入、没有收起过渡，位置直接到位。
 */
export function BottomSheet({ open, onClose, label, children, initialSnap = 'half', testId, className }: BottomSheetProps) {
  const viewport = useViewportHeight()
  const { half, full } = sheetHeights(viewport)
  const [snap, setSnap] = React.useState<SheetSnap>(initialSnap)
  const [dy, setDy] = React.useState<number | null>(null)
  const [leaving, setLeaving] = React.useState(false)
  // 打开那一刻的焦点落点：关闭后还给它（Radix 没有 Trigger 时不会自己还）
  const returnTo = React.useRef<Element | null>(null)
  const wasOpen = React.useRef(false)
  if (open !== wasOpen.current) {
    wasOpen.current = open
    if (open && typeof document !== 'undefined') returnTo.current = document.activeElement
  }
  const track = React.useRef<{ y: number; t: number; lastY: number; lastT: number; v: number; moved: boolean } | null>(null)

  React.useEffect(() => {
    if (open) {
      setSnap(initialSnap)
      setLeaving(false)
      setDy(null)
    }
  }, [open, initialSnap])

  const requestClose = React.useCallback(() => {
    if (prefersReducedMotion()) {
      onClose()
      return
    }
    setLeaving(true)
    window.setTimeout(onClose, MOTION.base - 20)
  }, [onClose])

  const visible = snap === 'full' ? full : half
  // 向上拖不超过全屏；向下可以一直拖到屏幕外
  const shift = leaving ? full : Math.max(full - visible + (dy ?? 0), 0)

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => (o ? undefined : requestClose())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay data-motion="sheet-backdrop" className="fixed inset-0 z-50 animate-fade-in bg-foreground/30" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            const el = returnTo.current
            if (el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true })
          }}
          data-testid={testId}
          data-snap={snap}
          data-dragging={dy !== null ? '' : undefined}
          data-motion="sheet"
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 flex animate-sheet-in flex-col rounded-t-lg bg-card text-card-foreground shadow-lift focus:outline-none',
            dy === null && 'transition-transform duration-(--motion-base) ease-(--ease-spring) motion-reduce:transition-none',
            className,
          )}
          style={{ height: full, transform: `translateY(${shift}px)`, paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          <button
            type="button"
            data-testid="sheet-handle"
            aria-label={snap === 'full' ? '拖动调整高度；按回车缩回半屏' : '拖动调整高度；按回车展开全屏'}
            aria-expanded={snap === 'full'}
            className="flex h-7 w-full shrink-0 cursor-grab touch-none items-center justify-center rounded-t-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
            onPointerDown={(e) => {
              const now = performance.now()
              track.current = { y: e.clientY, t: now, lastY: e.clientY, lastT: now, v: 0, moved: false }
              e.currentTarget.setPointerCapture?.(e.pointerId)
            }}
            onPointerMove={(e) => {
              const d = track.current
              if (!d) return
              const delta = e.clientY - d.y
              if (Math.abs(delta) > SHEET_TAP_SLOP) d.moved = true
              const now = performance.now()
              const dt = Math.max(1, now - d.lastT)
              d.v = (e.clientY - d.lastY) / dt
              d.lastY = e.clientY
              d.lastT = now
              if (d.moved) setDy(delta)
            }}
            onPointerUp={(e) => {
              const d = track.current
              track.current = null
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
              if (!d) return
              if (!d.moved) {
                setSnap((s) => (s === 'full' ? 'half' : 'full'))
                setDy(null)
                return
              }
              const to = settleSheet({ snap, dy: e.clientY - d.y, velocity: d.v, half, full })
              setDy(null)
              if (to === 'close') requestClose()
              else setSnap(to)
            }}
            onPointerCancel={() => {
              track.current = null
              setDy(null)
            }}
            onClick={(e) => {
              // 键盘 Enter / 空格触发的 click（detail 为 0）；指针点按已在 pointerup 里处理
              if (e.detail === 0) setSnap((s) => (s === 'full' ? 'half' : 'full'))
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSnap('full')
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                if (snap === 'full') setSnap('half')
                else requestClose()
              }
            }}
          >
            <span aria-hidden="true" className="h-1 w-10 rounded-full bg-foreground/20" />
          </button>
          <div className="flex min-h-0 flex-none flex-col" style={{ height: `calc(${visible - 28}px - env(safe-area-inset-bottom))` }}>
            {children}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
