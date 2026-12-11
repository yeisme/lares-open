import * as React from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { DUE_QUICK, DUE_TIMES, WEEKDAY_SHORT, addDays, addMonths, dueText, monthGrid, parseIso, quickDue, sameDay, startOfDay, timeOf, withTime } from './due-date'

const chip =
  `inline-flex h-7 cursor-pointer items-center rounded-md bg-muted px-2 text-xs text-foreground ${TRANSITION_FAST} ${HOVER_SURFACE} ${FOCUS_RING} ${DISABLED_STATE}`

/**
 * 截止日期控件：快捷项（今天 / 明天 / 本周五 / 下周一 / 清除）+ 月历 + 常用钟点。
 * 月历是 role="grid"：方向键挪一天/一周，PageUp/PageDown 换月，Home/End 到周首/周末，Enter 选定。
 * value / onChange 都是 ISO 字符串；清除给 undefined。
 */
export function DueDatePicker({
  value,
  onChange,
  now: nowProp,
  label = '截止',
  disabled,
  testId = 'due-picker',
  className,
  trigger,
  open: openProp,
  onOpenChange,
}: {
  value?: string
  onChange: (iso: string | undefined) => void
  now?: Date
  label?: string
  disabled?: boolean
  testId?: string
  className?: string
  /** 自定义触发器（例如卡片上的截止标记）；不给就用默认的按钮 */
  trigger?: React.ReactElement
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [openLocal, setOpenLocal] = React.useState(false)
  const open = openProp ?? openLocal
  const setOpen = (o: boolean) => {
    setOpenLocal(o)
    onOpenChange?.(o)
  }
  const now = nowProp ?? new Date()
  const current = parseIso(value)
  const overdue = current ? current.getTime() < now.getTime() : false
  const pick = (d: Date | undefined) => {
    onChange(d ? d.toISOString() : undefined)
    setOpen(false)
  }
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild disabled={disabled}>
        {trigger ?? (
          <button
            type="button"
            data-testid={testId}
            aria-label={`${label}：${current ? dueText(current, now) : '未设置'}`}
            className={cn(
              'inline-flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md bg-muted px-4 text-left text-xs text-foreground',
              TRANSITION_FAST,
              HOVER_SURFACE,
              FOCUS_RING,
              DISABLED_STATE,
              overdue && 'text-destructive',
              className,
            )}
          >
            <CalendarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate tabular-nums">{current ? dueText(current, now) : '未设置截止'}</span>
            {overdue ? <span className="shrink-0 text-[11px] font-medium">已逾期</span> : null}
          </button>
        )}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          data-esc-owner
          className="z-50 w-[296px] animate-rise rounded-float bg-card p-4 text-foreground shadow-lift ring-1 ring-border focus:outline-none"
          data-testid={`${testId}-panel`}
          aria-label={`选择${label}`}
          onEscapeKeyDown={(e) => e.stopPropagation()}
        >
          <DuePanel value={current} now={now} onPick={pick} testId={testId} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

/** 不带弹层的月历面板：右键菜单「选择日期…」这类自己管容器的地方直接用 */
export function DueCalendar({ value, now, onPick, testId = 'due-picker' }: { value?: string; now?: Date; onPick: (iso: string | undefined) => void; testId?: string }) {
  return <DuePanel value={parseIso(value)} now={now ?? new Date()} onPick={(d) => onPick(d ? d.toISOString() : undefined)} testId={testId} />
}

function DuePanel({ value, now, onPick, testId }: { value: Date | null; now: Date; onPick: (d: Date | undefined) => void; testId: string }) {
  const [cursor, setCursor] = React.useState<Date>(() => startOfDay(value ?? now))
  const [time, setTime] = React.useState(value ? timeOf(value) : '18:00')
  const gridRef = React.useRef<HTMLDivElement>(null)
  const cells = monthGrid(cursor.getFullYear(), cursor.getMonth())
  const keepTime = value ? timeOf(value) : undefined

  // 光标移动后把焦点跟过去（roving tabindex）
  const focusCursor = React.useRef(false)
  React.useEffect(() => {
    if (!focusCursor.current) return
    focusCursor.current = false
    gridRef.current?.querySelector<HTMLElement>('[data-cursor="true"]')?.focus()
  }, [cursor])

  const onGridKey = (e: React.KeyboardEvent) => {
    const k = e.key
    const wd = (cursor.getDay() + 6) % 7
    const next =
      k === 'ArrowLeft' ? addDays(cursor, -1)
      : k === 'ArrowRight' ? addDays(cursor, 1)
      : k === 'ArrowUp' ? addDays(cursor, -7)
      : k === 'ArrowDown' ? addDays(cursor, 7)
      : k === 'PageUp' ? addMonths(cursor, e.shiftKey ? -12 : -1)
      : k === 'PageDown' ? addMonths(cursor, e.shiftKey ? 12 : 1)
      : k === 'Home' ? addDays(cursor, -wd)
      : k === 'End' ? addDays(cursor, 6 - wd)
      : null
    if (next) {
      e.preventDefault()
      focusCursor.current = true
      setCursor(startOfDay(next))
    } else if (k === 'Enter' || k === ' ') {
      e.preventDefault()
      onPick(withTime(cursor, time))
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="快捷截止">
        {DUE_QUICK.map((q) => (
          <button key={q.id} type="button" className={chip} data-testid={`${testId}-quick-${q.id}`} onClick={() => onPick(quickDue(q.id, now, keepTime))}>
            {q.label}
          </button>
        ))}
        <button type="button" className={cn(chip, 'text-muted-foreground')} data-testid={`${testId}-clear`} disabled={!value} onClick={() => onPick(undefined)}>
          清除
        </button>
      </div>
      <div className="flex items-center justify-between">
        <button type="button" className={cn('grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING)} aria-label="上个月" onClick={() => setCursor(addMonths(cursor, -1))} data-testid={`${testId}-prev`}>
          <ChevronLeftIcon className="size-4" aria-hidden="true" />
        </button>
        <span className="text-sm font-semibold tabular-nums" aria-live="polite" data-testid={`${testId}-month`}>
          {cursor.getFullYear()} 年 {cursor.getMonth() + 1} 月
        </span>
        <button type="button" className={cn('grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING)} aria-label="下个月" onClick={() => setCursor(addMonths(cursor, 1))} data-testid={`${testId}-next`}>
          <ChevronRightIcon className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div ref={gridRef} role="grid" aria-label={`${cursor.getFullYear()} 年 ${cursor.getMonth() + 1} 月`} onKeyDown={onGridKey} data-testid={`${testId}-grid`}>
        <div role="row" className="grid grid-cols-7 pb-1">
          {WEEKDAY_SHORT.map((w) => (
            <span key={w} role="columnheader" className="text-center text-[11px] text-muted-foreground">
              {w}
            </span>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, r) => (
          <div key={r} role="row" className="grid grid-cols-7 gap-0.5">
            {cells.slice(r * 7, r * 7 + 7).map((d) => {
              const inMonth = d.getMonth() === cursor.getMonth()
              const isCursor = sameDay(d, cursor)
              const isValue = value ? sameDay(d, value) : false
              const isToday = sameDay(d, now)
              const past = d.getTime() < startOfDay(now).getTime()
              return (
                <span key={d.toISOString()} role="gridcell" aria-selected={isValue}>
                  <button
                    type="button"
                    tabIndex={isCursor ? 0 : -1}
                    data-cursor={isCursor || undefined}
                    data-date={`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`}
                    aria-label={`${d.getMonth() + 1} 月 ${d.getDate()} 日${isToday ? '（今天）' : ''}`}
                    aria-current={isToday ? 'date' : undefined}
                    onClick={() => onPick(withTime(d, time))}
                    onFocus={() => !isCursor && setCursor(startOfDay(d))}
                    className={cn(
                      'grid h-8 w-full cursor-pointer place-items-center rounded-md text-xs tabular-nums',
                      TRANSITION_FAST,
                      FOCUS_RING,
                      inMonth ? 'text-foreground' : 'text-muted-foreground/60',
                      past && inMonth && !isValue && 'text-muted-foreground',
                      isToday && !isValue && 'font-semibold ring-1 ring-inset ring-border',
                      isValue ? 'bg-primary font-semibold text-primary-foreground' : HOVER_SURFACE,
                    )}
                  >
                    {d.getDate()}
                  </button>
                </span>
              )
            })}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-2">
        <span className="text-[11px] text-muted-foreground">时间</span>
        {DUE_TIMES.map((t) => (
          <button key={t} type="button" aria-pressed={time === t} className={cn(chip, 'h-6 px-2 tabular-nums', time === t && 'bg-selected font-medium')} onClick={() => setTime(t)} data-testid={`${testId}-time-${t.replace(':', '')}`}>
            {t}
          </button>
        ))}
        <input
          type="time"
          value={time}
          onChange={(e) => e.target.value && setTime(e.target.value)}
          aria-label="具体时间"
          className={cn('h-6 w-[84px] rounded-md bg-muted px-2 text-xs tabular-nums text-foreground', FOCUS_RING)}
          data-testid={`${testId}-time`}
        />
      </div>
      {value && value.getTime() < now.getTime() ? <p className="text-[11px] text-destructive" data-testid={`${testId}-overdue`}>当前截止已过：{dueText(value, now)}</p> : null}
    </div>
  )
}
