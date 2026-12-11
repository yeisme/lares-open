import { type ProductRunItem, type TodoAction, type TodoItem, type TodoStatus, TODO_ACTION_FROM, TODO_PRIORITIES } from '@pa/contracts'

/**
 * 待办看板投影（白板与任务板共用）。
 * 「待你确认」是 doing + review_needed 的展示泳道，不是新状态；unknown 单独成道，只能对账。
 */

export type TodoLaneId = 'open' | 'doing' | 'review' | 'blocked' | 'unknown' | 'closed'

export const TODO_LANES: { id: TodoLaneId; label: string; hint: string }[] = [
  { id: 'open', label: '待开始', hint: '还没开工' },
  { id: 'doing', label: '进行中', hint: '有人在做' },
  { id: 'review', label: '待你确认', hint: '本次结束，完成要你点头' },
  { id: 'blocked', label: '受阻', hint: '在等别的事' },
  { id: 'unknown', label: '待对账', hint: '状态不明，只能对账' },
  { id: 'closed', label: '已结束', hint: '完成或取消（不代表目标完成）' },
]

export function laneOf(t: TodoItem): TodoLaneId {
  if (t.status === 'doing') return t.review_needed ? 'review' : 'doing'
  if (t.status === 'done' || t.status === 'cancelled') return 'closed'
  return t.status
}

/** 把一条待办拖进某泳道对应的动作；没有合法动作返回 undefined（例如拖进「待你确认」或「待对账」） */
export function laneDropAction(t: TodoItem, lane: TodoLaneId): TodoAction | undefined {
  const from = laneOf(t)
  if (from === lane || t.status === 'unknown') return undefined
  const want: Partial<Record<TodoLaneId, TodoAction>> = { open: 'reopen', doing: 'start', closed: 'done' }
  const action = want[lane]
  return action && TODO_ACTION_FROM[action].includes(t.status) ? action : undefined
}

export type TodoUiAction = TodoAction | 'dispatch' | 'reconcile'

export const TODO_ACTION_LABEL: Record<TodoUiAction, string> = {
  start: '开工',
  done: '标记完成',
  reopen: '重新打开',
  cancel: '取消',
  dispatch: '指派并开工',
  reconcile: '对账',
}

export const TODO_LANE_DROP_REASON: Partial<Record<TodoLaneId, string>> = {
  review: '「待你确认」由运行结束自动产生，不能手动拖入',
  unknown: '「待对账」只能由系统标记，状态不明的卡片只能对账',
  blocked: '「受阻」由依赖或运行状态决定，不能手动拖入',
}

export function laneDropReason(t: TodoItem, lane: TodoLaneId | string): string {
  if (t.status === 'unknown') return '状态不明，只能先对账'
  return TODO_LANE_DROP_REASON[lane as TodoLaneId] ?? '当前状态不能直接移到这里'
}

/** 统一负责人键：`none` / `me` / `bot:<ref>` / `team:<ref>` */
export function todoAssigneeKey(assignee?: TodoItem['assignee']): string {
  if (!assignee) return 'none'
  if (assignee.kind === 'me') return 'me'
  return assignee.ref ? `${assignee.kind}:${assignee.ref}` : 'none'
}

/** 待办上能显示的动作；unknown 只给对账，绝不给普通重试 */
export function todoAvailableActions(t: TodoItem): TodoUiAction[] {
  if (t.status === 'unknown') return ['reconcile']
  const out: TodoUiAction[] = []
  if (t.kind === 'task' && (t.status === 'open' || t.status === 'blocked') && t.assignee && t.assignee.kind !== 'me' && t.assignee.ref) out.push('dispatch')
  for (const a of ['start', 'done', 'reopen', 'cancel'] as const) {
    if (t.kind === 'note' && (a === 'start' || a === 'done')) continue
    if (TODO_ACTION_FROM[a].includes(t.status)) out.push(a)
  }
  return out
}

const prio = (t: TodoItem) => TODO_PRIORITIES.indexOf(t.priority)

export function compareTodos(a: TodoItem, b: TodoItem): number {
  return (
    prio(a) - prio(b) ||
    (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999') ||
    b.updated_at.localeCompare(a.updated_at) ||
    a.todo_ref.localeCompare(b.todo_ref)
  )
}

/** 同列手动排序：有 rank 的按 rank 在前，其余沿用默认顺序 */
export function compareRanked(a: TodoItem, b: TodoItem): number {
  if (a.rank !== undefined && b.rank !== undefined && a.rank !== b.rank) return a.rank - b.rank
  if (a.rank !== undefined && b.rank === undefined) return -1
  if (a.rank === undefined && b.rank !== undefined) return 1
  return compareTodos(a, b)
}

export interface TodoBoardLane {
  id: TodoLaneId
  label: string
  hint: string
  items: TodoItem[]
}

export type TodoBoardCounts = Record<TodoLaneId, number> & {
  dueToday: number
  overdue: number
  total: number
}

export interface TodoBoard {
  lanes: TodoBoardLane[]
  notes: TodoItem[]
  /** 依赖线：from 挡住 to（to.blocked_by 含 from）；两端都在板上才画 */
  edges: { from: string; to: string }[]
  counts: TodoBoardCounts
  /** `bot:ref` / `team:ref` → 未结束的任务（调度与会话侧栏用） */
  byAssignee: Map<string, TodoItem[]>
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function buildTodoBoard(todos: TodoItem[], now = new Date()): TodoBoard {
  const tasks = todos.filter((t) => t.kind === 'task')
  const notes = todos.filter((t) => t.kind === 'note' && t.status !== 'done' && t.status !== 'cancelled').sort(compareTodos)
  const lanes = TODO_LANES.map((l) => ({ ...l, items: tasks.filter((t) => laneOf(t) === l.id).sort(compareRanked) }))
  const present = new Set(todos.map((t) => t.todo_ref))
  const edges = todos.flatMap((t) => t.blocked_by.filter((b) => present.has(b) && b !== t.todo_ref).map((b) => ({ from: b, to: t.todo_ref })))
  const live = tasks.filter((t) => laneOf(t) !== 'closed')
  const counts = Object.fromEntries(lanes.map((l) => [l.id, l.items.length])) as Record<TodoLaneId, number>
  let dueToday = 0
  let overdue = 0
  for (const t of live) {
    if (!t.due_at) continue
    const d = new Date(t.due_at)
    if (Number.isNaN(d.getTime())) continue
    if (d.getTime() < now.getTime() && !sameDay(d, now)) overdue++
    else if (sameDay(d, now)) dueToday++
  }
  const byAssignee = new Map<string, TodoItem[]>()
  for (const t of live) {
    if (!t.assignee || t.assignee.kind === 'me' || !t.assignee.ref) continue
    const k = `${t.assignee.kind}:${t.assignee.ref}`
    byAssignee.set(k, [...(byAssignee.get(k) ?? []), t])
  }
  return { lanes, notes, edges, counts: { ...counts, dueToday, overdue, total: live.length }, byAssignee }
}

export const TODO_STATUS_LABEL: Record<TodoStatus, string> = {
  open: '待开始',
  doing: '进行中',
  blocked: '受阻',
  done: '已完成',
  cancelled: '已取消',
  unknown: '待对账',
}

// ---------- 看板泳道（横向分组）与排序 ----------

export type SwimlaneBy = 'none' | 'assignee' | 'priority' | 'goal' | 'due'
export const SWIMLANE_OPTIONS: { id: SwimlaneBy; label: string }[] = [
  { id: 'none', label: '不分组' },
  { id: 'assignee', label: '负责人' },
  { id: 'priority', label: '优先级' },
  { id: 'goal', label: '目标' },
  { id: 'due', label: '截止' },
]

export interface Swimlane {
  id: string
  label: string
  items: TodoItem[]
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

export type DueBucket = 'overdue' | 'today' | 'week' | 'later' | 'none'
export const DUE_BUCKETS: { id: DueBucket; label: string }[] = [
  { id: 'overdue', label: '已逾期' },
  { id: 'today', label: '今天' },
  { id: 'week', label: '本周' },
  { id: 'later', label: '之后' },
  { id: 'none', label: '无截止' },
]

export function dueBucket(t: TodoItem, now = new Date()): DueBucket {
  if (!t.due_at) return 'none'
  const d = new Date(t.due_at)
  if (Number.isNaN(d.getTime())) return 'none'
  const today = startOfDay(now)
  if (d < today) return 'overdue'
  if (d < addDays(today, 1)) return 'today'
  if (d < addDays(today, 7)) return 'week'
  return 'later'
}

/** 泳道键：assignee `bot:x`/`team:x`/`me`/`none`；priority p0..p3；goal goal_ref/`none`；due 桶 id */
export function swimKey(t: TodoItem, by: SwimlaneBy, now = new Date()): string {
  switch (by) {
    case 'assignee':
      return todoAssigneeKey(t.assignee)
    case 'priority':
      return t.priority
    case 'goal':
      return t.goal_ref ?? 'none'
    case 'due':
      return dueBucket(t, now)
    default:
      return 'all'
  }
}

export interface SwimlaneLabels {
  assignee: (key: string) => string
  goal: (ref: string) => string
}

/** 把一组待办按泳道分组（保持传入顺序）；空泳道不出现，除了固定类（优先级/截止）里至少有一项的 */
export function buildSwimlanes(todos: TodoItem[], by: SwimlaneBy, labels: SwimlaneLabels, now = new Date()): Swimlane[] {
  if (by === 'none') return [{ id: 'all', label: '全部', items: todos }]
  const groups = new Map<string, TodoItem[]>()
  for (const t of todos) {
    const k = swimKey(t, by, now)
    groups.set(k, [...(groups.get(k) ?? []), t])
  }
  const label = (k: string) =>
    by === 'assignee' ? (k === 'none' ? '未指派' : k === 'me' ? '我' : labels.assignee(k))
      : by === 'priority' ? k.toUpperCase()
        : by === 'goal' ? (k === 'none' ? '未关联目标' : labels.goal(k))
          : DUE_BUCKETS.find((b) => b.id === k)?.label ?? k
  const order = by === 'priority' ? [...TODO_PRIORITIES] : by === 'due' ? DUE_BUCKETS.map((b) => b.id) : []
  const keys = [...groups.keys()].sort((a, b) => {
    if (order.length) return order.indexOf(a as never) - order.indexOf(b as never)
    // 未指派/无目标排最后，其余按显示名
    if (a === 'none' || b === 'none') return a === 'none' ? 1 : -1
    if (a === 'me' || b === 'me') return a === 'me' ? -1 : 1
    return label(a).localeCompare(label(b), 'zh')
  })
  return keys.map((k) => ({ id: k, label: label(k), items: groups.get(k)! }))
}

/** 从泳道 A 拖到泳道 B 对应的改动；undefined = 不允许（原因见 swimDropReason） */
export function swimDropPatch(by: SwimlaneBy, laneId: string, now = new Date()): Record<string, unknown> | undefined {
  switch (by) {
    case 'assignee': {
      if (laneId === 'none') return { assignee: null }
      if (laneId === 'me') return { assignee: { kind: 'me' } }
      const [kind, ...rest] = laneId.split(':')
      return (kind === 'bot' || kind === 'team') && rest.length ? { assignee: { kind, ref: rest.join(':') } } : undefined
    }
    case 'priority':
      return (TODO_PRIORITIES as readonly string[]).includes(laneId) ? { priority: laneId } : undefined
    case 'goal':
      return laneId === 'none' ? { goal_ref: null } : { goal_ref: laneId }
    case 'due': {
      const today = startOfDay(now)
      const eod = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 18, 0, 0).toISOString()
      if (laneId === 'none') return { due_at: null }
      if (laneId === 'today') return { due_at: eod(today) }
      if (laneId === 'week') return { due_at: eod(addDays(today, 3)) }
      if (laneId === 'later') return { due_at: eod(addDays(today, 14)) }
      return undefined
    }
    default:
      return undefined
  }
}

export function swimDropReason(by: SwimlaneBy, laneId: string): string {
  if (by === 'due' && laneId === 'overdue') return '「已逾期」由截止时间自然产生，不能手动拖入'
  return '这个分组不能直接移入'
}

/**
 * 同列重排：返回需要写入的 rank。优先只改被移动的一项（取相邻中点）；
 * 邻居缺 rank 或间距过小时，把整列重新编号（步长 1024）。
 * `order` 是移动之后的完整顺序（含被移动项）。
 */
export function planRanks(order: TodoItem[], movedRef: string): { todo: TodoItem; rank: number }[] {
  const i = order.findIndex((t) => t.todo_ref === movedRef)
  if (i < 0) return []
  const prev = order[i - 1]
  const next = order[i + 1]
  const ranked = (t?: TodoItem) => t === undefined || t.rank !== undefined
  if (ranked(prev) && ranked(next)) {
    const lo = prev?.rank
    const hi = next?.rank
    const rank = lo !== undefined && hi !== undefined ? (lo + hi) / 2 : lo !== undefined ? lo + 1024 : hi !== undefined ? hi - 1024 : 0
    if ((lo === undefined || rank - lo > 1e-6) && (hi === undefined || hi - rank > 1e-6)) return [{ todo: order[i]!, rank }]
  }
  return order.map((todo, idx) => ({ todo, rank: (idx + 1) * 1024 })).filter((u) => u.todo.rank !== u.rank)
}

// ---------- 派发之后的运行投影 ----------

export interface TodoRunBadge {
  label: string
  tone: 'info' | 'warning' | 'destructive' | 'neutral'
  /** 状态不明：只能对账，不给普通重试 */
  reconcileOnly: boolean
}

/**
 * 待办关联运行的展示文案。运行结束只说「本次运行已结束」，从不说完成；
 * 完成只由人点「标记完成」产生，且不代表目标完成。
 */
export function todoRunBadge(t: TodoItem, run?: ProductRunItem): TodoRunBadge | undefined {
  if (!t.run_ref || t.kind !== 'task') return undefined
  if (t.status === 'done' || t.status === 'cancelled') return undefined
  const st = run?.status
  if (!run) return { label: t.status === 'unknown' ? '状态不明' : '已派发', tone: t.status === 'unknown' ? 'warning' : 'info', reconcileOnly: t.status === 'unknown' }
  switch (st) {
    case 'accepted':
      return { label: '已派发 · 排队中', tone: 'info', reconcileOnly: false }
    case 'running':
      return { label: '运行中', tone: 'info', reconcileOnly: false }
    case 'waiting_approval':
      return { label: '需要你批准', tone: 'warning', reconcileOnly: false }
    case 'permission_denied':
      return { label: '没有权限', tone: 'destructive', reconcileOnly: false }
    case 'failed':
      return { label: '运行失败', tone: 'destructive', reconcileOnly: false }
    case 'completed':
      return { label: '本次运行已结束', tone: 'neutral', reconcileOnly: false }
    case 'cancelled':
      return { label: '运行已停止', tone: 'neutral', reconcileOnly: false }
    default:
      return { label: '状态不明 · 需对账', tone: 'warning', reconcileOnly: true }
  }
}

/** 一条待办能不能被拖到 Bot 上派发；不能时给原因 */
export function dispatchBlockReason(t: TodoItem): string | undefined {
  if (t.kind === 'note') return '便签只是记录，不能派发；先把它变成任务'
  if (t.status === 'unknown') return '状态不明，只能先对账'
  if (t.status === 'doing') return '这条已经在进行中'
  if (t.status === 'done' || t.status === 'cancelled') return '已结束的待办不能派发，先重新打开'
  return undefined
}
