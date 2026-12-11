import {afterAll, beforeAll, expect, test} from 'bun:test';
import {createSeededControlPlane, createServer} from '../src/core.js';

let server: ReturnType<typeof createServer>;
beforeAll(() => { server=createServer(undefined, 0); });
afterAll(() => server.stop());
const call=(path:string, init:RequestInit={}) => fetch('http://localhost:'+server.port+path, {...init, headers:{'x-user-ref':'alice','content-type':'application/json',...(init.headers??{})}});

test('readiness ignores the retired Hermes requirement', async () => {
  const previousReq = process.env.PA_REQUIRE_HERMES;
  process.env.PA_REQUIRE_HERMES = '1';
  try {
    const response = await fetch('http://localhost:' + server.port + '/readyz');
    expect(response.status).toBe(200);
    const body = await response.json() as { status: string; checks: { native_runtime: { status: string }; auth: { status: string }; performance: { status: string }; hermes?: unknown } };
    expect(body.status).toBe(body.checks.performance.status === 'degraded' ? 'degraded' : 'ready');
    expect(body.checks.native_runtime.status).toBe('ready');
    expect(body.checks.auth.status).toBe('ready');
    expect(body.checks.hermes).toBeUndefined();
  } finally {
    if (previousReq === undefined) delete process.env.PA_REQUIRE_HERMES;
    else process.env.PA_REQUIRE_HERMES = previousReq;
  }
});

test('http goal and snapshot flow', async () => {
  const goal = await (await call('/v1/goals',{method:'POST',body:JSON.stringify({title:'ship',success_criteria:'evidence'})})).json() as {ref:string};
  expect(goal.ref.startsWith('goal_')).toBe(true);
  const snapshot = await (await call('/v1/ui/snapshot')).json() as {goals:{ref:string}[]};
  expect(snapshot.goals.some(item=>item.ref===goal.ref)).toBe(true);
});

test('http approval, stop and event cursor flow', async () => {
  const goal = await (await call('/v1/goals',{method:'POST',body:JSON.stringify({title:'run',success_criteria:'evidence',check_every_minutes:0})})).json() as {ref:string};
  const decisions = await (await call('/v1/internal/tick',{method:'POST'})).json() as {run:{ref:string}}[];
  const runDecision=decisions.find(item=>item.run)!;
  const approval = await (await call('/v1/runs/'+runDecision.run.ref+'/approval',{method:'POST'})).json() as {ref:string};
  expect((await (await call('/v1/approvals/'+approval.ref,{method:'POST',body:JSON.stringify({decision:'approved'})})).json() as {status:string}).status).toBe('approved');
  expect((await (await call('/v1/runs/'+runDecision.run.ref+'/stop',{method:'POST'})).json() as {status:string}).status).toBe('cancelled');
  const events=await (await call('/v1/ui/events?cursor=0')).json() as {events:unknown[]; cursor:string}; expect(events.events.length).toBeGreaterThan(0);
  const latest = Number(events.cursor);
  const headerReplay = await call('/v1/ui/events?cursor=0', {headers: {'accept': 'application/json', 'Last-Event-ID': String(Math.max(0, latest - 1))}});
  expect(headerReplay.status).toBe(200);
  const replay = await headerReplay.json() as {events:unknown[]; cursor:string};
  expect(replay.events.length).toBeGreaterThanOrEqual(1);
  const expired = await call('/v1/ui/events', {headers: {'accept': 'application/json', 'Last-Event-ID': String(latest + 1)}});
  expect(expired.status).toBe(410);
  expect(((await expired.json()) as {code: string}).code).toBe('cursor_expired');
  void goal;
});

test('http goal completion requires evidence', async () => {
  const goal = await (await call('/v1/goals',{method:'POST',body:JSON.stringify({title:'complete',success_criteria:'proof'})})).json() as {ref:string};
  const response=await call('/v1/goals/'+goal.ref+'/complete',{method:'POST',body:JSON.stringify({summary:'verified by owner receipt',source_ref:'receipt_1'})});
  expect(response.status).toBe(200);
  const body=await response.json() as {goal:{status:string};evidence:{ref:string}};
  expect(body.goal.status).toBe('completed'); expect(body.evidence.ref.startsWith('evidence_')).toBe(true);
});

test('http bot hub: create, patch, chat, team chat and pagination', async () => {
  const hub = createServer(createSeededControlPlane(undefined, 'alice'), 0);
  const c = (path: string, init: RequestInit = {}) =>
    fetch('http://localhost:' + hub.port + path, {...init, headers: {'x-user-ref': 'alice', 'content-type': 'application/json', ...(init.headers ?? {})}});
  try {
    const caps = (await (await c('/v1/capabilities')).json()) as {features: Record<string, unknown>; limits: Record<string, number>};
    expect(caps.features.bot_chat_history).toBe(true);
    expect(caps.limits.max_bots).toBe(50);

    const noKey = await c('/v1/bots', {method: 'POST', body: JSON.stringify({display_name: 'a', job: 'inbox'})});
    expect(noKey.status).toBe(400);
    const post = () => c('/v1/bots', {method: 'POST', headers: {'Idempotency-Key': 'hb1'}, body: JSON.stringify({display_name: '收件箱管家', job: 'inbox'})});
    const created = await post();
    expect(created.status).toBe(201);
    const {bot} = (await created.json()) as {bot: {bot_ref: string; revision: number}};
    expect((await post()).status).toBe(200);
    const conflict = await c('/v1/bots', {method: 'POST', headers: {'Idempotency-Key': 'hb1'}, body: JSON.stringify({display_name: '别的', job: 'inbox'})});
    expect(conflict.status).toBe(409);

    const stale = await c('/v1/bots/' + bot.bot_ref, {method: 'PATCH', headers: {'If-Match': '7'}, body: JSON.stringify({display_name: 'x'})});
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as {error: {code: string}}).error.code).toBe('revision_conflict');
    const patched = await c('/v1/bots/' + bot.bot_ref, {method: 'PATCH', headers: {'If-Match': '1'}, body: JSON.stringify({display_name: '新管家'})});
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as {bot: {revision: number}}).bot.revision).toBe(2);
    expect((await c('/v1/bots/bot_external_cli_guard', {method: 'PATCH', body: JSON.stringify({display_name: 'x'})})).status).toBe(409);

    const history = (await (await c('/v1/bot-chats/' + bot.bot_ref + '/messages')).json()) as {messages: {seq: number; event?: {type: string}}[]; next_after_seq: number};
    expect(history.messages.map((m) => m.event?.type)).toEqual(['renamed']);

    const noBody = await c('/v1/bot-chats/bot_hermes_steward/messages', {method: 'POST', body: JSON.stringify({})});
    expect(noBody.status).toBe(400);
    const sent = await c('/v1/bot-chats/bot_hermes_steward/messages', {method: 'POST', headers: {'Idempotency-Key': 'hm1'}, body: JSON.stringify({body: '今天有什么安排'})});
    expect(sent.status).toBe(200);
    const sentBody = (await sent.json()) as {bot: {last_message: {preview: string}}; message: {seq: number; delivery_state: string}; snapshot: unknown};
    expect(sentBody.message.delivery_state).toBe('queued');
    expect(sentBody.bot.last_message.preview).toBe('今天有什么安排');
    const page = (await (await c('/v1/bot-chats/bot_hermes_steward/messages?after_seq=' + (sentBody.message.seq - 1) + '&limit=5')).json()) as {messages: {author: {kind: string}}[]};
    expect(page.messages.length).toBeGreaterThanOrEqual(1);
    expect(page.messages[0]?.author.kind).toBe('user');

    const team = await c('/v1/agent-teams/team_daily_steward/messages', {method: 'POST', headers: {'Idempotency-Key': 'ht1'}, body: JSON.stringify({body: '大家早'})});
    expect(team.status).toBe(201);
    expect((await c('/v1/agent-teams/team_daily_steward/messages', {method: 'POST', headers: {'Idempotency-Key': 'ht1'}, body: JSON.stringify({body: '大家早'})})).status).toBe(200);
    expect((await c('/v1/agent-teams/team_daily_steward/messages', {method: 'POST', body: JSON.stringify({body: 'x'})})).status).toBe(400);
    const teamHistory = (await (await c('/v1/agent-teams/team_daily_steward/messages?limit=2')).json()) as {messages: unknown[]; has_more: boolean};
    expect(teamHistory.messages).toHaveLength(2);
    expect(teamHistory.has_more).toBe(true);
    await c('/v1/agent-teams/team_daily_steward/pause', {method: 'POST'});
    const paused = await c('/v1/agent-teams/team_daily_steward/messages', {method: 'POST', headers: {'Idempotency-Key': 'ht2'}, body: JSON.stringify({body: '还在吗'})});
    expect(paused.status).toBe(409);
    expect(((await paused.json()) as {error: {code: string}}).error.code).toBe('team_paused');

    const other = (path: string) => fetch('http://localhost:' + hub.port + path, {headers: {'x-user-ref': 'bob'}});
    expect((await other('/v1/bot-chats/bot_hermes_steward/messages')).status).toBe(404);
    expect((await other('/v1/agent-teams/team_daily_steward/messages')).status).toBe(404);
  } finally {
    hub.stop();
  }
});

test('POST /v1/goals rejects wrongly typed fields with 400, not 500', async () => {
  const post = async (body: unknown) => { const r = await call('/v1/goals', { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as { error?: { code?: string; message?: string } } }; };
  const arr = await post({ title: 'ship', success_criteria: ['a', 'b'] });
  expect(arr.status).toBe(400);
  expect(arr.body.error?.code).toBe('invalid_argument');
  expect(arr.body.error?.message).toContain('must be strings');
  for (const bad of [{ title: 'ship', success_criteria: 42 }, { title: { x: 1 }, success_criteria: 'ok' }, { title: 'ship', success_criteria: 'ok', check_every_minutes: '5' }, ['not', 'an', 'object']]) {
    expect((await post(bad)).status).toBe(400);
  }
  expect((await post({ title: 'ship', success_criteria: 'evidence' })).status).toBe(201);
});
