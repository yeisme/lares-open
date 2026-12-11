import { describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';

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

describe('tasks DAG, draft lifecycle, rework comments, and observability', () => {

  test('draft lifecycle: createDraft (with idempotency), confirmDraft (worktree + dispatch + blocked), and discardDraft', async () => {
    const c = fresh();
    const d1 = c.todos.createDraft(
      owner,
      {
        title: '实现 DAG 视图',
        body: '完成前端依赖图组件',
        assignee: { kind: 'bot', ref: 'bot_pinax_archivist' },
        use_worktree: true,
        acceptance_criteria: '单元测试全部通过',
      },
      'draft_k1',
    );
    expect(d1.replayed).toBe(false);
    expect(d1.todo.draft_status).toBe('pending_confirm');
    expect(d1.todo.status).toBe('open');
    expect(d1.todo.source).toBe('bot');
    expect(d1.todo.use_worktree).toBe(true);
    expect(d1.todo.acceptance_criteria).toBe('单元测试全部通过');
    expect(c.store.events.some((e) => e.event_type === 'todo.draft_created' && e.aggregate_ref === d1.todo.todo_ref)).toBe(true);

    // Idempotency replay & conflict
    const replay = c.todos.createDraft(
      owner,
      {
        title: '实现 DAG 视图',
        body: '完成前端依赖图组件',
        assignee: { kind: 'bot', ref: 'bot_pinax_archivist' },
        use_worktree: true,
        acceptance_criteria: '单元测试全部通过',
      },
      'draft_k1',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.todo.todo_ref).toBe(d1.todo.todo_ref);
    expect(await errCode(() => c.todos.createDraft(owner, { title: '别的草稿' }, 'draft_k1'))).toBe('409:idempotency_conflict');

    // Confirm unblocked draft -> assigns worktree branch + dispatches fresh run
    const confirmed = await c.todos.confirmDraft(owner, d1.todo.todo_ref, 'confirm_k1');
    expect(confirmed.todo.draft_status).toBe('confirmed');
    expect(confirmed.todo.worktree_branch).toBe('lares/task-' + d1.todo.todo_ref.slice(-8));
    expect(confirmed.run_ref).toBeTruthy();
    expect(confirmed.todo.run_ref).toBe(confirmed.run_ref);
    expect(c.store.events.some((e) => e.event_type === 'todo.draft_confirmed' && e.aggregate_ref === d1.todo.todo_ref)).toBe(true);
    expect(await errCode(() => c.todos.confirmDraft(owner, d1.todo.todo_ref))).toBe('409:invalid_transition');

    // Confirm blocked draft -> sets status = 'blocked' without dispatching
    const downstream = c.todos.createDraft(owner, {
      title: '联调测试',
      assignee: { kind: 'bot', ref: 'bot_pinax_archivist' },
      blocked_by: [d1.todo.todo_ref],
      use_worktree: true,
    });
    const blockedConfirm = await c.todos.confirmDraft(owner, downstream.todo.todo_ref);
    expect(blockedConfirm.todo.draft_status).toBe('confirmed');
    expect(blockedConfirm.todo.status).toBe('blocked');
    expect(blockedConfirm.todo.worktree_branch).toBe('lares/task-' + downstream.todo.todo_ref.slice(-8));
    expect(blockedConfirm.run_ref).toBeUndefined();

    // Discard draft
    const d2 = c.todos.createDraft(owner, { title: '放弃的方案' });
    const discarded = c.todos.discardDraft(owner, d2.todo.todo_ref);
    expect(discarded.draft_status).toBe('discarded');
    expect(discarded.status).toBe('cancelled');
    expect(c.store.events.some((e) => e.event_type === 'todo.draft_discarded' && e.aggregate_ref === d2.todo.todo_ref)).toBe(true);
    expect(await errCode(() => c.todos.discardDraft(owner, d2.todo.todo_ref))).toBe('409:invalid_transition');
  });

  test('DAG cycle detection rejects multi-hop cycles with 400 cyclic_dependency', async () => {
    const c = fresh();
    const a = c.todos.create(owner, { title: 'Task A' }, 'cyc_a').todo;
    const b = c.todos.create(owner, { title: 'Task B', blocked_by: [a.todo_ref] }, 'cyc_b').todo;
    const d = c.todos.create(owner, { title: 'Task C', blocked_by: [b.todo_ref] }, 'cyc_c').todo;

    // Direct 2-node cycle A -> B -> A
    expect(await errCode(() => c.todos.update(owner, a.todo_ref, { blocked_by: [b.todo_ref] }, String(a.revision)))).toBe('400:cyclic_dependency');
    // 3-node cycle A -> C -> B -> A
    expect(await errCode(() => c.todos.update(owner, a.todo_ref, { blocked_by: [d.todo_ref] }, String(a.revision)))).toBe('400:cyclic_dependency');
    // Direct self-dep remains backward-compatible 400:invalid_argument
    expect(await errCode(() => c.todos.update(owner, a.todo_ref, { blocked_by: [a.todo_ref] }, String(a.revision)))).toBe('400:invalid_argument');
  });

  test('DAG auto-unlock unblocks downstream when upstream transitions to done or review_needed', async () => {
    const c = fresh();
    const up1 = c.todos.create(owner, { title: 'Upstream 1' }, 'up1').todo;
    const up2 = c.todos.create(owner, { title: 'Upstream 2', assignee: { kind: 'bot', ref: 'bot_pinax_archivist' } }, 'up2').todo;
    const down = c.todos.createDraft(owner, {
      title: 'Downstream',
      blocked_by: [up1.todo_ref, up2.todo_ref],
    }).todo;
    await c.todos.confirmDraft(owner, down.todo_ref);
    expect(c.todos.get(owner, down.todo_ref).status).toBe('blocked');

    // Finish up1 via act('done') -> down still blocked because up2 is unfinished
    c.todos.act(owner, up1.todo_ref, 'done');
    expect(c.todos.get(owner, down.todo_ref).status).toBe('blocked');

    // Dispatch up2 and complete its run -> review_needed = true -> down auto-unlocks to open!
    const dispatched = await c.todos.dispatch(owner, up2.todo_ref, 'up2_run');
    const run = c.store.runs.get(dispatched.run_ref)!;
    run.status = 'completed';
    c.store.emit('run.status_changed', run.ref, { run_ref: run.ref, owner_ref: owner }, { status: 'completed' });

    const up2After = c.todos.get(owner, up2.todo_ref);
    expect(up2After.review_needed).toBe(true);

    const downAfter = c.todos.get(owner, down.todo_ref);
    expect(downAfter.status).toBe('open');
    expect(downAfter.status_note).toContain(up2.todo_ref);
    expect(c.store.events.some((e) => e.event_type === 'todo.unblocked' && e.aggregate_ref === down.todo_ref)).toBe(true);
  });

  test('addComment bounds comments/body and dispatches rework run gracefully', async () => {
    const c = fresh();
    const { todo } = c.todos.create(
      owner,
      { title: 'Bot task', assignee: { kind: 'bot', ref: 'bot_pinax_archivist' } },
      'cmt_t1',
    );
    const firstRun = await c.todos.dispatch(owner, todo.todo_ref, 'cmt_d1');
    const runObj = c.store.runs.get(firstRun.run_ref)!;
    runObj.status = 'completed';
    c.store.emit('run.status_changed', runObj.ref, { run_ref: runObj.ref, owner_ref: owner }, { status: 'completed' });
    expect(c.todos.get(owner, todo.todo_ref).review_needed).toBe(true);

    // User review rework comment with oversized body (> 2000 chars) -> clamped + dispatches rework
    const rework = await c.todos.addComment(owner, todo.todo_ref, {
      body: '请补充边界测试 ' + 'x'.repeat(2500),
      author_kind: 'user',
      author_ref: owner,
    });
    expect(rework.comment.body.length).toBe(2000);
    expect(rework.dispatched_run_ref).toBeTruthy();
    expect(rework.dispatched_run_ref).not.toBe(firstRun.run_ref);
    expect(rework.comment.run_ref).toBe(rework.dispatched_run_ref);
    expect(rework.todo.run_ref).toBe(rework.dispatched_run_ref);
    expect(c.store.events.some((e) => e.event_type === 'todo.comment_added' && e.aggregate_ref === todo.todo_ref)).toBe(true);

    // resume_run: false does not dispatch
    const passive = await c.todos.addComment(owner, todo.todo_ref, {
      body: '只是备注',
      author_kind: 'user',
      resume_run: false,
    });
    expect(passive.dispatched_run_ref).toBeUndefined();

    // Graceful handling when dispatch fails (e.g. kill switch runtime engaged) & max 100 comments bound
    c.store.killSwitches.runtime = true;
    for (let i = 0; i < 105; i++) {
      await c.todos.addComment(owner, todo.todo_ref, {
        body: `comment #${i}`,
        author_kind: 'user',
      });
    }
    const finalTodo = c.todos.get(owner, todo.todo_ref);
    expect(finalTodo.comments?.length).toBe(100);
    expect(finalTodo.comments?.[99]?.body).toBe('comment #104');
  });

  test('getObservability aggregates linked runs and subtasks while preserving null when unreported', async () => {
    const c = fresh();
    const dep = c.todos.create(owner, { title: '前置设计' }, 'obs_dep').todo;
    const parent = c.todos.create(
      owner,
      { title: '主任务', assignee: { kind: 'bot', ref: 'bot_pinax_archivist' }, blocked_by: [dep.todo_ref] },
      'obs_parent',
    ).todo;
    const child = c.todos.create(owner, { title: '阻塞下游' , blocked_by: [parent.todo_ref] }, 'obs_child').todo;
    const sub1 = c.todos.create(
      owner,
      { title: '子任务 1', parent_ref: parent.todo_ref, assignee: { kind: 'bot', ref: 'bot_pinax_archivist' } },
      'obs_sub1',
    ).todo;
    const sub2 = c.todos.create(
      owner,
      { title: '子任务 2 (未上报)', parent_ref: parent.todo_ref },
      'obs_sub2',
    ).todo;

    // 1. Before any usage is reported -> all token & cost fields MUST stay null (never 0)
    const unlinkedObs = c.todos.getObservability(owner, parent.todo_ref, {
      runsForTodo: () => [],
      usageEntries: () => [],
    });
    expect(unlinkedObs.usage_rollup.total_tokens).toBeNull();
    expect(unlinkedObs.usage_rollup.prompt_tokens).toBeNull();
    expect(unlinkedObs.usage_rollup.completion_tokens).toBeNull();
    expect(unlinkedObs.usage_rollup.cost_minor).toBeNull();
    expect(unlinkedObs.usage_rollup.run_count).toBe(0);
    expect(unlinkedObs.usage_rollup.with_subtasks).toEqual({
      total_tokens: null,
      cost_minor: null,
      task_count: 3,
    });
    expect(unlinkedObs.dependencies.map((t) => t.todo_ref)).toEqual([dep.todo_ref]);
    expect(unlinkedObs.dependents.map((t) => t.todo_ref)).toEqual([child.todo_ref]);
    expect(unlinkedObs.subtasks.map((t) => t.todo_ref).sort()).toEqual([sub1.todo_ref, sub2.todo_ref].sort());

    // 2. Dispatch parent & sub1, record usage (parent has tokens only with unknown cost, sub1 has tokens + actual cost)
    const parentRun = await c.todos.dispatch(owner, parent.todo_ref, 'obs_r1');
    const sub1Run = await c.todos.dispatch(owner, sub1.todo_ref, 'obs_r2');

    c.usage.recordUsage(owner, {
      run_ref: parentRun.run_ref,
      runtime_kind: 'pa_native',
      model_ref: 'gpt-4o-mini',
      input_tokens: 100,
      output_tokens: 50,
      cost_state: 'unknown',
    });
    c.usage.recordUsage(owner, {
      run_ref: sub1Run.run_ref,
      runtime_kind: 'pa_native',
      model_ref: 'gpt-4o-mini',
      input_tokens: 200,
      output_tokens: 80,
      cost_minor: 12,
      currency: 'USD',
      cost_state: 'actual',
    });

    const obs = c.todos.getObservability(owner, parent.todo_ref, {
      runsForTodo: (t) =>
        [...c.store.runs.values()]
          .filter((r) => r.owner_ref === owner && (r.ref === t.run_ref || (r.dispatched_by?.kind === 'todo' && r.dispatched_by.ref === t.todo_ref)))
          .map((r) => ({ ref: r.ref })),
      usageEntries: () => c.usage.listUsage(owner).entries,
    });

    expect(obs.usage_rollup.prompt_tokens).toBe(100);
    expect(obs.usage_rollup.completion_tokens).toBe(50);
    expect(obs.usage_rollup.total_tokens).toBe(150);
    // Parent's own cost was unknown -> must remain null!
    expect(obs.usage_rollup.cost_minor).toBeNull();
    expect(obs.usage_rollup.model_ref).toBe('gpt-4o-mini');
    expect(obs.usage_rollup.run_count).toBe(1);
    // With subtasks: 150 + 280 = 430 tokens; cost = 12 (from sub1)
    expect(obs.usage_rollup.with_subtasks).toEqual({
      total_tokens: 430,
      cost_minor: 12,
      task_count: 3,
    });
  });

  test('HTTP routes for draft, confirm-draft, discard-draft, comments, and observability', async () => {
    const c = fresh();
    const server = createServer(c, 0);
    const base = `http://127.0.0.1:${server.port}`;
    const h = { 'content-type': 'application/json', 'x-user-ref': owner };

    try {
      // POST /v1/todos/draft
      const draftRes = await fetch(`${base}/v1/todos/draft`, {
        method: 'POST',
        headers: { ...h, 'idempotency-key': 'http_draft_1' },
        body: JSON.stringify({
          title: 'HTTP 草稿任务',
          body: '需要隔离分支',
          assignee: { kind: 'bot', ref: 'bot_pinax_archivist' },
          use_worktree: true,
          acceptance_criteria: '所有路由返回预期状态码',
        }),
      });
      expect(draftRes.status).toBe(201);
      const { todo: draft } = (await draftRes.json()) as {
        todo: { todo_ref: string; draft_status: string; use_worktree: boolean };
      };
      expect(draft.draft_status).toBe('pending_confirm');
      expect(draft.use_worktree).toBe(true);

      // POST /v1/todos/:ref/confirm-draft
      const confirmRes = await fetch(`${base}/v1/todos/${draft.todo_ref}/confirm-draft`, {
        method: 'POST',
        headers: { ...h, 'idempotency-key': 'http_confirm_1' },
      });
      expect([200, 202]).toContain(confirmRes.status);
      const confirmedData = (await confirmRes.json()) as {
        todo: { draft_status: string; worktree_branch: string };
        run_ref?: string;
      };
      expect(confirmedData.todo.draft_status).toBe('confirmed');
      expect(confirmedData.todo.worktree_branch).toBe('lares/task-' + draft.todo_ref.slice(-8));
      expect(confirmedData.run_ref).toBeTruthy();

      // POST /v1/todos/:ref/comments
      const cmtRes = await fetch(`${base}/v1/todos/${draft.todo_ref}/comments`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ body: '请加一条集成校验', author_kind: 'user' }),
      });
      expect(cmtRes.status).toBe(201);
      const cmtData = (await cmtRes.json()) as {
        comment: { body: string; run_ref?: string };
        dispatched_run_ref?: string;
      };
      expect(cmtData.comment.body).toBe('请加一条集成校验');
      expect(cmtData.dispatched_run_ref).toBeTruthy();

      // GET /v1/todos/:ref/observability
      const obsRes = await fetch(`${base}/v1/todos/${draft.todo_ref}/observability`, { headers: h });
      expect(obsRes.status).toBe(200);
      const obsData = (await obsRes.json()) as {
        todo: { todo_ref: string };
        comments: Array<{ body: string }>;
        usage_rollup: { run_count: number; total_tokens: number | null };
      };
      expect(obsData.todo.todo_ref).toBe(draft.todo_ref);
      expect(obsData.comments.length).toBe(1);
      expect(obsData.usage_rollup.run_count).toBeGreaterThanOrEqual(2);
      expect(obsData.usage_rollup.total_tokens).toBeNull();

      // POST /v1/todos/:ref/discard-draft
      const draft2Res = await fetch(`${base}/v1/todos/draft`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ title: '待丢弃草稿' }),
      });
      expect(draft2Res.status).toBe(201);
      const { todo: draft2 } = (await draft2Res.json()) as { todo: { todo_ref: string } };
      const discardRes = await fetch(`${base}/v1/todos/${draft2.todo_ref}/discard-draft`, {
        method: 'POST',
        headers: h,
      });
      expect(discardRes.status).toBe(200);
      const discarded = (await discardRes.json()) as { todo: { draft_status: string; status: string } };
      expect(discarded.todo.draft_status).toBe('discarded');
      expect(discarded.todo.status).toBe('cancelled');
    } finally {
      server.stop(true);
    }
  });
});
