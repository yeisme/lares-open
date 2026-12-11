import * as React from 'react'

/** 用 ResizeObserver 量容器宽度（而非视口）；首帧同步读一次。元素晚挂载（早返回之后才渲染）也能量到。 */
export function useContainerWidth<T extends HTMLElement = HTMLDivElement>(): [React.RefObject<T | null>, number] {
  const ref = React.useRef<T | null>(null)
  const [width, setWidth] = React.useState(0)
  // 每次提交后核对挂载的元素是否变了；变了就重新观察
  const [el, setEl] = React.useState<T | null>(null)
  React.useLayoutEffect(() => {
    if (ref.current !== el) setEl(ref.current)
  })
  React.useLayoutEffect(() => {
    if (!el) return
    setWidth(Math.round(el.getBoundingClientRect().width))
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? el.getBoundingClientRect().width)
      setWidth((prev) => (prev === w ? prev : w))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [ref, width]
}

/** 内容是否比框高 / 宽（多 1px 容差，避免小数像素抖动） */
export function overflows(el: { scrollHeight: number; clientHeight: number; scrollWidth: number; clientWidth: number }): boolean {
  return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1
}

/** 纯函数：F6 在 n 个区域里循环，当前不在任何区域（-1）时正向到第一个、反向到最后一个 */
export function cycleIndex(current: number, length: number, dir: 1 | -1): number {
  if (length <= 0) return -1
  if (current < 0) return dir === 1 ? 0 : length - 1
  return (current + dir + length) % length
}

const isShown = (el: HTMLElement) => el.getClientRects().length > 0 && !el.closest('[inert],[hidden],[aria-hidden="true"]')

/** 页面上现在能用键盘滚的区域（溢出且看得见），按文档顺序 */
export function scrollRegions(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('[data-scroll-region]')].filter((el) => el.tabIndex >= 0 && el.hasAttribute('data-scroll-focusable') && isShown(el))
}

/** 把焦点移到下一个 / 上一个滚动区；没有可去的返回 false（让浏览器自己处理 F6） */
export function focusScrollRegion(dir: 1 | -1, root: ParentNode = document): boolean {
  const list = scrollRegions(root)
  if (!list.length) return false
  const active = typeof document === 'undefined' ? null : document.activeElement
  // 区域可以嵌套（面板正文里套着对话记录）：取包住焦点的最里面那一个，也就是文档顺序里最后一个
  let cur = -1
  list.forEach((el, i) => {
    if (el === active || (active instanceof Node && el.contains(active))) cur = i
  })
  const next = list[cycleIndex(cur, list.length, dir)]
  if (!next || next === active) return false
  next.focus({ preventScroll: true })
  return true
}

/**
 * 管所有 `[data-scroll-region="名字"]`：内容溢出时才给 tabIndex=0（不溢出就别占一个 Tab 位），
 * 没有 role 的 div 补 role=region + aria-label=名字，键盘用户拿到焦点后方向键 / PageUp / PageDown / Home / End 原生滚动。
 * 外壳里挂一次即可；DOM 变化与尺寸变化都会重新判断。
 */
export function useScrollRegions(enabled = true) {
  React.useEffect(() => {
    if (!enabled || typeof document === 'undefined') return
    let frame = 0
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule())
    const watched = new Set<Element>()
    const apply = () => {
      frame = 0
      const seen = new Set<Element>()
      for (const el of document.querySelectorAll<HTMLElement>('[data-scroll-region]')) {
        seen.add(el)
        if (!watched.has(el)) {
          watched.add(el)
          ro?.observe(el)
          if (el.firstElementChild) ro?.observe(el.firstElementChild)
        }
        // JSX 里写成布尔 `data-scroll-region` 会落成 "true"：不当名字，借外层分区的名字
        const raw = el.getAttribute('data-scroll-region')
        const outer = el.parentElement?.closest('[aria-label]')?.getAttribute('aria-label')
        const name = raw && raw !== 'true' ? raw : outer ? `${outer}（可滚动）` : '可滚动区域'
        if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby')) el.setAttribute('aria-label', name)
        if (!el.hasAttribute('role') && el.tagName === 'DIV') el.setAttribute('role', 'region')
        const can = overflows(el)
        // 只动自己加的 tabindex：组件原本就可聚焦的不碰
        if (can && !el.hasAttribute('tabindex')) {
          el.tabIndex = 0
          el.setAttribute('data-scroll-focusable', '')
        } else if (can && el.hasAttribute('data-scroll-focusable')) {
          // 已经是我们加的
        } else if (!can && el.hasAttribute('data-scroll-focusable')) {
          if (document.activeElement !== el) {
            el.removeAttribute('tabindex')
            el.removeAttribute('data-scroll-focusable')
          }
        }
      }
      for (const el of watched) {
        if (!seen.has(el)) {
          ro?.unobserve(el)
          watched.delete(el)
        }
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const mo = new MutationObserver(schedule)
    mo.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', schedule)
    apply()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      mo.disconnect()
      ro?.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [enabled])
}
