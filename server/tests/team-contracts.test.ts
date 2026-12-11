import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';

const owner = 'yeisme';

describe('agent team projection contracts', () => {
  test('projects populated member, dependency, and handoff shapes', () => {
    const team = createSeededControlPlane(undefined, owner).getTeam(owner, 'team_research_cell');
    expect(team.members.find((member) => member.member_ref === 'bot_research_lead')).toMatchObject({
      capabilities: ['research', 'synthesis'],
      max_concurrent_runs: 2,
    });
    expect(team.dependencies).toEqual([
      { waiting_member_ref: 'bot_research_lead', blocking_member_ref: 'pane_pa_research_02' },
      { waiting_member_ref: 'bot_research_lead', blocking_member_ref: 'pane_pa_research_03' },
    ]);
    expect(team.handoffs?.[0]).toMatchObject({
      from_member_ref: 'pane_pa_research_02',
      to_member_ref: 'bot_research_lead',
      handed_at: '2026-11-08T02:05:00Z',
      status: 'accepted',
    });
  });

  test('missing fields do not return fake values', () => {
    const cp = createSeededControlPlane(undefined, owner);
    const team = cp.createTeam(owner, { display_name: 'Sparse team', lead_bot_ref: 'bot_pinax_archivist' });
    expect(team.members[0]).not.toHaveProperty('capabilities');
    expect(team.members[0]).not.toHaveProperty('max_concurrent_runs');
    expect(team).not.toHaveProperty('dependencies');
    expect(team).not.toHaveProperty('handoffs');

    const stored = cp.store.agentTeams.get(team.team_ref)!;
    stored.members[0]!.capabilities = null;
    stored.members[0]!.max_concurrent_runs = null;
    expect(cp.getTeam(owner, team.team_ref).members[0]).toMatchObject({ capabilities: null, max_concurrent_runs: null });
  });

  test('dependencies: [] is distinct from missing and explicitly unavailable', () => {
    const cp = createSeededControlPlane(undefined, owner);
    const team = cp.createTeam(owner, { display_name: 'Dependency team', lead_bot_ref: 'bot_pinax_archivist' });
    const stored = cp.store.agentTeams.get(team.team_ref)!;
    stored.dependencies = [];
    expect(cp.getTeam(owner, team.team_ref).dependencies).toEqual([]);
    delete stored.dependencies;
    expect(cp.getTeam(owner, team.team_ref)).not.toHaveProperty('dependencies');
    stored.dependencies = null;
    expect(cp.getTeam(owner, team.team_ref).dependencies).toBeNull();
  });
});
