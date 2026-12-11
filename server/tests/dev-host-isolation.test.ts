import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { extensionDisabledResponse, resolveExtensionFlagsFromEnv } from '../src/extensions/capability-gate.js';
import { reloadTeamPlaybooksFromEnv, searchActionCatalog } from '../src/team-playbooks.js';

test('dev-host defaults off and vertical switches retain W16 override precedence', () => {
  expect(Object.values(resolveExtensionFlagsFromEnv({})).every((flag) => flag === false)).toBe(true);
  expect(resolveExtensionFlagsFromEnv({ LARES_ENABLE_DEV_HOST: '1' })).toMatchObject({
    dev_host_git: true, dev_host_worktree: true, vertical_commerce: false,
  });
  expect(resolveExtensionFlagsFromEnv({ LARES_ENABLE_DEV_HOST: 'typo' }).dev_host_worktree).toBe(false);
  const legacy = { LARES_ENABLE_VERTICAL_MODULES: 'true' };
  expect(resolveExtensionFlagsFromEnv(legacy)).toMatchObject({
    vertical_commerce: true, vertical_media: true, vertical_scenarios: true, dev_host_git: false,
  });
  expect(resolveExtensionFlagsFromEnv({ ...legacy, LARES_ENABLE_VERTICAL_EXTENSIONS: '0', LARES_ENABLE_MEDIA: '1' })).toMatchObject({
    vertical_commerce: false, vertical_media: true, vertical_scenarios: false,
  });
  expect(resolveExtensionFlagsFromEnv({ LARES_ENABLE_VERTICAL_EXTENSIONS: '1', LARES_ENABLE_COMMERCE: '0' })).toMatchObject({
    vertical_commerce: false, vertical_media: true, vertical_scenarios: true,
  });
});

test('extensionDisabledResponse identifies the disabled extension in its HTTP 501 body', async () => {
  const response = extensionDisabledResponse('dev_host_worktree');
  expect(response.status).toBe(501);
  expect(await response.json()).toEqual({
    error: { code: 'extension_disabled', extension: 'dev_host_worktree', message: expect.stringContaining('dev_host_worktree') },
  });
});

test('a fresh default mock transport loads the showcase module only after opt-in', () => {
  // The mock package tests also import this module. Use a fresh module cache.
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { loadDevMocks, loadDevHostMocks, MockPersonalAssistantTransport } from './packages/api-mocks/src/index.ts'
    const path = import.meta.resolveSync('./packages/api-mocks/src/acp-team-showcase-mock.ts')
    const client = new MockPersonalAssistantTransport('agent_team_ops')
    const fetch = (await loadDevMocks({ search: '?mode=mock' })).createMockFetch()
    const response = await fetch('/v1/runtimes/acp/sessions')
    const cold = !require.cache[path]
    client.setScenario('acp_team_showcase')
    const sessions = await client.listAcpSessions()
    const loadedByScenario = !!require.cache[path]
    const { AcpTeamShowcaseMock } = await loadDevHostMocks()
    console.log(JSON.stringify([await response.json(), cold, sessions.length, loadedByScenario, new AcpTeamShowcaseMock().listAcpSessions().length]))
  `], { cwd: import.meta.dir + '/../..' });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual([{ sessions: [] }, true, 3, true, 3]);
});

describe('control plane with dev-host disabled', () => {
  const owner = 'yeisme';
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.LARES_ENABLE_DEV_HOST;
    delete process.env.LARES_ENABLE_DEV_HOST;
    reloadTeamPlaybooksFromEnv();
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
    else process.env.LARES_ENABLE_DEV_HOST = previous;
    reloadTeamPlaybooksFromEnv();
  });

  test('worktree creation fails over HTTP before recording a lease or outbox effect', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const server = createServer(cp, 0);
    const effects = cp.store.outboxEffects.size;
    const leases = cp.store.worktrees.size;
    try {
      const response = await fetch(`http://localhost:${server.port}/v1/worktrees`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'disabled-worktree' },
        body: JSON.stringify({ branch: 'feature/disabled' }),
      });
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject({ error: { code: 'extension_disabled', details: { extension: 'dev_host_worktree' } } });
      expect(cp.store.worktrees.size).toBe(leases);
      expect(cp.store.outboxEffects.size).toBe(effects);
      expect(cp.worktrees.listLeases(owner)).toEqual([]);
    } finally {
      server.stop();
    }
  });

  test('previously acquired leases and checkpoints stay intact while writes are disabled', () => {
    const cp = createSeededControlPlane(undefined, owner);
    process.env.LARES_ENABLE_DEV_HOST = '1';
    const lease = cp.worktrees.acquireWorktree(owner, { branch: 'feature/prior', writer_run_ref: 'prior-run' });
    const checkpoint = cp.worktrees.createCheckpoint(owner, 'prior-run', lease.worktree_ref);
    const revision = lease.revision;
    delete process.env.LARES_ENABLE_DEV_HOST;
    for (const write of [
      () => cp.worktrees.releaseWorktree(owner, lease.worktree_ref, { force: true }),
      () => cp.worktrees.cleanupWorktree(owner, lease.worktree_ref, { force_discard_dirty: true }),
      () => cp.worktrees.createCheckpoint(owner, 'prior-run', lease.worktree_ref),
      () => cp.worktrees.reconcileCheckpointCapture('prior-effect'),
      () => cp.worktrees.restoreCheckpoint(owner, checkpoint.checkpoint_ref),
    ]) {
      expect(write).toThrow(expect.objectContaining({ status: 501, code: 'extension_disabled' }));
    }
    expect(cp.worktrees.listCheckpointsForRun(owner, 'prior-run')).toEqual([]);
    expect(cp.worktrees.recentCheckpoints(owner)).toEqual([]);
    expect(lease.revision).toBe(revision);
    process.env.LARES_ENABLE_DEV_HOST = '1';
    expect(cp.worktrees.getLease(owner, lease.worktree_ref)).toEqual(lease);
    expect(cp.worktrees.listCheckpointsForRun(owner, 'prior-run')).toEqual([checkpoint]);
  });

  test('research and support remain available and a core team can dispatch without a worktree', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const ids = cp.listPlaybooks().map((p) => p.playbook_id);
    expect(ids).toEqual(expect.arrayContaining(['parallel-scout-synthesize', 'support-brief', 'daily-triage-digest', 'executive-office-loop']));
    expect(ids).not.toContain('research-implement-review');
    expect(ids).not.toContain('bug-hunt-verify');
    expect(searchActionCatalog('team.dispatch').some((action) => action.action === 'team.dispatch')).toBe(true);
    const { run } = await cp.dispatchToTeam(owner, 'team_daily_steward', {
      brief: 'Gather sources for a customer question', playbook_id: 'support-brief',
    }, 'core-support');
    expect(run.playbook_id).toBe('support-brief');
    expect(run.worktree_ref).toBeUndefined();
  });
});
