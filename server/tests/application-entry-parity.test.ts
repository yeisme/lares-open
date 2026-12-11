import { expect, test } from 'bun:test';
import { CanonicalApplicationPort } from '../src/application/port.js';
import { executeCliApplication } from '../src/application/adapters/cli.js';
import { createHttpApplicationAdapter } from '../src/application/adapters/http.js';
import { executeMcpApplication } from '../src/application/adapters/mcp.js';
import { buildCanonicalResult } from '../src/application/result.js';

test('HTTP, CLI, and MCP share one canonical digest and replay result', async () => {
  const port = new CanonicalApplicationPort({ now: () => '2026-01-01T00:00:00.000Z' });
  let effects = 0;
  const dispatch = (request: Parameters<CanonicalApplicationPort['execute']>[0]) => port.execute(request, async (_request, command) => {
    effects++;
    return buildCanonicalResult({ command_ref: command.command_ref, action: command.action, status: 'succeeded', outcome: 'completed', payload_digest: command.payload_digest, accepted_at: '2026-01-01T00:00:00.000Z' });
  });
  const params = { space_ref: 'space_parity', topic: 'topic', text: 'same payload' };
  const action = 'social.memory.admit';
  const cli = await executeCliApplication({ dispatch }, { action, params, owner_ref: 'owner', actor_ref: 'actor', request_ref: 'same', idempotency_key: 'same-key', mode: 'json' });
  const http = await createHttpApplicationAdapter({ dispatch, identity: { owner_ref: 'owner', actor_ref: 'actor' } }).handle({ headers: { 'Idempotency-Key': 'same-key', 'X-Request-Id': 'same' }, body: { action, params } }, { legacy: false });
  const mcp = await executeMcpApplication({ dispatch }, 'owner', 'actor', { action, params, idempotency_key: 'same-key', request_ref: 'same' });
  expect(cli.result.payload_digest).toBe(http.body.payload_digest);
  expect(http.body.payload_digest).toBe(mcp.structuredContent.payload_digest);
  expect(cli.result.command_ref).toBe(http.body.command_ref);
  expect(http.body.command_ref).toBe(mcp.structuredContent.command_ref);
  expect(cli.result.status).toBe('succeeded');
  expect(http.body.replayed).toBe(true);
  expect(mcp.structuredContent.replayed).toBe(true);
  expect(effects).toBe(1);
});
