import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, TEAM_COLLABORATION_MODES } from '../src/core.js';

const owner = 'yeisme';
const teamRef = 'team_daily_steward';
const controls: ReturnType<typeof createSeededControlPlane>[] = [];
afterEach(() => {
  while (controls.length) controls.pop()!.dispose();
});

function fresh() {
  const control = createSeededControlPlane(undefined, owner);
  controls.push(control);
  return control;
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

describe('team playbook and collaboration mode', () => {
  test('sets, projects and clears the default playbook and mode', () => {
    const control = fresh();
    const playbook = control.listPlaybooks()[0]!.playbook_id;
    const updated = control.updateTeam(owner, teamRef, { playbook_id: playbook, collaboration_mode: 'review_loop' });
    expect(updated.playbook_id).toBe(playbook);
    expect(updated.collaboration_mode).toBe('review_loop');
    expect(control.snapshot(owner).agent_teams.find((t) => t.team_ref === teamRef)?.playbook_id).toBe(playbook);
    const cleared = control.updateTeam(owner, teamRef, { playbook_id: '' });
    expect(cleared.playbook_id).toBeUndefined();
    expect(cleared.collaboration_mode).toBe('review_loop');
    expect([...TEAM_COLLABORATION_MODES]).toEqual(['sequential', 'parallel', 'review_loop']);
  });

  test('unknown playbook or mode is rejected without changing the team', () => {
    const control = fresh();
    const before = control.getTeam(owner, teamRef).revision;
    expect(code(() => control.updateTeam(owner, teamRef, { playbook_id: 'nope', purpose: 'changed' }))).toBe('invalid_argument');
    expect(code(() => control.updateTeam(owner, teamRef, { collaboration_mode: 'debate' }))).toBe('invalid_argument');
    expect(code(() => control.updateTeam(owner, teamRef, { playbook_id: 42 }))).toBe('invalid_argument');
    const team = control.getTeam(owner, teamRef);
    expect(team.revision).toBe(before);
    expect(team.purpose).not.toBe('changed');
  });
});
