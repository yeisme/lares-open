import { describe, expect, test } from 'bun:test';
import { executeCliArgs } from '../src/cli.js';
import { dispatchCommerceRoutes } from '../src/commerce/index.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { dispatchMediaRoutes } from '../src/media/index.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { stagedFor } from '../src/routines/orchestrator.js';
import { dispatchScenarioCrewRoutes } from '../src/scenarios/index.js';
import { collaborationFor as socialCollaboration, socialHub, socialTeamProjections } from '../src/social/index.js';
import { postGroupMessage as legacyPost } from '../src/social/orchestrator.js';
import { TEAM_PLAYBOOKS } from '../src/team-playbooks.js';
import { collaborationFor, teamsFor, type AgentTeam } from '../src/teams/index.js';
import { createTeamFromPlaybook, derivePlaybookDependencies, playbookSeats } from '../src/teams/from-playbook.js';
import { postGroupMessage } from '../src/teams/group-thread.js';
import { verticalModuleFlag } from './helpers/vertical-modules.js';

const owner = 'w16-owner';
const routes = [
  ['/v1/media/jobs', dispatchMediaRoutes],
  ['/v1/commerce/entitlement', dispatchCommerceRoutes],
  ['/v1/scenarios/matrix', dispatchScenarioCrewRoutes],
] as const;
const actions = ['media.generate', 'commerce.entitlement.get', 'crew.session.create', 'playbook.skillify'];
const matrix = 'pa://scenarios/matrix';

describe('vertical module registration', () => {
  for (const value of [undefined, '0', 'false', 'TRUE', 'yes', '1', 'true']) {
    const enabled = value === '1' || value === 'true';
    test(`LARES_ENABLE_VERTICAL_MODULES=${value ?? '<unset>'}`, async () => {
      using flag = verticalModuleFlag(value);
      const cp = createSeededControlPlane(undefined, owner);
      const server = createServer(cp, 0, '127.0.0.1');
      const mcp = new PersonalAssistantMcpServer(cp, owner);
      try {
        for (const [path, dispatch] of routes) {
          const url = new URL(path, server.url);
          const req = new Request(url, { headers: { 'x-user-ref': owner } });
          if (!enabled) expect(await dispatch(req, url, owner, cp)).toBeNull();
          expect((await fetch(req)).status).toBe(enabled ? 200 : 404);
        }

        for (const command of [['media', 'list'], ['crew', 'matrix'], ['commerce', 'entitlement']]) {
          const cli = await executeCliArgs([...command, '--json'], cp, owner);
          expect(cli.exitCode).toBe(enabled ? 0 : 2);
          if (!enabled) expect(cli.envelope?.error?.code).toBe('unknown_command');
        }
        const completion = await executeCliArgs(['completion', 'media.'], cp, owner);
        expect(completion.stdout.includes('media.generate')).toBe(enabled);
        const search = mcp.search(owner, { include_live_resources: false }).actions.map((a) => a.action);
        const catalog = JSON.parse(mcp.readResource(owner, 'pa://action-catalog').contents[0]!.text);
        const capabilities = (await executeCliArgs(['mcp', 'capabilities', '--json'], cp, owner)).envelope!.data!;
        const rpc = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'resources/list' });
        const listed = (rpc!.result as { resources: { uri: string }[] }).resources.map((r) => r.uri);
        expect(listed.includes(matrix)).toBe(enabled);
        expect((capabilities.resources as string[]).includes(matrix)).toBe(enabled);
        expect(search).toContain('team.get');
        expect(search).toContain('pane.deck.get');
        for (const action of actions) {
          expect(search.includes(action)).toBe(enabled);
          expect(catalog.actions.some((a: { action: string }) => a.action === action)).toBe(enabled);
          expect((capabilities.actions as { action: string }[]).some((a) => a.action === action)).toBe(enabled);
          if (!enabled) await expect(mcp.execute(owner, { action })).rejects.toMatchObject({ code: 'UNKNOWN_ACTION' });
        }
        if (enabled) {
          expect(JSON.parse(mcp.readResource(owner, matrix).contents[0]!.text).scenarios).toHaveLength(3);
          expect((await mcp.execute(owner, { action: 'commerce.entitlement.get' })).status).toBe('success');
        } else {
          expect(() => mcp.readResource(owner, matrix)).toThrow('Unknown MCP resource');
        }
      } finally {
        server.stop(true);
        cp.dispose();
      }
    });
  }
});

test('general-purpose stages bind actual members without a Herdr template or worktree', async () => {
  const cp = createSeededControlPlane(undefined, owner);
  try {
    const playbook = TEAM_PLAYBOOKS.find((p) => p.playbook_id === 'support-brief')!;
    expect(playbookSeats(playbook)).toEqual(['research', 'writing', 'support']);
    for (const stage of playbook.stages) {
      expect(stage.herdr_template).toBeUndefined();
      expect(stage.worktree_mode).toBeUndefined();
    }
    const custom = { ...playbook, stages: ['ops', 'research librarian', 'ops'].map((role, i) => ({
      ...playbook.stages[0]!, role, order: i + 1,
    })) };
    expect(playbookSeats(custom)).toEqual(['ops', 'research librarian']);
    expect(derivePlaybookDependencies(custom, { ops: 'a', 'research librarian': 'b' })).toEqual([
      { waiting_member_ref: 'b', blocking_member_ref: 'a' }, { waiting_member_ref: 'a', blocking_member_ref: 'b' },
    ]);

    const [lead, ...members] = ['Lead', 'Research', 'Writing', 'Support'].map((name) =>
      cp.createBot(owner, { display_name: name }, name).bot.bot_ref);
    const { team } = createTeamFromPlaybook(cp, owner, {
      playbook_id: playbook.playbook_id, display_name: 'Support desk', lead_bot_ref: lead, member_bot_refs: members,
    });
    expect(team.members.slice(1).map((m) => [m.capabilities, m.max_concurrent_runs])).toEqual([
      [['research'], 1], [['writing'], 1], [['support'], 1],
    ]);
    const goal = cp.createGoal(owner, { title: 'Prepare a support brief', success_criteria: 'Reviewed brief' }, 'goal');
    const result = await cp.dispatchToTeam(owner, team.team_ref, {
      goal_ref: goal.ref, playbook_id: playbook.playbook_id, staged: true, brief: 'Prepare a support brief',
    }, 'dispatch');
    const staged = stagedFor(cp);
    let previous = result.run;
    for (const [idx, member] of members.entries()) {
      previous.status = 'completed';
      cp.store.emit('run.status_changed', previous.ref, { run_ref: previous.ref, owner_ref: owner }, { status: previous.status });
      await staged.idle();
      const stage = staged.get(owner, result.staged_run_ref!).stages[idx + 1]!;
      expect(stage.member_ref).toBe(member);
      expect(stage.worktree_ref).toBeUndefined();
      previous = cp.store.runs.get(stage.run_ref!)!;
    }
  } finally { cp.dispose(); }
});

test('both facades share the OrgSpace group, team roster and ritual history', async () => {
  const cp = createSeededControlPlane(undefined, owner);
  const server = createServer(cp, 0, '127.0.0.1');
  try {
    const collaboration = collaborationFor(cp);
    expect(socialCollaboration(cp)).toBe(collaboration);
    expect(teamsFor(cp)).toBe(collaboration.teams);
    const groups = socialHub(cp).svc;
    expect(groups).toBe(collaboration.social.svc);
    expect(legacyPost).toBe(postGroupMessage);
    const space = groups.createSpace(owner, { archetype: 'company', name: 'Operations' });
    const thread = groups.groups(owner, space.ref)[0]!;
    const team = collaboration.getTeam(owner, thread.ref);
    expect(team).toMatchObject({ team_ref: thread.ref, owner_ref: owner, lead_bot_ref: thread.lead_bot_ref });
    expect(team.members.map((m) => m.member_ref)).toEqual(thread.member_bot_refs);
    expect(socialTeamProjections(cp, owner)).toContainEqual(team);
    expect(cp.snapshot(owner).agent_teams.filter((t) => t.team_ref === thread.ref)).toEqual([team]);
    const call = (suffix: string, user = owner) =>
      fetch(new URL('/v1/agent-teams' + suffix, server.url), { headers: { 'x-user-ref': user } });
    expect(await (await call('/' + thread.ref)).json()).toEqual(team);
    expect((await (await call('')).json() as AgentTeam[])).toContainEqual(team);
    expect((await call('/' + thread.ref, 'other-owner')).status).toBe(404);

    for (const [text, mentions] of [
      ['/standup', []], ['/handoff check', thread.member_bot_refs.slice(0, 1)],
      ['/debate options', thread.member_bot_refs.slice(0, 2)],
    ] as const) {
      const response = await fetch(new URL(`/v1/social/groups/${thread.ref}/messages`, server.url), {
        method: 'POST', headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
        body: JSON.stringify({ text, mentions }),
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ group_ref: team.team_ref });
      expect(thread.messages.some((m) => m.text === text)).toBe(true);
    }
    expect(collaboration.getTeam(owner, thread.ref).revision).toBeGreaterThan(team.revision);
  } finally {
    server.stop(true);
    cp.dispose();
  }
});
