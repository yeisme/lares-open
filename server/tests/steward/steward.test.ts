import { verticalModuleFlag } from '../helpers/vertical-modules.js';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../../src/core.js';
import { byokStore } from '../../src/steward/byok-store.js';
import { stewardStore } from '../../src/steward/store.js';
import { stewardFor } from '../../src/steward/service.js';

const ENV = [
  'PA_AUTH_MODE',
  'NODE_ENV',
  'TZ',
  'LARES_LLM_BASE_URL',
  'LARES_LLM_API_KEY',
  'LARES_LLM_MODEL',
  'PA_LLM_API_KEY',
  'LARES_SKIP_OLLAMA_PROBE',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'GEMINI_API_KEY',
  'GEMINI_BASE_URL',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_BASE_URL',
  'OPENROUTER_API_KEY',
  'OPENROUTER_BASE_URL',
];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const KEY = 'sk-test-0123456789abcd';
let server: ReturnType<typeof createServer>;
let control: ControlPlane;
let base = '';
let fake: ReturnType<typeof Bun.serve>;
type Seen = { auth: string | null; body: { model: string; messages: Array<{ role: string; content: string }>; max_tokens: number; stream: boolean } };
let seen: Seen[] = [];
/** 假模型的行为：ok 带 usage / ok 不带 usage / 500 / 401 / 垃圾 */
let mode: 'ok' | 'no_usage' | 'e500' | 'e401' | 'garbage' = 'ok';
let replyText = '早安。今天最要紧的是「交周报」。';
/** 竞态模拟：模型响应到达时把设备锁屏（服务端 fetch 内生效） */
let lockOnServe = false;

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-user-ref': 'u1', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const getJson = async <T = Record<string, any>>(path: string, headers: Record<string, string> = {}) => (await (await call('GET', path, undefined, headers)).json()) as T;
const configure = async (patch: Record<string, unknown>) => {
  const cur = await getJson('/v1/steward');
  return call('PUT', '/v1/steward/settings', { expected_revision: cur.settings.revision, ...patch });
};
const modelOn = () => configure({ base_url: `http://127.0.0.1:${fake.port}/v1`, model: 'test-model', api_key: KEY, enabled: true });

beforeEach(() => {
  seen = []; mode = 'ok'; replyText = '早安。今天最要紧的是「交周报」。'; lockOnServe = false;
  stewardStore.reset();
  byokStore.reset();
  process.env.PA_AUTH_MODE = 'dev_owner'; process.env.NODE_ENV = 'test'; process.env.TZ = 'Asia/Shanghai';
  process.env.LARES_SKIP_OLLAMA_PROBE = '1';
  for (const k of [
    'LARES_LLM_BASE_URL',
    'LARES_LLM_API_KEY',
    'LARES_LLM_MODEL',
    'PA_LLM_API_KEY',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'GEMINI_API_KEY',
    'GEMINI_BASE_URL',
    'DEEPSEEK_API_KEY',
    'DEEPSEEK_BASE_URL',
    'OPENROUTER_API_KEY',
    'OPENROUTER_BASE_URL',
  ]) delete process.env[k];
  fake = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async (req) => {
    seen.push({ auth: req.headers.get('authorization'), body: await req.json() as Seen['body'] });
    if (lockOnServe) control.store.deviceLocked.set('u1', true);
    if (mode === 'e500') return new Response('boom', { status: 500 });
    if (mode === 'e401') return Response.json({ error: { message: `bad key ${KEY}` } }, { status: 401 });
    if (mode === 'garbage') return Response.json({ nope: true });
    return Response.json({
      choices: [{ message: { role: 'assistant', content: replyText } }],
      ...(mode === 'ok' ? { usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } } : {}),
    });
  } });
  control = new ControlPlane();
  server = createServer(control, 0, '127.0.0.1');
  base = `http://127.0.0.1:${server.port}`;
});
afterEach(() => {
  server.stop(true); fake.stop(true); control.dispose(); stewardStore.reset(); byokStore.reset();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

test('defaults: model off, key never returned, settings need a revision and a complete model config', async () => {
  const o = await getJson('/v1/steward');
  expect(o.schema).toBe('lares.steward.v1');
  expect(o.settings).toMatchObject({ enabled: false, ready: false, api_key_set: false, daily_token_budget: 50000, brief_time: '08:30', revision: 0 });
  expect(o.spend_today).toMatchObject({ used_tokens: 0, unknown_tokens: 0, budget_tokens: 50000 });
  expect((await call('PUT', '/v1/steward/settings', { model: 'x' })).status).toBe(428);
  expect((await call('PUT', '/v1/steward/settings', { expected_revision: 5, model: 'x' })).status).toBe(409);
  expect((await configure({ enabled: true })).status).toBe(400);
  expect((await configure({ base_url: 'ftp://x' })).status).toBe(400);
  expect((await configure({ base_url: 'https://user:pw@example.com/v1' })).status).toBe(400);
  expect((await configure({ timezone: 'Mars/Base' })).status).toBe(400);
  expect((await configure({ brief_time: '25:00' })).status).toBe(400);

  const res = await modelOn();
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toContain(KEY);
  const after = JSON.parse(text);
  expect(after.settings).toMatchObject({ enabled: true, ready: true, api_key_set: true, api_key_source: 'settings', api_key_hint: '…abcd', model: 'test-model' });
  expect(after.steward_bot_ref).toMatch(/^bot_/);
  // 只改别的字段时密钥保留；显式清空后就不能再开启
  expect((await (await configure({ daily_token_budget: 9000 })).json()).settings.api_key_set).toBe(true);
  expect((await configure({ api_key: '' })).status).toBe(400);
  // 别的 owner 看不到
  expect((await getJson('/v1/steward', { 'x-user-ref': 'u2' })).settings.enabled).toBe(false);
});

test('test connection calls the OpenAI-compatible endpoint and counts usage against today', async () => {
  expect((await (await call('POST', '/v1/steward/test')).json()).code).toBe('model_not_configured');
  await configure({ base_url: `http://127.0.0.1:${fake.port}/v1`, model: 'test-model', api_key: KEY });
  replyText = '在的';
  const r = await (await call('POST', '/v1/steward/test')).json();
  expect(r).toMatchObject({ ok: true, reply_preview: '在的' });
  expect(seen[0]!.auth).toBe(`Bearer ${KEY}`);
  expect(seen[0]!.body).toMatchObject({ model: 'test-model', stream: false, max_tokens: 16 });
  expect(r.spend_today).toMatchObject({ used_tokens: 120, calls: 1, reserved_tokens: 0 });

  mode = 'e401';
  const bad = await (await call('POST', '/v1/steward/test')).text();
  expect(JSON.parse(bad)).toMatchObject({ ok: false, code: 'invalid_api_key' });
  expect(bad).not.toContain(KEY);
});

test('locked steward routes redact brief content and reject manual generation', async () => {
  const generated = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'locked-seed' })).json();
  const privateBrief = { ...generated.brief, brief_ref: 'locked-private', text: 'PRIVATE BRIEF — 交周报', facts: { ...generated.brief.facts, overdue: [{ todo_ref: 'todo_private', title: '交周报', due_at: '2026-11-14T09:00:00Z' }] } };
  stewardStore.put('brief', 'u1|locked-private', 'u1', privateBrief);
  control.store.deviceLocked.set('u1', true);

  const overview = await getJson('/v1/steward');
  expect(overview.device_locked).toBe(true);
  expect(overview.latest_brief.text).toBe('');
  expect(overview.latest_brief.facts.overdue[0]?.title ?? '').toBe('');
  expect(overview.latest_brief.redacted_preview).toBe('已保护（锁屏）');

  const history = await getJson('/v1/steward/briefs');
  expect(history.briefs[0].text).toBe('');
  expect(JSON.stringify(history)).not.toContain('交周报');
  expect((await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'locked-new' })).status).toBe(423);
});

test('brief response stays redacted when the device locks during the model call, and the replay path is projected too', async () => {
  await modelOn();
  // 竞态模拟：模型响应到达时（fetch 处理内）另一请求把设备锁屏
  lockOnServe = true;
  const raced = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'race-1' })).json();
  lockOnServe = false;
  expect(raced.brief.text).toBe('');
  expect(raced.brief.redacted_preview).toBe('已保护（锁屏）');
  expect(JSON.stringify(raced)).not.toContain(replyText);

  // replay 路径：解锁后生成明文；锁屏后重放波 fail-closed 拒绝（423），不回传内容
  control.store.deviceLocked.set('u1', false);
  const plain = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'replay-lock' })).json();
  expect(plain.brief.text.length).toBeGreaterThan(0);
  control.store.deviceLocked.set('u1', true);
  const replayRes = await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'replay-lock' });
  expect(replayRes.status).toBe(423);
  expect((await replayRes.json()).error.code).toBe('device_locked');
});

test('brief: template when the model is off, model text when on, idempotent manual generation, posted to the steward chat', async () => {
  const soon = new Date(Date.now() + 30 * 60_000).toISOString();
  const past = new Date(Date.now() - 3 * 3600_000).toISOString();
  control.todos.create('u1', { title: '交周报', due_at: soon, priority: 'p1' }, 'k1');
  control.todos.create('u1', { title: '回复房东', due_at: past }, 'k2');

  const r1 = await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'b1' });
  expect(r1.status).toBe(201);
  const b1 = (await r1.json()).brief;
  expect(b1).toMatchObject({ source: 'template', fallback_reason: 'model_off', trigger: 'manual' });
  expect(b1.text).toContain('已逾期 1 项');
  expect(b1.text).toContain('回复房东');
  expect(b1.facts.overdue[0].title).toBe('回复房东');
  expect(seen.length).toBe(0);
  expect((await call('POST', '/v1/steward/brief', {})).status).toBe(400);
  const replay = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'b1' })).json();
  expect(replay).toMatchObject({ replayed: true, brief: { brief_ref: b1.brief_ref } });

  await modelOn();
  const b2 = (await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'b2' })).json()).brief;
  expect(b2).toMatchObject({ source: 'model', model: 'test-model', text: replyText, usage: { total_tokens: 120 } });
  const userMsg = seen.at(-1)!.body.messages.at(-1)!.content;
  expect(userMsg).toContain('交周报');
  expect(seen.at(-1)!.body.messages[0]!.content).toContain('不编造');

  const botRef = (await getJson('/v1/steward')).steward_bot_ref as string;
  const thread = control.store.chatMessages.get(`bot:${botRef}`) ?? [];
  expect(thread.filter((m) => m.author.kind === 'bot').map((m) => m.body)).toContain(replyText);
  expect((await getJson('/v1/steward/briefs?limit=5')).briefs.length).toBe(2);
});

test('budget: refuses when the reservation would exceed it and falls back to the template; unknown spend is never 0', async () => {
  await modelOn();
  await configure({ daily_token_budget: 500 });
  const b = (await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'x1' })).json()).brief;
  expect(b).toMatchObject({ source: 'template', fallback_reason: 'budget_exhausted' });
  expect(seen.length).toBe(0);

  await configure({ daily_token_budget: 50000 });
  mode = 'e500';
  const u = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'x2' })).json();
  expect(u.brief).toMatchObject({ source: 'template', fallback_reason: 'upstream_error' });
  expect(u.spend_today.unknown_tokens).toBeGreaterThan(0);
  expect(u.spend_today.unknown_calls).toBe(1);
  expect(u.spend_today.used_tokens).toBe(0);

  mode = 'garbage';
  const g = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'x3' })).json();
  expect(g.spend_today.unknown_calls).toBe(2);

  mode = 'no_usage';
  const n = await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'x4' })).json();
  expect(n.brief.source).toBe('model');
  expect(n.spend_today.estimated_calls).toBe(1);
  expect(n.spend_today.used_tokens).toBeGreaterThan(0);

  // 熔断开关拉下时不调模型
  control.store.killSwitches.runtime = true;
  const before = seen.length;
  const k = (await (await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'x5' })).json()).brief;
  expect(k.fallback_reason).toBe('kill_switch');
  expect(seen.length).toBe(before);
});

test('tick: one scheduled brief per day after brief_time, nudges deduped per day and silent at night', async () => {
  const svc = stewardFor(control);
  let now = new Date('2026-11-12T00:10:00Z'); // 08:10 上海
  svc.now = () => now;
  await configure({ timezone: 'Asia/Shanghai', brief_time: '08:30' });
  control.todos.create('u1', { title: '交周报', due_at: '2026-11-12T01:20:00Z' }, 'k1');
  control.todos.create('u1', { title: '已完成的', due_at: '2026-11-11T00:00:00Z' }, 'k2');
  const done = control.todos.list('u1').find((t) => t.title === '已完成的')!;
  control.store.todos.set(done.todo_ref, { ...done, status: 'done' });

  expect((await svc.tick('u1')).brief).toBeUndefined();
  now = new Date('2026-11-12T00:31:00Z'); // 08:31，交周报 49 分钟后到期
  const t1 = await svc.tick('u1');
  expect(t1.brief).toBeDefined();
  expect(t1.nudges).toBe(1);
  const t2 = await svc.tick('u1');
  expect(t2).toEqual({ nudges: 0 });

  const botRef = svc.stewardBotRef('u1')!;
  const bodies = (control.store.chatMessages.get(`bot:${botRef}`) ?? []).map((m) => m.body);
  expect(bodies.filter((b) => b.startsWith('提醒')).length).toBe(1);
  expect(bodies.join('\n')).not.toContain('已完成的');

  // 逾期是另一种提醒，当天也只一次；夜里不提醒
  now = new Date('2026-11-12T14:30:00Z'); // 22:30
  expect((await svc.tick('u1')).nudges).toBe(0);
  now = new Date('2026-11-12T23:10:00Z'); // 次日 07:10
  expect((await svc.tick('u1')).nudges).toBe(1);
});

test('chat: native bots answer with the configured model and its history; budget exhaustion is reported, not faked', async () => {
  const botRef = control.createBot('u1', { display_name: '研究员', job: 'custom', role_summary: '查资料' }, 'bk').bot.bot_ref;
  const off = await control.paNative.sendTurn(`bot:${botRef}`, '你好', { owner: 'u1', botRef });
  expect(off.status).toBe('done');
  expect(seen.length).toBe(0);

  await modelOn();
  replyText = '你好，我是研究员。';
  const on = await control.paNative.sendTurn(`bot:${botRef}`, '你是谁', { owner: 'u1', botRef });
  expect(on).toEqual({ status: 'done', reply: '你好，我是研究员。' });
  const msgs = seen.at(-1)!.body.messages;
  expect(msgs[0]!.content).toContain('研究员');
  expect(msgs.at(-1)).toEqual({ role: 'user', content: '你是谁' });

  mode = 'e500';
  expect((await control.paNative.sendTurn(`bot:${botRef}`, '再说一次', { owner: 'u1', botRef })).status).toBe('unknown');

  mode = 'ok';
  await configure({ daily_token_budget: 100 });
  const over = await control.paNative.sendTurn(`bot:${botRef}`, '还在吗', { owner: 'u1', botRef });
  expect(over.status).toBe('rejected');
  expect((over as { message: string }).message).toContain('额度');
});

test('steward documents persist across restarts (PGlite)', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { openDualModeAssistantDb } = await import('../../src/db/client.js');
  const dir = mkdtempSync(`${tmpdir()}/lares-steward-`);
  try {
    const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    await stewardStore.attach(o1.db);
    await configure({ base_url: 'https://llm.example/v1', model: 'm', api_key: KEY, daily_token_budget: 1234 });
    await call('POST', '/v1/steward/brief', {}, { 'idempotency-key': 'p1' });
    await stewardStore.settle();
    await o1.close();
    stewardStore.reset();
    const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    await stewardStore.attach(o2.db);
    const o = await getJson('/v1/steward');
    expect(o.settings).toMatchObject({ daily_token_budget: 1234, api_key_set: true, model: 'm' });
    expect(o.latest_brief.source).toBe('template');
    await o2.close();
  } finally {
    stewardStore.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readiness probe, v4/daily-loop capability flags, and live_demo seed work end-to-end', async () => {
  using flag = verticalModuleFlag('1');
  const { seedLiveDemo } = await import('../../src/demo-live.js');
  const caps = control.capabilities('u1');
  expect(caps.features).toMatchObject({
    steward_readiness_v1: true,
    resident_inbox_v1: true,
    agent_panes_v1: true,
    queue_lanes_v1: true,
    proactive_drafts_v1: true,
    playbook_skillify_v1: true,
    multimodal_media_v1: true,
    scenario_crews_v1: true,
    adaptive_pane_deck_v1: true,
    commerce_entitlements_v1: true,
  });

  const before = await getJson('/v1/steward');
  expect(before).toMatchObject({
    live_ready: false,
    last_verified_at: null,
    budget_remaining_tokens: 50000,
    budget_has_unknown: false,
  });

  await configure({ base_url: `http://127.0.0.1:${fake.port}/v1`, model: 'test-model', api_key: KEY });
  const revAfterCfg = (await getJson('/v1/steward')).settings.revision;
  replyText = '在的';
  const tested = await (await call('POST', '/v1/steward/test')).json();
  expect(tested.ok).toBe(true);
  expect(typeof tested.last_verified_at).toBe('string');
  // POST /v1/steward/test must not mutate settings.revision so wizard step 3 optimistic concurrency succeeds
  const afterTest = await getJson('/v1/steward');
  expect(afterTest.settings.revision).toBe(revAfterCfg);
  expect(afterTest.live_ready).toBe(false);
  expect(afterTest.last_verified_at).toBe(tested.last_verified_at);

  await call('PUT', '/v1/steward/settings', { expected_revision: revAfterCfg, enabled: true });
  const readyView = await getJson('/v1/steward');
  expect(readyView.live_ready).toBe(true);
  expect(readyView.last_verified_at).toBe(tested.last_verified_at);

  await seedLiveDemo(control, 'u1');
  const draftsRes = await (await call('GET', '/v1/proactive/drafts')).json();
  expect(draftsRes.drafts.length).toBeGreaterThanOrEqual(1);
});

test('P1-5 concurrent generateBrief calls produce distinct brief_ref values and both persist', async () => {
  await modelOn();
  const svc = stewardFor(control);
  const [b1, b2] = await Promise.all([
    svc.generateBrief('u1', 'manual'),
    svc.generateBrief('u1', 'manual'),
  ]);
  expect(b1.brief_ref).not.toBe(b2.brief_ref);
  const storedRefs = svc.briefs('u1', 10).map((b) => b.brief_ref);
  expect(storedRefs).toContain(b1.brief_ref);
  expect(storedRefs).toContain(b2.brief_ref);
});
