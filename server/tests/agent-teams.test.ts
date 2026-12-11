import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {ControlPlaneApiError, createSeededControlPlane, createServer} from '../src/core.js';

const owner = 'yeisme';
const fresh = () => createSeededControlPlane(undefined, owner);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};
const asyncCode = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

describe('agent teams control plane', () => {
  test('capabilities declare teams, subagents and limits', () => {
    const caps = fresh().capabilities(owner);
    expect(caps.features.agent_teams).toBe(true);
    expect(caps.features.subagents).toBe(true);
    expect(caps.limits).toMatchObject({max_subagent_depth: 1, max_team_members: 8});
  });

  test('snapshot projects seeded teams with live active run usage', () => {
    const snap = fresh().snapshot(owner);
    const research = snap.agent_teams.find((t) => t.team_ref === 'team_research_cell')!;
    expect(research.usage.active_runs).toBe(3);
    expect(research.members.find((m) => m.role === 'lead')?.member_ref).toBe('bot_research_lead');
    const children = snap.runs.filter((r) => r.parent_run_ref === 'run_team_lead_04');
    expect(children.map((r) => r.depth)).toEqual([1, 1]);
    expect(fresh().snapshot('someone_else').agent_teams).toEqual([]);
  });

  test('create, patch with revision conflict, and idempotent create', () => {
    const cp = fresh();
    const input = {display_name: '夜间值守', lead_bot_ref: 'bot_pinax_archivist', members: [{member_ref: 'pane_pa_research_02', kind: 'herdr_agent' as const}]};
    const team = cp.createTeam(owner, input, 'idem_team_1');
    expect(team.revision).toBe(1);
    expect(team.members).toHaveLength(2);
    expect(cp.createTeam(owner, input, 'idem_team_1').team_ref).toBe(team.team_ref);
    expect(code(() => cp.createTeam(owner, {...input, display_name: 'x'}, 'idem_team_1'))).toBe('idempotency_conflict');
    expect(code(() => cp.updateTeam(owner, team.team_ref, {purpose: 'p'}, '99'))).toBe('revision_conflict');
    const updated = cp.updateTeam(owner, team.team_ref, {purpose: '夜间巡检', policy: {max_concurrent_runs: 4}}, '1');
    expect(updated.revision).toBe(2);
    expect(updated.policy.max_concurrent_runs).toBe(4);
    expect(code(() => cp.updateTeam(owner, team.team_ref, {policy: {max_concurrent_runs: 0}}))).toBe('invalid_argument');
    expect(code(() => cp.createTeam(owner, {display_name: 'x', lead_bot_ref: 'bot_missing'}))).toBe('not_found');
  });

  test('members: add, promote lead, refuse lead removal, enforce limit', () => {
    const cp = fresh();
    const t = 'team_daily_steward';
    expect(code(() => cp.removeTeamMember(owner, t, 'bot_hermes_steward'))).toBe('lead_required');
    const promoted = cp.upsertTeamMember(owner, t, {member_ref: 'bot_pinax_archivist', kind: 'bot', role: 'lead'});
    expect(promoted.lead_bot_ref).toBe('bot_pinax_archivist');
    expect(promoted.members.filter((m) => m.role === 'lead')).toHaveLength(1);
    expect(code(() => cp.upsertTeamMember(owner, t, {member_ref: 'pane_pa_lead_01', kind: 'herdr_agent', role: 'lead'}))).toBe(
      'invalid_argument',
    );
    const removed = cp.removeTeamMember(owner, t, 'bot_hermes_steward');
    expect(removed.members.some((m) => m.member_ref === 'bot_hermes_steward')).toBe(false);
    const team = cp.store.agentTeams.get(t)!;
    for (let i = 0; i < 8; i++) team.members.push({member_ref: 'fake_' + i, kind: 'bot', role: 'member', joined_at: ''});
    expect(code(() => cp.upsertTeamMember(owner, t, {member_ref: 'bot_research_lead', kind: 'bot'}))).toBe('team_member_limit');
  });

  test('dispatch enforces pause, tier ceiling, capacity and budget, and replays by key', async () => {
    const cp = fresh();
    const t = 'team_daily_steward';
    cp.setTeamState(owner, t, 'paused');
    expect(await asyncCode(() => cp.dispatchToTeam(owner, t, {}, 'k1'))).toBe('team_paused');
    cp.setTeamState(owner, t, 'active');
    expect(await asyncCode(() => cp.dispatchToTeam(owner, t, {approval_tier: 2}, 'k1'))).toBe('approval_tier_exceeded');
    expect(await asyncCode(() => cp.dispatchToTeam(owner, t, {}))).toBe('idempotency_key_required');

    const first = await cp.dispatchToTeam(owner, t, {brief: '整理本周纪要'}, 'k1');
    expect(first.run.team_ref).toBe(t);
    expect(first.run.spawned_by).toBe('team_dispatch');
    expect(first.team.usage.budget_used).toBe(7);
    expect(await asyncCode(() => cp.dispatchToTeam(owner, t, {}, 'k1'))).toBe('idempotency_conflict');
    const replay = await cp.dispatchToTeam(owner, t, {brief: '整理本周纪要'}, 'k1');
    expect(replay.replayed).toBe(true);
    expect(replay.run.ref).toBe(first.run.ref);
    expect(replay.team.usage.budget_used).toBe(7);

    await cp.dispatchToTeam(owner, t, {}, 'k2');
    expect(await asyncCode(() => cp.dispatchToTeam(owner, t, {}, 'k3'))).toBe('team_capacity_exceeded');

    const research = 'team_research_cell';
    expect(await asyncCode(() => cp.dispatchToTeam(owner, research, {}, 'r1'))).toBe('team_capacity_exceeded');
    await cp.stopRun(owner, 'run_sub_research_05');
    cp.store.agentTeams.get(research)!.usage.budget_used = 12;
    expect(await asyncCode(() => cp.dispatchToTeam(owner, research, {}, 'r1'))).toBe('team_budget_exhausted');
  });

  test('team run completion never completes the goal', async () => {
    const cp = fresh();
    const {run} = await cp.dispatchToTeam(owner, 'team_daily_steward', {}, 'done_1');
    run.status = 'unknown';
    await cp.reconcile(owner, run.ref);
    expect(cp.store.runs.get(run.ref)!.status).toBe('completed');
    expect(cp.getGoal(owner, 'goal_weekly_ops_01')!.status).not.toBe('completed');
  });

  test('pausing keeps running team runs untouched', async () => {
    const cp = fresh();
    cp.setTeamState(owner, 'team_research_cell', 'paused');
    expect(cp.store.runs.get('run_team_lead_04')!.status).toBe('running');
  });

  test('subagents are depth-limited and require an active parent', async () => {
    const cp = fresh();
    expect(await asyncCode(() => cp.spawnSubagent(owner, 'run_sub_research_05', {}, 's1'))).toBe('subagent_depth_exceeded');
    expect(await asyncCode(() => cp.spawnSubagent(owner, 'run_lead_01', {}, 's1'))).toBe('parent_run_not_active');
    expect(await asyncCode(() => cp.spawnSubagent(owner, 'run_team_lead_04', {}, 's1'))).toBe('team_capacity_exceeded');

    const {run: parent} = await cp.dispatchToTeam(owner, 'team_daily_steward', {}, 'p1');
    const child = await cp.spawnSubagent(owner, parent.ref, {brief: '查日程冲突'}, 's2');
    expect(child.run.parent_run_ref).toBe(parent.ref);
    expect(child.run.depth).toBe(1);
    expect(child.run.team_ref).toBe('team_daily_steward');
    expect(await asyncCode(() => cp.spawnSubagent(owner, parent.ref, {}, 's2'))).toBe('idempotency_conflict');
    expect((await cp.spawnSubagent(owner, parent.ref, {brief: '查日程冲突'}, 's2')).run.ref).toBe(child.run.ref);

    const events = cp.listRunEvents(owner, parent.ref)!;
    const types = events.map((e) => e.event_type);
    expect(types).toContain('run.subagent_spawned');
    expect(events.some((e) => e.correlation.run_ref === child.run.ref)).toBe(true);
    expect(cp.listRunEvents('someone_else', parent.ref)).toBeUndefined();
  });

  test('writer kill-switch blocks team writes', async () => {
    const cp = fresh();
    cp.store.killSwitches.writer = true;
    expect(code(() => cp.setTeamState(owner, 'team_daily_steward', 'paused'))).toBe('writer_unavailable');
    expect(await asyncCode(() => cp.dispatchToTeam(owner, 'team_daily_steward', {}, 'x'))).toBe('writer_unavailable');
  });

  test('bot and herdr state changes are emitted', () => {
    const cp = fresh();
    cp.sendBotMessage(owner, 'bot_pinax_archivist', {body: 'hi', idempotency_key: 'm1'});
    cp.simulateControlEvent(owner, 'herdr_events_lost');
    const types = cp.eventsSince(owner, 0).map((e) => e.event_type);
    expect(types).toContain('bot.state_changed');
    expect(types).toContain('herdr.state_changed');
  });
});

describe('agent teams http', () => {
  let server: ReturnType<typeof createServer>;
  beforeAll(() => {
    server = createServer(createSeededControlPlane(undefined, owner), 0);
  });
  afterAll(() => server.stop());
  const call = (path: string, init: RequestInit = {}) =>
    fetch('http://localhost:' + server.port + path, {
      ...init,
      headers: {'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {})},
    });

  test('team lifecycle over http', async () => {
    const list = (await (await call('/v1/agent-teams')).json()) as {team_ref: string}[];
    expect(list.map((t) => t.team_ref)).toContain('team_daily_steward');

    const created = await call('/v1/agent-teams', {
      method: 'POST',
      headers: {'idempotency-key': 'h1'},
      body: JSON.stringify({display_name: 'HTTP 编队', lead_bot_ref: 'bot_pinax_archivist'}),
    });
    expect(created.status).toBe(201);
    const team = (await created.json()) as {team_ref: string; revision: number};

    const stale = await call('/v1/agent-teams/' + team.team_ref, {method: 'PATCH', headers: {'if-match': '42'}, body: '{"purpose":"x"}'});
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as {error: {code: string}}).error.code).toBe('revision_conflict');

    const added = await call('/v1/agent-teams/' + team.team_ref + '/members', {
      method: 'POST',
      body: JSON.stringify({member_ref: 'pane_pa_lead_01', kind: 'herdr_agent'}),
    });
    expect(added.status).toBe(200);
    const del = await call('/v1/agent-teams/' + team.team_ref + '/members/pane_pa_lead_01', {method: 'DELETE'});
    expect(((await del.json()) as {members: unknown[]}).members).toHaveLength(1);

    expect((await call('/v1/agent-teams/' + team.team_ref + '/pause', {method: 'POST'})).status).toBe(200);
    const paused = await call('/v1/agent-teams/' + team.team_ref + '/dispatch', {
      method: 'POST',
      headers: {'idempotency-key': 'd1'},
      body: JSON.stringify({goal_ref: 'goal_weekly_ops_01'}),
    });
    expect(paused.status).toBe(409);
    await call('/v1/agent-teams/' + team.team_ref + '/resume', {method: 'POST'});
    const dispatched = await call('/v1/agent-teams/' + team.team_ref + '/dispatch', {
      method: 'POST',
      headers: {'idempotency-key': 'd1'},
      body: JSON.stringify({goal_ref: 'goal_weekly_ops_01'}),
    });
    expect(dispatched.status).toBe(201);
    const {run} = (await dispatched.json()) as {run: {ref: string}};

    const spawned = await call('/v1/runs/' + run.ref + '/subagents', {method: 'POST', headers: {'idempotency-key': 's1'}, body: '{}'});
    expect(spawned.status).toBe(201);
    const runEvents = (await (await call('/v1/runs/' + run.ref + '/events')).json()) as {events: {event_type: string}[]};
    expect(runEvents.events.map((e) => e.event_type)).toContain('run.subagent_spawned');

    const otherUser = await fetch('http://localhost:' + server.port + '/v1/agent-teams/' + team.team_ref, {headers: {'x-user-ref': 'mallory'}});
    expect(otherUser.status).toBe(404);

    const all = (await (await call('/v1/ui/events?cursor=0')).json()) as {events: {event_type: string}[]};
    const types = new Set(all.events.map((e) => e.event_type));
    for (const t of ['team.created', 'team.member_added', 'team.member_removed', 'team.paused', 'team.resumed', 'team.dispatched']) {
      expect(types.has(t)).toBe(true);
    }
    const caps = (await (await call('/v1/capabilities')).json()) as {features: {agent_teams: boolean}};
    expect(caps.features.agent_teams).toBe(true);
  });
});
