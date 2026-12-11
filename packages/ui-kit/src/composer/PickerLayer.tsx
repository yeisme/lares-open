import * as React from 'react'
import { createPortal } from 'react-dom'
import { HOVER_SURFACE, TRANSITION_FAST, cn } from '../primitives'
import { ReferenceLeading, ReferenceList, optionId } from './ReferenceList'
import type { PickerGroup, PickerRow } from './types'

export interface PickerLayerProps {
  id: string
  groups: PickerGroup<PickerRow>[]
  activeIndex: number
  placement: 'above' | 'below'
  emptyText: string
  onPick: (row: PickerRow) => void
  onHover: (index: number) => void
  testId?: string
  /** 当前触发符与已输入的筛选词：用于标题栏与命中高亮 */
  trigger?: '/' | '@' | '#' | '!'
  query?: string
  /** 标题栏文字；不给时按触发符取默认（# 在聊天里是引用待办，在任务里是标签） */
  title?: string
  /** `@` 标题栏的范围标签（全部 / Bot / 编队 / 资产）：点了等同输入 `bots:` 这类前缀 */
  scopes?: { id: string; label: string; active: boolean }[]
  onScope?: (id: string) => void
  /** 行左侧自定义（资产缩略图） */
  renderLeading?: (row: PickerRow) => React.ReactNode | undefined
}

const TRIGGER_TITLE: Record<'/' | '@' | '#' | '!', string> = { '/': '命令', '@': '引用 Bot · 编队 · 资产', '#': '引用待办', '!': '优先级' }

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded border border-border bg-muted px-1 font-sans text-[10px] leading-none text-muted-foreground">{children}</kbd>
}

export { optionId }

export const PICKER_MIN_W = 320
export const PICKER_MAX_H = 288
/** @ 菜单是一列能滚动的长列表：比命令菜单高一些、宽一些 */
export const MENTION_MAX_H = 360
const MENTION_WANT_W = 440
/** 宽屏（视口 ≥ 900）时 / 与 @ 菜单右侧多一栏预览：当前高亮项的完整说明、会插入什么 */
export const PREVIEW_MIN_VW = 900
const PREVIEW_WANT_W = 600
/** PageUp / PageDown 一次跳几行 */
export const PICKER_PAGE = 5

/** 纯函数：PageUp / PageDown 在 [0, length) 里跳，不回绕；已在边上再按就到另一端之前停住 */
export function pickerStep(current: number, length: number, delta: number): number {
  if (length <= 0) return 0
  return Math.min(length - 1, Math.max(0, current + delta))
}

/** 筛选词去掉范围前缀（bots: / teams: / assets:），只拿剩下的做命中高亮 */
export function stripScope(query?: string): string | undefined {
  return query?.replace(/^(bots?|teams?|assets?):/i, '')
}
const EDGE = 8
const GAP = 8

export interface PickerBox {
  left: number
  width: number
  /** 向上展开时用 bottom（距视口底），向下展开时用 top */
  top?: number
  bottom?: number
  maxHeight: number
  side: 'above' | 'below'
}

/**
 * 纯函数：按锚点与可用空间决定浮层放哪边、多宽、多高。
 * 上界 = 顶栏高度（--hud-top-h）之下，下界 = 视口底；偏好的一侧放得下（≥200px）就用，否则取空间更大的一侧。
 */
export function placePicker(anchor: { left: number; top: number; bottom: number; width: number }, vw: number, vh: number, hudTop: number, prefer: 'above' | 'below', minWidth = PICKER_MIN_W, maxH = PICKER_MAX_H): PickerBox {
  const width = Math.min(Math.max(anchor.width, minWidth), Math.max(160, vw - EDGE * 2))
  const left = Math.min(Math.max(EDGE, anchor.left), Math.max(EDGE, vw - width - EDGE))
  const topBound = Math.max(EDGE, hudTop + 4)
  const above = Math.max(0, anchor.top - GAP - topBound)
  const below = Math.max(0, vh - EDGE - (anchor.bottom + GAP))
  const want = Math.min(maxH, 200)
  const pref = prefer === 'above' ? above : below
  const other = prefer === 'above' ? below : above
  const side: 'above' | 'below' = pref >= want || pref >= other ? prefer : prefer === 'above' ? 'below' : 'above'
  const room = side === 'above' ? above : below
  const maxHeight = Math.max(96, Math.min(maxH, room))
  return side === 'above' ? { left, width, bottom: vh - anchor.top + GAP, maxHeight, side } : { left, width, top: anchor.bottom + GAP, maxHeight, side }
}

const readHudTop = () => {
  if (typeof document === 'undefined') return 0
  const n = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hud-top-h'))
  return Number.isFinite(n) ? n : 0
}

/** 一个浮层：portal 到 body、fixed 定位（不被任何 overflow-hidden 裁切）；分组标题 + 选项（说明、提示、危险徽标） */
export function PickerLayer({ id, groups, activeIndex, placement, emptyText, onPick, onHover, testId, trigger, query, title, scopes, onScope, renderLeading }: PickerLayerProps) {
  // 锚点 = 占位元素的父节点（输入条外框）；滚动 / 缩放 / 内容变化时重新量
  const holderRef = React.useRef<HTMLSpanElement>(null)
  const [box, setBox] = React.useState<PickerBox | null>(null)
  const measure = React.useCallback(() => {
    const anchor = holderRef.current?.parentElement
    if (!anchor) return
    const r = anchor.getBoundingClientRect()
    const wide = (trigger === '@' || trigger === '/') && window.innerWidth >= PREVIEW_MIN_VW
    const next = placePicker(r, window.innerWidth, window.innerHeight, readHudTop(), placement, wide ? PREVIEW_WANT_W : trigger === '@' ? MENTION_WANT_W : PICKER_MIN_W, trigger === '@' ? MENTION_MAX_H : PICKER_MAX_H)
    setBox((cur) => (cur && cur.side === next.side && cur.left === next.left && cur.width === next.width && cur.top === next.top && cur.bottom === next.bottom && cur.maxHeight === next.maxHeight ? cur : next))
  }, [placement, trigger])
  React.useLayoutEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [measure, groups.length])
  const hl = stripScope(query)
  const rows = groups.flatMap((g) => g.items)
  const flat = rows.length
  const current = rows[Math.min(activeIndex, flat - 1)]
  const showPreview = Boolean(box && box.width >= PREVIEW_WANT_W - 40 && (trigger === '@' || trigger === '/') && current)
  const layer = (
    <div
      className="fixed z-[80] flex flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-float"
      style={box ? { left: box.left, width: box.width, top: box.top, bottom: box.bottom, maxHeight: box.maxHeight, pointerEvents: 'auto' } : { visibility: 'hidden', left: 0, top: 0 }}
      // 外层若是 Radix 对话框 / 弹层：浮层在它的 DOM 之外，别让点击被当成「点外面」
      onPointerDown={(e) => e.stopPropagation()}
      data-testid={testId}
      data-placement={box?.side ?? placement}
    >
      {trigger ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-1.5 text-xs text-muted-foreground" data-testid={testId ? `${testId}-head` : undefined}>
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-foreground/[0.06] px-1 font-mono text-[11px] font-semibold text-foreground">{trigger}</span>
          <span className="font-medium text-foreground">{title ?? TRIGGER_TITLE[trigger]}</span>
          <span className="min-w-0 flex-1 truncate">{query ? `筛选「${query}」` : '输入名字筛选'}</span>
        </div>
      ) : null}
      {scopes?.length ? (
        <div role="group" aria-label="范围" className="flex shrink-0 items-center gap-1 border-b border-hairline px-2 py-1.5" data-testid={testId ? `${testId}-scopes` : undefined}>
          {scopes.map((s) => (
            <button
              key={s.id}
              type="button"
              tabIndex={-1}
              aria-pressed={s.active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onScope?.(s.id)}
              data-testid={testId ? `${testId}-scope-${s.id}` : undefined}
              className={cn(
                'inline-flex h-6 cursor-pointer items-center rounded-md px-2 text-xs',
                TRANSITION_FAST,
                s.active ? 'bg-foreground text-background' : cn('text-muted-foreground hover:text-foreground', HOVER_SURFACE),
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
      ) : null}
      {/* scroll-pt：吸顶组标题不会盖住键盘选中的那一行 */}
      <div className="flex min-h-0 flex-1">
        <div className="scroll-region min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-1.5 pb-1.5 scroll-pt-8" tabIndex={0} data-testid={testId ? `${testId}-scroll` : undefined}>
          {groups.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">{emptyText}</p> : null}
          <ReferenceList id={id} groups={groups} activeIndex={activeIndex} onPick={(row) => onPick(row)} onHover={onHover} query={hl} testId={testId} renderLeading={renderLeading} />
        </div>
        {showPreview && current ? <PickerPreview row={current} trigger={trigger!} lead={renderLeading?.(current)} testId={testId ? `${testId}-preview` : undefined} /> : null}
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t border-hairline px-3 py-1.5 text-[11px] text-muted-foreground" aria-hidden="true" data-testid={testId ? `${testId}-keys` : undefined}>
        <span className="inline-flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          选择
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>↵</Kbd>
          <Kbd>Tab</Kbd>
          {trigger === '/' ? '选用' : trigger === '@' ? '引用' : '插入'}
        </span>
        {flat > 8 ? (
          <span className="inline-flex items-center gap-1" data-testid={testId ? `${testId}-page-hint` : undefined}>
            <Kbd>PgUp</Kbd>
            <Kbd>PgDn</Kbd>
            翻页
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1">
          <Kbd>Esc</Kbd>
          关闭
        </span>
      </div>
    </div>
  )
  return (
    <>
      <span ref={holderRef} hidden aria-hidden="true" />
      {typeof document === 'undefined' ? null : createPortal(layer, document.body)}
    </>
  )
}

const SCOPE_LABEL: Record<string, string> = { client: '本地命令', control_plane: '控制面命令', runtime: '运行时命令' }

/** 右侧预览栏：高亮项的完整说明与「选了会发生什么」。只读，不抢焦点（键盘仍在输入框里） */
function PickerPreview({ row, trigger, lead, testId }: { row: PickerRow; trigger: '/' | '@' | '#' | '!'; lead?: React.ReactNode; testId?: string }) {
  const m = row.mention
  const c = row.command
  const effect = c
    ? `执行 /${c.name}${c.hint ? ` ${c.hint}` : ''}`
    : m?.kind === 'scope'
      ? `只在${m.detail ?? '这一类'}里找`
      : m?.placement === 'tray'
        ? '附带到输入框上方，随消息一起发出'
        : m
          ? `在正文插入 ${trigger}${m.token ?? m.label}`
          : '插入'
  return (
    <aside
      key={row.key}
      aria-hidden="true"
      data-testid={testId}
      className="animate-fade-in flex w-52 shrink-0 flex-col gap-2 overflow-y-auto border-l border-hairline bg-foreground/[0.02] p-3 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        {lead ?? <ReferenceLeading row={row} />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-foreground">{row.label}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{c ? (SCOPE_LABEL[c.scope] ?? '命令') : (row.tag ?? '引用')}</span>
        </span>
      </div>
      {row.detail ? <p className="whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">{row.detail}</p> : null}
      {row.danger ? <p className="rounded-lg bg-destructive/10 px-2 py-1 text-destructive">标记为危险操作，执行前请看清参数</p> : null}
      <div className="mt-auto rounded-lg bg-muted px-2 py-1.5">
        <span className="block text-[10px] text-muted-foreground">选中后</span>
        <span className="block break-all font-mono text-[11px] text-foreground">{effect}</span>
      </div>
    </aside>
  )
}
