/**
 * assistant.todo.v1 服务：新建 / 修改 / 删除 / 状态动作 / 派发，以及 Run 状态回写。
 * 写入带 Idempotency-Key（新建、派发）或 If-Match（修改、删除、状态动作）。
 */
import { ControlPlaneApiError } from './errors.js';
import type { Event, Store } from './core.js';
import {
  MAX_ACCEPTANCE_CRITERIA, MAX_TODO_BODY, MAX_TODO_COMMENT_BODY, MAX_TODO_COMMENTS, MAX_TODO_PROJECTS, MAX_TODO_RANK, MAX_TODO_TAG_LEN, MAX_TODO_TAGS, MAX_TODO_TITLE, MAX_TODOS, TODO_KINDS, TODO_PRIORITIES,
  type TaskUsageRollup, type TodoAction, type TodoAssignee, type TodoCommentItem, type TodoInput, type TodoItem, type TodoProject, type TodoProjectInput, type TodoStatus,
} from './todo-types.js';

export interface TodoObservabilityRunRef {
  ref: string;
  model_ref?: string;
}

export interface TodoObservabilityUsageEntry {
  run_ref?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_minor?: number;
  currency?: string;
  model_ref?: string;
  cost_state?: 'actual' | 'estimated' | 'unknown';
}

export interface TodoObservabilityLookup {
  runsForTodo?: (todo: TodoItem) => TodoObservabilityRunRef[];
  usageEntries?: () => TodoObservabilityUsageEntry[];
}
import { buildBreakdownProposal, validateProjectInput, validateTodoProps } from './todo-projects.js';

export type TodoHooks = {
  assertWritable(): void;
  checkAssignee(owner: string, assignee: TodoAssignee): void;
  dispatch(owner: string, todo: TodoItem, idempotencyKey: string): Promise<{
    run_ref: string;
    status: string;
    admission_status: 'queued'|'claimed';
    queue_state: string;
    accepted_at: string;
    receipt_ref: string;
    poll_url: string;
    events_url: string;
    retry_after_ms: number;
  }>;
  digest(input: string): string;
  admission(owner: string, runRef: string, receiptRef?: string): {
    admission_status: 'queued'|'claimed';
    queue_state: string;
    accepted_at: string;
    receipt_ref: string;
    poll_url: string;
    events_url: string;
    retry_after_ms: number;
  };
};

const now = () => new Date().toISOString();
const bad = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);
const ACTIVE_RUN = new Set(['accepted', 'running']);

/** 每个动作允许的起点；不在表里就 409 */
const ACTION_FROM: Record<TodoAction, TodoStatus[]> = {
  start: ['open', 'blocked'],
  done: ['open', 'doing', 'blocked'],
  reopen: ['done', 'cancelled'],
  cancel: ['open', 'doing', 'blocked'],
};
const ACTION_TO: Record<TodoAction, TodoStatus> = { start: 'doing', done: 'done', reopen: 'open', cancel: 'cancelled' };

function validateTodoTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw bad('tags must be an array of strings.');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') throw bad('tags must be strings.');
    const cleaned = item.trim().replace(/^#+/, '').trim();
    if (!cleaned) throw bad('Todo tag must not be empty.');
    if (/[\s,]/.test(cleaned)) throw bad('Todo tag must not contain whitespace or commas.');
    if ([...cleaned].length > MAX_TODO_TAG_LEN) throw bad(`Todo tag must be ≤${MAX_TODO_TAG_LEN} characters.`);
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length > MAX_TODO_TAGS) throw bad(`At most ${MAX_TODO_TAGS} tags are allowed per todo.`);
  }
  return out;
}

export class TodoService {
  constructor(private readonly store: Store, private readonly hooks: TodoHooks) {
    store.subscribers.add((e) => this.onEvent(e));
  }

  private normalizeItem(todo: TodoItem): TodoItem {
    if (!Array.isArray(todo.tags)) todo.tags = [];
    return todo;
  }

  list(owner: string, filter: { status?: string; assignee?: string; tag?: string } = {}) {
    const tagFilter = typeof filter.tag === 'string' ? filter.tag.trim().replace(/^#+/, '').trim().toLowerCase() : '';
    const all = [...this.store.todos.values()].filter((t) => t.owner_ref === owner).map((t) => this.normalizeItem(t));
    return all
      .filter((t) => !filter.status || t.status === filter.status)
      .filter((t) => !filter.assignee || `${t.assignee?.kind}:${t.assignee?.ref ?? ''}` === filter.assignee)
      .filter((t) => !tagFilter || t.tags.some((tag) => tag.toLowerCase() === tagFilter))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  /** 快照：未结束的全部 + 最近 50 条已结束 */
  forSnapshot(owner: string) {
    const all = this.list(owner);
    const open = all.filter((t) => t.status !== 'done' && t.status !== 'cancelled');
    const closed = all.filter((t) => t.status === 'done' || t.status === 'cancelled').slice(0, 50);
    return [...open, ...closed];
  }

  get(owner: string, ref: string) {
    const todo = this.store.todos.get(ref);
    if (!todo || todo.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Todo not found.');
    return this.normalizeItem(todo);
  }

  // ---------- Projects (assistant.todo_project.v1) ----------

  listProjects(owner: string): TodoProject[] {
    return [...this.store.todoProjects.values()]
      .filter((p) => p.owner_ref === owner)
      .sort((a, b) => a.rank - b.rank || a.project_ref.localeCompare(b.project_ref))
      .map((p) => structuredClone(p));
  }

  getProject(owner: string, ref: string): TodoProject {
    const p = this.store.todoProjects.get(ref);
    if (!p || p.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Project not found.');
    return p;
  }

  createProject(owner: string, input: TodoProjectInput, idempotencyKey?: string) {
    this.hooks.assertWritable();
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a project requires an Idempotency-Key.');
    const existingList = this.listProjects(owner);
    const v = validateProjectInput(input, false, existingList.length);
    if (v.parent_ref) this.getProject(owner, v.parent_ref);
    const scope = `${owner}:todo_project:${idempotencyKey}`;
    const digest = this.hooks.digest(JSON.stringify(input));
    const prior = this.store.mutationIdempotency.get(scope);
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different project.');
      return { replayed: true, project: structuredClone(this.getProject(owner, prior.result as string)) };
    }
    if (existingList.length >= MAX_TODO_PROJECTS) {
      throw new ControlPlaneApiError(409, 'limit_exceeded', `At most ${MAX_TODO_PROJECTS} projects.`);
    }
    const at = now();
    const project: TodoProject = {
      schema: 'assistant.todo_project.v1',
      project_ref: 'prj_' + crypto.randomUUID().replaceAll('-', '').slice(0, 14),
      owner_ref: owner,
      name: v.name!,
      color: v.color ?? 'slate',
      ...(v.icon ? { icon: v.icon } : {}),
      ...(v.parent_ref ? { parent_ref: v.parent_ref } : {}),
      sections: v.sections ?? [],
      prop_defs: v.prop_defs ?? [],
      archived: v.archived ?? false,
      rank: v.rank ?? existingList.length + 1,
      revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.store.todoProjects.set(project.project_ref, project);
    this.store.mutationIdempotency.set(scope, { digest, result: project.project_ref });
    this.store.emit('todo_project.created', project.project_ref, { owner_ref: owner }, { name: project.name }, project.revision);
    return { replayed: false, project: structuredClone(project) };
  }

  updateProject(owner: string, ref: string, input: TodoProjectInput, ifMatch?: string): TodoProject {
    this.hooks.assertWritable();
    const project = this.getProject(owner, ref);
    if (ifMatch === undefined) throw new ControlPlaneApiError(428, 'precondition_required', 'Updating a project requires If-Match revision.');
    if (Number(ifMatch) !== project.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Project changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    const v = validateProjectInput(input, true);
    if (v.parent_ref !== undefined) {
      if (v.parent_ref === ref) throw bad('A project cannot be its own parent.');
      if (v.parent_ref) this.getProject(owner, v.parent_ref);
    }
    if (v.name !== undefined) project.name = v.name;
    if (v.color !== undefined) project.color = v.color;
    if ('icon' in input) {
      if (v.icon) project.icon = v.icon;
      else delete project.icon;
    }
    if ('parent_ref' in input) {
      if (v.parent_ref) project.parent_ref = v.parent_ref;
      else delete project.parent_ref;
    }
    if (v.sections !== undefined) project.sections = v.sections;
    if (v.prop_defs !== undefined) project.prop_defs = v.prop_defs;
    if (v.archived !== undefined) project.archived = v.archived;
    if (v.rank !== undefined) project.rank = v.rank;
    project.revision += 1;
    project.updated_at = now();

    // Clear dangling section_ref on todos whose section was removed
    const aliveSections = new Set(project.sections.map((s) => s.section_ref));
    for (const todo of this.store.todos.values()) {
      if (todo.owner_ref === owner && todo.project_ref === ref && todo.section_ref && !aliveSections.has(todo.section_ref)) {
        delete todo.section_ref;
        this.touch(todo);
      }
    }

    this.store.emit('todo_project.updated', ref, { owner_ref: owner }, { name: project.name, revision: project.revision }, project.revision);
    return structuredClone(project);
  }

  removeProject(owner: string, ref: string, ifMatch?: string): { deleted: true; project_ref: string; moved_todos: TodoItem[] } {
    this.hooks.assertWritable();
    const project = this.getProject(owner, ref);
    if (ifMatch === undefined) throw new ControlPlaneApiError(428, 'precondition_required', 'Deleting a project requires If-Match revision.');
    if (Number(ifMatch) !== project.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Project changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    this.store.todoProjects.delete(ref);
    const moved_todos: TodoItem[] = [];
    for (const todo of this.store.todos.values()) {
      if (todo.owner_ref === owner && todo.project_ref === ref) {
        delete todo.project_ref;
        delete todo.section_ref;
        this.touch(todo);
        moved_todos.push(structuredClone(todo));
      }
    }
    this.store.emit('todo_project.deleted', ref, { owner_ref: owner }, { moved_count: moved_todos.length }, project.revision + 1);
    return { deleted: true, project_ref: ref, moved_todos };
  }

  breakdown(owner: string, ref: string, hint?: string) {
    const todo = this.get(owner, ref);
    return buildBreakdownProposal(todo, hint);
  }

  private validate(owner: string, input: TodoInput, partial: boolean, existing?: TodoItem) {
    const out: TodoInput = {};
    if (input.title !== undefined || !partial) {
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!title || title.length > MAX_TODO_TITLE) throw bad(`Todo title must be 1-${MAX_TODO_TITLE} characters.`);
      out.title = title;
    }
    if (input.body !== undefined) {
      if (typeof input.body !== 'string' || input.body.length > MAX_TODO_BODY) throw bad(`Todo body must be ≤${MAX_TODO_BODY} characters.`);
      out.body = input.body;
    }
    if (input.kind !== undefined) {
      if (!TODO_KINDS.includes(input.kind)) throw bad(`Unknown todo kind: ${String(input.kind)}.`);
      out.kind = input.kind;
    }
    if (input.priority !== undefined) {
      if (!TODO_PRIORITIES.includes(input.priority)) throw bad(`Unknown todo priority: ${String(input.priority)}.`);
      out.priority = input.priority;
    }
    if (input.start_at !== undefined) {
      if (input.start_at !== null && (typeof input.start_at !== 'string' || Number.isNaN(Date.parse(input.start_at)))) throw bad('start_at must be ISO time.');
      out.start_at = input.start_at ?? undefined;
    }
    if (input.due_at !== undefined) {
      if (input.due_at !== null && (typeof input.due_at !== 'string' || Number.isNaN(Date.parse(input.due_at)))) throw bad('due_at must be ISO time.');
      out.due_at = input.due_at ?? undefined;
    }
    const effectiveStart = out.start_at !== undefined ? out.start_at : ('start_at' in input ? undefined : existing?.start_at);
    const effectiveDue = out.due_at !== undefined ? out.due_at : ('due_at' in input ? undefined : existing?.due_at);
    if (effectiveStart && effectiveDue && Date.parse(effectiveStart) > Date.parse(effectiveDue)) {
      throw bad('start_at must not be later than due_at.');
    }
    if (input.assignee !== undefined) {
      if (input.assignee !== null) {
        const a = input.assignee;
        if (!a || !['bot', 'team', 'me'].includes(a.kind)) throw bad('assignee.kind must be bot, team or me.');
        if (a.kind !== 'me') this.hooks.checkAssignee(owner, a);
        out.assignee = a.kind === 'me' ? { kind: 'me' } : { kind: a.kind, ref: a.ref };
      } else {
        out.assignee = undefined;
      }
    }
    if (input.goal_ref !== undefined) out.goal_ref = input.goal_ref || undefined;
    if (input.artifact_refs !== undefined) {
      if (!Array.isArray(input.artifact_refs) || input.artifact_refs.some((r) => typeof r !== 'string')) throw bad('artifact_refs must be strings.');
      out.artifact_refs = [...new Set(input.artifact_refs)].slice(0, 20);
    }
    if (input.blocked_by !== undefined) {
      if (!Array.isArray(input.blocked_by)) throw bad('blocked_by must be an array.');
      for (const r of input.blocked_by) this.get(owner, r);
      out.blocked_by = [...new Set(input.blocked_by)];
    }
    if (input.tags !== undefined) {
      out.tags = validateTodoTags(input.tags);
    }
    if (input.project_ref !== undefined) {
      if (input.project_ref === null || input.project_ref === '') {
        out.project_ref = undefined;
        if (input.section_ref === undefined) out.section_ref = undefined;
      } else if (typeof input.project_ref === 'string') {
        const proj = this.store.todoProjects.get(input.project_ref);
        if (!proj || proj.owner_ref !== owner) throw bad(`Unknown project: ${input.project_ref}.`);
        out.project_ref = proj.project_ref;
        if (input.section_ref === undefined && existing && existing.project_ref !== proj.project_ref) {
          out.section_ref = undefined;
        }
      } else {
        throw bad('project_ref must be a string or null.');
      }
    }
    const effectiveProjectRef =
      'project_ref' in input ? out.project_ref : existing?.project_ref;
    const effectiveProject = effectiveProjectRef ? this.store.todoProjects.get(effectiveProjectRef) : undefined;
    if (input.section_ref !== undefined) {
      if (input.section_ref === null || input.section_ref === '') {
        out.section_ref = undefined;
      } else if (typeof input.section_ref === 'string') {
        if (!effectiveProject) throw bad('section_ref requires a project_ref.');
        if (!effectiveProject.sections.some((s) => s.section_ref === input.section_ref)) {
          throw bad(`Unknown section: ${input.section_ref}.`);
        }
        out.section_ref = input.section_ref;
      } else {
        throw bad('section_ref must be a string or null.');
      }
    }
    if (input.parent_ref !== undefined) {
      if (input.parent_ref === null || input.parent_ref === '') {
        out.parent_ref = undefined;
      } else if (typeof input.parent_ref === 'string') {
        if (existing && input.parent_ref === existing.todo_ref) throw bad('A todo cannot be its own parent.');
        const parent = this.store.todos.get(input.parent_ref);
        if (!parent || parent.owner_ref !== owner) throw bad(`Unknown parent todo: ${input.parent_ref}.`);
        if (parent.parent_ref) throw bad('Subtasks can only be one level deep.');
        if (existing && [...this.store.todos.values()].some((t) => t.owner_ref === owner && t.parent_ref === existing.todo_ref)) {
          throw bad('A todo that already has subtasks cannot become a subtask.');
        }
        out.parent_ref = parent.todo_ref;
      } else {
        throw bad('parent_ref must be a string or null.');
      }
    }
    if (input.props !== undefined) {
      out.props = validateTodoProps(input.props, effectiveProject);
    }
    if (input.board_pos !== undefined) {
      const p = input.board_pos;
      if (p !== null && (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw bad('board_pos needs finite x and y.');
      out.board_pos = p ? { x: Math.round(p.x), y: Math.round(p.y), ...(p.lane ? { lane: String(p.lane).slice(0, 40) } : {}) } : undefined;
    }
    if (input.rank !== undefined) {
      const r = input.rank as unknown;
      if (r !== null && (typeof r !== 'number' || !Number.isFinite(r) || Math.abs(r) > MAX_TODO_RANK)) throw bad('rank must be a finite number.');
      out.rank = r === null ? undefined : (r as number);
    }
    if (input.use_worktree !== undefined) {
      const w = input.use_worktree as unknown;
      if (w !== null && typeof w !== 'boolean') throw bad('use_worktree must be a boolean.');
      out.use_worktree = w === null ? undefined : (w as boolean);
    }
    if (input.acceptance_criteria !== undefined) {
      const ac = input.acceptance_criteria as unknown;
      if (ac !== null && typeof ac !== 'string') throw bad('acceptance_criteria must be a string.');
      if (typeof ac === 'string') {
        if (ac.length > MAX_ACCEPTANCE_CRITERIA) throw bad(`acceptance_criteria must be ≤${MAX_ACCEPTANCE_CRITERIA} characters.`);
        out.acceptance_criteria = ac.trim() || undefined;
      } else {
        out.acceptance_criteria = undefined;
      }
    }
    return out;
  }

  private assertNoCycle(owner: string, nodeRef: string, blockedBy: string[]) {
    if (!blockedBy.length) return;
    if (blockedBy.includes(nodeRef)) {
      throw bad('A todo cannot block itself.');
    }
    const byRef = new Map<string, string[]>();
    for (const t of this.store.todos.values()) {
      if (t.owner_ref === owner) byRef.set(t.todo_ref, t.blocked_by ?? []);
    }
    byRef.set(nodeRef, blockedBy);
    const visited = new Set<string>();
    const stack = [...blockedBy];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === nodeRef) {
        throw new ControlPlaneApiError(400, 'cyclic_dependency', `Cyclic dependency detected involving ${nodeRef}.`);
      }
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const upstream of byRef.get(cur) ?? []) stack.push(upstream);
    }
  }

  private isDependencySatisfied(owner: string, depRef: string): boolean {
    const dep = this.store.todos.get(depRef);
    if (!dep || dep.owner_ref !== owner) return true;
    return dep.status === 'done' || dep.review_needed === true;
  }

  private unlockDependents(owner: string, completedRef: string): TodoItem[] {
    const unlocked: TodoItem[] = [];
    for (const candidate of this.store.todos.values()) {
      if (candidate.owner_ref !== owner) continue;
      if (candidate.status !== 'blocked') continue;
      if (!candidate.blocked_by.includes(completedRef)) continue;
      if (!candidate.blocked_by.every((depRef) => this.isDependencySatisfied(owner, depRef))) continue;
      candidate.status = 'open';
      const note = `前置依赖 ${completedRef} 已完成，任务已自动解锁。`;
      candidate.status_note = candidate.status_note ? `${candidate.status_note}；${note}`.slice(0, 200) : note;
      this.touch(candidate);
      this.emit('todo.unblocked', candidate, { unblocked_by: completedRef });
      unlocked.push(candidate);
    }
    return unlocked;
  }

  private buildTodoRecord(
    owner: string,
    todoRef: string,
    v: TodoInput,
    opts: { source: TodoItem['source']; connector_ref?: string; draft_status?: TodoItem['draft_status'] },
  ): TodoItem {
    const at = now();
    return {
      schema: 'assistant.todo.v1',
      todo_ref: todoRef,
      owner_ref: owner,
      kind: v.kind ?? 'task',
      title: v.title!,
      ...(v.body ? { body: v.body } : {}),
      status: 'open',
      priority: v.priority ?? 'p2',
      ...(v.start_at ? { start_at: v.start_at } : {}),
      ...(v.due_at ? { due_at: v.due_at } : {}),
      ...(v.assignee ? { assignee: v.assignee } : {}),
      ...(v.goal_ref ? { goal_ref: v.goal_ref } : {}),
      artifact_refs: v.artifact_refs ?? [],
      blocked_by: v.blocked_by ?? [],
      tags: v.tags ?? [],
      ...(v.project_ref ? { project_ref: v.project_ref } : {}),
      ...(v.section_ref ? { section_ref: v.section_ref } : {}),
      ...(v.parent_ref ? { parent_ref: v.parent_ref } : {}),
      ...(v.props ? { props: v.props } : {}),
      ...(v.board_pos ? { board_pos: v.board_pos } : {}),
      ...(v.rank !== undefined ? { rank: v.rank } : {}),
      ...(opts.draft_status ? { draft_status: opts.draft_status } : {}),
      ...(v.use_worktree !== undefined ? { use_worktree: v.use_worktree } : {}),
      ...(v.acceptance_criteria ? { acceptance_criteria: v.acceptance_criteria } : {}),
      source: opts.source,
      ...(opts.connector_ref ? { connector_ref: opts.connector_ref } : {}),
      revision: 1,
      created_at: at,
      updated_at: at,
    };
  }

  private emit(type: string, todo: TodoItem, data: Record<string, unknown> = {}) {
    this.store.emit(
      type,
      todo.todo_ref,
      { todo_ref: todo.todo_ref, owner_ref: todo.owner_ref, ...(todo.run_ref ? { run_ref: todo.run_ref } : {}) },
      { status: todo.status, title: todo.title, review_needed: Boolean(todo.review_needed), ...data },
      todo.revision,
    );
  }

  create(owner: string, input: TodoInput & { source?: TodoItem['source']; connector_ref?: string }, idempotencyKey?: string) {
    this.hooks.assertWritable();
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a todo requires an Idempotency-Key.');
    const v = this.validate(owner, input, false);
    const scope = `${owner}:todo:${idempotencyKey}`;
    const digest = this.hooks.digest(JSON.stringify(v));
    const existing = this.store.mutationIdempotency.get(scope);
    if (existing) {
      if (existing.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different todo.');
      return { replayed: true, todo: this.get(owner, existing.result as string) };
    }
    if (this.list(owner).length >= MAX_TODOS) throw new ControlPlaneApiError(409, 'limit_exceeded', `At most ${MAX_TODOS} todos.`);
    const todoRef = 'todo_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    if (v.blocked_by?.length) this.assertNoCycle(owner, todoRef, v.blocked_by);
    const todo = this.buildTodoRecord(owner, todoRef, v, {
      source: input.source ?? 'manual',
      connector_ref: input.connector_ref,
    });
    this.store.todos.set(todo.todo_ref, todo);
    this.store.mutationIdempotency.set(scope, { digest, result: todo.todo_ref });
    this.emit('todo.created', todo, { source: todo.source });
    return { replayed: false, todo };
  }

  createDraft(owner: string, input: TodoInput, idempotencyKey?: string) {
    this.hooks.assertWritable();
    const v = this.validate(owner, input, false);
    const scope = idempotencyKey ? `${owner}:todo_draft:${idempotencyKey}` : undefined;
    const digest = scope ? this.hooks.digest(JSON.stringify(v)) : undefined;
    if (scope) {
      const existing = this.store.mutationIdempotency.get(scope);
      if (existing) {
        if (existing.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different draft.');
        return { replayed: true, todo: this.get(owner, existing.result as string) };
      }
    }
    if (this.list(owner).length >= MAX_TODOS) throw new ControlPlaneApiError(409, 'limit_exceeded', `At most ${MAX_TODOS} todos.`);
    const todoRef = 'todo_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
    if (v.blocked_by?.length) this.assertNoCycle(owner, todoRef, v.blocked_by);
    const todo = this.buildTodoRecord(owner, todoRef, v, {
      source: 'bot',
      draft_status: 'pending_confirm',
    });
    this.store.todos.set(todo.todo_ref, todo);
    if (scope && digest) this.store.mutationIdempotency.set(scope, { digest, result: todo.todo_ref });
    this.emit('todo.draft_created', todo, { source: todo.source, draft_status: todo.draft_status });
    return { replayed: false, todo };
  }

  async confirmDraft(owner: string, ref: string, idempotencyKey?: string) {
    this.hooks.assertWritable();
    const todo = this.get(owner, ref);
    const scope = idempotencyKey ? `${owner}:todo:${ref}:confirm_draft:${idempotencyKey}` : undefined;
    if (scope) {
      const existing = this.store.mutationIdempotency.get(scope);
      if (existing) {
        const res = existing.result as { run_ref?: string };
        if (res.run_ref) {
          return { replayed: true, todo, run_ref: res.run_ref, ...this.hooks.admission(owner, res.run_ref) };
        }
        return { replayed: true, todo, run_ref: undefined as string | undefined };
      }
    }
    if (todo.draft_status !== 'pending_confirm') {
      throw new ControlPlaneApiError(409, 'invalid_transition', `Todo ${ref} is not a pending draft.`);
    }
    todo.draft_status = 'confirmed';
    if (todo.use_worktree) {
      todo.worktree_branch = 'lares/task-' + ref.slice(-8);
    }
    const hasUnfinishedDeps = todo.blocked_by.some((depRef) => !this.isDependencySatisfied(owner, depRef));
    if (hasUnfinishedDeps) {
      todo.status = 'blocked';
      todo.status_note = '等待前置依赖任务完成。';
      this.touch(todo);
      if (scope) this.store.mutationIdempotency.set(scope, { digest: ref, result: {} });
      this.emit('todo.draft_confirmed', todo, { draft_status: 'confirmed', blocked: true });
      return { replayed: false, todo, run_ref: undefined as string | undefined };
    }
    if (todo.assignee && (todo.assignee.kind === 'bot' || todo.assignee.kind === 'team') && todo.assignee.ref) {
      const dispatchKey = idempotencyKey ? `confirm:${idempotencyKey}` : `confirm:${todo.todo_ref}:${todo.revision}`;
      const run = await this.hooks.dispatch(owner, todo, dispatchKey);
      todo.run_ref = run.run_ref;
      this.applyRun(todo, run.status);
      this.touch(todo);
      if (scope) this.store.mutationIdempotency.set(scope, { digest: ref, result: { run_ref: run.run_ref } });
      this.emit('todo.draft_confirmed', todo, { draft_status: 'confirmed', run_ref: run.run_ref, run_status: run.status });
      if (todo.review_needed) this.unlockDependents(owner, todo.todo_ref);
      return { replayed: false, todo, run_ref: run.run_ref, status: run.status, ...this.hooks.admission(owner, run.run_ref) };
    }
    this.touch(todo);
    if (scope) this.store.mutationIdempotency.set(scope, { digest: ref, result: {} });
    this.emit('todo.draft_confirmed', todo, { draft_status: 'confirmed' });
    return { replayed: false, todo, run_ref: undefined as string | undefined };
  }

  discardDraft(owner: string, ref: string) {
    this.hooks.assertWritable();
    const todo = this.get(owner, ref);
    if (todo.draft_status !== 'pending_confirm') {
      throw new ControlPlaneApiError(409, 'invalid_transition', `Todo ${ref} is not a pending draft.`);
    }
    todo.draft_status = 'discarded';
    todo.status = 'cancelled';
    todo.review_needed = undefined;
    this.touch(todo);
    this.emit('todo.draft_discarded', todo, { draft_status: 'discarded' });
    return todo;
  }

  private checkRevision(todo: TodoItem, ifMatch: string | undefined, required: boolean) {
    if (ifMatch === undefined) {
      if (required) throw new ControlPlaneApiError(428, 'precondition_required', 'This write requires If-Match with the todo revision.');
      return;
    }
    if (Number(ifMatch) !== todo.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Todo changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
  }

  private touch(todo: TodoItem) {
    todo.revision += 1;
    todo.updated_at = now();
  }

  update(owner: string, ref: string, input: TodoInput, ifMatch?: string) {
    this.hooks.assertWritable();
    const todo = this.get(owner, ref);
    this.checkRevision(todo, ifMatch, true);
    const v = this.validate(owner, input, true, todo);
    if (v.blocked_by !== undefined) this.assertNoCycle(owner, ref, v.blocked_by);
    const changed = Object.keys(v);
    if (!changed.length) return todo;
    Object.assign(todo, v);
    for (const k of changed) if ((todo as Record<string, unknown>)[k] === undefined) delete (todo as Record<string, unknown>)[k];
    this.touch(todo);
    this.emit('todo.updated', todo, { changed });
    return todo;
  }

  remove(owner: string, ref: string, ifMatch?: string) {
    this.hooks.assertWritable();
    const todo = this.get(owner, ref);
    this.checkRevision(todo, ifMatch, true);
    this.store.todos.delete(ref);
    for (const t of this.store.todos.values()) {
      if (t.owner_ref === owner) {
        let touched = false;
        if (t.blocked_by.includes(ref)) {
          t.blocked_by = t.blocked_by.filter((r) => r !== ref);
          touched = true;
        }
        if (t.parent_ref === ref) {
          delete t.parent_ref;
          touched = true;
        }
        if (touched) this.touch(t);
      }
    }
    this.store.emit('todo.deleted', ref, { todo_ref: ref, owner_ref: owner }, { status: 'deleted' }, todo.revision + 1);
    return { deleted: true as const, todo_ref: ref };
  }

  act(owner: string, ref: string, action: TodoAction, ifMatch?: string) {
    this.hooks.assertWritable();
    const todo = this.get(owner, ref);
    this.checkRevision(todo, ifMatch, false);
    if (todo.status === 'unknown') {
      throw new ControlPlaneApiError(409, 'reconcile_required', 'Todo state is unknown; reconcile its run first.', false, 'reconcile');
    }
    if (!ACTION_FROM[action].includes(todo.status)) {
      throw new ControlPlaneApiError(409, 'invalid_transition', `Cannot ${action} a todo that is ${todo.status}.`);
    }
    todo.status = ACTION_TO[action];
    if (action !== 'start') todo.review_needed = undefined;
    if (action === 'done') {
      todo.status_note = '你确认完成（不代表目标完成）。';
      todo.completed_at = now();
    }
    if (action === 'reopen') {
      todo.status_note = undefined;
      delete todo.completed_at;
    }
    this.touch(todo);
    this.emit('todo.updated', todo, { action });
    if (action === 'done') this.unlockDependents(owner, todo.todo_ref);
    return todo;
  }

  async addComment(
    owner: string,
    ref: string,
    input: { body: string; author_kind?: 'user' | 'bot' | 'system'; author_ref?: string; resume_run?: boolean },
  ) {
    this.hooks.assertWritable();
    const todo = this.get(owner, ref);
    const rawBody = typeof input.body === 'string' ? input.body.trim() : '';
    if (!rawBody) throw bad('Comment body must not be empty.');
    const body = rawBody.slice(0, MAX_TODO_COMMENT_BODY);
    const author_kind = input.author_kind ?? 'user';
    if (!['user', 'bot', 'system'].includes(author_kind)) throw bad('author_kind must be user, bot, or system.');
    const author_ref = typeof input.author_ref === 'string' && input.author_ref.trim() ? input.author_ref.trim().slice(0, 120) : undefined;
    const comment: TodoCommentItem = {
      comment_ref: 'cmt_' + crypto.randomUUID().replaceAll('-', '').slice(0, 14),
      author_kind,
      ...(author_ref ? { author_ref } : {}),
      body,
      created_at: now(),
    };
    const comments = Array.isArray(todo.comments) ? [...todo.comments] : [];
    if (comments.length >= MAX_TODO_COMMENTS) {
      comments.splice(0, comments.length - MAX_TODO_COMMENTS + 1);
    }
    comments.push(comment);
    todo.comments = comments;

    let dispatched_run_ref: string | undefined;
    const canDispatchRework =
      input.resume_run !== false &&
      author_kind === 'user' &&
      todo.assignee &&
      (todo.assignee.kind === 'bot' || todo.assignee.kind === 'team') &&
      Boolean(todo.assignee.ref) &&
      todo.draft_status !== 'pending_confirm' &&
      todo.draft_status !== 'discarded' &&
      todo.status !== 'cancelled';

    if (canDispatchRework) {
      try {
        const run = await this.hooks.dispatch(owner, todo, `comment:${comment.comment_ref}`);
        dispatched_run_ref = run.run_ref;
        comment.run_ref = run.run_ref;
        todo.run_ref = run.run_ref;
        todo.review_needed = undefined;
        this.applyRun(todo, run.status);
      } catch {
        // Keep comment saved even if dispatch fails or is blocked.
      }
    }

    this.touch(todo);
    this.emit('todo.comment_added', todo, {
      comment_ref: comment.comment_ref,
      author_kind,
      ...(dispatched_run_ref ? { dispatched_run_ref } : {}),
    });
    if (todo.review_needed) this.unlockDependents(owner, todo.todo_ref);
    return { todo, comment, dispatched_run_ref };
  }

  getObservability(owner: string, ref: string, lookup: TodoObservabilityLookup = {}) {
    const todo = this.get(owner, ref);
    const ownerTodos = [...this.store.todos.values()].filter((t) => t.owner_ref === owner).map((t) => this.normalizeItem(t));
    const byRef = new Map(ownerTodos.map((t) => [t.todo_ref, t]));
    const dependencies = todo.blocked_by.map((r) => byRef.get(r)).filter((t): t is TodoItem => Boolean(t));
    const dependents = ownerTodos.filter((t) => t.blocked_by.includes(ref));
    const subtasks = ownerTodos.filter((t) => t.parent_ref === ref);
    const comments = Array.isArray(todo.comments) ? [...todo.comments] : [];
    const usageEntries = lookup.usageEntries ? lookup.usageEntries() : [];

    const computeUsage = (t: TodoItem): TaskUsageRollup => {
      const linkedRuns = lookup.runsForTodo ? lookup.runsForTodo(t) : [];
      const runRefs = new Set<string>();
      let modelRef: string | undefined;
      for (const r of linkedRuns) {
        if (r.ref) runRefs.add(r.ref);
        if (r.model_ref) modelRef = r.model_ref;
      }
      if (t.run_ref) runRefs.add(t.run_ref);
      for (const c of t.comments ?? []) {
        if (c.run_ref) runRefs.add(c.run_ref);
      }
      const matched = usageEntries.filter((e) => e.run_ref && runRefs.has(e.run_ref));
      let promptSum = 0;
      let hasPrompt = false;
      let completionSum = 0;
      let hasCompletion = false;
      let costSum = 0;
      let hasCost = false;
      let currency: string | undefined;
      for (const e of matched) {
        if (typeof e.input_tokens === 'number' && Number.isFinite(e.input_tokens)) {
          promptSum += e.input_tokens;
          hasPrompt = true;
        }
        if (typeof e.output_tokens === 'number' && Number.isFinite(e.output_tokens)) {
          completionSum += e.output_tokens;
          hasCompletion = true;
        }
        if (e.cost_state !== 'unknown' && typeof e.cost_minor === 'number' && Number.isFinite(e.cost_minor)) {
          costSum += e.cost_minor;
          hasCost = true;
          if (!currency && e.currency) currency = e.currency;
        }
        if (e.model_ref) modelRef = e.model_ref;
      }
      const prompt_tokens = hasPrompt ? promptSum : null;
      const completion_tokens = hasCompletion ? completionSum : null;
      const total_tokens = hasPrompt || hasCompletion ? (prompt_tokens ?? 0) + (completion_tokens ?? 0) : null;
      const cost_minor = hasCost ? costSum : null;
      return {
        total_tokens,
        prompt_tokens,
        completion_tokens,
        cost_minor,
        ...(currency ? { currency } : {}),
        ...(modelRef ? { model_ref: modelRef } : {}),
        run_count: runRefs.size,
      };
    };

    const usage_rollup = computeUsage(todo);
    const subtaskUsages = subtasks.map((s) => computeUsage(s));
    if (subtasks.length > 0) {
      let subTotal = usage_rollup.total_tokens ?? 0;
      let hasSubTotal = usage_rollup.total_tokens !== null;
      let subCost = usage_rollup.cost_minor ?? 0;
      let hasSubCost = usage_rollup.cost_minor !== null;
      for (const su of subtaskUsages) {
        if (su.total_tokens !== null) {
          subTotal += su.total_tokens;
          hasSubTotal = true;
        }
        if (su.cost_minor !== null) {
          subCost += su.cost_minor;
          hasSubCost = true;
        }
      }
      usage_rollup.with_subtasks = {
        total_tokens: hasSubTotal ? subTotal : null,
        cost_minor: hasSubCost ? subCost : null,
        task_count: 1 + subtasks.length,
      };
    }

    return {
      todo: { ...todo, usage_rollup },
      dependencies,
      dependents,
      subtasks: subtasks.map((s, i) => ({ ...s, usage_rollup: subtaskUsages[i]! })),
      comments,
      usage_rollup,
    };
  }

  async dispatch(owner: string, ref: string, idempotencyKey?: string) {
    this.hooks.assertWritable();
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Todo dispatch requires an Idempotency-Key.');
    const todo = this.get(owner, ref);
    const scope = `${owner}:todo:${ref}:dispatch:${idempotencyKey}`;
    const existing = this.store.mutationIdempotency.get(scope);
    if (existing) {
      const runRef = existing.result as string;
      return { replayed: true, todo, run_ref: runRef, ...this.hooks.admission(owner, runRef) };
    }
    if (todo.kind !== 'task') throw bad('Only task todos can be dispatched.');
    if (!todo.assignee || todo.assignee.kind === 'me' || !todo.assignee.ref) {
      throw new ControlPlaneApiError(409, 'assignee_required', 'Assign the todo to a bot or team before dispatching.', false, 'assign_first');
    }
    if (!['open', 'blocked'].includes(todo.status)) {
      throw new ControlPlaneApiError(409, 'invalid_transition', `Cannot dispatch a todo that is ${todo.status}.`);
    }
    const run = await this.hooks.dispatch(owner, todo, idempotencyKey);
    todo.run_ref = run.run_ref;
    this.applyRun(todo, run.status);
    this.touch(todo);
    this.store.mutationIdempotency.set(scope, { digest: ref, result: run.run_ref });
    this.emit('todo.updated', todo, { action: 'dispatch', run_status: run.status });
    if (todo.review_needed) this.unlockDependents(owner, todo.todo_ref);
    return { replayed: false, todo, run_ref: run.run_ref, status: run.status, ...this.hooks.admission(owner, run.run_ref) };
  }

  /** Run 状态 → 待办：结束只给「本次结束待确认」，从不直接标 done */
  private applyRun(todo: TodoItem, status: string) {
    if (ACTIVE_RUN.has(status)) {
      todo.status = 'doing';
      todo.status_note = 'Bot 正在做。';
    } else if (status === 'waiting_approval') {
      todo.status = 'blocked';
      todo.status_note = '等你批准后继续。';
    } else if (status === 'unknown' || status === 'reconcile_required') {
      todo.status = 'unknown';
      todo.status_note = '运行状态不明，请先对账。';
    } else if (status === 'failed' || status === 'permission_denied') {
      todo.status = 'blocked';
      todo.status_note = '这次没跑成，看一下运行记录。';
    } else if (status === 'completed' || status === 'cancelled') {
      todo.status = 'doing';
      todo.review_needed = true;
      todo.status_note = '本次结束，等你确认是否完成。';
    }
  }

  private onEvent(e: Event) {
    if (e.event_type !== 'run.status_changed' && e.event_type !== 'run.stopped') return;
    const runRef = e.correlation.run_ref;
    const status = String(e.data.status ?? '');
    for (const todo of this.store.todos.values()) {
      if (todo.run_ref !== runRef || todo.status === 'done' || todo.status === 'cancelled') continue;
      const before = `${todo.status}|${todo.review_needed}`;
      const wasReviewNeeded = todo.review_needed === true;
      this.applyRun(todo, status);
      if (`${todo.status}|${todo.review_needed}` === before) continue;
      this.touch(todo);
      this.emit('todo.updated', todo, { run_status: status });
      if (!wasReviewNeeded && todo.review_needed === true) {
        this.unlockDependents(todo.owner_ref, todo.todo_ref);
      }
    }
  }
}
