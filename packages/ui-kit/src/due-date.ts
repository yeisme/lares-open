/**
 * 截止日期的纯计算（本地时区）：快捷项、月历格子、时间合并。日期控件与右键菜单共用。
 * 一周从周一开始；「本周五」在周五当天就是今天，过了周五顺延到下周五。
 */

export type DueQuick = 'today' | 'tomorrow' | 'friday' | 'next_monday'

export const DUE_QUICK: { id: DueQuick; label: string }[] = [
  { id: 'today', label: '今天' },
  { id: 'tomorrow', label: '明天' },
  { id: 'friday', label: '本周五' },
  { id: 'next_monday', label: '下周一' },
]

/** 快捷项没给时间时用的默认钟点 */
export const DUE_DEFAULT_TIME = '18:00'
export const DUE_TIMES = ['09:00', '12:00', '18:00'] as const

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function addDays(d: Date, n: number): Date {
  // 用年月日构造，避开夏令时那一天少/多一小时
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** 周一 = 0 … 周日 = 6 */
export function weekdayMon(d: Date): number {
  return (d.getDay() + 6) % 7
}

/** 把 "HH:MM" 合进某一天；格式不对就用默认钟点 */
export function withTime(day: Date, hhmm: string): Date {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
  const h = m ? Math.min(23, Number(m[1])) : 18
  const min = m ? Math.min(59, Number(m[2])) : 0
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, min)
}

export function timeOf(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function quickDueDay(id: DueQuick, now: Date): Date {
  const today = startOfDay(now)
  if (id === 'today') return today
  if (id === 'tomorrow') return addDays(today, 1)
  const wd = weekdayMon(today)
  if (id === 'friday') return addDays(today, wd <= 4 ? 4 - wd : 11 - wd)
  return addDays(today, 7 - wd)
}

/** 快捷项 → 带钟点的时刻；保留已有的钟点，没有就用 18:00 */
export function quickDue(id: DueQuick, now: Date, keepTime?: string): Date {
  return withTime(quickDueDay(id, now), keepTime ?? DUE_DEFAULT_TIME)
}

/** 月历：6 行 × 7 列，从包含 1 号那周的周一开始 */
export function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1)
  const start = addDays(first, -weekdayMon(first))
  return Array.from({ length: 42 }, (_, i) => addDays(start, i))
}

/** 把月份往前/后挪 n 个月，日子超出就落到那个月最后一天（1/31 + 1 月 = 2/28 或 2/29） */
export function addMonths(d: Date, n: number): Date {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1)
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  return new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last), d.getHours(), d.getMinutes())
}

export function parseIso(iso?: string | null): Date | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
export const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日']

/** 人读的截止：今天 18:00 / 明天 09:00 / 周五 18:00 / 11/24 18:00 */
export function dueText(d: Date, now: Date): string {
  const t = timeOf(d)
  const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86_400_000)
  if (diff === 0) return `今天 ${t}`
  if (diff === 1) return `明天 ${t}`
  if (diff === -1) return `昨天 ${t}`
  if (diff > 1 && diff < 7) return `${WEEK[weekdayMon(d)]} ${t}`
  const y = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}/`
  return `${y}${d.getMonth() + 1}/${d.getDate()} ${t}`
}
