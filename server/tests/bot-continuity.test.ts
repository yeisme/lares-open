import {expect, test} from 'bun:test';
import {createSeededControlPlane, createServer} from '../src/core.js';

/** Bot 跨 session 延续：交接（continue/handoff/escalate）、记忆授予（read/copy）、延续全景与锁屏脱敏。 */
test('bot continuity: handoffs, memory grants, digest and lock redaction', async () => {
  const control = createSeededControlPlane(undefined, 'alice');
  const server = createServer(control, 0);
  const c = async (method: string, path: string, init: {body?: unknown; key?: string} = {}) => {
    const res = await fetch('http://localhost:' + server.port + path, {
      method,
      headers: {'x-user-ref': 'alice', 'content-type': 'application/json', ...(init.key ? {'Idempotency-Key': init.key} : {})},
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return {status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any>};
  };
  const A = 'bot_hermes_steward';
  const B = 'bot_research_lead';
  try {
    // 先给 A 一点会话，再分叉出同谱系的会话
    const sent = await c('POST', `/v1/bot-chats/${A}/messages`, {key: 'ct-m1', body: {body: '周五前把报销整理好'}});
    expect(sent.status).toBeLessThan(300);
    const fork = await c('POST', `/v1/bot-chats/${A}/fork`, {key: 'ct-f', body: {from_message_ref: sent.json.message?.message_ref}});
    expect(fork.status).toBe(201);
    const forkRef: string = fork.json.bot?.bot_ref ?? fork.json.bot_ref;
    expect(forkRef).toBeTruthy();

    // 校验：缺幂等键、模式与目标不符、continue 跨谱系、handoff 同谱系
    expect((await c('POST', `/v1/bots/${A}/handoffs`, {body: {mode: 'continue', to: {kind: 'bot', ref: forkRef}}})).status).toBe(400);
    expect((await c('POST', `/v1/bots/${A}/handoffs`, {key: 'x1', body: {mode: 'escalate', to: {kind: 'bot', ref: B}}})).status).toBe(400);
    expect((await c('POST', `/v1/bots/${A}/handoffs`, {key: 'x2', body: {mode: 'continue', to: {kind: 'bot', ref: B}}})).status).toBe(400);
    expect((await c('POST', `/v1/bots/${A}/handoffs`, {key: 'x3', body: {mode: 'handoff', to: {kind: 'bot', ref: forkRef}}})).status).toBe(400);

    // continue：同谱系自动接手，摘要来自最近对话（不调模型）
    const cont = await c('POST', `/v1/bots/${A}/handoffs`, {key: 'h1', body: {mode: 'continue', to: {kind: 'bot', ref: forkRef}}});
    expect(cont.status).toBe(201);
    expect(cont.json.handoff).toMatchObject({mode: 'continue', state: 'accepted', to: {kind: 'bot', ref: forkRef}});
    expect(cont.json.handoff.summary).toContain('报销');
    const replay = await c('POST', `/v1/bots/${A}/handoffs`, {key: 'h1', body: {mode: 'continue', to: {kind: 'bot', ref: forkRef}}});
    expect(replay.status).toBe(200);
    expect(replay.json.handoff.handoff_ref).toBe(cont.json.handoff.handoff_ref);
    expect((await c('POST', `/v1/bots/${A}/handoffs`, {key: 'h1', body: {mode: 'continue', to: {kind: 'bot', ref: forkRef}, summary: '别的'}})).status).toBe(409);
    expect(control.lares['visibility']?.carriedContext('alice', forkRef)[0]).toContain('报销');

    // handoff：跨 Bot 待接手 → 目标接手；已结算后不能再改
    const ho = await c('POST', `/v1/bots/${A}/handoffs`, {key: 'h2', body: {mode: 'handoff', to: {kind: 'bot', ref: B}, summary: '请接手报销调研'}});
    expect(ho.json.handoff).toMatchObject({state: 'pending', carried_turns: 0});
    const hRef = ho.json.handoff.handoff_ref;
    expect((await c('POST', `/v1/bots/${A}/handoffs/${hRef}/accept`)).status).toBe(404); // 只有目标 Bot 能接
    const acc = await c('POST', `/v1/bots/${B}/handoffs/${hRef}/accept`);
    expect(acc.json.handoff).toMatchObject({state: 'accepted', revision: 2});
    expect((await c('POST', `/v1/bots/${B}/handoffs/${hRef}/decline`)).status).toBe(409);
    const bThread = await c('GET', `/v1/bot-chats/${B}/messages?limit=20`);
    expect(JSON.stringify(bThread.json)).toContain('handoff');

    // escalate：升级到编队，编队线程收到 handoff 事件
    const esc = await c('POST', `/v1/bots/${A}/handoffs`, {key: 'h3', body: {mode: 'escalate', to: {kind: 'team', ref: 'team_daily_steward'}}});
    expect(esc.json.handoff).toMatchObject({mode: 'escalate', state: 'accepted', to: {kind: 'team'}});
    const teamThread = await c('GET', '/v1/agent-teams/team_daily_steward/messages?limit=50');
    expect(JSON.stringify(teamThread.json)).toContain(esc.json.handoff.handoff_ref);

    // 记忆授予：read 不复制、copy 复制，撤销 copy 会删掉副本
    const mem = control.lares.admitMemoryCandidate('alice', A, {topic: '报销', text: '报销单走飞书审批', importance: 0.99});
    expect(mem.status).toBe('written');
    const memRef = mem.memory!.memory_ref;
    expect((await c('POST', `/v1/bots/${A}/memory-grants`, {body: {memory_ref: 'mem_missing', to_bot_ref: B}})).status).toBe(404);
    expect((await c('POST', `/v1/bots/${A}/memory-grants`, {body: {memory_ref: memRef, to_bot_ref: A}})).status).toBe(400);
    const read = await c('POST', `/v1/bots/${A}/memory-grants`, {body: {memory_ref: memRef, to_bot_ref: B, scope: 'read'}});
    expect(read.status).toBe(201);
    expect((await c('POST', `/v1/bots/${A}/memory-grants`, {body: {memory_ref: memRef, to_bot_ref: B, scope: 'read'}})).status).toBe(200);
    expect(control.lares.listMemories('alice', B).some((m) => m.text.includes('飞书审批'))).toBe(false);
    expect(control.lares.memoriesVisibleTo('alice', B).find((m) => m.text.includes('飞书审批'))?.granted_from).toBe(A);
    const copy = await c('POST', `/v1/bots/${A}/memory-grants`, {body: {memory_ref: memRef, to_bot_ref: B, scope: 'copy'}});
    const copied = copy.json.grant.copied_memory_ref;
    expect(control.lares.listMemories('alice', B).some((m) => m.memory_ref === copied)).toBe(true);

    // 延续全景：谱系、收发、团队席位
    const digest = (await c('GET', `/v1/bots/${A}/continuity`)).json;
    expect(digest.schema).toBe('assistant.bot_continuity.v1');
    expect(digest.sessions.map((s: any) => s.relation).sort()).toEqual(['fork', 'self']);
    expect(digest.handoffs_out).toHaveLength(3);
    expect(digest.grants_out).toHaveLength(2);
    expect(digest.team_roles.some((r: any) => r.team_ref === 'team_daily_steward')).toBe(true);
    expect((await c('GET', `/v1/bots/${B}/continuity`)).json.handoffs_in).toHaveLength(1);

    // 被授予方也能撤销；copy 撤销后副本消失，read 撤销后不再可见
    expect((await c('DELETE', `/v1/bots/${B}/memory-grants/${copy.json.grant.grant_ref}`)).json.grant.revoked_at).toBeTruthy();
    expect(control.lares.listMemories('alice', B).some((m) => m.memory_ref === copied)).toBe(false);
    await c('DELETE', `/v1/bots/${A}/memory-grants/${read.json.grant.grant_ref}`);
    expect(control.lares.memoriesVisibleTo('alice', B).some((m) => m.text.includes('飞书审批'))).toBe(false);

    // 锁屏：摘要与预览脱敏，写入被拒
    await c('POST', '/api/v1/safety/device-lock', {body: {locked: true}});
    const locked = (await c('GET', `/v1/bots/${A}/continuity`)).json;
    expect(locked.locked).toBe(true);
    expect(JSON.stringify(locked)).not.toContain('报销');
  } finally {
    server.stop();
  }
});

test('bot continuity is reachable through MCP pa.execute and the bridged CLI', async () => {
  const {executeCliArgs} = await import('../src/cli.js');
  const {PersonalAssistantMcpServer} = await import('../src/mcp.js');
  const control = createSeededControlPlane(undefined, 'alice');
  const mcp = new PersonalAssistantMcpServer(control, 'alice');
  const res = await mcp.execute('alice', {action: 'bot.handoff', params: {bot_ref: 'bot_hermes_steward', mode: 'handoff', to_ref: 'bot_research_lead', summary: '接手周报'}, idempotency_key: 'mcp-h1'});
  const handoff = (res as any).data.handoff;
  expect(handoff).toMatchObject({mode: 'handoff', state: 'pending', to: {kind: 'bot', ref: 'bot_research_lead'}});
  const decided = await mcp.execute('alice', {action: 'bot.handoff.decide', params: {bot_ref: 'bot_research_lead', handoff_ref: handoff.handoff_ref, decision: 'accept'}});
  expect((decided as any).data.handoff.state).toBe('accepted');

  const cli = await executeCliArgs(['bot', 'continuity', 'bot_research_lead', '--json'], control, 'alice');
  expect(cli.exitCode).toBe(0);
  const env = JSON.parse(cli.stdout);
  expect(env.command).toBe('bot.continuity.get');
  expect(env.data.data.handoffs_in[0].handoff_ref).toBe(handoff.handoff_ref);
  const esc = await executeCliArgs(['bot', 'handoff', 'bot_hermes_steward', 'escalate', 'team_daily_steward', '--idempotency-key', 'cli-e1', '--json'], control, 'alice');
  expect(JSON.parse(esc.stdout).data.data.handoff.to).toEqual({kind: 'team', ref: 'team_daily_steward'});
});
