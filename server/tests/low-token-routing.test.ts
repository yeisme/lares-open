import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';
import { executeNativeTool, getNativeToolSpec } from '../src/runtime/native-tools.js';
import { PaNativeRuntime, type PaNativeHostCallbacks } from '../src/runtime/pa-native.js';
import { ByokStore, byokStore, resolveActiveLlmConfig, resolveRouterLlmConfig } from '../src/steward/byok-store.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  byokStore.reset();
  stewardStore.reset();
  setEnv('LARES_SKIP_OLLAMA_PROBE', '1');
  for (const k of [
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'OPENROUTER_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'LARES_LLM_API_KEY',
    'LARES_LLM_BASE_URL',
    'LARES_LLM_MODEL',
  ]) {
    setEnv(k, undefined);
  }
});

afterEach(() => {
  byokStore.reset();
  stewardStore.reset();
  for (const [k, v] of savedEnv.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
});

describe('Wave 15A Low-Token Routing', () => {
  test('Layer 0 local management prompts return real workspace data with 0 fetch/LLM calls and record 0 tok local_deterministic step', async () => {
    const control = new ControlPlane();
    const owner = 'u_layer0';
    const steward = stewardFor(control);
    const botRef = control.createBot(owner, { display_name: '管家', job: 'chief_of_staff', role_summary: 'ops' }, 'b_l0').bot.bot_ref;

    // Configure BYOK and spy fetch — Layer 0 must NEVER invoke fetch even when BYOK is enabled
    byokStore.upsert(owner, 'openai', {
      api_key: 'sk-layer0-never-called-1234',
      model: 'gpt-4o',
      tier_models: { router_chat: 'gpt-4o-mini', balanced_work: 'gpt-4o' },
      enabled: true,
    });

    let fetchCalls = 0;
    steward.fetchImpl = (async () => {
      fetchCalls += 1;
      throw new Error('fetch should not be called by Layer 0');
    }) as unknown as typeof fetch;

    // Seed real workspace data: goal, todos, approval, and budget spend
    const goal = control.createGoal(owner, { title: '发布 Wave 15A', success_criteria: '全部单测通过' }, 'g_l0');
    control.todos.create(owner, { title: '核对路由契约', priority: 'p1' }, 't_l0_1');
    control.todos.create(owner, { title: '补齐低成本单测', priority: 'p2' }, 't_l0_2');

    // Create a pending approval via Tier 2 action
    const runRef = 'run_l0_wait';
    const nowIso = new Date().toISOString();
    control.store.runs.set(runRef, {
      ref: runRef,
      owner_ref: owner,
      goal_ref: goal.ref,
      role: 'lead',
      status: 'waiting_approval',
      queue_state: 'claimed',
      trigger: 'user',
      session_authority: 'personal_assistant_api_session',
      idempotency_key: 'idem_l0_run',
      summary: '等待确认发布脚本',
      revision: 1,
      bot_ref: botRef,
      runtime_ref: 'rt_pa_native',
      spawned_by: 'control_plane',
      created_at: nowIso,
      updated_at: nowIso,
    });
    control.requestApproval(owner, runRef, '发布脚本');

    const threadKey = `bot:${botRef}`;

    // 1. /status & 状态
    const statusOut = await control.paNative.runTurn(threadKey, '/status', { owner, botRef, runRef });
    expect(statusOut.status).toBe('done');
    if (statusOut.status === 'done') {
      expect(statusOut.reply).toContain('0 tok');
      expect(statusOut.reply).toContain('进行中目标 1 项');
      expect(statusOut.reply).toContain('未完成任务 2 项');
      expect(statusOut.reply).toContain('待审批 1 项');
    }

    const statusCnOut = await control.paNative.runTurn(threadKey, '当前状态', { owner, botRef });
    expect(statusCnOut.status).toBe('done');
    if (statusCnOut.status === 'done') {
      expect(statusCnOut.reply).toContain('进行中目标 1 项');
    }

    // 2. 任务列表 & /tasks & todos?
    const tasksOut = await control.paNative.runTurn(threadKey, '任务列表', { owner, botRef, runRef });
    expect(tasksOut.status).toBe('done');
    if (tasksOut.status === 'done') {
      expect(tasksOut.reply).toContain('核对路由契约');
      expect(tasksOut.reply).toContain('补齐低成本单测');
    }

    const todosCompat = await control.paNative.runTurn(threadKey, 'todos?', { owner, botRef });
    expect(todosCompat.status).toBe('done');
    if (todosCompat.status === 'done') {
      expect(todosCompat.reply).toContain('核对路由契约');
    }

    // 3. 待审批 & /approvals
    const approvalsOut = await control.paNative.runTurn(threadKey, '待审批', { owner, botRef, runRef });
    expect(approvalsOut.status).toBe('done');
    if (approvalsOut.status === 'done') {
      expect(approvalsOut.reply).toContain('1 项待审批');
      expect(approvalsOut.reply).toContain('等待确认发布脚本');
    }

    // 4. 预算 & /budget
    const budgetOut = await control.paNative.runTurn(threadKey, '预算', { owner, botRef, runRef });
    expect(budgetOut.status).toBe('done');
    if (budgetOut.status === 'done') {
      expect(budgetOut.reply).toContain('50000 tok');
      expect(budgetOut.reply).toContain('剩余 50000 tok');
    }

    // Verify ZERO upstream LLM / fetch calls happened
    expect(fetchCalls).toBe(0);

    // Verify 0 tok + local_deterministic steps recorded on the Run & SessionManager
    const runSteps = control.artifacts.steps(runRef);
    const localSteps = runSteps.filter((s) => s.title.includes('0 tok') && s.title.includes('local_deterministic'));
    expect(localSteps.length).toBeGreaterThanOrEqual(4);

    const entries = control.paNative.getThreadEntries(threadKey);
    const localStepEntries = entries.filter(
      (e) => e.type === 'custom_message' && e.customType === 'pa.local_step',
    );
    expect(localStepEntries.length).toBeGreaterThanOrEqual(6);
    for (const entry of localStepEntries) {
      if (entry.type === 'custom_message') {
        expect(entry.details).toMatchObject({ zero_token: true, local_deterministic: true });
      }
    }

    // Standalone PaNativeRuntime spy verifies modelReply / modelReplyStream are never called
    const recordedSteps: Array<{ title: string; toolName?: string }> = [];
    let modelReplyCalls = 0;
    const mockHost: PaNativeHostCallbacks = {
      emitStreamDelta: () => {},
      recordNativeStep: (_owner, _runRef, _kind, title, _status, toolName) => {
        recordedSteps.push({ title, toolName });
      },
      listOpenTodosSummary: () => ({ count: 1, titles: ['Mock Todo'] }),
      createPersonalTodo: (_o, title) => ({ todoRef: 'todo_mock', title }),
      requestTier2ToolApproval: () => ({ approvalRef: 'a1', runRef: 'r1', intentRef: 'i1', intentRevision: 1 }),
      completeApprovedToolAction: () => ({ receiptRef: 'rcpt1' }),
      postAssistantReply: () => {},
      modelReply: async () => {
        modelReplyCalls += 1;
        return { kind: 'done', text: 'should not run' };
      },
    };
    const standalone = new PaNativeRuntime(mockHost, false);
    await standalone.runTurn('bot:b_standalone', '/status', { owner: 'u_s', botRef: 'b_standalone' });
    expect(modelReplyCalls).toBe(0);
    expect(recordedSteps.length).toBe(1);
    expect(recordedSteps[0]?.title).toContain('0 tok');
    expect(recordedSteps[0]?.title).toContain('local_deterministic');
    standalone.dispose();
    control.dispose();
  });

  test('router_chat resolution prioritizes router_chat -> local ollama fast -> fast_daily -> default BYOK while keeping balanced_work intact', async () => {
    const store = new ByokStore();

    // 1. Both router_chat and balanced_work configured -> router_chat wins for chat, balanced_work preserved for heavy work
    store.upsert('u_r1', 'openai', {
      api_key: 'sk-router-test-1111',
      model: 'gpt-4o',
      tier_models: {
        router_chat: 'gpt-4o-mini-router',
        fast_daily: 'gpt-4o-mini',
        balanced_work: 'gpt-4o',
        deep_reasoning: 'o3-mini',
      },
      enabled: true,
    });

    const router1 = await resolveRouterLlmConfig('u_r1', { store, skipOllamaProbe: true });
    expect(router1?.model).toBe('gpt-4o-mini-router');
    expect(router1?.provider_id).toBe('openai');

    const heavy1 = await resolveActiveLlmConfig('u_r1', 'balanced_work', { store, skipOllamaProbe: true });
    expect(heavy1?.model).toBe('gpt-4o');

    // 2. Without router_chat, local ollama fast model is preferred when available
    const store2 = new ByokStore();
    store2.upsert('u_r2', 'openai', {
      api_key: 'sk-router-test-2222',
      model: 'gpt-4o',
      tier_models: {
        fast_daily: 'gpt-4o-mini',
        balanced_work: 'gpt-4o',
      },
      enabled: true,
    });
    const okOllamaFetch = (async () =>
      new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    const routerOllama = await resolveRouterLlmConfig('u_r2', {
      store: store2,
      env: {} as NodeJS.ProcessEnv,
      ollamaFetch: okOllamaFetch,
      skipOllamaProbe: false,
    });
    expect(routerOllama?.provider_id).toBe('ollama');
    expect(routerOllama?.model).toBe('qwen2.5:7b');

    // 3. Without router_chat and without ollama -> falls back to fast_daily
    const routerFast = await resolveRouterLlmConfig('u_r2', { store: store2, skipOllamaProbe: true });
    expect(routerFast?.provider_id).toBe('openai');
    expect(routerFast?.model).toBe('gpt-4o-mini');

    // 4. Without router_chat or fast_daily -> falls back to default BYOK model
    const store3 = new ByokStore();
    store3.upsert('u_r3', 'custom', {
      base_url: 'https://llm.local/v1',
      api_key: 'sk-custom-3333',
      model: 'custom-default-model',
      enabled: true,
    });
    const routerDefault = await resolveRouterLlmConfig('u_r3', { store: store3, skipOllamaProbe: true });
    expect(routerDefault?.model).toBe('custom-default-model');

    // 5. PUT /v1/byok/providers/:id exposes router_chat cleanly & preserves existing views
    const control = new ControlPlane();
    const handler = createHttpHandler(control);
    const headers = { 'x-user-ref': 'u_http_router', 'content-type': 'application/json' };
    const putRes = await handler(
      new Request('http://localhost/v1/byok/providers/deepseek', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          api_key: 'sk-ds-router-9999',
          model: 'deepseek-chat',
          router_chat: 'deepseek-chat-lite',
          tier_models: {
            balanced_work: 'deepseek-chat',
            deep_reasoning: 'deepseek-reasoner',
          },
          enabled: true,
        }),
      }),
    );
    expect(putRes?.status).toBe(200);
    const putBody = (await putRes!.json()) as {
      router_chat: string | null;
      tier_models: Record<string, string>;
    };
    expect(putBody.router_chat).toBe('deepseek-chat-lite');
    expect(putBody.tier_models.router_chat).toBe('deepseek-chat-lite');
    expect(putBody.tier_models.balanced_work).toBe('deepseek-chat');

    // Steward conversational reply uses router_chat and injects draft_task hint in system prompt
    const botRef = control.createBot('u_http_router', { display_name: '助手', job: 'chief_of_staff', role_summary: 'helper' }, 'b_r_chat').bot.bot_ref;
    type CapturedChatRequest = { model?: string; messages?: Array<{ role: string; content: string }> };
    let capturedBody: CapturedChatRequest | null = null;
    stewardFor(control).fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as CapturedChatRequest;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '建议拆分为独立任务。' } }],
          usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const chatOut = await control.paNative.runTurn(`bot:${botRef}`, '帮我重构整个认证模块并跑完所有集成测试', {
      owner: 'u_http_router',
      botRef,
    });
    expect(chatOut).toEqual({ status: 'done', reply: '建议拆分为独立任务。' });
    const parsedBody = capturedBody as CapturedChatRequest | null;
    expect(parsedBody?.model).toBe('deepseek-chat-lite');
    expect(parsedBody?.messages?.[0]?.content).toContain('draft_task');

    control.dispose();
  });

  test('native tools: draft_task, task_comment, and task_dag_status execute cleanly', async () => {
    const control = new ControlPlane();
    const owner = 'u_tools_dag';
    const botRef = control.createBot(owner, { display_name: 'DevBot', job: 'custom', role_summary: 'code' }, 'b_dag').bot.bot_ref;
    const ctx = { control, owner, botRef, threadKey: `bot:${botRef}` };

    expect(getNativeToolSpec('draft_task')?.tier).toBe(1);
    expect(getNativeToolSpec('task_comment')?.tier).toBe(1);
    expect(getNativeToolSpec('task_dag_status')?.tier).toBe(0);

    // 1. Create an upstream prerequisite task + a ready task + an in_review task
    const upstream = control.todos.create(owner, { title: 'Schema migration', priority: 'p1' }, 'up_1').todo;
    const readyTodo = control.todos.create(owner, { title: 'Docs update', priority: 'p2' }, 'ready_1').todo;
    const reviewTodo = control.todos.create(owner, { title: 'API refactor', priority: 'p1' }, 'rev_1').todo;
    reviewTodo.status = 'doing';
    reviewTodo.review_needed = true;

    // 2. Call draft_task referencing upstream blocker and worktree isolation
    const draftRes = await executeNativeTool(ctx, 'draft_task', {
      title: 'Implement Wave 15A router',
      description: 'Add Layer 0 deterministic routing and router_chat tier.',
      assignee_bot_ref: botRef,
      blocked_by: [upstream.todo_ref],
      use_worktree: true,
      acceptance_criteria: 'All unit tests pass with 0 fetch calls in Layer 0',
    });
    expect(draftRes.status).toBe('ok');
    const draftData = JSON.parse(draftRes.content) as {
      todo_ref: string;
      draft_status: string;
      use_worktree: boolean;
      blocked_by: string[];
      acceptance_criteria: string;
    };
    expect(draftData.draft_status).toBe('pending_confirm');
    expect(draftData.use_worktree).toBe(true);
    expect(draftData.blocked_by).toEqual([upstream.todo_ref]);
    expect(draftData.acceptance_criteria).toContain('0 fetch calls');

    // 3. Call task_comment on existing todo
    const commentRes = await executeNativeTool(ctx, 'task_comment', {
      todo_ref: readyTodo.todo_ref,
      body: '已补充示例与边界说明，等待复核。',
    });
    expect(commentRes.status).toBe('ok');
    const commentData = JSON.parse(commentRes.content) as {
      todo_ref: string;
      comment: { body: string; author_kind: string };
    };
    expect(commentData.todo_ref).toBe(readyTodo.todo_ref);
    expect(commentData.comment.body).toContain('等待复核');

    // 4. Call task_dag_status and verify counts across pending drafts, ready, blocked, in_review
    const blockedDownstream = control.todos.create(
      owner,
      { title: 'Run integration suite', blocked_by: [upstream.todo_ref] },
      'blk_1',
    ).todo;
    blockedDownstream.status = 'blocked';

    const dagRes = await executeNativeTool(ctx, 'task_dag_status', {});
    expect(dagRes.status).toBe('ok');
    const dag = JSON.parse(dagRes.content) as {
      total: number;
      counts: {
        pending_drafts: number;
        ready: number;
        blocked: number;
        in_review: number;
      };
      pending_drafts: Array<{ todo_ref: string }>;
      blocked_tasks: Array<{ todo_ref: string; unfinished_blockers: string[] }>;
      in_review_tasks: Array<{ todo_ref: string }>;
    };
    expect(dag.counts.pending_drafts).toBe(1);
    expect(dag.pending_drafts[0]?.todo_ref).toBe(draftData.todo_ref);
    expect(dag.counts.in_review).toBe(1);
    expect(dag.in_review_tasks[0]?.todo_ref).toBe(reviewTodo.todo_ref);
    expect(dag.counts.blocked).toBe(1);
    expect(dag.blocked_tasks[0]?.todo_ref).toBe(blockedDownstream.todo_ref);
    expect(dag.blocked_tasks[0]?.unfinished_blockers).toEqual([upstream.todo_ref]);
    expect(dag.counts.ready).toBe(2); // upstream + readyTodo

    control.dispose();
  });
});
