import { afterEach, describe, expect, test } from 'bun:test';
import { executeCliArgs } from '../src/cli.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';

const owner = 'admission-contract';
const priorAsyncWorker = process.env.PA_ASYNC_WORKER;

afterEach(() => {
  if (priorAsyncWorker === undefined) delete process.env.PA_ASYNC_WORKER;
  else process.env.PA_ASYNC_WORKER = priorAsyncWorker;
});

describe('unified async admission response', () => {
  test('queued HTTP dispatch has stable projection and headers; replay is 200', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    const first = await control.dispatchToTeam(owner, team.team_ref, {}, 'admission-first');
    expect(first.run.queue_state).toBe('claimed');
    const server = createServer(control, 0);
    const call = (key: string) => fetch(`http://localhost:${server.port}/v1/agent-teams/${team.team_ref}/dispatch`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': key },
      body: '{}',
    });
    try {
      const queued = await call('admission-queued');
      expect(queued.status).toBe(202);
      expect(queued.headers.get('location')).toContain('/v1/runs/');
      expect(queued.headers.get('retry-after')).toBeTruthy();
      expect(queued.headers.get('cache-control')).toContain('private');
      const body = await queued.json() as Record<string, unknown>;
      expect(body.admission_status).toBe('queued');
      expect(body.queue_state).toBe('queued');
      expect(body.receipt_ref).toBeTruthy();
      expect(body.poll_url).toBeTruthy();
      expect(body.events_url).toBeTruthy();
      const replay = await call('admission-queued');
      expect(replay.status).toBe(200);
      expect((await replay.json()).run_ref).toBe(body.run_ref);
    } finally {
      server.stop();
    }
  });

  test('CLI and MCP expose the same admission fields without claiming running', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    await control.dispatchToTeam(owner, team.team_ref, {}, 'surface-first');
    const cli = await executeCliArgs(['team', 'dispatch', team.team_ref, '--brief', 'surface dispatch', '--idempotency-key', 'surface-mcp', '--json'], control, owner);
    const cliData = JSON.parse(cli.stdout) as { data: Record<string, unknown> };
    expect(cliData.data.admission_status).toBe('queued');
    expect(cliData.data.queue_state).toBe('queued');
    const mcp = new PersonalAssistantMcpServer(control, owner);
    const response = await mcp.execute(owner, {
      action: 'team.dispatch',
      params: { team_ref: team.team_ref, brief: 'surface dispatch' },
      idempotency_key: 'surface-mcp',
    });
    const mcpData = (response.data as Record<string, unknown>);
    expect(mcpData.admission_status).toBe('queued');
    expect(mcpData.queue_state).toBe('queued');
    expect(mcpData.run_ref).toBe(cliData.data.run_ref);
  });
});
