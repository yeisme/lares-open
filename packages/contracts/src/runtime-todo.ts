// ---------- assistant.runtime.v1 / assistant.todo.v1 / assistant.connector.v1 ----------
// 由控制面生产，客户端只投影；未知枚举一律 fail-closed。

import { cleanTags } from './agents-audit'

const rec = (raw: unknown): Record<string, unknown> => (typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {})
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const pick = <T extends string>(allowed: readonly T[], raw: unknown, fallback: T): T =>
  typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback

export const RUNTIME_KINDS = ['pa_native', 'herdr_core', 'codex', 'claude_code', 'fake'] as const
// Historical usage and label consumers can still type old rows. Runtime selection uses RUNTIME_KINDS.
export type RuntimeKind = (typeof RUNTIME_KINDS)[number] | 'hermes' | 'unsupported'
export const RUNTIME_STATES = ['ready', 'disabled', 'not_installed', 'error', 'unknown'] as const
export type RuntimeState = (typeof RUNTIME_STATES)[number]

/** 与 ACP AvailableCommand 同形：name / description / input.hint；scope 决定由谁执行 */
export interface SlashCommandItem {
  name: string
  description: string
  hint?: string
  scope: 'client' | 'control_plane' | 'runtime'
  runtime_ref?: string
  danger: boolean
}

export interface RuntimeItem {
  schema: 'assistant.runtime.v1'
  runtime_ref: string
  kind: RuntimeKind
  display_name: string
  state: RuntimeState
  detail?: string
  available_commands: SlashCommandItem[]
  updated_at: string
}

export function normalizeSlashCommand(raw: unknown): SlashCommandItem | undefined {
  const c = rec(raw)
  const name = str(c.name)
  if (!name || !/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(name)) return undefined
  const scope = pick(['client', 'control_plane', 'runtime'] as const, c.scope, 'runtime')
  return {
    name,
    description: String(c.description ?? '').slice(0, 120),
    hint: str(rec(c.input).hint)?.slice(0, 60),
    scope,
    runtime_ref: str(c.runtime_ref),
    danger: c.danger === true,
  }
}

const commands = (raw: unknown) =>
  Array.isArray(raw) ? raw.map(normalizeSlashCommand).filter((c): c is SlashCommandItem => Boolean(c)) : []

export function normalizeRuntime(raw: unknown): RuntimeItem {
  const r = rec(raw)
  const kind = (RUNTIME_KINDS as readonly string[]).includes(String(r.kind)) ? (r.kind as RuntimeKind) : 'unsupported'
  // 未知状态与未知种类都按不可用（unknown）处理，不展示命令
  const state = kind === 'unsupported' ? 'unknown' : pick(RUNTIME_STATES, r.state, 'unknown')
  return {
    schema: 'assistant.runtime.v1',
    runtime_ref: String(r.runtime_ref ?? ''),
    kind,
    display_name: String(r.display_name ?? r.runtime_ref ?? '').slice(0, 40),
    state,
    detail: str(r.detail)?.slice(0, 200),
    available_commands: kind !== 'unsupported' && (state === 'ready' || state === 'unknown') ? commands(r.available_commands) : [],
    updated_at: String(r.updated_at ?? ''),
  }
}

export interface ThreadCommandsItem {
  thread: { kind: 'bot' | 'team'; ref: string }
  runtime_ref: string
  commands: SlashCommandItem[]
}

export function normalizeThreadCommands(raw: unknown): ThreadCommandsItem {
  const r = rec(raw)
  const t = rec(r.thread)
  return {
    thread: { kind: t.kind === 'team' ? 'team' : 'bot', ref: String(t.ref ?? '') },
    runtime_ref: String(r.runtime_ref ?? ''),
    commands: commands(r.commands),
  }
}

export const COMMAND_STATUSES = ['accepted', 'done', 'rejected', 'unknown'] as const
/** 未知取值按 unknown 处理：只能对账 */
export type CommandStatus = (typeof COMMAND_STATUSES)[number]

export const parseCommandStatus = (raw: unknown): CommandStatus => pick(COMMAND_STATUSES, raw, 'unknown')

// ---------- 待办 ----------

export const TODO_STATUSES = ['open', 'doing', 'blocked', 'done', 'cancelled', 'unknown'] as const
export type TodoStatus = (typeof TODO_STATUSES)[number]
export const TODO_PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const
export type TodoPriority = (typeof TODO_PRIORITIES)[number]
export type TodoKind = 'task' | 'note'
export type TodoAssignee = { kind: 'bot' | 'team' | 'me'; ref?: string }
export const TODO_DRAFT_STATUSES = ['pending_confirm', 'confirmed', 'discarded'] as const
export type TodoDraftStatus = (typeof TODO_DRAFT_STATUSES)[number]

export interface TodoCommentItem {
  comment_ref: string
  author_kind: 'user' | 'bot' | 'system'
  author_ref?: string
  body: string
  created_at: string
  run_ref?: string
}

export interface TaskUsageRollup {
  total_tokens: number | null
  prompt_tokens: number | null
  completion_tokens: number | null
  cost_minor: number | null
  currency?: string
  model_ref?: string
  run_count: number
  with_subtasks?: {
    total_tokens: number | null
    cost_minor: number | null
    task_count: number
  }
}

/** 待办完成 ≠ 目标完成；review_needed 只表示「本次结束，等你确认」 */
export interface TodoItem {
  schema: 'assistant.todo.v1'
  todo_ref: string
  kind: TodoKind
  title: string
  body?: string
  body_redacted: boolean
  status: TodoStatus
  priority: TodoPriority
  due_at?: string
  assignee?: TodoAssignee
  goal_ref?: string
  run_ref?: string
  review_needed: boolean
  status_note?: string
  artifact_refs: string[]
  blocked_by: string[]
  board_pos?: { x: number; y: number; lane?: string }
  /** 同列内排序键（越小越靠前）；缺省排在有 rank 的之后 */
  rank?: number
  /** assistant.agents_audit.v1（todo_tags）：最多 8 个，每个 1–24 字符，大小写不敏感去重 */
  tags: string[]
  /** assistant.todo_project.v1（todo_projects）：所属项目与分区；缺省=收件箱 */
  project_ref?: string
  section_ref?: string
  /** todo_subtasks：父任务，只允许一层 */
  parent_ref?: string
  /** todo_schedule：时间线起点；due_at 是终点 */
  start_at?: string
  /** todo_props：项目自定义属性值，键对应 TodoProject.prop_defs */
  props?: TodoProps
  draft_status?: TodoDraftStatus
  use_worktree?: boolean
  worktree_branch?: string
  acceptance_criteria?: string
  comments?: TodoCommentItem[]
  usage_rollup?: TaskUsageRollup
  source: 'manual' | 'bot' | 'connector'
  connector_ref?: string
  revision: number
  created_at: string
  updated_at: string
}

export type TodoPropValue = string | number | boolean
export type TodoProps = Record<string, TodoPropValue>
export const TODO_PROP_MAX = 20
const PROP_KEY = /^[a-z][a-z0-9_]{0,23}$/

export function cleanProps(raw: unknown): TodoProps | undefined {
  const r = rec(raw)
  const out: TodoProps = {}
  let n = 0
  for (const [k, v] of Object.entries(r)) {
    if (n >= TODO_PROP_MAX || !PROP_KEY.test(k)) continue
    if (typeof v === 'string') out[k] = v.slice(0, 200)
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    else if (typeof v === 'boolean') out[k] = v
    else continue
    n++
  }
  return n ? out : undefined
}

const strings = (raw: unknown, max = 50) => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, max) : [])
const nullableNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function normalizeTodoComment(raw: unknown): TodoCommentItem | undefined {
  const c = rec(raw)
  const comment_ref = str(c.comment_ref)
  const body = str(c.body)?.slice(0, 2000)
  const created_at = str(c.created_at)
  if (!comment_ref || !body || !created_at) return undefined
  return {
    comment_ref,
    author_kind: pick(['user', 'bot', 'system'] as const, c.author_kind, 'user'),
    ...(str(c.author_ref) ? { author_ref: String(c.author_ref) } : {}),
    body,
    created_at,
    ...(str(c.run_ref) ? { run_ref: String(c.run_ref) } : {}),
  }
}

function normalizeTaskUsageRollup(raw: unknown): TaskUsageRollup | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const u = rec(raw)
  const sub = typeof u.with_subtasks === 'object' && u.with_subtasks !== null ? rec(u.with_subtasks) : undefined
  return {
    total_tokens: nullableNum(u.total_tokens),
    prompt_tokens: nullableNum(u.prompt_tokens),
    completion_tokens: nullableNum(u.completion_tokens),
    cost_minor: nullableNum(u.cost_minor),
    ...(str(u.currency) ? { currency: String(u.currency) } : {}),
    ...(str(u.model_ref) ? { model_ref: String(u.model_ref) } : {}),
    run_count: typeof u.run_count === 'number' && Number.isFinite(u.run_count) && u.run_count >= 0 ? Math.floor(u.run_count) : 0,
    ...(sub
      ? {
          with_subtasks: {
            total_tokens: nullableNum(sub.total_tokens),
            cost_minor: nullableNum(sub.cost_minor),
            task_count: typeof sub.task_count === 'number' && Number.isFinite(sub.task_count) && sub.task_count >= 0 ? Math.floor(sub.task_count) : 0,
          },
        }
      : {}),
  }
}

export function normalizeTodo(raw: unknown): TodoItem {
  const t = rec(raw)
  const a = rec(t.assignee)
  const assigneeKind = pick(['bot', 'team', 'me'] as const, a.kind, 'me')
  const pos = rec(t.board_pos)
  const x = Number(pos.x)
  const y = Number(pos.y)
  const draftStatus = (TODO_DRAFT_STATUSES as readonly string[]).includes(String(t.draft_status))
    ? (t.draft_status as TodoDraftStatus)
    : undefined
  const comments = Array.isArray(t.comments)
    ? t.comments.map(normalizeTodoComment).filter((c): c is TodoCommentItem => Boolean(c)).slice(0, 100)
    : undefined
  const usageRollup = normalizeTaskUsageRollup(t.usage_rollup)
  return {
    schema: 'assistant.todo.v1',
    todo_ref: String(t.todo_ref ?? ''),
    kind: t.kind === 'note' ? 'note' : 'task',
    title: String(t.title ?? '').slice(0, 200),
    body: str(t.body)?.slice(0, 4000),
    body_redacted: t.body_redacted === true,
    status: pick(TODO_STATUSES, t.status, 'unknown'),
    priority: pick(TODO_PRIORITIES, t.priority, 'p2'),
    due_at: str(t.due_at),
    assignee: t.assignee ? { kind: assigneeKind, ...(assigneeKind !== 'me' && str(a.ref) ? { ref: String(a.ref) } : {}) } : undefined,
    goal_ref: str(t.goal_ref),
    run_ref: str(t.run_ref),
    review_needed: t.review_needed === true,
    status_note: str(t.status_note)?.slice(0, 200),
    artifact_refs: strings(t.artifact_refs, 20),
    blocked_by: strings(t.blocked_by),
    board_pos: Number.isFinite(x) && Number.isFinite(y) && t.board_pos ? { x, y, ...(str(pos.lane) ? { lane: String(pos.lane) } : {}) } : undefined,
    ...(typeof t.rank === 'number' && Number.isFinite(t.rank) ? { rank: t.rank } : {}),
    tags: cleanTags(t.tags),
    ...(str(t.project_ref) ? { project_ref: String(t.project_ref) } : {}),
    ...(str(t.project_ref) && str(t.section_ref) ? { section_ref: String(t.section_ref) } : {}),
    ...(str(t.parent_ref) && t.parent_ref !== t.todo_ref ? { parent_ref: String(t.parent_ref) } : {}),
    ...(str(t.start_at) ? { start_at: String(t.start_at) } : {}),
    ...(cleanProps(t.props) ? { props: cleanProps(t.props) } : {}),
    ...(draftStatus ? { draft_status: draftStatus } : {}),
    ...(typeof t.use_worktree === 'boolean' ? { use_worktree: t.use_worktree } : {}),
    ...(str(t.worktree_branch) ? { worktree_branch: String(t.worktree_branch).slice(0, 120) } : {}),
    ...(str(t.acceptance_criteria) ? { acceptance_criteria: String(t.acceptance_criteria).slice(0, 2000) } : {}),
    ...(comments ? { comments } : {}),
    ...(usageRollup ? { usage_rollup: usageRollup } : {}),
    source: pick(['manual', 'bot', 'connector'] as const, t.source, 'manual'),
    connector_ref: str(t.connector_ref),
    revision: Number.isFinite(Number(t.revision)) ? Number(t.revision) : 0,
    created_at: String(t.created_at ?? ''),
    updated_at: String(t.updated_at ?? ''),
  }
}

export type TodoAction = 'start' | 'done' | 'reopen' | 'cancel'
/** 与控制面状态表一致；unknown 不允许任何普通动作，只能对账 */
export const TODO_ACTION_FROM: Record<TodoAction, readonly TodoStatus[]> = {
  start: ['open', 'blocked'],
  done: ['open', 'doing', 'blocked'],
  reopen: ['done', 'cancelled'],
  cancel: ['open', 'doing', 'blocked'],
}

// ---------- 任务项目（assistant.todo_project.v1） ----------

export const PROJECT_COLORS = ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const
export type ProjectColor = (typeof PROJECT_COLORS)[number]
export const PROP_TYPES = ['text', 'number', 'select', 'checkbox', 'date'] as const
export type PropType = (typeof PROP_TYPES)[number]

export interface TodoSection {
  section_ref: string
  name: string
  rank: number
}
export interface TodoPropDef {
  key: string
  label: string
  type: PropType
  /** select 的可选值 */
  options?: string[]
}
export interface TodoProject {
  schema: 'assistant.todo_project.v1'
  project_ref: string
  name: string
  color: ProjectColor
  icon?: string
  parent_ref?: string
  sections: TodoSection[]
  prop_defs: TodoPropDef[]
  archived: boolean
  rank: number
  revision: number
  updated_at: string
}

export function normalizeTodoProject(raw: unknown): TodoProject {
  const p = rec(raw)
  const sections = (Array.isArray(p.sections) ? p.sections : [])
    .map((x) => rec(x))
    .filter((x) => str(x.section_ref) && str(x.name))
    .slice(0, 30)
    .map((x, i) => ({ section_ref: String(x.section_ref), name: String(x.name).slice(0, 40), rank: Number.isFinite(Number(x.rank)) ? Number(x.rank) : i }))
    .sort((a, b) => a.rank - b.rank)
  const seen = new Set<string>()
  const prop_defs: TodoPropDef[] = []
  for (const x of Array.isArray(p.prop_defs) ? p.prop_defs : []) {
    const d = rec(x)
    const key = str(d.key)
    if (!key || !PROP_KEY.test(key) || seen.has(key) || prop_defs.length >= TODO_PROP_MAX) continue
    seen.add(key)
    const type = pick(PROP_TYPES, d.type, 'text')
    const options = type === 'select' ? strings(d.options, 20).map((o) => o.slice(0, 24)) : undefined
    prop_defs.push({ key, label: String(d.label ?? key).slice(0, 24), type, ...(options ? { options } : {}) })
  }
  return {
    schema: 'assistant.todo_project.v1',
    project_ref: String(p.project_ref ?? ''),
    name: String(p.name ?? p.project_ref ?? '').slice(0, 60),
    color: pick(PROJECT_COLORS, p.color, 'slate'),
    icon: str(p.icon)?.slice(0, 4),
    parent_ref: str(p.parent_ref),
    sections,
    prop_defs,
    archived: p.archived === true,
    rank: Number.isFinite(Number(p.rank)) ? Number(p.rank) : 0,
    revision: Number.isFinite(Number(p.revision)) ? Number(p.revision) : 0,
    updated_at: String(p.updated_at ?? ''),
  }
}

/** breakdown 提案：只是建议，不落库；批准后客户端逐条创建子任务 */
export interface TodoBreakdownProposal {
  todo_ref: string
  steps: { title: string; priority: TodoPriority; assignee?: TodoAssignee; due_at?: string }[]
  note?: string
}

export function normalizeBreakdown(raw: unknown): TodoBreakdownProposal {
  const r = rec(raw)
  const steps = (Array.isArray(r.steps) ? r.steps : [])
    .map((x) => rec(x))
    .filter((x) => str(x.title))
    .slice(0, 12)
    .map((x) => {
      const a = rec(x.assignee)
      const kind = pick(['bot', 'team', 'me'] as const, a.kind, 'me')
      return {
        title: String(x.title).slice(0, 200),
        priority: pick(TODO_PRIORITIES, x.priority, 'p2'),
        ...(x.assignee ? { assignee: { kind, ...(kind !== 'me' && str(a.ref) ? { ref: String(a.ref) } : {}) } } : {}),
        ...(str(x.due_at) ? { due_at: String(x.due_at) } : {}),
      }
    })
  return { todo_ref: String(r.todo_ref ?? ''), steps, note: str(r.note)?.slice(0, 200) }
}

/**
 * 「用一句话描述视图」提案：助手把一句话翻成 Todoist 式筛选语法 + 布局 / 分组 / 排序，
 * 客户端用自己的语法解析器落成规则，预览后才保存；不含任务内容。
 */
export const VIEW_PROPOSAL_LAYOUTS = ['list', 'board', 'table', 'agenda', 'calendar', 'timeline', 'plan'] as const
export const VIEW_PROPOSAL_GROUPS = ['none', 'status', 'priority', 'assignee', 'project', 'section', 'due', 'tag'] as const
export const VIEW_PROPOSAL_SORTS = ['manual', 'due', 'priority', 'title', 'status', 'start', 'created', 'updated'] as const
export interface TodoViewProposal {
  name: string
  query: string
  layout?: (typeof VIEW_PROPOSAL_LAYOUTS)[number]
  group_by?: (typeof VIEW_PROPOSAL_GROUPS)[number]
  sort_by?: (typeof VIEW_PROPOSAL_SORTS)[number]
  sort_dir?: 'asc' | 'desc'
  show_done?: boolean
  /** 助手的说明：理解成了什么 / 哪些没懂 */
  note?: string
}

export function normalizeViewProposal(raw: unknown): TodoViewProposal {
  const r = rec(raw)
  const one = <T extends string>(xs: readonly T[], v: unknown): T | undefined => (xs as readonly string[]).includes(String(v)) ? (v as T) : undefined
  const layout = one(VIEW_PROPOSAL_LAYOUTS, r.layout)
  const group = one(VIEW_PROPOSAL_GROUPS, r.group_by)
  const sort = one(VIEW_PROPOSAL_SORTS, r.sort_by)
  return {
    name: (str(r.name) ?? '新视图').slice(0, 40),
    query: (str(r.query) ?? '').slice(0, 400),
    ...(layout ? { layout } : {}),
    ...(group ? { group_by: group } : {}),
    ...(sort ? { sort_by: sort, sort_dir: r.sort_dir === 'desc' ? 'desc' : 'asc' } : {}),
    ...(typeof r.show_done === 'boolean' ? { show_done: r.show_done } : {}),
    ...(str(r.note) ? { note: String(r.note).slice(0, 200) } : {}),
  }
}

// ---------- 连接器 ----------

export const CONNECTOR_STATES = ['connected', 'disconnected', 'not_configured', 'not_installed', 'error', 'unknown'] as const
export type ConnectorState = (typeof CONNECTOR_STATES)[number]
export const CONNECTOR_DRIVERS = [
  'pa_native_feishu',
  'pa_native_wecom',
  'pa_native_dingtalk',
  'pa_native_slack',
  'pa_native_mail_calendar',
  'chrome_relay',
  'mcp_gateway',
  'hermes_gateway',
  'openclaw',
  'webhook',
  'fake',
  /** 预设模板连接器（GitHub / Notion / Telegram 等），需控制面驱动 */
  'preset',
] as const
/** 明确不含 openconnector / @oomol-lab/open-connector；未知驱动一律映射为 unsupported */
export type ConnectorDriver = (typeof CONNECTOR_DRIVERS)[number] | 'unsupported'

export interface ConnectorItem {
  schema: 'assistant.connector.v1'
  connector_ref: string
  platform: string
  display_name: string
  driver: ConnectorDriver
  state: ConnectorState
  detail?: string
  account_label?: string
  last_seen_at?: string
  capabilities: { inbound: boolean; send: boolean; todo_sync: boolean }
  setup_hint?: string
  /** 是从本客户端「新建连接器」登记的，可以在这里移除；控制面自带的连接器不行 */
  removable?: boolean
  updated_at: string
}

export function normalizeConnector(raw: unknown): ConnectorItem {
  const c = rec(raw)
  const caps = rec(c.capabilities)
  const driver = pick([...CONNECTOR_DRIVERS, 'unsupported'] as const, c.driver, 'unsupported')
  const ref = String(c.connector_ref ?? c.id ?? '')
  const rawState = c.state ?? (c.health_state === 'ready' || c.status === 'connected' ? 'ready' : c.health_state === 'disabled' ? 'disabled' : c.health_state === 'unconfigured' || c.status === 'unconfigured' ? 'unconfigured' : c.health_state === 'degraded' || c.health_state === 'rate_limited' || c.health_state === 'unreachable' || c.health_state === 'unauthorized' || c.health_state === 'expired_token' ? 'error' : undefined)
  return {
    schema: 'assistant.connector.v1',
    connector_ref: ref,
    platform: String(c.platform ?? c.kind ?? 'unknown').slice(0, 30),
    display_name: String(c.display_name ?? c.name ?? ref).slice(0, 60),
    driver,
    state: pick(CONNECTOR_STATES, rawState, 'unknown'),
    detail: str(c.detail ?? c.last_error)?.slice(0, 200),
    account_label: str(c.account_label)?.slice(0, 60),
    last_seen_at: str(c.last_seen_at ?? c.last_synced_at),
    // 只有 fake 驱动的 send 才在客户端可用；真实驱动即使声明 send 也不提供发送按钮
    capabilities: { inbound: caps.inbound === true, send: caps.send === true, todo_sync: caps.todo_sync === true },
    setup_hint: str(c.setup_hint)?.slice(0, 120),
    ...(c.removable === true ? { removable: true } : {}),
    updated_at: String(c.updated_at ?? c.last_synced_at ?? ''),
  }
}
