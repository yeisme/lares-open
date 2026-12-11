import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { createServer } from '../src/http/server.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { attachPiJevConfigDb, evaluateTurnWithJev, getEffectivePiConfig } from '../src/runtime/pi-jev-config.js';
import { ACP_AUTH_ALLOWLIST, setAcpLoginProbeForTests } from '../src/runtime/acp-auth-routes.js';
let control: ControlPlane; let server: ReturnType<typeof createServer>;
beforeEach(() => { process.env.PA_AUTH_MODE = 'dev_owner'; control = new ControlPlane(); server = createServer(control); });
afterEach(async () => { await server?.stop(true); control?.dispose(); });
afterEach(() => setAcpLoginProbeForTests(undefined));
function req(path: string, method = 'GET', body?: unknown, user = 'w11-owner') { return fetch(new URL(path, server.url), { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'x-user-ref': user, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }); }
test('ACP auth status is owner scoped, no-store, and redacted', async () => { const res = await req('/v1/runtimes/acp/auth-status'); expect(res.status).toBe(200); expect(res.headers.get('cache-control')).toBe('no-store'); const body = await res.json(); expect(body.items).toHaveLength(4); for (const item of body.items) { expect(item.login_status).toBe(item.auth_state); } expect(JSON.stringify(body)).not.toMatch(/token|api[_-]?key|secret|home\//i); });
test('ACP login rejects unknown runtime and returns fixed guidance', async () => { expect((await req('/v1/runtimes/acp/evil;rm%20-rf%20/', 'POST')).status).toBe(404); const installed = (await req('/v1/runtimes/acp/auth-status')).json(); const statuses = await installed; const target = statuses.items.find((item: { installed: boolean }) => item.installed); if (target) { const res = await req('/v1/runtimes/acp/' + target.runtime_ref + '/login', 'POST'); expect(res.status).toBe(200); const body = await res.json(); expect(body.login_command).not.toContain(';'); expect(body.herdr_command).toBe(body.herdr_hint); } });
test('Pi config validates and persists per owner', async () => { expect((await req('/v1/runtimes/pi/config', 'PUT', { model_id: '' })).status).toBe(400); expect((await req('/v1/runtimes/pi/config', 'PUT', { reasoning_effort: 'max' })).status).toBe(400); expect((await req('/v1/runtimes/pi/config', 'PUT', { temperature: 3 })).status).toBe(400); const res = await req('/v1/runtimes/pi/config', 'PUT', { provider: 'anthropic', model_id: 'claude-sonnet', reasoning_effort: 'high', temperature: 0.4, context_window: 32000, fallback_chain: ['openai/gpt-5.4'] }); expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ provider: 'anthropic', reasoning_effort: 'high' }); expect((await (await req('/v1/runtimes/pi/config', 'GET', undefined, 'other-owner')).json()).provider).toBe('openai'); });
test('JEV policy validates and deterministic evaluator returns bounded output', async () => { expect((await req('/v1/kernel/jev-policy', 'PUT', { enabled: 'yes' })).status).toBe(400); const policy = await req('/v1/kernel/jev-policy', 'PUT', { judge_model: 'local/judge', max_latency_ms: 900 }); expect(policy.status).toBe(200); const res = await req('/v1/kernel/jev/evaluate', 'POST', { input: 'Please publish this report', mode: 'verify' }); expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ intent: 'approval_required', risk_tier: 2, judge_model: 'local/judge', latency_ms: 0 }); });
test('JEV deterministic evaluator matches Chinese intent prompts without ASCII word boundaries', async () => {
  const cases = [
    { input: '请帮我发布这份周报并发送给团队', intent: 'approval_required', risk_tier: 2 },
    { input: '帮我委托给前端团队处理这个任务', intent: 'delegate', risk_tier: 1 },
    { input: '请给出这个需求的实施方案与步骤', intent: 'plan', risk_tier: 0 },
    { input: '请查询当前节点日志并执行健康检查', intent: 'tool_use', risk_tier: 1 },
    { input: '今天天气不错', intent: 'direct', risk_tier: 0 },
  ] as const;
  for (const item of cases) {
    const res = await req('/v1/kernel/jev/evaluate', 'POST', { input: item.input, mode: 'intent' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ intent: item.intent, risk_tier: item.risk_tier });
  }
});
test('Pi config and JEV policy survive a same-PGlite restart', async () => {
  const db = await createPgliteAssistantDb('memory://');
  try {
    await migrateAssistantDb(db.db);
    const first = new ControlPlane();
    await attachPiJevConfigDb(first, db.db);
    const writer = createServer(first);
    try {
      const put = (path: string, body: unknown) => fetch(new URL(path, writer.url), { method: 'PUT', headers: { 'content-type': 'application/json', 'x-user-ref': 'restart-owner' }, body: JSON.stringify(body) });
      await put('/v1/runtimes/pi/config', { provider: 'local', model_id: 'persisted-model', reasoning_effort: 'xhigh' });
      await put('/v1/kernel/jev-policy', { judge_model: 'persisted/judge', intent_routing: false });
    } finally { writer.stop(true); first.dispose(); }
    const second = new ControlPlane();
    await attachPiJevConfigDb(second, db.db);
    expect(await getEffectivePiConfig(second, 'restart-owner')).toMatchObject({ provider: 'local', model_id: 'persisted-model', reasoning_effort: 'xhigh' });
    expect(await evaluateTurnWithJev(second, 'restart-owner', 'please publish', 'lead')).toMatchObject({ intent: 'approval_required', judge_model: 'persisted/judge', role: 'lead', intent_routing: false });
    second.dispose();
  } finally { await db.close(); }
});
test('ACP login probes classify outcomes, time out closed, and redact output', async () => {
  setAcpLoginProbeForTests((entry) => entry.runtime_ref === 'rt_claude_code' ? 'logged_in' : entry.runtime_ref === 'rt_codex' ? 'needs_login' : new Promise((resolve) => setTimeout(() => resolve('logged_in'), 2100)));
  const res = await req('/v1/runtimes/acp/auth-status');
  const items = await res.json();
  expect(items.items.find((item: { runtime_ref: string }) => item.runtime_ref === 'rt_claude_code')).toMatchObject({ auth_state: 'logged_in' });
  expect(items.items.find((item: { runtime_ref: string }) => item.runtime_ref === 'rt_codex')).toMatchObject({ auth_state: 'needs_login' });
  expect(items.items.find((item: { runtime_ref: string }) => item.runtime_ref === 'rt_gemini')).toMatchObject({ auth_state: 'unknown' });
  expect(JSON.stringify(items)).not.toMatch(/api[_-]?key|token|secret|home\//i);
  expect(ACP_AUTH_ALLOWLIST).toHaveLength(4);
});
test('live bot dispatch carries effective Pi and JEV metadata', async () => {
  const bot = control.createBot('w11-owner', { display_name: 'Metadata Bot', job: 'custom' }, 'metadata-bot').bot;
  const updated = control.updateBot('w11-owner', bot.bot_ref, { runtime_ref: 'rt_pa_native' }).bot;
  const seen: Array<Record<string, unknown>> = [];
  const driver = control.runtimes.get(updated.runtime_ref ?? control.defaultRuntimeRef)!;
  expect(driver.runtime_ref).toBe('rt_pa_native');
  const original = driver.sendTurn;
  driver.sendTurn = async (_thread, _text, meta) => { seen.push(meta as unknown as Record<string, unknown>); return { status: 'done', reply: 'ok' }; };
  try {
    control.sendBotMessage('w11-owner', bot.bot_ref, { body: 'Please publish this', idempotency_key: 'metadata-turn' });
    await control.flushReplies();
  } finally { driver.sendTurn = original; }
  expect(seen[0]?.pi_config).toMatchObject({ model_id: 'gpt-5.4' });
  expect(seen[0]?.jev).toMatchObject({ intent: 'approval_required', role: 'custom' });
});
