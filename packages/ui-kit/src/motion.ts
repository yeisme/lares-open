import * as React from 'react'
import { flushSync } from 'react-dom'
import { motion as motionTokens } from '@pa/tokens'

/**
 * 动效节奏：快 140ms（按下/悬停/选中）/ 中 180ms（形变/淡入/面板切换），统一 cubic-bezier(0.2, 0, 0, 1)。
 * 与 tailwind.css 的 --motion-fast / --motion-base / --motion-slow 同值；JS 动画（WAAPI、View Transitions）用这里。
 */
export const MOTION = { fast: motionTokens.fast, base: motionTokens.base, slow: motionTokens.slow } as const
export const MOTION_EASE: string = motionTokens.easeSpring

/** 纯函数：系统「减少动态效果」或本机偏好任一开着就算减少 */
export function motionReduced(env: { media: boolean; pref: boolean }): boolean {
  return env.media || env.pref
}

/**
 * CSS 规则只压得住 CSS 动画与过渡；element.animate 与 View Transitions 不受它管，所以 JS 动画开始前都要问这里。
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return true
  const media = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return motionReduced({ media, pref: document.documentElement.hasAttribute('data-reduce-motion') })
}

type ViewTransitionDoc = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } }

/** 这一刻会不会真的播 View Transition（支持且没减少动效）；不会时调用方自己退回 CSS 进场动画 */
export function viewTransitionsOn(): boolean {
  return typeof document !== 'undefined' && typeof (document as ViewTransitionDoc).startViewTransition === 'function' && !prefersReducedMotion()
}

/**
 * 在 View Transition 里提交一次 React 状态变化（同步刷新，保证新旧快照对得上）。
 * 不支持或减少动效时直接执行，不做任何动画。
 */
export function withViewTransition(update: () => void): void {
  if (!viewTransitionsOn()) {
    update()
    return
  }
  try {
    ;(document as ViewTransitionDoc).startViewTransition!(() => flushSync(update)).finished.catch(() => {})
  } catch {
    update()
  }
}

/** 纯函数：FLIP 的位移；位移不到 1px 的不动，避免小数像素抖 */
export function flipDelta(prev: { left: number; top: number }, next: { left: number; top: number }): { dx: number; dy: number } | null {
  const dx = prev.left - next.left
  const dy = prev.top - next.top
  return Math.abs(dx) < 1 && Math.abs(dy) < 1 ? null : { dx, dy }
}

/**
 * 列表重排时让行从旧位置滑到新位置（FLIP）。容器里带 data-flip-key 的子元素参与；新出现的行只淡入。
 * 首次渲染不动；减少动效时不动。
 */
export function useFlipList<T extends HTMLElement>(ref: React.RefObject<T | null>, deps: React.DependencyList): void {
  const last = React.useRef<Map<string, { left: number; top: number }> | null>(null)
  React.useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    // 量相对容器的位置：两次重排之间用户滚动过列表，不能当成每行都移动了
    const box = root.getBoundingClientRect()
    const now = new Map<string, { left: number; top: number }>()
    const els = root.querySelectorAll<HTMLElement>('[data-flip-key]')
    els.forEach((el) => {
      const r = el.getBoundingClientRect()
      now.set(el.dataset.flipKey ?? '', { left: r.left - box.left, top: r.top - box.top })
    })
    const prev = last.current
    last.current = now
    if (!prev || prefersReducedMotion() || typeof Element.prototype.animate !== 'function') return
    els.forEach((el) => {
      const before = prev.get(el.dataset.flipKey ?? '')
      if (!before) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION.base, easing: MOTION_EASE })
        return
      }
      const d = flipDelta(before, now.get(el.dataset.flipKey ?? '')!)
      if (!d) return
      el.animate([{ transform: `translate(${d.dx}px, ${d.dy}px)` }, { transform: 'none' }], { duration: MOTION.base, easing: MOTION_EASE })
    })
    // deps 由调用方给（通常是列表的 key 序列）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/**
 * 骨架 → 内容：这次挂载里真显示过骨架，内容才淡入一次（200ms，只动透明度）；一开始就有数据时什么都不加。
 * 返回值直接展开到内容根节点上：`<div {...settle} className={cn('…', settle.className)}>`。
 */
export function useSettleIn(loading: boolean): { 'data-motion'?: 'fade'; className?: string } {
  const [sawLoading, setSawLoading] = React.useState(loading)
  if (loading && !sawLoading) setSawLoading(true)
  return !loading && sawLoading ? { 'data-motion': 'fade', className: 'animate-fade-in' } : {}
}

/** 淡出后再回调（交叉淡化的「旧的一半」）；减少动效时立即回调 */
export function fadeOut(el: HTMLElement | null, done: () => void, duration: number = MOTION.base): void {
  if (!el || prefersReducedMotion() || typeof el.animate !== 'function') {
    done()
    return
  }
  const a = el.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-2px)' }], { duration, easing: MOTION_EASE, fill: 'forwards' })
  a.finished.then(done, done)
}

/** 纯函数：拖动影子上的两行字；正文压成一行并截断 */
export function dragGhostText(title: string, sub?: string, max = 42): { title: string; sub?: string } {
  const one = title.replace(/\s+/g, ' ').trim()
  return { title: one.length > max ? `${one.slice(0, max - 1)}…` : one || '（空）', sub: sub?.trim() || undefined }
}

const GHOST_CLS =
  'pointer-events-none fixed left-[-1000px] top-[-1000px] z-[9999] flex max-w-72 items-center gap-2 rounded-md bg-card py-2 pl-2 pr-4 text-xs text-foreground shadow-lift ring-1 ring-border'

/**
 * 自定义拖动影子：一枚小条块（类型 + 标题 + 去向），代替浏览器把整块元素半透明截图。
 * 只用 textContent 写字；放进 body 交给浏览器截图后下一帧删掉。
 */
export function setDragGhost(e: React.DragEvent | DragEvent, opts: { kind: string; title: string; sub?: string }): void {
  const dt = e.dataTransfer
  if (!dt || typeof dt.setDragImage !== 'function' || typeof document === 'undefined') return
  const text = dragGhostText(opts.title, opts.sub)
  const el = document.createElement('div')
  el.className = GHOST_CLS
  el.dataset.testid = 'drag-ghost'
  const badge = document.createElement('span')
  badge.className = 'shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground'
  badge.textContent = opts.kind
  const body = document.createElement('span')
  body.className = 'flex min-w-0 flex-col leading-tight'
  const t = document.createElement('span')
  t.className = 'truncate font-medium'
  t.textContent = text.title
  body.append(t)
  if (text.sub) {
    const s = document.createElement('span')
    s.className = 'truncate text-[10px] text-muted-foreground'
    s.textContent = text.sub
    body.append(s)
  }
  el.append(badge, body)
  document.body.append(el)
  dt.setDragImage(el, 14, 14)
  setTimeout(() => el.remove(), 0)
}
