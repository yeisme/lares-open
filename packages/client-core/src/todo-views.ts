import { type TodoItem, type TodoProject, type TodoViewProposal, TODO_PRIORITIES, TODO_STATUSES, TODO_TAG_MAX } from '@pa/contracts'
import { DUE_BUCKETS, TODO_STATUS_LABEL, compareRanked, dueBucket, laneOf, todoAssigneeKey } from './todo-board'

/**
 * 任务管理 v2 的视图模型（纯函数）：Notion 式可保存视图（布局 + 范围 + 筛选 + 排序 + 分组 + 列）
 * 与 Todoist 式智能清单（收件箱 / 今天 / 即将到来）。视图只存规则，不存任务文字。
 */

export const TASK_LAYOUTS = ['list', 'board', 'table', 'agenda', 'calendar', 'timeline', 'plan'] as const
export type TaskLayout = (typeof TASK_LAYOUTS)[number]
export const TASK_LAYOUT_LABEL: Record<TaskLayout, string> = {
  list: '列表',
  board: '看板',
  table: '表格',
  agenda: '日程',
  calendar: '日历',
  timeline: '时间线',
  plan: '依赖图 (DAG)',
}

export const SMART_SCOPES = ['inbox', 'today', 'upcoming', 'all', 'bots', 'review'] as const
export type SmartScope = (typeof SMART_SCOPES)[number]
export const SMART_SCOPE_LABEL: Record<SmartScope, string> = {
  inbox: '收件箱',
  today: '今天',
  upcoming: '即将到来',
  all: '全部任务',
  bots: '交给 Bot 的',
  review: '等你确认',
}

export type TaskScope = { kind: 'smart'; id: SmartScope } | { kind: 'project'; ref: string; section?: string } | { kind: 'tag'; tag: string }

// ---------- 筛选 ----------

export const FILTER_FIELDS = ['status', 'priority', 'assignee', 'tag', 'project', 'section', 'due', 'text', 'kind', 'parent'] as const
export type FilterField = (typeof FILTER_FIELDS)[number] | `prop:${string}`
export type FilterOp = 'in' | 'not_in' | 'empty' | 'not_empty' | 'contains'

export interface FilterCond {
  field: FilterField
  op: FilterOp
  values: string[]
}
export interface FilterGroup {
  op: 'and' | 'or'
  items: (FilterCond | FilterGroup)[]
}
export const EMPTY_FILTER: FilterGroup = { op: 'and', items: [] }

/** due 条件的取值：相对日期桶 */
export const DUE_FILTER_VALUES = ['overdue', 'today', 'tomorrow', 'week', 'next7', 'later', 'none'] as const
export type DueFilterValue = (typeof DUE_FILTER_VALUES)[number]
export const DUE_FILTER_LABEL: Record<DueFilterValue, string> = {
  overdue: '已逾期',
  today: '今天',
  tomorrow: '明天',
  week: '本周内',
  next7: '未来 7 天',
  later: '之后',
  none: '无截止',
}

const isGroup = (x: FilterCond | FilterGroup): x is FilterGroup => 'items' in x
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const DAY = 86_400_000

export const assigneeKey = (t: TodoItem) => todoAssigneeKey(t.assignee)

function dueMatches(t: TodoItem, v: string, now: Date): boolean {
  if (v === 'none') return !t.due_at
  if (!t.due_at) return false
  const d = new Date(t.due_at)
  if (Number.isNaN(d.getTime())) return false
  const today = startOfDay(now)
  switch (v) {
    case 'overdue':
      return d < today && laneOf(t) !== 'closed'
    case 'today':
      return d >= today && d < addDays(today, 1)
    case 'tomorrow':
      return d >= addDays(today, 1) && d < addDays(today, 2)
    case 'week':
      return dueBucket(t, now) === 'today' || dueBucket(t, now) === 'week'
    case 'next7':
      return d >= today && d < addDays(today, 7)
    case 'later':
      return d >= addDays(today, 7)
    default:
      return false
  }
}

/** 一个字段在任务上的值（多值字段返回数组） */
function fieldValues(t: TodoItem, field: FilterField): string[] {
  switch (field) {
    case 'status':
      return [t.status === 'doing' && t.review_needed ? 'review' : t.status]
    case 'priority':
      return [t.priority]
    case 'assignee':
      return [assigneeKey(t)]
    case 'tag':
      return t.tags.map((x) => x.toLowerCase())
    case 'project':
      return t.project_ref ? [t.project_ref] : []
    case 'section':
      return t.section_ref ? [t.section_ref] : []
    case 'kind':
      return [t.kind]
    case 'parent':
      return t.parent_ref ? [t.parent_ref] : []
    case 'text':
      return [`${t.title}\n${t.body ?? ''}`.toLowerCase()]
    default: {
      const v = t.props?.[field.slice(5)]
      return v === undefined || v === '' ? [] : [String(v)]
    }
  }
}

function condMatches(t: TodoItem, c: FilterCond, now: Date): boolean {
  if (c.field === 'due') {
    if (c.op === 'empty') return !t.due_at
    if (c.op === 'not_empty') return Boolean(t.due_at)
    const hit = c.values.some((v) => dueMatches(t, v, now))
    return c.op === 'not_in' ? !hit : hit
  }
  const have = fieldValues(t, c.field)
  switch (c.op) {
    case 'empty':
      return have.length === 0
    case 'not_empty':
      return have.length > 0
    case 'contains':
      return c.values.every((v) => have.some((h) => h.includes(v.toLowerCase())))
    case 'in':
    case 'not_in': {
      const want = c.field === 'tag' ? c.values.map((v) => v.toLowerCase()) : c.values
      // 状态里「待你确认」是独立取值：doing 只含未待确认的
      const hit = have.some((h) => want.includes(h))
      return c.op === 'in' ? hit : !hit
    }
  }
}

export function matchFilter(t: TodoItem, f: FilterGroup | FilterCond, now = new Date()): boolean {
  if (!isGroup(f)) return condMatches(t, f, now)
  if (!f.items.length) return true
  return f.op === 'and' ? f.items.every((x) => matchFilter(t, x, now)) : f.items.some((x) => matchFilter(t, x, now))
}

export function scopeMatches(t: TodoItem, scope: TaskScope, now = new Date()): boolean {
  if (scope.kind === 'project') return t.project_ref === scope.ref && (!scope.section || t.section_ref === scope.section)
  if (scope.kind === 'tag') return t.tags.some((x) => x.toLowerCase() === scope.tag.toLowerCase())
  const live = laneOf(t) !== 'closed'
  switch (scope.id) {
    case 'inbox':
      return !t.project_ref && t.kind === 'task'
    case 'today':
      return live && (dueMatches(t, 'today', now) || dueMatches(t, 'overdue', now))
    case 'upcoming':
      return live && Boolean(t.due_at) && (dueMatches(t, 'overdue', now) || dueMatches(t, 'next7', now))
    case 'bots':
      return t.assignee?.kind === 'bot' || t.assignee?.kind === 'team'
    case 'review':
      return t.status === 'doing' && t.review_needed
    default:
      return true
  }
}

// ---------- 排序 / 分组 ----------

export const SORT_FIELDS = ['manual', 'due', 'priority', 'title', 'status', 'start', 'created', 'updated'] as const
export type SortField = (typeof SORT_FIELDS)[number] | `prop:${string}`
export const SORT_LABEL: Record<(typeof SORT_FIELDS)[number], string> = {
  manual: '手动',
  due: '截止',
  priority: '优先级',
  title: '标题',
  status: '状态',
  start: '开始',
  created: '创建时间',
  updated: '更新时间',
}
export interface SortRule {
  field: SortField
  dir: 'asc' | 'desc'
}

const STATUS_ORDER = ['doing', 'review', 'open', 'blocked', 'unknown', 'done', 'cancelled']
const statusKey = (t: TodoItem) => STATUS_ORDER.indexOf(t.status === 'doing' && t.review_needed ? 'review' : t.status)

function cmpField(a: TodoItem, b: TodoItem, f: SortField): number {
  switch (f) {
    case 'manual':
      return compareRanked(a, b)
    case 'due':
      return (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999')
    case 'priority':
      return TODO_PRIORITIES.indexOf(a.priority) - TODO_PRIORITIES.indexOf(b.priority)
    case 'title':
      return a.title.localeCompare(b.title, 'zh')
    case 'status':
      return statusKey(a) - statusKey(b)
    case 'start':
      return (a.start_at ?? '9999').localeCompare(b.start_at ?? '9999')
    case 'created':
      return a.created_at.localeCompare(b.created_at)
    case 'updated':
      return a.updated_at.localeCompare(b.updated_at)
    default: {
      const k = f.slice(5)
      const x = a.props?.[k]
      const y = b.props?.[k]
      if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1
      return typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh')
    }
  }
}

export function sortTodos(todos: TodoItem[], rules: SortRule[]): TodoItem[] {
  const rs = rules.length ? rules : [{ field: 'manual' as const, dir: 'asc' as const }]
  return [...todos].sort((a, b) => {
    for (const r of rs) {
      const c = cmpField(a, b, r.field)
      if (c) return r.dir === 'desc' ? -c : c
    }
    return compareRanked(a, b)
  })
}

export const GROUP_FIELDS = ['none', 'status', 'priority', 'assignee', 'project', 'section', 'due', 'tag'] as const
export type GroupField = (typeof GROUP_FIELDS)[number] | `prop:${string}`
export const GROUP_LABEL: Record<(typeof GROUP_FIELDS)[number], string> = {
  none: '不分组',
  status: '状态',
  priority: '优先级',
  assignee: '负责人',
  project: '项目',
  section: '分区',
  due: '截止',
  tag: '标签',
}

export interface TaskLabels {
  project: (ref: string) => string
  section: (ref: string) => string
  assignee: (key: string) => string
  goal?: (ref: string) => string
}

export interface TaskGroup {
  key: string
  label: string
  items: TodoItem[]
}

const GROUP_DUE_ORDER: string[] = DUE_BUCKETS.map((b) => b.id)
const GROUP_DUE_LABEL: Record<string, string> = Object.fromEntries(DUE_BUCKETS.map((b) => [b.id, b.label]))

function groupKeys(t: TodoItem, by: GroupField, now: Date): string[] {
  switch (by) {
    case 'status':
      return [t.status === 'doing' && t.review_needed ? 'review' : t.status]
    case 'priority':
      return [t.priority]
    case 'assignee':
      return [assigneeKey(t)]
    case 'project':
      return [t.project_ref ?? 'none']
    case 'section':
      return [t.section_ref ?? 'none']
    case 'due':
      return [dueBucket(t, now)]
    case 'tag':
      return t.tags.length ? t.tags : ['none']
    case 'none':
      return ['all']
    default: {
      const v = t.props?.[by.slice(5)]
      return [v === undefined || v === '' ? 'none' : String(v)]
    }
  }
}

const STATUS_GROUP_LABEL: Record<string, string> = { ...TODO_STATUS_LABEL, review: '待你确认' }

export function groupTodos(todos: TodoItem[], by: GroupField, labels: TaskLabels, now = new Date(), order?: string[]): TaskGroup[] {
  if (by === 'none') return [{ key: 'all', label: '全部', items: todos }]
  const groups = new Map<string, TodoItem[]>()
  for (const t of todos) for (const k of groupKeys(t, by, now)) groups.set(k, [...(groups.get(k) ?? []), t])
  const label = (k: string): string => {
    if (by === 'status') return STATUS_GROUP_LABEL[k] ?? k
    if (by === 'priority') return k.toUpperCase()
    if (by === 'due') return GROUP_DUE_LABEL[k] ?? k
    if (k === 'none') return by === 'assignee' ? '未指派' : by === 'project' ? '收件箱' : by === 'section' ? '未分区' : by === 'tag' ? '无标签' : '未填'
    if (by === 'assignee') return k === 'me' ? '我' : labels.assignee(k)
    if (by === 'project') return labels.project(k)
    if (by === 'section') return labels.section(k)
    return k
  }
  const fixed = order ?? (by === 'status' ? STATUS_ORDER : by === 'priority' ? [...TODO_PRIORITIES] : by === 'due' ? GROUP_DUE_ORDER : [])
  const keys = [...groups.keys()].sort((a, b) => {
    if (fixed.length) {
      const ia = fixed.indexOf(a)
      const ib = fixed.indexOf(b)
      if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
    }
    if (a === 'none' || b === 'none') return a === 'none' ? 1 : -1
    if (a === 'me' || b === 'me') return a === 'me' ? -1 : 1
    return label(a).localeCompare(label(b), 'zh')
  })
  return keys.map((k) => ({ key: k, label: label(k), items: groups.get(k)! }))
}

/** 拖到某分组 → 改哪个字段；undefined = 不允许 */
export function groupDropPatch(by: GroupField, key: string, project?: TodoProject): Record<string, unknown> | undefined {
  switch (by) {
    case 'priority':
      return (TODO_PRIORITIES as readonly string[]).includes(key) ? { priority: key } : undefined
    case 'assignee':
      if (key === 'none') return { assignee: null }
      if (key === 'me') return { assignee: { kind: 'me' } }
      if (/^(bot|team):.+/.test(key)) return { assignee: { kind: key.slice(0, key.indexOf(':')), ref: key.slice(key.indexOf(':') + 1) } }
      return undefined
    case 'project':
      return key === 'none' ? { project_ref: null, section_ref: null } : { project_ref: key, section_ref: null }
    case 'section':
      if (key === 'none') return { section_ref: null }
      return project?.sections.some((s) => s.section_ref === key) ? { project_ref: project.project_ref, section_ref: key } : undefined
    default:
      if (by.startsWith('prop:')) return undefined
      return undefined
  }
}

// ---------- 子任务 ----------

export interface TaskRow {
  todo: TodoItem
  depth: 0 | 1
  /** 父任务（有子任务时）：完成数 / 总数 */
  progress?: { done: number; total: number }
}

export function childrenOf(todos: TodoItem[]): Map<string, TodoItem[]> {
  const m = new Map<string, TodoItem[]>()
  for (const t of todos) if (t.parent_ref) m.set(t.parent_ref, [...(m.get(t.parent_ref) ?? []), t])
  return m
}

export function subtaskProgress(ref: string, all: TodoItem[]): { done: number; total: number } | undefined {
  const kids = all.filter((t) => t.parent_ref === ref && t.status !== 'cancelled')
  return kids.length ? { done: kids.filter((t) => t.status === 'done').length, total: kids.length } : undefined
}

/**
 * 已排序的命中集 → 带缩进的行：子任务跟在父任务后面；父任务没命中时子任务按顶层显示。
 * `all` 用来算进度（包括没命中的子任务）。
 */
export function treeRows(sorted: TodoItem[], all: TodoItem[], collapsed: ReadonlySet<string> = new Set()): TaskRow[] {
  const present = new Set(sorted.map((t) => t.todo_ref))
  const kids = childrenOf(sorted)
  const rows: TaskRow[] = []
  for (const t of sorted) {
    if (t.parent_ref && present.has(t.parent_ref)) continue
    const progress = subtaskProgress(t.todo_ref, all)
    rows.push({ todo: t, depth: 0, ...(progress ? { progress } : {}) })
    if (collapsed.has(t.todo_ref)) continue
    for (const c of kids.get(t.todo_ref) ?? []) rows.push({ todo: c, depth: 1 })
  }
  return rows
}

// ---------- 视图 ----------

export const TABLE_COLUMNS = ['title', 'status', 'priority', 'assignee', 'due', 'start', 'project', 'section', 'tags', 'progress', 'updated'] as const
export type TableColumnKey = (typeof TABLE_COLUMNS)[number] | `prop:${string}`
export const TABLE_COLUMN_LABEL: Record<(typeof TABLE_COLUMNS)[number], string> = {
  title: '标题',
  status: '状态',
  priority: '优先级',
  assignee: '负责人',
  due: '截止',
  start: '开始',
  project: '项目',
  section: '分区',
  tags: '标签',
  progress: '子任务',
  updated: '更新',
}
export interface TableColumn {
  key: TableColumnKey
  width: number
  hidden?: boolean
}

export interface TaskViewSpec {
  id: string
  name: string
  layout: TaskLayout
  scope: TaskScope
  filter: FilterGroup
  sort: SortRule[]
  groupBy: GroupField
  /** 看板：列按状态还是按分组字段 */
  boardBy?: 'status' | 'group'
  columns?: TableColumn[]
  calendarMode?: 'month' | 'week'
  timelineScale?: 'day' | 'week' | 'month'
  showDone: boolean
  showSubtasks: boolean
}

export const DEFAULT_COLUMNS: TableColumn[] = [
  { key: 'title', width: 320 },
  { key: 'status', width: 110 },
  { key: 'priority', width: 80 },
  { key: 'assignee', width: 140 },
  { key: 'due', width: 120 },
  { key: 'project', width: 130 },
  { key: 'tags', width: 160 },
  { key: 'progress', width: 90 },
  { key: 'start', width: 120, hidden: true },
  { key: 'section', width: 110, hidden: true },
  { key: 'updated', width: 120, hidden: true },
]

export function defaultView(scope: TaskScope, layout: TaskLayout = 'list', id = 'default'): TaskViewSpec {
  const smart = scope.kind === 'smart' ? scope.id : undefined
  return {
    id,
    name: TASK_LAYOUT_LABEL[layout],
    layout,
    scope,
    filter: EMPTY_FILTER,
    sort: smart === 'today' || smart === 'upcoming' ? [{ field: 'due', dir: 'asc' }] : [{ field: 'manual', dir: 'asc' }],
    groupBy: scope.kind === 'project' ? 'section' : smart === 'all' || smart === 'bots' ? 'project' : 'none',
    boardBy: 'status',
    showDone: false,
    showSubtasks: true,
  }
}

/** 构造内置任务视图默认规格（按布局对齐默认排序与分组，供任务页与快捷看板共用） */
export function createBuiltinTaskView(scope: TaskScope, layout: TaskLayout, id = 'default'): TaskViewSpec {
  const v = defaultView(scope, layout, id)
  if (layout === 'agenda' || layout === 'calendar' || layout === 'timeline') return { ...v, sort: [{ field: 'due', dir: 'asc' }], groupBy: 'none' }
  if (layout === 'board' || layout === 'plan') return { ...v, groupBy: 'none' }
  return v
}

/** 构造指定 Bot / 编队的共享任务视图规格（供 BotTasksTab 与调度面板复用） */
export function createAssigneeTaskView(
  target: { kind: 'bot' | 'team'; ref: string },
  layout: TaskLayout = 'list',
  options: { showDone?: boolean } = {},
): TaskViewSpec {
  const key = `${target.kind}:${target.ref}`
  return {
    ...defaultView({ kind: 'smart', id: 'all' }, layout, `bot-${key}`),
    filter: { op: 'and', items: [{ field: 'assignee', op: 'in', values: [key] }] },
    groupBy: layout === 'list' ? 'status' : 'none',
    showDone: layout === 'board' ? true : options.showDone === true,
    showSubtasks: true,
  }
}

export interface ViewResult {
  /** 命中的任务（已排序，含子任务） */
  items: TodoItem[]
  groups: TaskGroup[]
}

export function applyView(todos: TodoItem[], spec: TaskViewSpec, labels: TaskLabels, now = new Date()): ViewResult {
  const hit = todos.filter(
    (t) =>
      scopeMatches(t, spec.scope, now) &&
      (spec.showDone || laneOf(t) !== 'closed' || (spec.scope.kind === 'smart' && spec.scope.id === 'review')) &&
      (spec.showSubtasks || !t.parent_ref) &&
      matchFilter(t, spec.filter, now),
  )
  const items = sortTodos(hit, spec.sort)
  return { items, groups: groupTodos(items, spec.groupBy, labels, now) }
}

// ---------- 偏好里保存的视图：逐项校验 ----------

const ID_RE = /^[a-z0-9_-]{1,40}$/i
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '')
const okField = (f: unknown, list: readonly string[]): f is string => typeof f === 'string' && (list.includes(f) || /^prop:[a-z][a-z0-9_]{0,23}$/.test(f))

function cleanFilter(raw: unknown, depth = 0): FilterGroup | FilterCond | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as Record<string, unknown>
  if (Array.isArray(r.items)) {
    if (depth > 2) return undefined
    const items = r.items.map((x) => cleanFilter(x, depth + 1)).filter((x): x is FilterGroup | FilterCond => Boolean(x)).slice(0, 20)
    return { op: r.op === 'or' ? 'or' : 'and', items }
  }
  if (!okField(r.field, FILTER_FIELDS)) return undefined
  const op = (['in', 'not_in', 'empty', 'not_empty', 'contains'] as const).find((o) => o === r.op)
  if (!op) return undefined
  const values = Array.isArray(r.values) ? r.values.filter((v): v is string => typeof v === 'string').map((v) => v.slice(0, 60)).slice(0, 20) : []
  return { field: r.field as FilterField, op, values }
}

function cleanScope(raw: unknown): TaskScope | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as Record<string, unknown>
  if (r.kind === 'smart' && SMART_SCOPES.includes(r.id as SmartScope)) return { kind: 'smart', id: r.id as SmartScope }
  if (r.kind === 'project' && typeof r.ref === 'string' && ID_RE.test(r.ref)) return { kind: 'project', ref: r.ref, ...(typeof r.section === 'string' && ID_RE.test(r.section) ? { section: r.section } : {}) }
  if (r.kind === 'tag' && typeof r.tag === 'string' && r.tag.trim()) return { kind: 'tag', tag: r.tag.slice(0, 24) }
  return undefined
}

export function cleanTaskView(raw: unknown): TaskViewSpec | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return undefined
  const layout = TASK_LAYOUTS.find((l) => l === r.layout)
  const scope = cleanScope(r.scope)
  if (!layout || !scope) return undefined
  const f = cleanFilter(r.filter)
  const sort = (Array.isArray(r.sort) ? r.sort : [])
    .map((x) => (typeof x === 'object' && x ? (x as Record<string, unknown>) : {}))
    .filter((x) => okField(x.field, SORT_FIELDS))
    .slice(0, 4)
    .map((x) => ({ field: x.field as SortField, dir: x.dir === 'desc' ? ('desc' as const) : ('asc' as const) }))
  const columns = Array.isArray(r.columns)
    ? r.columns
        .map((x) => (typeof x === 'object' && x ? (x as Record<string, unknown>) : {}))
        .filter((x) => okField(x.key, TABLE_COLUMNS))
        .slice(0, 40)
        .map((x) => ({ key: x.key as TableColumnKey, width: typeof x.width === 'number' && x.width >= 60 && x.width <= 800 ? Math.round(x.width) : 140, ...(x.hidden === true ? { hidden: true } : {}) }))
    : undefined
  return {
    id: r.id,
    name: clip(r.name, 30).trim() || TASK_LAYOUT_LABEL[layout],
    layout,
    scope,
    filter: f && 'items' in f ? f : f ? { op: 'and', items: [f] } : EMPTY_FILTER,
    sort,
    groupBy: okField(r.groupBy, GROUP_FIELDS) ? (r.groupBy as GroupField) : 'none',
    boardBy: r.boardBy === 'group' ? 'group' : 'status',
    ...(columns?.length ? { columns } : {}),
    calendarMode: r.calendarMode === 'week' ? 'week' : 'month',
    timelineScale: r.timelineScale === 'day' || r.timelineScale === 'month' ? r.timelineScale : 'week',
    showDone: r.showDone === true,
    showSubtasks: r.showSubtasks !== false,
  }
}

export function cleanTaskViews(raw: unknown): TaskViewSpec[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: TaskViewSpec[] = []
  for (const x of raw) {
    const v = cleanTaskView(x)
    if (!v || seen.has(v.id)) continue
    seen.add(v.id)
    out.push(v)
    if (out.length >= 30) break
  }
  return out
}

export const scopeKey = (s: TaskScope) => (s.kind === 'smart' ? `smart:${s.id}` : s.kind === 'project' ? `project:${s.ref}${s.section ? `/${s.section}` : ''}` : `tag:${s.tag.toLowerCase()}`)

export function parseScopeKey(k: string | null | undefined): TaskScope | undefined {
  if (!k) return undefined
  const [kind, rest = ''] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)]
  if (kind === 'smart') return cleanScope({ kind, id: rest })
  if (kind === 'project') {
    const [ref, section] = rest.split('/')
    return cleanScope({ kind, ref, section })
  }
  if (kind === 'tag') return cleanScope({ kind, tag: rest })
  return undefined
}

// ---------- Todoist 式筛选语法 ----------

/**
 * 支持：`today` `overdue` `tomorrow` `7天`/`next 7 days` `无日期`/`no date`、`p0`–`p3`、`#标签`、`@me`/`@bot_x`/`@名字`、
 * `项目:名字`/`project:名字`、`状态:进行中`/`status:doing`、`!条件` 取反；`&` 与、`|` 或（与优先）；其余词当搜索文字。
 */
export interface FilterResolver {
  assignee?: (name: string) => string | undefined
  project?: (name: string) => string | undefined
}

const DUE_WORDS: Record<string, string> = {
  today: 'today', 今天: 'today', overdue: 'overdue', 逾期: 'overdue', 已逾期: 'overdue', tomorrow: 'tomorrow', 明天: 'tomorrow',
  '7天': 'next7', '7 days': 'next7', 'next 7 days': 'next7', 未来7天: 'next7', 本周: 'week', week: 'week', 'no date': 'none', 无日期: 'none', 无截止: 'none',
}
const STATUS_WORDS: Record<string, string> = {
  open: 'open', 待开始: 'open', doing: 'doing', 进行中: 'doing', review: 'review', 待确认: 'review', 待你确认: 'review', blocked: 'blocked', 受阻: 'blocked',
  done: 'done', 已完成: 'done', 完成: 'done', cancelled: 'cancelled', 已取消: 'cancelled', unknown: 'unknown', 待对账: 'unknown',
}

function parseAtom(raw: string, r: FilterResolver): FilterCond | undefined {
  let s = raw.trim()
  let neg = false
  if (s.startsWith('!')) {
    neg = true
    s = s.slice(1).trim()
  }
  if (!s) return undefined
  const op = neg ? 'not_in' : 'in'
  const lower = s.toLowerCase()
  if (DUE_WORDS[lower]) return DUE_WORDS[lower] === 'none' ? { field: 'due', op: neg ? 'not_empty' : 'empty', values: [] } : { field: 'due', op, values: [DUE_WORDS[lower]!] }
  if (/^p[0-3]$/.test(lower)) return { field: 'priority', op, values: [lower] }
  if (s.startsWith('#') && s.length > 1) return { field: 'tag', op, values: [s.slice(1)] }
  if (s.startsWith('@') && s.length > 1) {
    const name = s.slice(1)
    const key = name === 'me' || name === '我' ? 'me' : /^(bot|team):/.test(name) ? name : name.startsWith('bot_') ? `bot:${name}` : name.startsWith('team_') ? `team:${name}` : r.assignee?.(name)
    return key ? { field: 'assignee', op, values: [key] } : undefined
  }
  const kv = /^(项目|project|状态|status|标签|tag)[:：](.+)$/i.exec(s)
  if (kv) {
    const k = kv[1]!.toLowerCase()
    const v = kv[2]!.trim()
    if (k === '项目' || k === 'project') {
      const ref = v === '收件箱' || v === 'inbox' ? undefined : (r.project?.(v) ?? (v.startsWith('prj_') ? v : undefined))
      if (v === '收件箱' || v === 'inbox') return { field: 'project', op: neg ? 'not_empty' : 'empty', values: [] }
      return ref ? { field: 'project', op, values: [ref] } : undefined
    }
    if (k === '状态' || k === 'status') return STATUS_WORDS[v.toLowerCase()] ? { field: 'status', op, values: [STATUS_WORDS[v.toLowerCase()]!] } : undefined
    return { field: 'tag', op, values: [v] }
  }
  return neg ? undefined : { field: 'text', op: 'contains', values: [s] }
}

/** 解析失败的词返回在 errors 里；能解析的部分照常生效 */
export function parseFilterQuery(q: string, r: FilterResolver = {}): { filter: FilterGroup; errors: string[] } {
  const errors: string[] = []
  const ors = q.split('|').map((x) => x.trim()).filter(Boolean)
  const groups: FilterGroup[] = []
  for (const part of ors) {
    const items: FilterCond[] = []
    for (const atom of part.split('&').map((x) => x.trim()).filter(Boolean)) {
      const c = parseAtom(atom, r)
      if (c) items.push(c)
      else errors.push(atom)
    }
    if (items.length) groups.push({ op: 'and', items })
  }
  if (groups.length <= 1) return { filter: groups[0] ?? EMPTY_FILTER, errors }
  return { filter: { op: 'or', items: groups }, errors }
}

const DUE_OUT: Record<string, string> = { today: 'today', overdue: 'overdue', tomorrow: 'tomorrow', next7: '7天', week: '本周', later: 'later' }

function condToQuery(c: FilterCond, names: { assignee?: (k: string) => string; project?: (ref: string) => string }): string[] {
  const neg = c.op === 'not_in' ? '!' : ''
  switch (c.field) {
    case 'due':
      if (c.op === 'empty') return ['无日期']
      if (c.op === 'not_empty') return ['!无日期']
      return c.values.map((v) => `${neg}${DUE_OUT[v] ?? v}`)
    case 'priority':
      return c.values.map((v) => `${neg}${v}`)
    case 'tag':
      return c.values.map((v) => `${neg}#${v}`)
    case 'assignee':
      return c.values.map((v) => `${neg}@${v === 'me' ? 'me' : v.replace(/^(bot|team):/, '')}`)
    case 'project':
      if (c.op === 'empty') return ['项目:收件箱']
      return c.values.map((v) => `${neg}项目:${names.project?.(v) ?? v}`)
    case 'status':
      return c.values.map((v) => `${neg}状态:${STATUS_GROUP_LABEL[v] ?? v}`)
    case 'text':
      return c.values
    default:
      return []
  }
}

/** FilterGroup → 语法串（只覆盖语法能表达的部分；多值 in 展开为 |） */
export function filterToQuery(f: FilterGroup, names: { assignee?: (k: string) => string; project?: (ref: string) => string } = {}): string {
  const one = (g: FilterGroup | FilterCond): string => {
    if (!isGroup(g)) {
      const parts = condToQuery(g, names)
      return parts.length > 1 && g.op === 'in' ? parts.join(' | ') : parts.join(' & ')
    }
    return g.items.map(one).filter(Boolean).join(g.op === 'and' ? ' & ' : ' | ')
  }
  return one(f)
}

export function filterCount(f: FilterGroup): number {
  return f.items.reduce((n, x) => n + (isGroup(x) ? filterCount(x) : 1), 0)
}

// ---------- 日历 / 日程 ----------

export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export function parseDayKey(k: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k)
  if (!m) return undefined
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  // 2026-13-40 这类越界日期会被 Date 进位成别的日子：要求年月日原样对得上
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : undefined
}

export interface CalendarDay {
  key: string
  date: Date
  inRange: boolean
  isToday: boolean
  weekend: boolean
}

/** 月视图：从包含 1 号那周的周一开始，铺满 6 周；周视图：anchor 所在周一起 7 天 */
export function calendarDays(anchor: Date, mode: 'month' | 'week', now = new Date()): CalendarDay[] {
  const monday = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7))
  const first = mode === 'month' ? monday(new Date(anchor.getFullYear(), anchor.getMonth(), 1)) : monday(anchor)
  const n = mode === 'month' ? 42 : 7
  const today = dayKey(now)
  return Array.from({ length: n }, (_, i) => {
    const date = addDays(first, i)
    return { key: dayKey(date), date, inRange: mode === 'week' || date.getMonth() === anchor.getMonth(), isToday: dayKey(date) === today, weekend: date.getDay() === 0 || date.getDay() === 6 }
  })
}

/** 按截止日（本地日期）归到某天；没截止的放 unscheduled */
export function todosByDay(todos: TodoItem[]): { byDay: Map<string, TodoItem[]>; unscheduled: TodoItem[] } {
  const byDay = new Map<string, TodoItem[]>()
  const unscheduled: TodoItem[] = []
  for (const t of todos) {
    const d = t.due_at ? new Date(t.due_at) : undefined
    if (!d || Number.isNaN(d.getTime())) {
      unscheduled.push(t)
      continue
    }
    const k = dayKey(d)
    byDay.set(k, [...(byDay.get(k) ?? []), t])
  }
  return { byDay, unscheduled }
}

/** 拖到某天：保留原来的时刻；原来没截止就定在当天 18:00；开始日期一起平移 */
export function dropOnDay(t: TodoItem, key: string, hour?: number): { due_at: string; start_at?: string } | undefined {
  const day = parseDayKey(key)
  if (!day) return undefined
  const prev = t.due_at ? new Date(t.due_at) : undefined
  const ok = prev && !Number.isNaN(prev.getTime())
  const due = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour ?? (ok ? prev!.getHours() : 18), hour !== undefined ? 0 : ok ? prev!.getMinutes() : 0)
  if (ok && hour === undefined && dayKey(prev!) === key) return undefined
  const out: { due_at: string; start_at?: string } = { due_at: due.toISOString() }
  if (t.start_at && ok) {
    const s = new Date(t.start_at)
    if (!Number.isNaN(s.getTime())) out.start_at = new Date(s.getTime() + (due.getTime() - prev!.getTime())).toISOString()
  }
  return out
}

export interface AgendaSection {
  key: string
  label: string
  /** 可放下：overdue 不行 */
  droppable: boolean
  items: TodoItem[]
}

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 日程：已逾期 + 接下来 N 天（每天一段，空天也出现，方便拖进去） */
export function agendaSections(todos: TodoItem[], days: number, now = new Date()): AgendaSection[] {
  const today = startOfDay(now)
  const live = todos.filter((t) => laneOf(t) !== 'closed' || t.due_at)
  const overdue = live.filter((t) => dueMatches(t, 'overdue', now))
  const { byDay } = todosByDay(live)
  const out: AgendaSection[] = []
  if (overdue.length) out.push({ key: 'overdue', label: '已逾期', droppable: false, items: overdue })
  for (let i = 0; i < days; i++) {
    const d = addDays(today, i)
    const k = dayKey(d)
    const rel = i === 0 ? '今天' : i === 1 ? '明天' : WEEKDAY[d.getDay()]!
    out.push({ key: k, label: `${d.getMonth() + 1}月${d.getDate()}日 · ${rel}`, droppable: true, items: byDay.get(k) ?? [] })
  }
  return out
}

// ---------- 时间线 ----------

export interface TimelineBar {
  todo: TodoItem
  start: number
  end: number
  /** 开始日期是推出来的（没填 start_at） */
  inferredStart: boolean
}

export function timelineBar(t: TodoItem): TimelineBar | undefined {
  const due = t.due_at ? Date.parse(t.due_at) : Number.NaN
  const st = t.start_at ? Date.parse(t.start_at) : Number.NaN
  if (Number.isNaN(due) && Number.isNaN(st)) return undefined
  const start = Number.isNaN(st) ? due - DAY : st
  const end = Number.isNaN(due) ? st + DAY : Math.max(due, start + DAY / 24)
  return { todo: t, start, end, inferredStart: Number.isNaN(st) }
}

export function timelineRange(bars: TimelineBar[], scale: 'day' | 'week' | 'month', now = new Date()): { from: Date; to: Date; dayWidth: number } {
  const pad = scale === 'day' ? 3 : scale === 'week' ? 7 : 21
  const today = startOfDay(now).getTime()
  const lo = Math.min(today, ...bars.map((b) => b.start))
  const hi = Math.max(today + DAY, ...bars.map((b) => b.end))
  const from = addDays(startOfDay(new Date(lo)), -pad)
  const to = addDays(startOfDay(new Date(hi)), pad + 1)
  return { from, to, dayWidth: scale === 'day' ? 96 : scale === 'week' ? 36 : 12 }
}

/** 拖动整条：start/due 一起平移 deltaDays；拖两端：只改一端，至少保留 1 小时 */
export function shiftBar(t: TodoItem, edge: 'move' | 'start' | 'end', deltaDays: number): { start_at?: string; due_at?: string } | undefined {
  const bar = timelineBar(t)
  if (!bar || !deltaDays) return undefined
  const d = Math.round(deltaDays) * DAY
  if (!d) return undefined
  const iso = (n: number) => new Date(n).toISOString()
  if (edge === 'move') return { start_at: iso(bar.start + d), due_at: iso(bar.end + d) }
  if (edge === 'start') {
    const s = Math.min(bar.start + d, bar.end - DAY / 24)
    return { start_at: iso(s) }
  }
  const e = Math.max(bar.end + d, bar.start + DAY / 24)
  return { due_at: iso(e), ...(bar.inferredStart ? { start_at: iso(bar.start) } : {}) }
}

// ---------- 状态值（给表格 / 筛选器用） ----------

export const FILTER_STATUS_VALUES = ['open', 'doing', 'review', 'blocked', 'unknown', 'done', 'cancelled'] as const
export type FilterStatusValue = (typeof FILTER_STATUS_VALUES)[number]
export const statusLabel = (v: string) => STATUS_GROUP_LABEL[v] ?? v
export const ALL_TODO_STATUSES = TODO_STATUSES

// ---------- 统一落点：侧栏项目 / 分区 / 智能清单 / 标签、视图分组、日历某天 ----------

/**
 * 落点键：`project:<ref>`、`section:<prj>/<sec>`、`smart:inbox|today`、`tag:<名>`、`day:<YYYY-MM-DD>`、`group:<字段>:<键>`。
 * 返回要写的 patch，或不能放的原因（界面显示原因，不写入）。Bot 落点不走这里（派发有自己的确认）。
 */
export type TaskDropResult = { patch: Record<string, unknown> } | { reason: string }

export function taskDropPatch(t: TodoItem, key: string, ctx: { projects: TodoProject[]; now?: Date }): TaskDropResult {
  const i = key.indexOf(':')
  const kind = key.slice(0, i)
  const rest = key.slice(i + 1)
  const same = { reason: '已经在这里了' }
  if (kind === 'project') {
    if (!ctx.projects.some((p) => p.project_ref === rest)) return { reason: '项目不存在' }
    return t.project_ref === rest ? same : { patch: { project_ref: rest, section_ref: null } }
  }
  if (kind === 'section') {
    const [prj, sec] = rest.split('/')
    const p = ctx.projects.find((x) => x.project_ref === prj)
    if (!p || !p.sections.some((s) => s.section_ref === sec)) return { reason: '分区不存在' }
    return t.project_ref === prj && t.section_ref === sec ? same : { patch: { project_ref: prj, section_ref: sec } }
  }
  if (kind === 'smart') {
    if (rest === 'inbox') return t.project_ref ? { patch: { project_ref: null, section_ref: null } } : same
    if (rest === 'today') {
      const p = dropOnDay(t, dayKey(ctx.now ?? new Date()))
      return p ? { patch: p } : same
    }
    return { reason: '这里不能放' }
  }
  if (kind === 'tag') {
    if (t.tags.some((x) => x.toLowerCase() === rest.toLowerCase())) return same
    if (t.tags.length >= TODO_TAG_MAX) return { reason: `标签已满 ${TODO_TAG_MAX} 个` }
    return { patch: { tags: [...t.tags, rest] } }
  }
  if (kind === 'day') {
    const p = dropOnDay(t, rest)
    return p ? { patch: p } : same
  }
  if (kind === 'group') {
    const j = rest.lastIndexOf(':')
    const field = rest.slice(0, j) as GroupField
    const gk = rest.slice(j + 1)
    if (field === 'status' || field === 'due' || field === 'tag') return { reason: field === 'status' ? '状态请用看板或「完成 / 开工」改' : '按这个分组不能拖动改值' }
    const proj = field === 'section' ? ctx.projects.find((p) => p.project_ref === t.project_ref) : undefined
    if (field === 'section' && !proj) return { reason: '先把任务放进项目，才能分区' }
    const patch = groupDropPatch(field, gk, proj)
    if (!patch) return { reason: '这里不能放' }
    const unchanged = Object.entries(patch).every(([k, v]) => {
      const cur = (t as unknown as Record<string, unknown>)[k]
      if (k === 'assignee') return assigneeKey(t) === (v === null ? 'none' : (v as { kind: string; ref?: string }).kind === 'me' ? 'me' : `${(v as { kind: string }).kind}:${(v as { ref: string }).ref}`)
      return (cur ?? null) === v
    })
    return unchanged ? same : { patch }
  }
  return { reason: '这里不能放' }
}

// ---------- 一句话描述视图（本机关键词理解；助手通道也返回同一形状） ----------

const LAYOUT_WORDS: [RegExp, TaskLayout][] = [
  [/表格|table/i, 'table'],
  [/看板|board|kanban/i, 'board'],
  [/时间线|甘特|timeline|gantt/i, 'timeline'],
  [/日历|calendar/i, 'calendar'],
  [/日程|agenda/i, 'agenda'],
  [/列表|list/i, 'list'],
]
const FIELD_WORDS: [RegExp, Exclude<GroupField, `prop:${string}`> & Exclude<SortField, `prop:${string}`>][] = [
  [/优先级|priority/i, 'priority'],
  [/状态|status/i, 'status'],
  [/截止|日期|due/i, 'due'],
]
const GROUP_ONLY: [RegExp, GroupField][] = [
  [/负责人|指派|assignee|谁/i, 'assignee'],
  [/项目|project/i, 'project'],
  [/分区|section/i, 'section'],
  [/标签|tag/i, 'tag'],
]
const PRIORITY_WORDS: [RegExp, string[]][] = [
  [/紧急|urgent|p0/i, ['p0']],
  [/高优先级|高优|重要|high/i, ['p0', 'p1']],
  [/p1/i, ['p1']],
  [/p2|普通/i, ['p2']],
  [/p3|低优先级|不急/i, ['p3']],
]

export interface DescribeNames {
  assignees: { key: string; name: string }[]
  projects: { ref: string; name: string }[]
  tags: string[]
}

/**
 * 把一句话粗略翻成视图规则（筛选语法 + 布局 / 分组 / 排序）。不认识的词不会变成搜索文字——
 * 只取能确定的部分，并在 note 里说清楚理解成了什么。
 */
export function describeView(text: string, names: DescribeNames): TodoViewProposal {
  const s = text.trim()
  const atoms: string[] = []
  const got: string[] = []
  const layout = LAYOUT_WORDS.find(([re]) => re.test(s))?.[1]
  if (layout) got.push(`${TASK_LAYOUT_LABEL[layout]}布局`)

  let group_by: TodoViewProposal['group_by']
  let sort_by: TodoViewProposal['sort_by']
  let sort_dir: 'asc' | 'desc' = 'asc'
  for (const m of s.matchAll(/按(?:照)?\s*([^\s，,。、]{1,6}?)\s*(分组|分|排序|排)/g)) {
    const word = m[1]!
    const isSort = m[2]!.startsWith('排')
    const f = FIELD_WORDS.find(([re]) => re.test(word))?.[1] ?? (isSort ? undefined : GROUP_ONLY.find(([re]) => re.test(word))?.[1])
    if (!f) continue
    if (isSort && (f === 'priority' || f === 'status' || f === 'due')) {
      sort_by = f
      if (/倒序|降序|最晚|desc/i.test(s)) sort_dir = 'desc'
      got.push(`按${GROUP_LABEL[f]}排序`)
    } else if (!isSort) {
      group_by = f as TodoViewProposal['group_by']
      got.push(`按${GROUP_LABEL[f as keyof typeof GROUP_LABEL]}分组`)
    }
  }
  if (!sort_by && /最近|快到期|先到期/.test(s)) {
    sort_by = 'due'
    got.push('截止近的在前')
  }

  for (const [w, k] of Object.entries(DUE_WORDS)) {
    if (/^[a-z ]+$/i.test(w) ? new RegExp(`\\b${w}\\b`, 'i').test(s) : s.includes(w)) {
      atoms.push(k === 'none' ? '无日期' : (DUE_OUT[k] ?? k))
      got.push(w)
      break
    }
  }
  for (const [re, ps] of PRIORITY_WORDS) {
    if (re.test(s)) {
      atoms.push(ps.length > 1 ? `(${ps.join(' | ')})` : ps[0]!)
      got.push(ps.map((p) => p.toUpperCase()).join('/'))
      break
    }
  }
  let show_done = /(包括|显示|含|带上?)已?完成|已完成的也/.test(s) ? true : undefined
  for (const [w, k] of Object.entries(STATUS_WORDS)) {
    if (w.length < 2 || /^[a-z]+$/.test(w) || !s.includes(w) || w === '完成' || (show_done && k === 'done')) continue
    atoms.push(`状态:${k}`)
    got.push(w)
    // 只看已完成 / 已取消：视图要显示已结束的
    if (k === 'done' || k === 'cancelled') show_done = true
    break
  }
  if (/我的|我负责|给我|分给我|assigned to me/i.test(s)) {
    atoms.push('@me')
    got.push('分给我')
  }
  for (const a of names.assignees) {
    // 全名或名字的第一个词（「Hermes 个人事务总管」说成「Hermes」）
    const alias = [a.name, a.name.split(/\s+/)[0] ?? ''].find((n) => n.length >= 2 && s.includes(n))
    if (alias) {
      atoms.push(`@${a.key.replace(/^(bot|team):/, '')}`)
      got.push(alias)
    }
  }
  for (const p of names.projects) {
    if (p.name.length >= 2 && s.includes(p.name)) {
      atoms.push(`项目:${p.name}`)
      got.push(`项目 ${p.name}`)
    }
  }
  if (/收件箱|inbox/i.test(s)) {
    atoms.push('项目:收件箱')
    got.push('收件箱')
  }
  for (const m of s.matchAll(/#([^\s#，,。&|]{1,24})/g)) {
    atoms.push(`#${m[1]}`)
    got.push(`#${m[1]}`)
  }
  for (const t of names.tags) {
    if (t.length >= 2 && s.includes(t) && !atoms.includes(`#${t}`)) {
      atoms.push(`#${t}`)
      got.push(`#${t}`)
    }
  }
  if (show_done && !got.includes('已完成')) got.push('包括已完成')

  // 「(p0 | p1)」这类括号语法当前解析器不认：拆成多段或
  const prio = atoms.find((a) => a.startsWith('('))
  const rest = atoms.filter((a) => a !== prio)
  const query = prio ? prio.slice(1, -1).split(' | ').map((p) => [p, ...rest].join(' & ')).join(' | ') : rest.join(' & ')
  const name = s.replace(/[。.!！]+$/, '').slice(0, 20) || '新视图'
  return {
    name,
    query,
    ...(layout ? { layout } : {}),
    ...(group_by ? { group_by } : {}),
    ...(sort_by ? { sort_by, sort_dir } : {}),
    ...(show_done ? { show_done } : {}),
    note: got.length ? `理解成：${got.join('、')}` : '没认出筛选条件，可以用 #标签、p1、今天、@Bot 名字、按优先级分组 这样的说法',
  }
}
