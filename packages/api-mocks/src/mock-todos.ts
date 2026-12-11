import {
  type TodoAction,
  type TodoBreakdownProposal,
  type TodoProject,
  normalizeBreakdown,
  normalizeTodoProject,
  type TodoItem,
  TODO_ACTION_FROM,
  TODO_PRIORITIES,
  TODO_TAG_LEN,
  TODO_TAG_MAX,
  normalizeTodo,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import { type TodoDraft, type TodoProjectDraft, type WorkspacePresetId } from '@pa/api-client/todo-types'

function fail(status: number, code: string, message: string, recovery = 'refresh_snapshot'): never {
  throw new TransportClientError({ code: code as never, message, retryable: false, recovery, correlation_id: `corr_mock_${status}_${code}` })
}

const base = { schema: 'assistant.todo.v1', artifact_refs: [], blocked_by: [] }
const SEED: Record<string, unknown>[] = [
  { ...base, todo_ref: 'todo_weekly_brief', kind: 'task', tags: ['周报', '运维'], title: '整理本周运行复盘周报', body: '汇总 Canary 运行、失败原因与下周计划。', status: 'doing', priority: 'p1', due_at: '2026-11-09T02:00:00Z', assignee: { kind: 'bot', ref: 'bot_hermes_steward' }, goal_ref: 'goal_weekly_ops_01', review_needed: true, status_note: '本次结束，等你确认是否完成。', board_pos: { x: 40, y: 40, lane: 'doing' }, source: 'manual', revision: 3, created_at: '2026-11-07T08:00:00Z', updated_at: '2026-11-08T03:10:00Z' },
  { ...base, todo_ref: 'todo_review_notes', kind: 'task', tags: ['评审', 'Pinax'], title: '核对架构评审纪要的来源', status: 'open', priority: 'p2', assignee: { kind: 'team', ref: 'team_research_cell' }, goal_ref: 'goal_pinax_review_02', board_pos: { x: 300, y: 40, lane: 'open' }, source: 'manual', revision: 1, created_at: '2026-11-08T01:00:00Z', updated_at: '2026-11-08T01:00:00Z' },
  { ...base, todo_ref: 'todo_calendar_conflict', kind: 'task', tags: ['日程'], title: '解决周三下午的日程冲突', status: 'blocked', priority: 'p1', assignee: { kind: 'bot', ref: 'bot_pinax_archivist' }, blocked_by: ['todo_review_notes'], status_note: '等评审纪要核对完再排。', board_pos: { x: 300, y: 220, lane: 'blocked' }, source: 'manual', revision: 2, created_at: '2026-11-07T09:00:00Z', updated_at: '2026-11-08T01:40:00Z' },
  { ...base, todo_ref: 'todo_expense', kind: 'task', tags: ['报销'], title: '提交十月报销', status: 'done', priority: 'p3', assignee: { kind: 'me' }, status_note: '你确认完成（不代表目标完成）。', source: 'manual', revision: 4, created_at: '2026-11-03T08:00:00Z', updated_at: '2026-11-06T10:00:00Z' },
  { ...base, todo_ref: 'note_ideas', kind: 'note', tags: ['想法'], title: '想法：给研究小组加一面资料墙', status: 'open', priority: 'p3', board_pos: { x: 560, y: 60 }, source: 'manual', revision: 1, created_at: '2026-11-08T02:30:00Z', updated_at: '2026-11-08T02:30:00Z' },
]

const PROJECT_SEED: Record<string, unknown>[] = [
  {
    project_ref: 'prj_ops', name: '运维周报', color: 'blue', icon: '📊', rank: 1, revision: 1, updated_at: '2026-11-07T08:00:00Z',
    sections: [{ section_ref: 'sec_ops_collect', name: '收集', rank: 1 }, { section_ref: 'sec_ops_write', name: '撰写', rank: 2 }, { section_ref: 'sec_ops_ship', name: '发布', rank: 3 }],
    prop_defs: [{ key: 'effort', label: '工作量', type: 'select', options: ['小', '中', '大'] }, { key: 'points', label: '点数', type: 'number' }],
  },
  {
    project_ref: 'prj_pinax', name: 'Pinax 评审', color: 'violet', icon: '📚', rank: 2, revision: 1, updated_at: '2026-11-07T08:00:00Z',
    sections: [{ section_ref: 'sec_pinax_read', name: '研读', rank: 1 }, { section_ref: 'sec_pinax_decide', name: '定稿', rank: 2 }],
    prop_defs: [{ key: 'source_ok', label: '来源已核', type: 'checkbox' }, { key: 'reviewer', label: '评审人', type: 'text' }],
  },
  { project_ref: 'prj_life', name: '生活杂务', color: 'green', icon: '🏠', rank: 3, revision: 1, updated_at: '2026-11-07T08:00:00Z', sections: [], prop_defs: [] },
]

/** 任务管理 v2 的种子扩展：项目/分区、子任务、开始日期、属性 */
const V2_SEED: Record<string, Record<string, unknown>> = {
  todo_weekly_brief: { project_ref: 'prj_ops', section_ref: 'sec_ops_write', start_at: '2026-11-06T01:00:00Z', props: { effort: '中', points: 3 } },
  todo_review_notes: { project_ref: 'prj_pinax', section_ref: 'sec_pinax_read', start_at: '2026-11-10T01:00:00Z', props: { source_ok: false, reviewer: '研究小组' } },
  todo_calendar_conflict: { project_ref: 'prj_life', start_at: '2026-11-12T01:00:00Z', due_at: '2026-11-18T08:00:00Z' },
  todo_expense: { project_ref: 'prj_life' },
}
const SUB_SEED: Record<string, unknown>[] = [
  { ...base, todo_ref: 'todo_brief_collect', kind: 'task', tags: ['周报'], title: '拉取本周 Canary 运行记录', status: 'done', priority: 'p2', assignee: { kind: 'bot', ref: 'bot_hermes_steward' }, parent_ref: 'todo_weekly_brief', project_ref: 'prj_ops', section_ref: 'sec_ops_collect', start_at: '2026-11-06T01:00:00Z', due_at: '2026-11-07T09:00:00Z', source: 'bot', revision: 2, created_at: '2026-11-06T01:00:00Z', updated_at: '2026-11-07T08:00:00Z' },
  { ...base, todo_ref: 'todo_brief_fail', kind: 'task', tags: ['周报'], title: '归纳失败原因', status: 'doing', priority: 'p1', assignee: { kind: 'me' }, parent_ref: 'todo_weekly_brief', project_ref: 'prj_ops', section_ref: 'sec_ops_write', start_at: '2026-11-07T01:00:00Z', due_at: '2026-11-13T09:00:00Z', props: { effort: '小' }, source: 'manual', revision: 1, created_at: '2026-11-06T01:00:00Z', updated_at: '2026-11-07T08:00:00Z' },
  { ...base, todo_ref: 'todo_ops_publish', kind: 'task', tags: ['周报', '运维'], title: '发布周报到飞书群', status: 'open', priority: 'p2', assignee: { kind: 'bot', ref: 'bot_hermes_steward' }, blocked_by: ['todo_weekly_brief'], project_ref: 'prj_ops', section_ref: 'sec_ops_ship', start_at: '2026-11-14T01:00:00Z', due_at: '2026-11-15T09:00:00Z', props: { effort: '小', points: 1 }, source: 'manual', revision: 1, created_at: '2026-11-08T01:00:00Z', updated_at: '2026-11-08T01:00:00Z' },
  { ...base, todo_ref: 'todo_pinax_draft', kind: 'task', tags: ['评审'], title: '起草评审结论', status: 'open', priority: 'p1', assignee: { kind: 'team', ref: 'team_research_cell' }, project_ref: 'prj_pinax', section_ref: 'sec_pinax_decide', start_at: '2026-11-15T01:00:00Z', due_at: '2026-11-20T09:00:00Z', blocked_by: ['todo_review_notes'], source: 'manual', revision: 1, created_at: '2026-11-08T01:00:00Z', updated_at: '2026-11-08T01:00:00Z' },
  { ...base, todo_ref: 'todo_inbox_print', kind: 'task', tags: [], title: '打印演示讲稿', status: 'open', priority: 'p3', due_at: '2026-11-13T10:00:00Z', source: 'manual', revision: 1, created_at: '2026-11-09T01:00:00Z', updated_at: '2026-11-09T01:00:00Z' },
]

/** 拆解提案：按标题关键词给 3–5 步；真实控制面会让 Bot 规划 */
function mockSteps(t: TodoItem, hint?: string): string[] {
  const topic = t.title.replace(/^(整理|核对|解决|提交|发布|给)/, '')
  const base = [`列出「${topic}」需要的材料`, `起草「${topic}」初稿`, `请相关人确认「${topic}」`, `收尾并归档「${topic}」`]
  return hint ? [`按「${hint.slice(0, 40)}」梳理范围`, ...base] : base
}

const RUN_TO_TODO: Record<string, { status: TodoItem['status']; review?: boolean; note: string }> = {
  accepted: { status: 'doing', note: '已开工。' },
  running: { status: 'doing', note: '正在做。' },
  waiting_approval: { status: 'blocked', note: '等你批准后才能继续。' },
  failed: { status: 'blocked', note: '这次没做成，看看工作进程。' },
  permission_denied: { status: 'blocked', note: '权限不够，被拦下了。' },
  unknown: { status: 'unknown', note: '状态不明，需要对账。' },
  reconcile_required: { status: 'unknown', note: '状态不明，需要对账。' },
  completed: { status: 'doing', review: true, note: '本次结束，等你确认是否完成。' },
  cancelled: { status: 'doing', review: true, note: '本次已停止，等你决定下一步。' },
}

export class MockTodoLedger {
  private todos = new Map<string, TodoItem>()
  private projects = new Map<string, TodoProject>()
  private keys = new Map<string, { digest: string; ref: string; runRef?: string }>()
  private n = 0

  constructor(readonly enabled: boolean) {
    this.reset()
  }

  reset() {
    this.todos.clear()
    this.keys.clear()
    this.projects.clear()
    if (!this.enabled) return
    for (const raw of SEED) this.put(normalizeTodo({ ...raw, ...V2_SEED[String(raw.todo_ref)] }))
    for (const raw of SUB_SEED) this.put(normalizeTodo(raw))
    for (const raw of PROJECT_SEED) {
      const p = normalizeTodoProject(raw)
      this.projects.set(p.project_ref, p)
    }
  }

  // ---------- 项目 ----------

  listProjects(): TodoProject[] {
    return [...this.projects.values()].sort((a, b) => a.rank - b.rank).map((p) => structuredClone(p))
  }

  private getProject(ref: string): TodoProject {
    const p = this.projects.get(ref)
    if (!p) fail(404, 'not_found', 'Project not found.', 'inspect_status')
    return p
  }

  private projectFields(d: TodoProjectDraft, prev?: TodoProject) {
    if (d.name !== undefined && (!d.name.trim() || d.name.trim().length > 60)) fail(400, 'invalid_argument', 'Project name must be 1-60 characters.')
    const sections = d.sections?.map((x, i) => ({ section_ref: x.section_ref || `sec_m${(++this.n).toString(36)}`, name: x.name, rank: x.rank ?? i + 1 }))
    return { ...prev, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === null ? undefined : v])), ...(sections ? { sections } : {}), name: (d.name ?? prev?.name ?? '').trim() }
  }

  createProject(d: TodoProjectDraft, key: string): TodoProject {
    const digest = JSON.stringify(d)
    const prev = this.keys.get(`project:${key}`)
    if (prev) {
      if (prev.digest !== digest) fail(409, 'idempotency_conflict', 'Idempotency-Key was used with a different payload.')
      return structuredClone(this.getProject(prev.ref))
    }
    if (!d.name?.trim()) fail(400, 'invalid_argument', 'Project name must be 1-60 characters.')
    const rank = Math.max(0, ...[...this.projects.values()].map((p) => p.rank)) + 1
    const p = normalizeTodoProject({ rank, ...this.projectFields(d), project_ref: `prj_m${(++this.n).toString(36)}${Date.now().toString(36).slice(-4)}`, revision: 1, updated_at: new Date().toISOString() })
    this.projects.set(p.project_ref, p)
    this.keys.set(`project:${key}`, { digest, ref: p.project_ref })
    return structuredClone(p)
  }

  updateProject(ref: string, d: TodoProjectDraft, ifMatch: string): TodoProject {
    const p = this.getProject(ref)
    if (String(p.revision) !== ifMatch) fail(409, 'revision_conflict', 'Project changed since you loaded it.', 'fetch_latest_and_repreview')
    const next = normalizeTodoProject({ ...this.projectFields(d, p), revision: p.revision + 1, updated_at: new Date().toISOString() })
    this.projects.set(ref, next)
    // 删掉的分区：任务回到项目根
    const alive = new Set(next.sections.map((x) => x.section_ref))
    for (const t of this.todos.values()) {
      if (t.project_ref === ref && t.section_ref && !alive.has(t.section_ref)) this.put({ ...t, section_ref: undefined, revision: t.revision + 1, updated_at: next.updated_at })
    }
    return structuredClone(next)
  }

  /** 删除项目：任务退回收件箱，不删任务。返回被移动的任务 */
  removeProject(ref: string, ifMatch: string): TodoItem[] {
    const p = this.getProject(ref)
    if (String(p.revision) !== ifMatch) fail(409, 'revision_conflict', 'Project changed since you loaded it.', 'fetch_latest_and_repreview')
    this.projects.delete(ref)
    const moved: TodoItem[] = []
    for (const t of this.todos.values()) {
      if (t.project_ref !== ref) continue
      moved.push(this.put({ ...t, project_ref: undefined, section_ref: undefined, revision: t.revision + 1, updated_at: new Date().toISOString() }))
    }
    return moved
  }

  breakdown(ref: string, hint?: string): TodoBreakdownProposal {
    const t = this.get(ref)
    if (t.kind !== 'task') fail(400, 'invalid_argument', 'Notes cannot be broken down.')
    if (t.parent_ref) fail(400, 'invalid_argument', 'Subtasks cannot be broken down further.')
    const steps = mockSteps(t, hint).map((title, i) => ({ title, priority: i === 0 ? t.priority : 'p2', ...(t.assignee ? { assignee: t.assignee } : {}) }))
    return normalizeBreakdown({ todo_ref: ref, steps, note: '这是建议，批准后才会建子任务。' })
  }

  private put(t: TodoItem) {
    this.todos.set(t.todo_ref, t)
    return t
  }

  private redact(t: TodoItem, locked: boolean): TodoItem {
    return locked && t.body ? { ...t, body: undefined, body_redacted: true } : { ...t }
  }

  /** 快照用：未结束全部 + 最近 50 条已结束 */
  snapshotTodos(locked: boolean): TodoItem[] {
    const all = [...this.todos.values()]
    const closed = all.filter((t) => t.status === 'done' || t.status === 'cancelled').sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 50)
    return [...all.filter((t) => t.status !== 'done' && t.status !== 'cancelled'), ...closed].map((t) => this.redact(t, locked))
  }

  list(filter: { status?: string; assignee?: string; tag?: string }, locked: boolean): TodoItem[] {
    return [...this.todos.values()]
      .filter((t) => !filter.status || t.status === filter.status)
      .filter((t) => !filter.assignee || `${t.assignee?.kind}:${t.assignee?.ref ?? ''}`.replace(/:$/, '') === filter.assignee)
      .filter((t) => !filter.tag || t.tags.some((x) => x.toLowerCase() === filter.tag!.toLowerCase()))
      .map((t) => this.redact(t, locked))
  }

  get(ref: string, locked = false): TodoItem {
    const t = this.todos.get(ref)
    if (!t) fail(404, 'not_found', 'Todo not found.', 'inspect_status')
    return this.redact(t, locked)
  }

  private validate(d: TodoDraft, partial: boolean) {
    if (!partial || d.title !== undefined) {
      const title = (d.title ?? '').trim()
      if (!title || title.length > 200) fail(400, 'invalid_argument', 'Title must be 1-200 characters.')
    }
    if (d.body && d.body.length > 4000) fail(400, 'invalid_argument', 'Body is too long.')
    if (d.rank !== undefined && d.rank !== null && (typeof d.rank !== 'number' || !Number.isFinite(d.rank) || Math.abs(d.rank) > 1e12)) fail(400, 'invalid_argument', 'rank must be a finite number.')
    if (d.priority && !(TODO_PRIORITIES as readonly string[]).includes(d.priority)) fail(400, 'invalid_argument', 'Unknown priority.')
    if (d.project_ref && !this.projects.has(d.project_ref)) fail(400, 'invalid_argument', 'Unknown project.')
    if (d.section_ref) {
      const p = d.project_ref ? this.projects.get(d.project_ref) : undefined
      if (p && !p.sections.some((x) => x.section_ref === d.section_ref)) fail(400, 'invalid_argument', 'Unknown section.')
    }
    if (d.parent_ref) {
      const parent = this.todos.get(d.parent_ref)
      if (!parent) fail(400, 'invalid_argument', 'Unknown parent.')
      if (parent.parent_ref) fail(400, 'invalid_argument', 'Subtasks can only be one level deep.')
    }
    if (d.start_at && Number.isNaN(Date.parse(d.start_at))) fail(400, 'invalid_argument', 'start_at must be ISO time.')
    if (d.tags !== undefined) {
      if (!Array.isArray(d.tags) || d.tags.length > TODO_TAG_MAX) fail(400, 'invalid_argument', `At most ${TODO_TAG_MAX} tags.`)
      for (const t of d.tags) if (typeof t !== 'string' || !t.trim().replace(/^#+/, '').trim() || [...t.trim().replace(/^#+/, '').trim()].length > TODO_TAG_LEN) fail(400, 'invalid_argument', `Tags must be 1-${TODO_TAG_LEN} characters.`)
    }
  }

  create(d: TodoDraft, key: string, extra: Partial<TodoItem> = {}): { todo: TodoItem; replayed: boolean } {
    this.validate(d, false)
    const digest = JSON.stringify(d)
    const prev = this.keys.get(`create:${key}`)
    if (prev) {
      if (prev.digest !== digest) fail(409, 'idempotency_conflict', 'Idempotency-Key was used with a different payload.')
      return { todo: this.get(prev.ref), replayed: true }
    }
    const now = new Date().toISOString()
    const todo = normalizeTodo({
      ...d,
      ...extra,
      todo_ref: `todo_m${(++this.n).toString(36)}${Date.now().toString(36).slice(-4)}`,
      title: d.title?.trim(),
      // 种子可以直接放进别的状态（例如 unknown）；接口创建总是 open
      status: extra.status ?? 'open',
      priority: d.priority ?? 'p2',
      source: extra.source ?? 'manual',
      revision: 1,
      created_at: now,
      updated_at: now,
    })
    this.keys.set(`create:${key}`, { digest, ref: todo.todo_ref })
    return { todo: { ...this.put(todo) }, replayed: false }
  }

  private checkRevision(t: TodoItem, ifMatch: string | undefined, required: boolean) {
    if (ifMatch === undefined) {
      if (required) fail(428, 'precondition_required', 'If-Match is required.', 'fetch_latest_and_repreview')
      return
    }
    if (String(t.revision) !== ifMatch) fail(409, 'revision_conflict', 'Todo changed since you loaded it.', 'fetch_latest_and_repreview')
  }

  update(ref: string, d: TodoDraft, ifMatch: string | undefined): TodoItem {
    const t = this.get(ref)
    this.checkRevision(t, ifMatch, true)
    this.validate(d, true)
    if (d.blocked_by?.includes(ref)) fail(400, 'invalid_argument', 'A todo cannot block itself.')
    if (d.parent_ref && (d.parent_ref === ref || [...this.todos.values()].some((x) => x.parent_ref === ref))) fail(400, 'invalid_argument', 'Subtasks can only be one level deep.')
    // 换项目而没给分区：分区清空
    if (d.project_ref !== undefined && d.project_ref !== t.project_ref && d.section_ref === undefined) d = { ...d, section_ref: null }
    if (d.section_ref && !(d.project_ref ?? t.project_ref)) fail(400, 'invalid_argument', 'Section needs a project.')
    if (d.section_ref && d.project_ref === undefined && t.project_ref) {
      const p = this.projects.get(t.project_ref)
      if (p && !p.sections.some((x) => x.section_ref === d.section_ref)) fail(400, 'invalid_argument', 'Unknown section.')
    }
    const next = normalizeTodo({
      ...t,
      ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === null ? undefined : v])),
      board_pos: d.board_pos === null ? undefined : d.board_pos ? { ...d.board_pos, x: Math.round(d.board_pos.x), y: Math.round(d.board_pos.y) } : t.board_pos,
      revision: t.revision + 1,
      updated_at: new Date().toISOString(),
    })
    return { ...this.put(next) }
  }

  remove(ref: string, ifMatch: string | undefined) {
    const t = this.get(ref)
    this.checkRevision(t, ifMatch, true)
    this.todos.delete(ref)
    for (const other of this.todos.values()) {
      if (other.blocked_by.includes(ref)) this.put({ ...other, blocked_by: other.blocked_by.filter((b) => b !== ref), revision: other.revision + 1 })
      if (other.parent_ref === ref) this.put({ ...this.todos.get(other.todo_ref)!, parent_ref: undefined, revision: other.revision + 1 })
    }
  }

  act(ref: string, action: TodoAction, ifMatch?: string): TodoItem {
    const t = this.get(ref)
    this.checkRevision(t, ifMatch, false)
    if (t.status === 'unknown') fail(409, 'reconcile_required', 'Todo state is unknown; reconcile first.', 'reconcile')
    if (!TODO_ACTION_FROM[action].includes(t.status)) fail(409, 'invalid_transition', `Cannot ${action} from ${t.status}.`)
    const status = action === 'start' ? 'doing' : action === 'done' ? 'done' : action === 'reopen' ? 'open' : 'cancelled'
    const note = action === 'done' ? '你确认完成（不代表目标完成）。' : undefined
    return { ...this.put({ ...t, status, review_needed: false, status_note: note, revision: t.revision + 1, updated_at: new Date().toISOString() }) }
  }

  dispatch(ref: string, key: string, startRun: (t: TodoItem, key: string) => { runRef: string; goalRef: string }): { todo: TodoItem; runRef: string; replayed: boolean } {
    const prev = this.keys.get(`dispatch:${key}`)
    if (prev) return { todo: this.get(prev.ref), runRef: prev.runRef ?? '', replayed: true }
    const t = this.get(ref)
    if (t.kind !== 'task') fail(400, 'invalid_argument', 'Notes cannot be dispatched.')
    if (!t.assignee || t.assignee.kind === 'me') fail(409, 'assignee_required', 'Assign a bot or team first.')
    if (t.status !== 'open' && t.status !== 'blocked') fail(409, 'invalid_transition', `Cannot dispatch from ${t.status}.`)
    const { runRef, goalRef } = startRun(t, key)
    this.keys.set(`dispatch:${key}`, { digest: ref, ref, runRef })
    const next = this.put({ ...t, status: 'doing', run_ref: runRef, goal_ref: goalRef, review_needed: false, status_note: '已开工。', revision: t.revision + 1, updated_at: new Date().toISOString() })
    return { todo: { ...next }, runRef, replayed: false }
  }

  /** Run 状态 → 待办；从不自动 done。返回有变化的待办 */
  onRunStatus(runRef: string, runStatus: string): TodoItem[] {
    const map = RUN_TO_TODO[runStatus]
    if (!map) return []
    const changed: TodoItem[] = []
    for (const t of this.todos.values()) {
      if (t.run_ref !== runRef || t.status === 'done' || t.status === 'cancelled') continue
      changed.push(this.put({ ...t, status: map.status, review_needed: map.review === true, status_note: map.note, revision: t.revision + 1, updated_at: new Date().toISOString() }))
    }
    return changed
  }

  applyPreset(preset: WorkspacePresetId): { added_projects: number; added_todos: number } {
    const existingProjects = new Set([...this.projects.keys()])
    const existingTodos = new Set([...this.todos.keys()])
    let addedProjects = 0
    let addedTodos = 0
    const ensureProj = (p: Record<string, unknown>) => {
      const ref = String(p.project_ref ?? '')
      if (!ref || existingProjects.has(ref)) return
      this.projects.set(ref, normalizeTodoProject({ ...p, updated_at: new Date().toISOString() }))
      existingProjects.add(ref)
      addedProjects++
    }
    const ensureTodo = (t: Record<string, unknown>) => {
      const ref = String(t.todo_ref ?? '')
      if (!ref || existingTodos.has(ref)) return
      const item = normalizeTodo({ ...base, ...t, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      this.todos.set(ref, item)
      existingTodos.add(ref)
      addedTodos++
    }

    if (preset === 'demo_starter') {
      for (const p of PROJECT_SEED) ensureProj(p)
      for (const raw of SEED) ensureTodo({ ...raw, ...(V2_SEED[String(raw.todo_ref)] ?? {}) })
      for (const raw of SUB_SEED) ensureTodo(raw)
    }

    ensureProj({
      project_ref: 'prj_herdr_core',
      name: 'Herdr 多终端协作',
      color: 'teal',
      icon: '🖥️',
      rank: 4,
      revision: 1,
      sections: [
        { section_ref: 'sec_herdr_plan', name: '规划', rank: 1 },
        { section_ref: 'sec_herdr_impl', name: '实现', rank: 2 },
        { section_ref: 'sec_herdr_review', name: '审查', rank: 3 },
        { section_ref: 'sec_herdr_verify', name: '验证', rank: 4 },
      ],
      prop_defs: [
        { key: 'branch', label: '分支', type: 'text' },
        { key: 'thread_ref', label: '关联线程', type: 'text' },
        { key: 'effort', label: '工作量', type: 'select', options: ['小', '中', '大'] },
      ],
    })
    ensureTodo({
      todo_ref: 'todo_herdr_term_resize',
      kind: 'task',
      title: '打通 lares-node 终端自适应尺寸与历史缓冲回放',
      body: '确保在 Web 抽屉和手机端打开 Herdr 线程时保留最近 120 行输出并同步 cols×rows。',
      status: 'doing',
      priority: 'p0',
      assignee: { kind: 'bot', ref: 'bot_hermes_steward' },
      tags: ['Herdr', '终端'],
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_impl',
      props: { branch: 'feat/terminal-resize', effort: '大' },
      review_needed: true,
      status_note: 'Node 侧已就绪，等你确认 Web 联调。',
    })
    ensureTodo({
      todo_ref: 'todo_herdr_sub_capture',
      kind: 'task',
      title: '支持从终端一键抓取脱敏日志存入私密资产库',
      status: 'open',
      priority: 'p1',
      parent_ref: 'todo_herdr_term_resize',
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_impl',
      tags: ['资产', '终端'],
      props: { branch: 'feat/terminal-resize', effort: '中' },
    })
    return { added_projects: addedProjects, added_todos: addedTodos }
  }
}

/** 白板场景：四条泳道都有内容，带依赖与连接器来源 */
export function seedTodoBoard(ledger: MockTodoLedger) {
  if (!ledger.enabled) return
  const add = (title: string, extra: Partial<TodoItem>, d: TodoDraft = {}) => ledger.create({ title, ...d }, `seed:${title}`, extra)
  add('把评审意见汇总一下', { source: 'connector', connector_ref: 'cn_fake_feishu' }, { priority: 'p1', board_pos: { x: 40, y: 220, lane: 'open' } })
  add('给研究小组排下周值班', {}, { assignee: { kind: 'team', ref: 'team_research_cell' }, board_pos: { x: 40, y: 380, lane: 'open' } })
  add('确认周五演示的会议室', {}, { priority: 'p0', due_at: '2026-11-13T06:00:00Z', assignee: { kind: 'me' }, board_pos: { x: 300, y: 380, lane: 'open' } })
  add('便签：演示前先清一遍缓存', {}, { kind: 'note', board_pos: { x: 560, y: 220 } })
  // 状态不明：只能对账，从不给重试或改状态
  add('核对日历写入是否成功', { status: 'unknown', status_note: '状态不明，需要对账。' }, { assignee: { kind: 'bot', ref: 'bot_pinax_archivist' }, board_pos: { x: 560, y: 380, lane: 'unknown' } })
}
