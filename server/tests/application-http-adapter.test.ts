import { expect, test } from 'bun:test';
import { buildCanonicalResult } from '../src/application/result.js';
import { createHttpApplicationAdapter } from '../src/application/adapters/http.js';

test('HTTP header decoding delegates one command and status changes preserve payload', async () => {
  const result = buildCanonicalResult({ command_ref: 'cmd_1', action: 'run.start', status: 'accepted', resource: { kind: 'run', ref: 'run_1', revision: 1 }, accepted_at: '2026-01-01T00:00:00.000Z' });
  let seen: any;
  const adapter = createHttpApplicationAdapter({ identity: { owner_ref: 'owner', actor_ref: 'actor' }, dispatch: async (request) => { seen = request; return result; } });
  const rendered = await adapter.handle({ headers: { 'Idempotency-Key': 'idem', 'If-Match': '"4"', 'X-Correlation-Id': 'corr' }, body: { action: 'run.start', params: { safe: true } } });
  expect(seen.idempotency_key).toBe('idem'); expect(seen.expected_revision).toBe(4); expect(seen.identity.source_kind).toBe('http');
  const a = await adapter.handle({ body: { action: 'run.start' } }, { status: 202, legacy: false });
  const b = await adapter.handle({ body: { action: 'run.start' } }, { status: 200, legacy: false });
  expect(a.body).toEqual(b.body); expect(rendered.status).toBe(202);
});
