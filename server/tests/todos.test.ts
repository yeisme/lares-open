import {describe, expect, test} from 'bun:test';
import {ControlPlaneApiError, createSeededControlPlane, createServer, FakeHermesAdapter} from '../src/core.js';
import {restoreStore, serializeStore} from '../src/persistence.js';
import {Store} from '../src/core.js';

const owner = 'yeisme';
const fresh = () => {
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  control.fakeReplyDelayMs = null;
  control.artifacts.stepDelayMs = null;
  return control;
};
const errCode = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    return `${(err as ControlPlaneApiError).status}:${(err as ControlPlaneApiError).code}`;
  }
  return 'no_error';
};

describe('assistant.todo.v1', () => {
  test('seeded todos appear in the snapshot; review_needed stays doing', () => {
    const c = fresh();
    const snap = c.snapshot(owner) as unknown as {todos: {todo_ref: string; status: string; review_needed?: boolean}[]};
    const brief = snap.todos.find((t) => t.todo_ref === 'todo_weekly_brief')!;
    expect(brief.status).toBe('doing');
    expect(brief.review_needed).toBe(true);
  });

  test('create validates input and needs an idempotency key', async () => {
    const c = fresh();
    expect(await errCode(() => c.todos.create(owner, {title: 'x'}))).toBe('400:idempotency_key_required');
    expect(await errCode(() => c.todos.create(owner, {title: ' '}, 'a'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'x'.repeat(201)}, 'a'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'x', priority: 'p9' as never}, 'a'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'x', assignee: {kind: 'bot', ref: 'bot_nope'}}, 'a'))).toBe('404:invalid_argument');
    const a = c.todos.create(owner, {title: '买咖啡豆'}, 'a');
    const b = c.todos.create(owner, {title: '买咖啡豆'}, 'a');
    expect(b.replayed).toBe(true);
    expect(b.todo.todo_ref).toBe(a.todo.todo_ref);
    expect(await errCode(() => c.todos.create(owner, {title: '买茶叶'}, 'a'))).toBe('409:idempotency_conflict');
  });

  test('update and delete need If-Match; stale revisions conflict', async () => {
    const c = fresh();
    const {todo} = c.todos.create(owner, {title: '写周报'}, 'u1');
    expect(await errCode(() => c.todos.update(owner, todo.todo_ref, {title: '写月报'}))).toBe('428:precondition_required');
    const next = c.todos.update(owner, todo.todo_ref, {title: '写月报', board_pos: {x: 10.4, y: 20, lane: 'open'}}, '1');
    expect(next.revision).toBe(2);
    expect(next.board_pos).toEqual({x: 10, y: 20, lane: 'open'});
    expect(await errCode(() => c.todos.update(owner, todo.todo_ref, {title: '再改'}, '1'))).toBe('409:revision_conflict');
    expect(await errCode(() => c.todos.update(owner, todo.todo_ref, {blocked_by: [todo.todo_ref]}, '2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.remove(owner, todo.todo_ref))).toBe('428:precondition_required');
    c.todos.remove(owner, todo.todo_ref, '2');
    expect(await errCode(() => c.todos.get(owner, todo.todo_ref))).toBe('404:not_found');
  });

  test('rank is validated, stored and clearable', async () => {
    const c = fresh();
    const {todo} = c.todos.create(owner, {title: '排序', rank: 1.5}, 'rk1');
    expect(todo.rank).toBe(1.5);
    const next = c.todos.update(owner, todo.todo_ref, {rank: 0.75}, '1');
    expect(next.rank).toBe(0.75);
    expect(next.revision).toBe(2);
    expect(await errCode(() => c.todos.update(owner, todo.todo_ref, {rank: Number.NaN}, '2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.update(owner, todo.todo_ref, {rank: '1' as never}, '2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.update(owner, todo.todo_ref, {rank: 1e13}, '2'))).toBe('400:invalid_argument');
    const cleared = c.todos.update(owner, todo.todo_ref, {rank: null as never}, '2');
    expect(cleared.rank).toBeUndefined();
  });

  test('deleting a todo clears it from blocked_by', () => {
    const c = fresh();
    const ref = 'todo_review_notes';
    c.todos.remove(owner, ref, String(c.todos.get(owner, ref).revision));
    expect(c.todos.get(owner, 'todo_calendar_conflict').blocked_by).toEqual([]);
  });

  test('actions follow the transition table; unknown only reconciles', async () => {
    const c = fresh();
    const {todo} = c.todos.create(owner, {title: '订会议室'}, 'x1');
    expect(c.todos.act(owner, todo.todo_ref, 'start').status).toBe('doing');
    expect(await errCode(() => c.todos.act(owner, todo.todo_ref, 'reopen'))).toBe('409:invalid_transition');
    expect(c.todos.act(owner, todo.todo_ref, 'done').status).toBe('done');
    expect(c.todos.act(owner, todo.todo_ref, 'reopen').status).toBe('open');
    c.store.todos.get(todo.todo_ref)!.status = 'unknown';
    expect(await errCode(() => c.todos.act(owner, todo.todo_ref, 'done'))).toBe('409:reconcile_required');
  });

  test('other owners cannot see or touch todos', async () => {
    const c = fresh();
    expect(c.todos.list('stranger')).toEqual([]);
    expect(await errCode(() => c.todos.get('stranger', 'todo_weekly_brief'))).toBe('404:not_found');
    expect(await errCode(() => c.todos.act('stranger', 'todo_weekly_brief', 'done'))).toBe('404:not_found');
  });

  test('dispatch needs a bot or team assignee', async () => {
    const c = fresh();
    const {todo} = c.todos.create(owner, {title: '自己做的事', assignee: {kind: 'me'}}, 'd0');
    expect(await errCode(() => c.todos.dispatch(owner, todo.todo_ref, 'd1'))).toBe('409:assignee_required');
    expect(await errCode(() => c.todos.dispatch(owner, todo.todo_ref))).toBe('400:idempotency_key_required');
    expect(await errCode(() => c.todos.dispatch(owner, 'note_ideas', 'd2'))).toBe('400:invalid_argument');
  });

  test('a finished run marks the todo review_needed, never done, and the goal stays active', async () => {
    const c = fresh();
    const {todo} = c.todos.create(owner, {title: '核对日程', assignee: {kind: 'bot', ref: 'bot_pinax_archivist'}}, 'r0');
    const result = await c.todos.dispatch(owner, todo.todo_ref, 'r1');
    expect(result.todo.status).toBe('doing');
    const again = await c.todos.dispatch(owner, todo.todo_ref, 'r1');
    expect(again.replayed).toBe(true);
    expect(again.run_ref).toBe(result.run_ref);
    const run = c.store.runs.get(result.run_ref)!;
    run.status = 'completed';
    c.store.emit('run.status_changed', run.ref, {run_ref: run.ref, owner_ref: owner}, {status: 'completed'});
    const after = c.todos.get(owner, todo.todo_ref);
    expect(after.status).toBe('doing');
    expect(after.review_needed).toBe(true);
    expect(c.store.goals.get(after.goal_ref!)!.status).toBe('active');
    expect(c.todos.act(owner, todo.todo_ref, 'done').review_needed).toBeUndefined();
  });

  test('team dispatch reuses the team goal; unknown run maps to unknown todo', async () => {
    const c = fresh();
    c.store.agentTeams.get('team_research_cell')!.policy.max_concurrent_runs = 9;
    const result = await c.todos.dispatch(owner, 'todo_review_notes', 't1');
    expect(c.todos.get(owner, 'todo_review_notes').goal_ref).toBe('goal_pinax_review_02');
    c.store.emit('run.status_changed', result.run_ref, {run_ref: result.run_ref, owner_ref: owner}, {status: 'unknown'});
    expect(c.todos.get(owner, 'todo_review_notes').status).toBe('unknown');
  });

  test('todos survive serialize / restore', () => {
    const c = fresh();
    const copy = new Store();
    restoreStore(copy, JSON.parse(JSON.stringify(serializeStore(c.store))));
    expect(copy.todos.get('todo_weekly_brief')!.title).toBe('整理本周运行复盘周报');
  });

  test('http routes: create, patch with If-Match, lock redacts body', async () => {
    const c = fresh();
    const server = createServer(c, 0);
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const h = {'content-type': 'application/json', 'x-user-ref': owner};
      const created = await fetch(`${base}/v1/todos`, {method: 'POST', headers: {...h, 'idempotency-key': 'h1'}, body: JSON.stringify({title: '路由测试', body: '私密内容'})});
      expect(created.status).toBe(201);
      const {todo} = (await created.json()) as {todo: {todo_ref: string; revision: number}};
      const noMatch = await fetch(`${base}/v1/todos/${todo.todo_ref}`, {method: 'PATCH', headers: h, body: JSON.stringify({title: '改'})});
      expect(noMatch.status).toBe(428);
      const ok = await fetch(`${base}/v1/todos/${todo.todo_ref}`, {method: 'PATCH', headers: {...h, 'if-match': String(todo.revision)}, body: JSON.stringify({title: '改'})});
      expect(ok.status).toBe(200);
      c.store.deviceLocked.set(owner, true);
      const list = (await (await fetch(`${base}/v1/todos`, {headers: h})).json()) as {todos: {todo_ref: string; body?: string; body_redacted?: boolean}[]};
      const mine = list.todos.find((t) => t.todo_ref === todo.todo_ref)!;
      expect(mine.body).toBeUndefined();
      expect(mine.body_redacted).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test('todo tags normalize, validate, persist, and filter via GET /v1/todos?tag=', async () => {
    const c = fresh();
    expect(c.todos.get(owner, 'todo_weekly_brief').tags).toEqual(['周报', '运维']);
    const {todo} = c.todos.create(owner, {title: '标签任务', tags: [' #研究 ', 'Pinax', 'pinax', '周报']}, 'tag_k1');
    expect(todo.tags).toEqual(['研究', 'Pinax', '周报']);

    expect(await errCode(() => c.todos.create(owner, {title: 'bad', tags: ['a b']}, 'tag_bad1'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'bad', tags: ['a,b']}, 'tag_bad2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'bad', tags: ['']}, 'tag_bad3'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'bad', tags: ['字'.repeat(25)]}, 'tag_bad4'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {title: 'bad', tags: ['1', '2', '3', '4', '5', '6', '7', '8', '9']}, 'tag_bad5'))).toBe('400:invalid_argument');

    const updated = c.todos.update(owner, todo.todo_ref, {tags: ['#新标签']}, '1');
    expect(updated.tags).toEqual(['新标签']);

    const server = createServer(c, 0);
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const res = await fetch(`${base}/v1/todos?tag=${encodeURIComponent('pinax')}`, {headers: {'x-user-ref': owner}});
      expect(res.status).toBe(200);
      const data = (await res.json()) as {todos: {todo_ref: string}[]};
      expect(data.todos.map((t) => t.todo_ref)).toEqual(['todo_review_notes']);
    } finally {
      server.stop(true);
    }
  });

  test('task-management v2: projects, sections, subtasks, schedule, props, breakdown, and view describe', async () => {
    const c = fresh();
    const caps = c.capabilities(owner);
    expect(caps.features.todo_projects).toBe(true);
    expect(caps.features.todo_subtasks).toBe(true);
    expect(caps.features.todo_schedule).toBe(true);
    expect(caps.features.todo_props).toBe(true);
    expect(caps.features.todo_breakdown).toBe(true);
    expect(caps.features.todo_view_describe).toBe(true);

    // Create project with sections & prop_defs
    const createdProj = c.todos.createProject(owner, {
      name: '内网测试项目',
      color: 'teal',
      sections: [{ name: '规划' }, { name: '执行' }],
      prop_defs: [
        { key: 'points', label: '点数', type: 'number' },
        { key: 'stage', label: '阶段', type: 'select', options: ['草稿', '验收'] },
      ],
    }, 'prj_k1');
    expect(createdProj.replayed).toBe(false);
    const proj = createdProj.project;
    expect(c.todos.createProject(owner, {
      name: '内网测试项目',
      color: 'teal',
      sections: [{ name: '规划' }, { name: '执行' }],
      prop_defs: [
        { key: 'points', label: '点数', type: 'number' },
        { key: 'stage', label: '阶段', type: 'select', options: ['草稿', '验收'] },
      ],
    }, 'prj_k1').replayed).toBe(true);

    // Todo with project, section, start_at<=due_at, props
    const {todo: parent} = c.todos.create(owner, {
      title: '完成项目方案',
      project_ref: proj.project_ref,
      section_ref: proj.sections[0]!.section_ref,
      start_at: '2026-11-10T01:00:00Z',
      due_at: '2026-11-12T01:00:00Z',
      props: { points: 5, stage: '草稿' },
    }, 'td_v2_1');
    expect(parent.project_ref).toBe(proj.project_ref);
    expect(parent.props).toEqual({ points: 5, stage: '草稿' });

    // Invalid start_at > due_at and invalid prop type/option -> 400
    expect(await errCode(() => c.todos.create(owner, {
      title: 'bad schedule',
      start_at: '2026-11-15T01:00:00Z',
      due_at: '2026-11-12T01:00:00Z',
    }, 'td_v2_bad1'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.create(owner, {
      title: 'bad prop',
      project_ref: proj.project_ref,
      props: { points: 'not-a-number' as never },
    }, 'td_v2_bad2'))).toBe('400:invalid_argument');

    // One-level subtask enforcement
    const {todo: sub} = c.todos.create(owner, {
      title: '起草初稿',
      parent_ref: parent.todo_ref,
      project_ref: proj.project_ref,
    }, 'td_v2_sub1');
    expect(sub.parent_ref).toBe(parent.todo_ref);
    expect(await errCode(() => c.todos.create(owner, {
      title: '孙任务',
      parent_ref: sub.todo_ref,
    }, 'td_v2_sub2'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.update(owner, parent.todo_ref, { parent_ref: 'todo_inbox_print' }, String(parent.revision)))).toBe('400:invalid_argument');

    // Breakdown proposal (read-only) & note/subtask rejection
    const bp = c.todos.breakdown(owner, parent.todo_ref, '先查接口');
    expect(bp.todo_ref).toBe(parent.todo_ref);
    expect(bp.steps.length).toBeGreaterThanOrEqual(3);
    expect(await errCode(() => c.todos.breakdown(owner, sub.todo_ref))).toBe('400:invalid_argument');
    expect(await errCode(() => c.todos.breakdown(owner, 'note_ideas'))).toBe('400:invalid_argument');

    // View describe
    const vp = c.describeTodoView(owner, '运维周报里高优先级且本周到期，按优先级分组，表格');
    expect(vp.layout).toBe('table');
    expect(vp.group_by).toBe('priority');
    expect(vp.query).toContain('项目:运维周报');
    expect(vp.query).toContain('本周');

    // HTTP routes for projects, breakdown, describe & project deletion moving tasks to inbox
    const server = createServer(c, 0);
    const base = `http://127.0.0.1:${server.port}`;
    const h = {'content-type': 'application/json', 'x-user-ref': owner};
    try {
      const delRes = await fetch(`${base}/v1/todo-projects/${proj.project_ref}`, {
        method: 'DELETE',
        headers: {...h, 'if-match': String(proj.revision)},
      });
      expect(delRes.status).toBe(200);
      const delData = (await delRes.json()) as {deleted: boolean; moved_todos: Array<{todo_ref: string}>};
      expect(delData.deleted).toBe(true);
      expect(delData.moved_todos.some((t) => t.todo_ref === parent.todo_ref)).toBe(true);
      expect(c.todos.get(owner, parent.todo_ref).project_ref).toBeUndefined();

      const descRes = await fetch(`${base}/v1/todo-views:describe`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({text: '我的#周报任务，用看板'}),
      });
      expect(descRes.status).toBe(200);
      const descData = (await descRes.json()) as {layout?: string; query: string};
      expect(descData.layout).toBe('board');
      expect(descData.query).toContain('@me');
      expect(descData.query).toContain('#周报');
    } finally {
      server.stop(true);
    }
  });
});
