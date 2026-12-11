import { byokStore } from '../src/steward/byok-store.js';
import { expect, spyOn, test } from 'bun:test';
import { TriageApi } from '../../packages/api-client/src/triage-api.js';
import type { TransportResult } from '../../packages/api-client/src/transport-result.js';
import type { TeamRunGraph } from '../../packages/contracts/src/dag-triage.js';
import { createSeededControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ensureWorkspaceAuthorization } from '../src/db/migrate.js';
import { attachWorkspaceDb } from '../src/workspaces/host.js';
import { routeTeamRunGraph, type GraphCandidate } from '../src/teams/run-graph.js';
import type { DelegatedRun } from '../src/subagents/delegation.js';
import { evaluateChildExecution, type ChildExecution } from '../src/subagents/execution.js';
import { FleetHub, LOCAL_REF } from '../src/fleet/service.js';
import { NodeLink } from '../src/fleet/node-link.js';
import type { NodeAgent } from '../src/fleet/types.js';

const owner = 'yeisme';
const teamRef = 'team_daily_steward';
const graph: TeamRunGraph = { nodes: [
  { node_ref: 'research', runtime_kind: 'bot_llm', capability_tags: ['research', 'read'], depends_on: [], can_delegate: true },
  { node_ref: 'draft', runtime_kind: 'byoa_acp', capability_tags: ['draft'], depends_on: ['research'], can_delegate: true },
  { node_ref: 'verify', runtime_kind: 'herdr_terminal', capability_tags: ['verify'], depends_on: ['draft'], can_delegate: false },
] };

test('DAG validation resolves all requested tags on the requested runtime and rejects cycles before depth checks', () => {
  const candidates: GraphCandidate[] = [
    { member_ref: 'partial', runtime_ref: 'rt_fake', runtime_kind: 'bot_llm', capability_tags: ['research'] },
    ...graph.nodes.map(n => ({ member_ref: n.node_ref, runtime_ref: 'rt_' + n.node_ref, runtime_kind: n.runtime_kind, capability_tags: n.capability_tags })),
  ];
  expect(routeTeamRunGraph(graph, candidates, 3, 2).map(n => n.member_ref)).toEqual(['research', 'draft', 'verify']);
  expect(() => routeTeamRunGraph(graph, candidates, 2, 2)).toThrow(expect.objectContaining({ code: 'dag_depth_exceeded' }));
  expect(() => routeTeamRunGraph(graph, candidates.slice(0, 2), 4, 2)).toThrow(expect.objectContaining({ code: 'dag_capability_unavailable' }));
  const cyclic = structuredClone(graph);
  cyclic.nodes[0]!.depends_on.push('verify');
  expect(() => routeTeamRunGraph(cyclic, [], 1, 1)).toThrow(expect.objectContaining({ code: 'dag_cycle_detected' }));
});

test('team admission, runtime routing, packet isolation and audited leaf denial share the real spawn path', async () => {
  const cp = createSeededControlPlane(undefined, owner);
  try {
    const team = cp.getTeam(owner, teamRef);
    cp.updateTeam(owner, teamRef, { policy: { max_subagent_depth: 4, max_concurrent_runs: 12 } });
    expect(() => cp.updateTeam(owner, teamRef, { policy: { max_subagent_depth: 999 } })).toThrow();
    cp.store.bots.get(team.lead_bot_ref)!.runtime_ref = 'rt_herdr_core';
    cp.upsertTeamMember(owner, teamRef, { member_ref: team.lead_bot_ref, kind: 'bot', role: 'lead', capabilities: ['inspect'] });
    const g: TeamRunGraph = { nodes: [{ node_ref: 'proof', runtime_kind: 'herdr_terminal', capability_tags: ['inspect'], depends_on: [], can_delegate: false }] };
    const before = cp.store.runs.size;
    await expect(cp.dispatchToTeam(owner, teamRef, { run_graph: { nodes: [{ ...g.nodes[0]!, depends_on: ['proof'] }] } }, 'cycle'))
      .rejects.toMatchObject({ code: 'dag_cycle_detected' });
    expect(cp.store.runs.size).toBe(before);
    const root = await cp.dispatchToTeam(owner, teamRef, { run_graph: g, brief: 'private parent notes' }, 'plan');
    const launch = spyOn(cp.herdrCore, 'spawnTerminal');
    const child = await cp.spawnSubagent(owner, root.run.ref, { node_ref: 'proof', brief: 'inspect output', constraints: ['read only'] }, 'node');
    const packet = (child.run as DelegatedRun).delegation_packet;
    expect(packet).toEqual({ goal_ref: root.run.goal_ref, task_summary: 'inspect output', allowed_asset_uris: [],
      constraints: ['read only'], can_delegate: false, depth: 1, max_depth: 4 });
    expect(JSON.parse(launch.mock.calls[0]![0].task_brief)).toEqual(packet);
    expect(child.run).toMatchObject({ runtime_ref: 'rt_herdr_core', dag_node_ref: 'proof', delegated_member_ref: team.lead_bot_ref });
    await expect(cp.spawnSubagent(owner, child.run.ref, {}, 'grandchild')).rejects.toMatchObject({ code: 'leaf_delegation_forbidden' });
    await expect(cp.handoffSubagent(owner, child.run.ref, { to_role: 'reviewer', spawn_next: true, summary: 'escape' }, 'handoff'))
      .rejects.toMatchObject({ code: 'leaf_delegation_forbidden' });
    expect(cp.store.events.at(-1)?.data.code).toBe('leaf_delegation_forbidden');
    expect(launch).toHaveBeenCalledTimes(1);
    const separate = await cp.dispatchToTeam(owner, teamRef, {}, 'depth');
    let run = separate.run;
    for (let depth = 1; depth <= 3; depth++) {
      run = (await cp.spawnSubagent(owner, run.ref, { brief: 'child', can_delegate: true, max_depth: 3 }, 'depth-' + depth)).run;
      expect(run.depth).toBe(depth);
    }
    await expect(cp.spawnSubagent(owner, run.ref, {}, 'too-deep')).rejects.toMatchObject({ code: 'leaf_delegation_forbidden' });
  } finally { cp.dispose(); }
});

test('a dependent ACP node waits for its predecessor and receives an isolated runtime lane', async () => {
  const cp = createSeededControlPlane(undefined, owner);
  const acp = cp.runtimes.get('rt_claude_code')!;
  const probe = acp.probe();
  const ready = spyOn(acp, 'probe').mockReturnValue({ ...probe, state: 'ready', transport: 'acp_stdio' });
  const send = spyOn(acp, 'sendTurn').mockResolvedValue({ status: 'done', reply: 'drafted' });
  try {
    const team = cp.getTeam(owner, teamRef);
    cp.updateTeam(owner, teamRef, { policy: { max_subagent_depth: 3, max_concurrent_runs: 6 } });
    cp.store.bots.get(team.lead_bot_ref)!.runtime_ref = 'rt_fake';
    const writer = team.members.find(m => m.kind === 'bot' && m.member_ref !== team.lead_bot_ref)!;
    cp.store.bots.get(writer.member_ref)!.runtime_ref = 'rt_claude_code';
    cp.upsertTeamMember(owner, teamRef, { member_ref: team.lead_bot_ref, kind: 'bot', role: 'lead', capabilities: ['research', 'read'] });
    cp.upsertTeamMember(owner, teamRef, { member_ref: writer.member_ref, kind: 'bot', capabilities: ['draft'] });
    const root = await cp.dispatchToTeam(owner, teamRef, { run_graph: { nodes: graph.nodes.slice(0, 2) } }, 'graph');
    await expect(cp.spawnSubagent(owner, root.run.ref, { node_ref: 'draft' }, 'early')).rejects.toMatchObject({ code: 'dag_dependency_pending' });
    const first = await cp.spawnSubagent(owner, root.run.ref, { node_ref: 'research', brief: 'research' }, 'first');
    cp.finalizeRunTurn(owner, first.run, 'ready');
    const second = await cp.spawnSubagent(owner, root.run.ref, { node_ref: 'draft', brief: 'write draft' }, 'second');
    expect(second.run).toMatchObject({ runtime_ref: acp.runtime_ref, delegated_member_ref: writer.member_ref, status: 'completed' });
    expect(send).toHaveBeenCalledTimes(1);
    const [lane, text] = send.mock.calls[0]!;
    expect(lane).toBe('run:' + second.run.ref);
    expect(JSON.parse(text).task_summary).toBe('write draft');
  } finally { ready.mockRestore(); send.mockRestore(); cp.dispose(); }
});

test('native model receives only the child packet and late terminal evidence resolves the original execution', async () => {
  const cp = createSeededControlPlane(undefined, owner);
  const server = createServer(cp);
  const received = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const requests: { messages: { role: string; content: string }[] }[] = [];
  const upstream = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    requests.push(await request.json() as typeof requests[number]);
    received.resolve();
    await reply.promise;
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'inspected' } }] });
  } });
  const provider = spyOn(byokStore, 'getRaw').mockReturnValue({ owner_ref: owner, provider_id: 'custom',
    enabled: true, base_url: upstream.url.origin, api_key: 'loopback-fixture', model: 'fixture', tier_models_json: {}, updated_at: new Date().toISOString() });
  try {
    const team = cp.getTeam(owner, teamRef);
    const member = cp.store.bots.get(team.lead_bot_ref)!;
    member.runtime_ref = 'rt_pa_native';
    member.model_override = { provider_id: 'custom', model: 'fixture' };
    cp.store.addChatMessage('bot', member.bot_ref, { author: { kind: 'user' }, kind: 'text', body: 'private parent conversation' });
    const root = await cp.dispatchToTeam(owner, teamRef, { runtime_ref: 'rt_fake', run_graph: {
      nodes: [{ node_ref: 'inspect', capability_tags: [], runtime_kind: 'bot_llm', depends_on: [], can_delegate: false }],
    } }, 'native-parent');
    const child = cp.spawnSubagent(owner, root.run.ref, { node_ref: 'inspect', brief: 'Inspect the draft' }, 'native-child');
    await received.promise;
    const run: ChildExecution = [...cp.store.runs.values()].find(r => r.parent_run_ref === root.run.ref)!;
    expect(requests[0]!.messages).toEqual([{ role: 'user', content: JSON.stringify(run.delegation_packet) }]);
    expect(JSON.stringify(requests)).not.toContain('private parent conversation');
    await expect(cp.spawnSubagent(owner, root.run.ref, { node_ref: 'inspect' }, 'competing')).rejects.toMatchObject({ code: 'dag_node_admitted' });
    evaluateChildExecution(cp.store, run, () => Date.parse(run.queue_claimed_at!) + 5001);
    expect(run).toMatchObject({ status: 'unknown', reconcile_required: true });
    reply.resolve();
    await child;
    expect(run.status).toBe('unknown');
    const response = await fetch(new URL('/v1/teams/executions/' + run.ref + '/reconcile', server.url), { headers: { 'x-user-ref': owner } });
    expect(await response.json()).toMatchObject({ status: 'completed', reconcile_required: false });
    expect(requests).toHaveLength(1);
  } finally { reply.resolve(); provider.mockRestore(); upstream.stop(true); server.stop(true); cp.dispose(); }
});

function ok<T>(result: TransportResult<T>) {
  if (!result.ok) throw new Error(result.code + ' ' + result.message);
  return result.data;
}

test('triage HTTP and TriageApi persist scoped, conditional transitions across control-plane restarts', async () => {
  const opened = await createPgliteAssistantDb('memory://');
  let cp = createSeededControlPlane(undefined, owner);
  let server = createServer(cp);
  try {
    await ensureWorkspaceAuthorization(opened.db, owner);
    await attachWorkspaceDb(cp, opened.db);
    const ws = 'ws_personal';
    let api = new TriageApi(server.url.origin);
    const first = ok(await api.create(ws, { title: 'Review' }));
    expect(first.state).toBe('pending_triage');
    expect(ok(await api.transition(ws, first.intake_ref, { action: 'snooze', snoozed_until: new Date(Date.now() + 60_000).toISOString() })).state).toBe('snoozed');
    expect(ok(await api.list(ws, 'pending_triage')).intakes).toEqual([]);
    expect(await api.transition(ws, first.intake_ref, { action: 'accept' })).toMatchObject({ ok: false, code: 'invalid_triage_transition' });
    server.stop(true); cp.dispose();
    cp = createSeededControlPlane(undefined, owner);
    await attachWorkspaceDb(cp, opened.db);
    server = createServer(cp);
    api = new TriageApi(server.url.origin);
    expect(ok(await api.list(ws, 'snoozed')).intakes[0]?.intake_ref).toBe(first.intake_ref);
    expect(ok(await api.transition(ws, first.intake_ref, { action: 'wake' })).state).toBe('pending_triage');
    expect(ok(await api.transition(ws, first.intake_ref, { action: 'accept' })).state).toBe('accepted');
    for (const action of ['decline', 'duplicate'] as const) {
      const item = ok(await api.create(ws, { title: action }));
      const results = await Promise.all([api.transition(ws, item.intake_ref, { action }), api.transition(ws, item.intake_ref, { action })]);
      expect(results.filter(r => r.ok)).toHaveLength(1);
      expect(results.find(r => r.ok)?.data.state).toBe(action === 'decline' ? 'declined' : 'duplicate');
      expect(results.find(r => !r.ok)?.code).toBe('invalid_triage_transition');
    }
    const headers = { 'x-user-ref': owner, 'content-type': 'application/json' };
    const team = await fetch(new URL('/v1/workspaces', server.url), { method: 'POST', headers, body: JSON.stringify({ name: 'Separate' }) });
    const other = (await team.json() as { workspace_ref: string }).workspace_ref;
    expect(ok(await api.list(other)).intakes).toEqual([]);
    expect(await api.transition(other, first.intake_ref, { action: 'decline' })).toMatchObject({ ok: false, http_status: 404 });
    expect((await fetch(new URL('/v1/triage?workspace_ref=' + ws, server.url), { headers: { 'x-user-ref': 'outside' } })).status).toBe(403);
    const invalid = new TriageApi(server.url.origin, Object.assign(async () => Response.json({ intakes: [{}] }), { preconnect: fetch.preconnect }));
    expect(await invalid.list(ws)).toMatchObject({ ok: false, code: 'invalid_response' });
  } finally { server.stop(true); cp.dispose(); await opened.close(); }
}, 15000);

test.each(['ack', 'heartbeat'] as const)('Fleet %s deadline fences the original command; reconcile issues only agents.list', async mode => {
  let time = 100;
  const hub = new FleetHub(undefined, () => time);
  const previous = process.env.LARES_FLEET_FIXTURE;
  process.env.LARES_FLEET_FIXTURE = '1';
  try { await hub.start(owner); }
  finally {
    if (previous === undefined) delete process.env.LARES_FLEET_FIXTURE;
    else process.env.LARES_FLEET_FIXTURE = previous;
  }
  const rt = hub.testRt(LOCAL_REF)!;
  const calls: string[] = [];
  let agent: NodeAgent;
  const link = new NodeLink({ transport: 'local', bin: 'unused' });
  link.state = 'connected';
  link.request = async <T>(method: string, params: Record<string, unknown>) => {
    calls.push(method);
    if (method === 'agents.start') {
      agent = { name: String(params.name), agent: 'claude', terminal_id: 'original', status: 'working', updated_at: new Date(time).toISOString() };
      if (mode === 'ack') time += 5001;
      return { agent } as T;
    }
    expect(method).toBe('agents.list');
    return { agents: [{ ...agent, status: 'done' }] } as T;
  };
  rt.link = link;
  const input = { machine_ref: LOCAL_REF, cwd: '/work', runtime: rt.doc.runtimes[0]!, prompt: 'only once' };
  let ref: string;
  if (mode === 'ack') {
    const failure = await hub.dispatch(owner, input, 'user', mode).catch(e => e);
    expect(failure.code).toBe('reconcile_required');
    ref = failure.details.execution_ref;
  } else {
    ref = (await hub.dispatch(owner, input, 'user', mode)).thread.execution_ref!;
    time += 10000;
    expect(hub.executions.get(owner, ref).state).toBe('running');
    time++;
  }
  expect(hub.executions.get(owner, ref)).toMatchObject({ state: 'unknown', reconcile_required: true, reason: mode + '_timeout' });
  await expect(hub.dispatch(owner, input, 'user', mode)).rejects.toMatchObject({ code: 'reconcile_required' });
  expect(calls).toEqual(['agents.start']);
  expect(await hub.reconcileFleetExecution(owner, ref)).toMatchObject({ state: 'completed', reconcile_required: false });
  expect(calls).toEqual(['agents.start', 'agents.list']);
});

test('child heartbeat timeout fences the claimed run and reconciles without another launch', async () => {
  const hermes = new FakeHermesAdapter();
  const cp = createSeededControlPlane(hermes, owner);
  try {
    const parent = await cp.dispatchToTeam(owner, teamRef, {}, 'root');
    const starts = spyOn(hermes, 'createRun');
    const reads = spyOn(hermes, 'reconcile');
    const { run }: { run: ChildExecution } = await cp.spawnSubagent(owner, parent.run.ref, { brief: 'isolated task' }, 'child');
    const at = run.execution_sla!.ack_at_ms!;
    evaluateChildExecution(cp.store, run, () => at + 10001);
    expect(run).toMatchObject({ status: 'unknown', queue_state: 'unknown', reconcile_required: true });
    expect((await cp.spawnSubagent(owner, parent.run.ref, { brief: 'isolated task' }, 'child')).run.ref).toBe(run.ref);
    expect(await cp.reconcile(owner, run.ref)).toMatchObject({ status: 'completed', reconcile_required: false });
    expect(starts).toHaveBeenCalledTimes(1);
    expect(reads).toHaveBeenCalledTimes(1);
  } finally { cp.dispose(); }
});
