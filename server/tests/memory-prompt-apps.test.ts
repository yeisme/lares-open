import { describe, expect, test } from 'bun:test';
import { ControlPlaneApiError } from '../src/errors.js';
import {
  MemoryVaultService,
  PromptAppService,
  handleOfficeToolingAndConnectorRoutes,
  type PromptAppInput,
} from '../src/tooling/index.js';

const owner = 'alice';

const errOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    const e = error as ControlPlaneApiError;
    return `${e.status}:${e.code}`;
  }
  return 'no_error';
};

const writerApp: PromptAppInput = {
  name: '周报生成器',
  description: '按要点写周报',
  template: '请把以下要点写成周报：{{points}}，语气：{{tone}}',
  fields: [
    { name: 'points', label: '要点', kind: 'textarea', required: true },
    { name: 'tone', label: '语气', kind: 'select', options: ['正式', '轻松'], default_value: '正式', required: false },
  ],
  tool_mode: 'manual',
  allowed_tools: ['web_search'],
  incognito: false,
};

describe('memory vault', () => {
  test('plaintext secrets are scrubbed on write and never stored', () => {
    const vault = new MemoryVaultService();
    const created = vault.createMemory(
      owner,
      { content: '我的 key 是 sk-abcdef0123456789ABCDEF，别外传', tags: ['#工作', 'key'] },
      'idem_mem_1',
    );
    expect(created.memory.content_redacted).toBe(true);
    // 含密钥的记忆 fail-closed：正文不外露，只给脱敏预览
    expect(created.memory.content).toBe('');
    expect(created.memory.redacted_preview).toContain('剥离');
    expect(created.memory.tags).toEqual(['工作', 'key']);
    expect(JSON.stringify(created.memory)).not.toContain('sk-abcdef');
    expect(vault.audit.list().some((entry) => entry.event_type === 'memory.created')).toBe(true);
  });

  test('create requires an Idempotency-Key and replays consistently', () => {
    const vault = new MemoryVaultService();
    expect(errOf(() => vault.createMemory(owner, { content: '记得买牛奶' }))).toBe('400:idempotency_key_required');
    const first = vault.createMemory(owner, { content: '记得买牛奶' }, 'idem_a');
    const replay = vault.createMemory(owner, { content: '记得买牛奶' }, 'idem_a');
    expect(replay.memory.memory_ref).toBe(first.memory.memory_ref);
    expect(errOf(() => vault.createMemory(owner, { content: '完全不同的内容' }, 'idem_a'))).toBe('409:idempotency_conflict');
  });

  test('list filters by query/tag and masks content while locked', () => {
    const vault = new MemoryVaultService();
    vault.createMemory(owner, { content: '季度预算评审在周五', tags: ['finance'], sensitivity: 'private' }, 'idem_1');
    vault.createMemory(owner, { content: '喜欢的咖啡是浅烘', tags: ['life'], sensitivity: 'public' }, 'idem_2');

    expect(vault.listMemories(owner, { query: '预算' }).memories).toHaveLength(1);
    expect(vault.listMemories(owner, { tag: 'life' }).memories).toHaveLength(1);

    const locked = vault.listMemories(owner, { locked: true }).memories;
    const privateOne = locked.find((m) => m.tags.includes('finance'))!;
    expect(privateOne.content).toBe('');
    expect(privateOne.content_redacted).toBe(true);
    const publicOne = locked.find((m) => m.tags.includes('life'))!;
    expect(publicOne.content).toContain('浅烘');
  });

  test('patch and forget require If-Match, then clear content on forget', () => {
    const vault = new MemoryVaultService();
    const created = vault.createMemory(owner, { content: '旧内容' }, 'idem_p');
    const ref = created.memory.memory_ref;

    expect(errOf(() => vault.patchMemory(owner, ref, { content: '新内容' }))).toBe('428:precondition_required');
    expect(errOf(() => vault.patchMemory(owner, ref, { content: '新内容' }, 9))).toBe('409:revision_conflict');
    const patched = vault.patchMemory(owner, ref, { content: '新内容', importance: 2 }, 1);
    expect(patched.memory).toMatchObject({ content: '新内容', revision: 2, importance: 1 });

    expect(errOf(() => vault.forgetMemory(owner, ref))).toBe('428:precondition_required');
    const forgotten = vault.forgetMemory(owner, ref, 2);
    expect(forgotten.memory).toMatchObject({ state: 'forgotten', content: '', tags: [], revision: 3 });
    expect(vault.audit.list().some((entry) => entry.event_type === 'memory.forgotten')).toBe(true);
  });

  test('incognito turns skip extraction entirely', () => {
    const vault = new MemoryVaultService();
    const skipped = vault.extractFromTurn(owner, 'bot:bot_a', '我下周要去上海出差。预算大概三千块。', true);
    expect(skipped).toMatchObject({ skipped: true, reason: 'incognito', memories: [] });
    expect(vault.listMemories(owner).memories).toHaveLength(0);
    expect(vault.audit.list().some((entry) => entry.event_type === 'memory.extracted')).toBe(false);
  });

  test('extraction saves turn facts but drops sentence-level secrets and duplicates', () => {
    const vault = new MemoryVaultService();
    const result = vault.extractFromTurn(owner, 'bot:bot_a', '我下周要去上海出差。我的 key 是 sk-abcdef0123456789 请不要记。', false);
    expect(result.skipped).toBe(false);
    expect(result.memories[0]).toMatchObject({ source: 'auto', durability: 'temporary', thread_ref: 'bot:bot_a' });
    expect(JSON.stringify(result.memories)).not.toContain('sk-abcdef');

    const again = vault.extractFromTurn(owner, 'bot:bot_a', '我下周要去上海出差。', false);
    expect(again.memories).toHaveLength(0);
  });
});

describe('prompt apps', () => {
  test('creation validates template placeholders and requires an Idempotency-Key', () => {
    const apps = new PromptAppService();
    expect(errOf(() => apps.createPromptApp(owner, writerApp))).toBe('400:idempotency_key_required');

    const created = apps.createPromptApp(owner, writerApp, 'idem_app');
    expect(created.app).toMatchObject({ state: 'ready', tool_mode: 'manual', revision: 1 });
    expect(created.app.fields.map((f) => f.name)).toEqual(['points', 'tone']);

    const replay = apps.createPromptApp(owner, writerApp, 'idem_app');
    expect(replay.app.app_ref).toBe(created.app.app_ref);

    const undeclared = apps.createPromptApp(
      owner,
      { name: '坏模板', template: '{{missing_var}} 未声明', fields: [] },
      'idem_bad',
    );
    expect(undeclared.app.state).toBe('invalid');
    expect(errOf(() => apps.runPromptApp(owner, undeclared.app.app_ref, {}, 'idem_run_bad'))).toBe('409:invalid_state');

    expect(errOf(() => apps.createPromptApp(owner, { name: 'secret', template: 'use sk-abcdef0123456789', fields: [] }, 'idem_secret'))).toBe(
      '400:invalid_argument',
    );
  });

  test('running interpolates placeholders, enforces required inputs and respects incognito/tool_mode', () => {
    const apps = new PromptAppService();
    const created = apps.createPromptApp(owner, writerApp, 'idem_run');
    const ref = created.app.app_ref;

    expect(errOf(() => apps.runPromptApp(owner, ref, {}, 'idem_r1'))).toBe('400:invalid_argument');
    const run = apps.runPromptApp(owner, ref, { points: '上线了统计页' }, 'idem_r2');
    expect(run.run).toMatchObject({ status: 'accepted', tool_mode: 'manual', incognito: false, app_ref: ref });
    expect(run.run.resolved_prompt).toBe('请把以下要点写成周报：上线了统计页，语气：正式');

    // 幂等重放返回同一次执行
    const replay = apps.runPromptApp(owner, ref, { points: '上线了统计页' }, 'idem_r2');
    expect(replay.run.execution_ref).toBe(run.run.execution_ref);

    const incognitoApp = apps.createPromptApp(
      owner,
      { name: '无痕问答', template: '{{q}}', fields: [{ name: 'q', required: true }], incognito: true, tool_mode: 'none' },
      'idem_incog',
    );
    const incognitoRun = apps.runPromptApp(owner, incognitoApp.app.app_ref, { q: '敏感问题' }, 'idem_incog_run');
    expect(incognitoRun.run).toMatchObject({ incognito: true, tool_mode: 'none', sensitivity: 'secret' });
    expect(incognitoRun.run.redacted_preview).toContain('无痕');
  });

  test('patch and delete are revision guarded and audited', () => {
    const apps = new PromptAppService();
    const created = apps.createPromptApp(owner, writerApp, 'idem_patch');
    const ref = created.app.app_ref;

    expect(errOf(() => apps.patchPromptApp(owner, ref, { name: '改名' }))).toBe('428:precondition_required');
    expect(errOf(() => apps.patchPromptApp(owner, ref, { name: '改名' }, 7))).toBe('409:revision_conflict');
    const patched = apps.patchPromptApp(owner, ref, { name: '改名后的周报', pinned: true }, 1);
    expect(patched.app).toMatchObject({ name: '改名后的周报', pinned: true, revision: 2 });

    expect(errOf(() => apps.deletePromptApp(owner, ref))).toBe('428:precondition_required');
    expect(apps.deletePromptApp(owner, ref, 2)).toMatchObject({ deleted: true, app_ref: ref });
    expect(apps.listPromptApps(owner).apps).toHaveLength(0);
    expect(apps.audit.list().some((entry) => entry.event_type === 'prompt_app.deleted')).toBe(true);
  });
});

describe('memory and prompt app routes', () => {
  test('memory routes enforce guards and prompt app routes run', async () => {
    const memory = new MemoryVaultService();
    const promptApps = new PromptAppService();
    const ctx = { tooling: undefined as never, memory, promptApps };
    // tooling 在此文件不需要；路由只用到 memory / promptApps

    const createUrl = new URL('http://localhost/v1/memories');
    const noKey = await handleOfficeToolingAndConnectorRoutes(
      new Request(createUrl, { method: 'POST', body: JSON.stringify({ content: '记住这条' }) }),
      createUrl,
      owner,
      ctx,
    );
    expect(noKey!.status).toBe(400);

    const created = await handleOfficeToolingAndConnectorRoutes(
      new Request(createUrl, { method: 'POST', body: JSON.stringify({ content: '记住这条' }), headers: { 'Idempotency-Key': 'idem_route' } }),
      createUrl,
      owner,
      ctx,
    );
    expect(created!.status).toBe(201);
    const memoryRef = ((await created!.json()) as { memory: { memory_ref: string } }).memory.memory_ref;

    const forgetUrl = new URL(`http://localhost/v1/memories/${memoryRef}`);
    const noMatch = await handleOfficeToolingAndConnectorRoutes(new Request(forgetUrl, { method: 'DELETE' }), forgetUrl, owner, ctx);
    expect(noMatch!.status).toBe(428);
    const forgotten = await handleOfficeToolingAndConnectorRoutes(
      new Request(forgetUrl, { method: 'DELETE', headers: { 'If-Match': '1' } }),
      forgetUrl,
      owner,
      ctx,
    );
    expect(forgotten!.status).toBe(200);
    expect(((await forgotten!.json()) as { memory: { state: string } }).memory.state).toBe('forgotten');

    const appUrl = new URL('http://localhost/v1/prompt-apps');
    const appRes = await handleOfficeToolingAndConnectorRoutes(
      new Request(appUrl, { method: 'POST', body: JSON.stringify(writerApp), headers: { 'Idempotency-Key': 'idem_app_route' } }),
      appUrl,
      owner,
      ctx,
    );
    expect(appRes!.status).toBe(201);
    const appRef = ((await appRes!.json()) as { app: { app_ref: string } }).app.app_ref;

    const runUrl = new URL(`http://localhost/v1/prompt-apps/${appRef}/run`);
    const runRes = await handleOfficeToolingAndConnectorRoutes(
      new Request(runUrl, { method: 'POST', body: JSON.stringify({ inputs: { points: '发版完成' } }), headers: { 'Idempotency-Key': 'idem_run_route' } }),
      runUrl,
      owner,
      ctx,
    );
    expect(runRes!.status).toBe(202);
    const runBody = (await runRes!.json()) as { run: { schema: string; resolved_prompt: string } };
    expect(runBody.run.schema).toBe('assistant.prompt_app_run.v1');
    expect(runBody.run.resolved_prompt).toContain('发版完成');
  });
});
