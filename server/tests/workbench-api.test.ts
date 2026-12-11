import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createServer, ControlPlane, FakeHermesAdapter } from '../src/core.js';

const owner = 'workbench-api-test';
let control: ControlPlane;
let server: ReturnType<typeof createServer>;

beforeAll(() => {
  control = new ControlPlane(undefined, new FakeHermesAdapter());
  server = createServer(control, 0, '127.0.0.1');
});
afterAll(() => server.stop(true));
const call = (path: string) => fetch('http://127.0.0.1:' + server.port + path, { headers: { 'x-user-ref': owner } });

describe('Workbench API contract', () => {
  test('snapshot exposes four blocks and keeps unknown values null', async () => {
    const response = await call('/api/v1/workbench/snapshot');
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, any>;
    expect(typeof body.generated_at).toBe('string');
    expect(body.queues).toHaveProperty('bots');
    expect(body.queues).toHaveProperty('teams');
    expect(body.queues).toHaveProperty('quests');
    expect(body.queues).toHaveProperty('tasks');
    expect(body.agents).toEqual([]);
    expect(body.artifacts).toEqual([]);
    expect(body.telemetry.tokens.rate_per_s).toBeNull();
    expect(body.telemetry.calls_per_15s).toBeNull();
  });

  test('snapshot maps parent_ref and emits null instead of zero', async () => {
    const stamp = new Date().toISOString();
    control.store.herdrPanes.set('pane-parent', { pane_ref: 'pane-parent', owner_ref: owner, workspace_ref: 'ws', agent_ref: 'agent-parent', agent_session_ref: 'session-parent', state: 'working', state_seq: 1, source: 'herdr', resume_capability: 'available', terminal_id: 'term-parent', last_seen_at: stamp });
    control.store.herdrPanes.set('pane-child', { pane_ref: 'pane-child', owner_ref: owner, workspace_ref: 'ws', agent_ref: 'agent-child', agent_session_ref: 'session-child', state: 'idle', state_seq: 2, source: 'herdr', resume_capability: 'available', terminal_id: 'term-child', parent_terminal_id: 'term-parent', last_seen_at: stamp });
    const body = await (await call('/api/v1/workbench/snapshot')).json() as any;
    const child = body.agents.find((agent: any) => agent.ref === 'agent-child');
    expect(child.parent_ref).toBe('agent-parent');
    expect(child.tokens).toBeNull();
    expect(child.elapsed_ms).toBeGreaterThanOrEqual(0);
  });

  test('events are projected with truncation and detail returns the true event', async () => {
    for (let i = 0; i < 3; i += 1) control.store.emit('tool.call', 'run-' + i, { owner_ref: owner, agent_ref: 'agent:test' }, { kind: 'tool.call', tool: 'Grep', status: 'ok', first_line: 'line ' + i });
    const list = await (await call('/api/v1/workbench/events?since=0&limit=2')).json() as any;
    expect(list.events).toHaveLength(2);
    expect(list.truncated).toBe(true);
    expect(list.next_seq).toBe(list.events[1].seq + 1);
    const detail = await (await call('/api/v1/workbench/events/' + encodeURIComponent(list.events[0].id))).json() as any;
    expect(detail.id).toBe(list.events[0].id);
    expect(detail.raw).toEqual(expect.objectContaining({ first_line: 'line 0' }));
  });

  test('event detail does not synthesize a missing event', async () => {
    expect((await call('/api/v1/workbench/events/not-a-real-event')).status).toBe(404);
  });
});
