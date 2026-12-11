import { describe, expect, test } from 'bun:test';
import { ControlPlane, FakeHermesAdapter, type HerdrAgentProjection } from '../src/core.js';

const owner = 'herdr-hierarchy-test';
const stamp = '2026-11-20T00:00:00.000Z';

function pane(overrides: Partial<HerdrAgentProjection>): HerdrAgentProjection {
  return {
    pane_ref: overrides.pane_ref ?? `pane-${overrides.agent_ref ?? 'agent'}`,
    owner_ref: owner,
    workspace_ref: 'ws-test',
    agent_ref: overrides.agent_ref ?? 'agent',
    agent_session_ref: `session-${overrides.agent_ref ?? 'agent'}`,
    state: 'idle',
    state_seq: 1,
    source: 'herdr-test',
    resume_capability: 'available',
    last_seen_at: stamp,
    terminal_id: overrides.terminal_id ?? `terminal-${overrides.agent_ref ?? 'agent'}`,
    ...overrides,
  };
}

function controlWith(...panes: HerdrAgentProjection[]) {
  const control = new ControlPlane(undefined, new FakeHermesAdapter());
  for (const item of panes) control.store.herdrPanes.set(item.pane_ref, item);
  return control;
}

describe('Herdr agent hierarchy projection', () => {
  test('omits parent_agent_ref when hierarchy is not integrated', () => {
    const control = controlWith(pane({ agent_ref: 'top', parent_terminal_id: undefined }));
    const projected = control.projectPane(control.store.herdrPanes.get('pane-top')!);
    expect(projected).not.toHaveProperty('parent_agent_ref');
  });

  test('preserves null as an explicit top-level agent', () => {
    const control = controlWith(pane({ agent_ref: 'top', parent_terminal_id: null }));
    const projected = control.projectPane(control.store.herdrPanes.get('pane-top')!);
    expect(projected.parent_agent_ref).toBeNull();
  });

  test('resolves a parent terminal to its parent agent_ref', () => {
    const parent = pane({ agent_ref: 'agent-parent', terminal_id: 'terminal-parent' });
    const child = pane({ agent_ref: 'agent-child', terminal_id: 'terminal-child', parent_terminal_id: 'terminal-parent' });
    const control = controlWith(parent, child);
    expect(control.projectPane(child).parent_agent_ref).toBe('agent-parent');
  });

  test('breaks a parent cycle and records a diagnostic marker', () => {
    const a = pane({ agent_ref: 'agent-a', terminal_id: 'terminal-a', parent_terminal_id: 'terminal-b' });
    const b = pane({ agent_ref: 'agent-b', terminal_id: 'terminal-b', parent_terminal_id: 'terminal-a' });
    const control = controlWith(a, b);
    const projectedA = control.projectPane(a);
    const projectedB = control.projectPane(b);
    expect(projectedA.parent_agent_ref).toBeUndefined();
    expect(projectedB.parent_agent_ref).toBeUndefined();
    expect(projectedA.labels?.['herdr.hierarchy_diagnostic']).toBe('parent_cycle');
    expect(projectedB.labels?.['herdr.hierarchy_diagnostic']).toBe('parent_cycle');
  });
});
