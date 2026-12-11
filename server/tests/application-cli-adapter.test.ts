import { expect, test } from 'bun:test';
import { buildCanonicalResult } from '../src/application/result.js';
import { executeCliApplication } from '../src/application/adapters/cli.js';

test('CLI uses one dispatch and maps unknown to exit 4', async () => {
  let calls = 0;
  const result = buildCanonicalResult({ command_ref: 'cmd_unknown', action: 'run.start', status: 'unknown' });
  const out = await executeCliApplication({ dispatch: async () => { calls++; return result; } }, { action: 'run.start', owner_ref: 'owner', actor_ref: 'actor', mode: 'json' });
  expect(calls).toBe(1); expect(out.exitCode).toBe(4); expect(out.result.status).toBe('unknown'); expect(out.stdout).toContain('reconcile');
});
