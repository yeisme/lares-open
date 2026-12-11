import { expect, test, spyOn } from 'bun:test';
import { handleCliMcpRpc } from './cli-actions.js';
import { executeCliArgs } from './cli.js';
import { ControlPlane } from './core.js';
import { PersonalAssistantMcpServer } from './mcp.js';
import { SwarmBoardPostResultSchema, SwarmSituationalBriefSchema, SwarmViewProjectionSchema } from '../../packages/contracts/src/swarm-blackboard.js';

function fixture() {
  const owner = 'swarm-owner';
  const cp = new ControlPlane();
  const lead = cp.createBot(owner, { display_name: 'Scout' }, 'scout').bot;
  const { team_ref } = cp.createTeam(owner, { display_name: 'Release team', lead_bot_ref: lead.bot_ref });
  const mcp = new PersonalAssistantMcpServer(cp, owner);
  const cli = (...args: string[]) => executeCliArgs(['swarm', ...args], cp, owner);
  const rpc = (method: string, params: Record<string, unknown> = {}, actor = owner) =>
    mcp.handleRpc({ jsonrpc: '2.0', id: 1, method, params }, actor);
  const call = (action: string, params: Record<string, unknown>, key?: string, actor = owner) =>
    rpc('tools/call', { name: 'pa.execute', arguments: { action, params, idempotency_key: key } }, actor);
  return { owner, cp, team_ref, lead, cli, rpc, call };
}

test('swarm CLI renders human, agent and JSON projections; plain keyed posts preserve literal text and replay', async () => {
  const { cp, cli, owner, team_ref } = fixture();
  const help = await executeCliArgs(['--help'], cp, owner);
  for (const name of ['brief', 'post', 'view']) expect(help.stdout).toContain('pa swarm ' + name);
  const post = () => cli('post', team_ref, '--kind', 'system', '--body', 'false', '--idempotency-key', 'literal', '--json');
  const first = await post();
  expect(first.exitCode).toBe(0);
  expect(JSON.parse(first.stdout)).toMatchObject({ spec_version: '1.0', command: 'swarm.post', status: 'success', data: { message: { body: 'false', author: { kind: 'system' } } } });
  expect(first.stderr).toBe('');
  expect(JSON.parse((await post()).stdout).data).toMatchObject({ replayed: true, seq: 1 });
  const summary = await cli('view', team_ref);
  expect(summary.stdout).toContain('Release team');
  expect(summary.stdout).toContain('1 board messages');
  const agent = await cli('brief', '--compact', '--team', team_ref, '--agent');
  expect(agent.stdout.split('\n')).toContain('fact.compact=true');
  expect(agent.stdout).toContain('status=success');
  const foreign = cp.createBot('other', { display_name: 'Private team lead' }, 'other').bot;
  const otherTeam = cp.createTeam('other', { display_name: 'Private team', lead_bot_ref: foreign.bot_ref });
  const brief = SwarmSituationalBriefSchema.parse(JSON.parse((await cli('brief', '--team', team_ref, '--json')).stdout).data);
  expect(brief.active_teams.map(t => t.team_ref)).toEqual([team_ref]);
  expect((await cli('view', otherTeam.team_ref, '--json')).exitCode).not.toBe(0);
  expect((await cli('post', team_ref, '--body', '@scout ping', '--wake-mentions')).exitCode).not.toBe(0);
  const wake = await cli('post', team_ref, '--body', '@scout ping', '--wake-mentions', '--idempotency-key', 'wake', '--json');
  expect(JSON.parse(wake.stdout).data.woken_bots[0].status).toBe('enqueued');
});

test('MCP resources and tool discovery expose owner-scoped swarm data and lock-safe replay', async () => {
  const { rpc, call, cp, owner, team_ref, cli, lead } = fixture();
  const listed = await rpc('resources/list');
  expect(listed?.result).toMatchObject({ resources: expect.arrayContaining([expect.objectContaining({ uri: 'pa://swarm/brief' })]) });
  const guide = await rpc('resources/read', { uri: 'pa://guide/mcp-client-without-cli' });
  expect(JSON.stringify(guide)).toContain('pa://swarm/brief');
  const search = await rpc('tools/call', { name: 'pa.search', arguments: { query: 'swarm', domain: 'swarm' } });
  const found = (search?.result as { structuredContent: { actions: { action: string }[] } }).structuredContent;
  expect(found.actions.map(a => a.action).sort()).toEqual(['swarm.brief', 'swarm.post', 'swarm.view']);
  const resource = async (actor = owner) => {
    const response = await rpc('resources/read', { uri: 'pa://swarm/brief' }, actor);
    return SwarmSituationalBriefSchema.parse(JSON.parse((response?.result as { contents: { text: string }[] }).contents[0]!.text));
  };
  expect((await resource()).active_teams[0]?.team_ref).toBe(team_ref);
  expect((await resource('other')).active_teams).toHaveLength(0);
  const params = { team_ref, body: '@scout private release', wake_mentions: true };
  const post = () => call('swarm.post', params, 'rpc-wake');
  const [first, retry] = await Promise.all([post(), post()]);
  const data = (response: typeof first) => (response?.result as { structuredContent: { data: unknown } }).structuredContent.data;
  const receipt = SwarmBoardPostResultSchema.parse(data(first));
  expect(receipt.woken_bots?.[0]).toMatchObject({ bot_ref: lead.bot_ref, status: 'enqueued' });
  expect(SwarmBoardPostResultSchema.parse(data(retry))).toMatchObject({ replayed: true, seq: receipt.seq, woken_bots: receipt.woken_bots });
  expect((await call('swarm.post', { ...params, body: 'changed' }, 'rpc-wake'))?.error?.data?.status).toBe(409);
  const board = SwarmViewProjectionSchema.parse(data(await call('swarm.view', { team_ref })));
  expect(board.board_messages.map(m => m.body)).toEqual([params.body]);
  const brief = SwarmSituationalBriefSchema.parse(data(await call('swarm.brief', { team_ref, compact: true })));
  expect(brief.compact).toBe(true);
  expect((await call('swarm.view', { team_ref }, undefined, 'other'))?.error?.data?.status).toBe(404);
  cp.store.deviceLocked.set(owner, true);
  const locked = await resource();
  expect(locked.redacted).toBe(true);
  expect(locked.active_teams[0]?.recent_board_posts[0]?.body).toBe('[redacted:device_locked]');
  expect((await post())?.error?.data).toMatchObject({ status: 423, code: 'device_locked' });
  expect((await call('swarm.view', { team_ref }))?.error?.data?.status).toBe(423);
  for (const flag of ['--agent', '--json']) {
    const blocked = await cli('post', team_ref, '--body', params.body, flag);
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stdout).toContain('device_locked');
    expect(blocked.stdout + blocked.stderr).not.toContain('private release');
    expect((await cli('brief', flag)).stdout).not.toContain('private release');
  }
});

test('swarm MCP budget preflight and turn breaker operate before a second wake', async () => {
  const { cp, owner, team_ref, call, lead } = fixture();
  const before = process.env.LARES_GATEWAY_TEAM_DAILY_MINOR;
  try {
    process.env.LARES_GATEWAY_TEAM_DAILY_MINOR = '1';
    const request = { team_ref, body: '@scout review', wake_mentions: true };
    expect((await call('swarm.post', request, 'over-budget'))?.error?.data?.status).toBe(402);
    const board = await call('swarm.view', { team_ref });
    expect(board?.result).toMatchObject({ structuredContent: { data: { board_messages: [] } } });
  } finally {
    if (before === undefined) delete process.env.LARES_GATEWAY_TEAM_DAILY_MINOR;
    else process.env.LARES_GATEWAY_TEAM_DAILY_MINOR = before;
  }
  const bots = Array.from({ length: 4 }, (_, n) => cp.createBot(owner, { display_name: 'Helper ' + n }, 'helper-' + n).bot);
  const big = cp.createTeam(owner, { display_name: 'Board', lead_bot_ref: lead.bot_ref,
    members: bots.map(bot => ({ member_ref: bot.bot_ref, kind: 'bot' as const })) });
  const params = { team_ref: big.team_ref, body: '@all review', wake_mentions: true };
  expect((await call('swarm.post', params, 'turn-cap'))?.result).toMatchObject({
    structuredContent: { data: { orchestration: { status: 'suspended_for_ruling' } } },
  });
  expect((await call('swarm.post', params, 'another'))?.error?.data).toMatchObject({ status: 409, code: 'ruling_pending' });
});

test('standalone swarm CLI and stdio address the same live owner board across invocations', async () => {
  const { cp, owner, team_ref } = fixture();
  const { createHttpHandler } = await import('./http/server.js');
  const handler = createHttpHandler(cp);
  const transport = spyOn(globalThis, 'fetch').mockImplementation((async (input, init) => {
    const handled = await handler(new Request(input, init));
    if (!handled) throw new Error('Unexpected upgrade');
    return handled;
  }) as typeof fetch);
  try {
    const post = await executeCliArgs(['swarm', 'post', team_ref, '--body', 'Ready for the review', '--json'], undefined, owner);
    expect(JSON.parse(post.stdout)).toMatchObject({ status: 'success', data: { seq: 1 } });
    const isolated = new PersonalAssistantMcpServer(new ControlPlane(), owner);
    const brief = await handleCliMcpRpc(isolated, {
      jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'pa://swarm/brief' },
    }, owner, true);
    expect(JSON.stringify(brief)).toContain('Ready for the review');
    const view = await executeCliArgs(['swarm', 'view', team_ref, '--json'], undefined, owner);
    expect(JSON.parse(view.stdout).data.board_messages).toHaveLength(1);
    cp.store.deviceLocked.set(owner, true);
    expect(JSON.parse((await executeCliArgs(['swarm', 'view', team_ref, '--json'], undefined, owner)).stdout))
      .toMatchObject({ status: 'failed', error: { code: 'device_locked' } });
    transport.mockRejectedValue(new Error('offline'));
    expect(JSON.parse((await executeCliArgs(['swarm', 'brief', '--json'], undefined, owner)).stdout))
      .toMatchObject({ status: 'failed', error: { code: 'network_unavailable' } });
  } finally {
    transport.mockRestore();
  }
});

test('swarm command outputs scrub credentials without dropping token counts', async () => {
  const { cli, rpc, team_ref } = fixture();
  const value = 'demo-sensitive-value';
  const post = await cli('post', team_ref, '--body', 'api_key=' + value, '--json');
  expect(post.exitCode).toBe(0);
  expect(post.stdout).not.toContain(value);
  const view = await cli('view', team_ref, '--json');
  expect(view.stdout).not.toContain(value);
  expect(JSON.parse(view.stdout).data.summary.total_tokens).toBe(0);
  expect(JSON.stringify(await rpc('resources/read', { uri: 'pa://swarm/brief' }))).not.toContain(value);
  const bad = await cli('post', team_ref, '--body', 'hello', '--kind', 'unsupported', '--json');
  expect(JSON.parse(bad.stdout)).toMatchObject({ status: 'failed', error: { code: 'invalid_argument' } });
});
