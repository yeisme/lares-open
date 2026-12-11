import { expect, test } from 'bun:test';
import { buildCanonicalResult } from '../src/application/result.js';
import { executeMcpApplication } from '../src/application/adapters/mcp.js';

test('MCP returns business outcomes in structured content', async () => {
  const result = buildCanonicalResult({ command_ref: 'cmd_1', action: 'run.start', status: 'reconcile_required' });
  const out = await executeMcpApplication({ dispatch: async () => result }, 'owner', 'actor', { action: 'run.start' });
  expect(out.isError).toBe(false); expect(out.structuredContent.status).toBe('reconcile_required'); expect(out.structuredContent.recovery.action).toBe('run.reconcile');
});
