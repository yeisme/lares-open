import type { TodoItem } from '@pa/contracts'
import { laneOf, todoAssigneeKey, type TodoLaneId } from './todo-board'
import { dayKey, type TaskLabels } from './todo-views'

const DAY = 86_400_000

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

export interface TaskDailyTrend {
  day: string
  done: number
  created: number
}

export interface TaskAgingBucket {
  key: 'lt3' | 'lt7' | 'lt14' | 'gte14'
  label: string
  value: number
}

export interface TaskStuckItem {
  todo: TodoItem
  days: number
}

export interface TaskBotStats {
  assigned: number
  done: number
  unknown: number
  blocked: number
  review: number
}

export interface TaskStatRow {
  key: string
  label: string
  /** 未结束的按泳道拆开 */
  open: number
  doing: number
  review: number
  blocked: number
  unknown: number
  overdue: number
  /** 快照里能看到的已完成（快照只带最近一批已结束任务） */
  done: number
}

export interface TaskStats {
  active: number
  overdue: number
  dueToday: number
  blocked: number
  review: number
  unknown: number
  /** 最近 N 天：每天完成 / 新建（完成时间按最后更新时间估） */
  days: TaskDailyTrend[]
  /** 未结束任务按创建至今的天数分桶 */
  aging: TaskAgingBucket[]
  /** 受阻最久的几条：天数按最后更新时间算 */
  stuck: TaskStuckItem[]
  /** 已完成任务从创建到完成的中位天数；样本不足 3 条时为 null，不硬算 */
  medianDays: number | null
  sampleDone: number
  /** 本周（周一到周日）截止的：已完成 / 总数 */
  week: { done: number; total: number }
  byAssignee: TaskStatRow[]
  byProject: TaskStatRow[]
  byTag: TaskStatRow[]
  /** 分给 Bot / 编队的：已完成、待对账、受阻 —— 派出去 ≠ 做完 */
  bots: TaskBotStats
}

function row(key: string, label: string): TaskStatRow {
  return { key, label, open: 0, doing: 0, review: 0, blocked: 0, unknown: 0, overdue: 0, done: 0 }
}

function bump(r: TaskStatRow, lane: TodoLaneId, overdue: boolean, t: TodoItem) {
  if (lane === 'closed') {
    if (t.status === 'done') r.done++
    return
  }
  r[lane]++
  if (overdue) r.overdue++
}

const ORDER = (a: TaskStatRow, b: TaskStatRow) => b.open + b.doing + b.review + b.blocked + b.unknown - (a.open + a.doing + a.review + a.blocked + a.unknown) || b.done - a.done || a.label.localeCompare(b.label)

/** 纯客户端统计：只用快照里的任务；不推断没有的数据（没有完成时间字段就按更新时间估，并在界面说明） */
export function taskStats(todos: TodoItem[], labels: TaskLabels, now = new Date(), span = 14): TaskStats {
  const tasks = todos.filter((t) => t.kind === 'task')
  const today = startOfDay(now).getTime()
  const dow = (now.getDay() + 6) % 7
  const weekFrom = today - dow * DAY
  const weekTo = weekFrom + 7 * DAY
  const dayKeys = Array.from({ length: span }, (_, i) => dayKey(new Date(today - (span - 1 - i) * DAY)))
  const days = new Map(dayKeys.map((d) => [d, { day: d, done: 0, created: 0 }]))
  const aging = { lt3: 0, lt7: 0, lt14: 0, gte14: 0 }
  const durations: number[] = []
  const stuck: TaskStuckItem[] = []
  const who = new Map<string, TaskStatRow>()
  const proj = new Map<string, TaskStatRow>()
  const tag = new Map<string, TaskStatRow>()
  const bots: TaskBotStats = { assigned: 0, done: 0, unknown: 0, blocked: 0, review: 0 }
  let active = 0
  let overdue = 0
  let dueToday = 0
  let blocked = 0
  let review = 0
  let unknown = 0
  const week = { done: 0, total: 0 }

  for (const t of tasks) {
    const lane = laneOf(t)
    const closed = lane === 'closed'
    const due = t.due_at ? Date.parse(t.due_at) : NaN
    const late = !closed && Number.isFinite(due) && due < now.getTime()
    if (!closed) {
      active++
      if (late) overdue++
      if (Number.isFinite(due) && due >= today && due < today + DAY) dueToday++
      if (lane === 'blocked') {
        blocked++
        stuck.push({ todo: t, days: Math.max(0, Math.floor((now.getTime() - Date.parse(t.updated_at)) / DAY)) })
      }
      if (lane === 'review') review++
      if (lane === 'unknown') unknown++
      const age = (now.getTime() - Date.parse(t.created_at)) / DAY
      if (Number.isFinite(age)) aging[age < 3 ? 'lt3' : age < 7 ? 'lt7' : age < 14 ? 'lt14' : 'gte14']++
    }
    if (t.status === 'done') {
      const d = days.get(dayKey(new Date(t.updated_at)))
      if (d) d.done++
      const took = (Date.parse(t.updated_at) - Date.parse(t.created_at)) / DAY
      if (Number.isFinite(took) && took >= 0) durations.push(took)
    }
    const c = days.get(dayKey(new Date(t.created_at)))
    if (c) c.created++
    if (Number.isFinite(due) && due >= weekFrom && due < weekTo && t.status !== 'cancelled') {
      week.total++
      if (t.status === 'done') week.done++
    }

    const ak = todoAssigneeKey(t.assignee)
    if (!who.has(ak)) who.set(ak, row(ak, labels.assignee(ak)))
    bump(who.get(ak)!, lane, late, t)
    const pk = t.project_ref ?? 'inbox'
    if (!proj.has(pk)) proj.set(pk, row(pk, pk === 'inbox' ? '收件箱' : labels.project(pk)))
    bump(proj.get(pk)!, lane, late, t)
    for (const g of t.tags) {
      const k = g.toLowerCase()
      if (!tag.has(k)) tag.set(k, row(k, `#${g}`))
      bump(tag.get(k)!, lane, late, t)
    }
    if (t.assignee && t.assignee.kind !== 'me' && t.status !== 'cancelled') {
      bots.assigned++
      if (t.status === 'done') bots.done++
      else if (lane === 'unknown') bots.unknown++
      else if (lane === 'blocked') bots.blocked++
      else if (lane === 'review') bots.review++
    }
  }

  durations.sort((a, b) => a - b)
  const mid = durations.length >= 3 ? (durations.length % 2 ? durations[(durations.length - 1) / 2]! : (durations[durations.length / 2 - 1]! + durations[durations.length / 2]!) / 2) : null
  return {
    active,
    overdue,
    dueToday,
    blocked,
    review,
    unknown,
    days: [...days.values()],
    aging: [
      { key: 'lt3', label: '3 天内', value: aging.lt3 },
      { key: 'lt7', label: '3–7 天', value: aging.lt7 },
      { key: 'lt14', label: '1–2 周', value: aging.lt14 },
      { key: 'gte14', label: '2 周以上', value: aging.gte14 },
    ],
    stuck: stuck.sort((a, b) => b.days - a.days).slice(0, 5),
    medianDays: mid === null ? null : Math.round(mid * 10) / 10,
    sampleDone: durations.length,
    week,
    byAssignee: [...who.values()].sort(ORDER),
    byProject: [...proj.values()].sort(ORDER),
    byTag: [...tag.values()].sort(ORDER),
    bots,
  }
}
