import { expect, test } from 'bun:test';
import { HermesRunsHttpAdapter } from '../src/core.js';

const originalFetch = globalThis.fetch;
const stubFetch = (fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) => {
  globalThis.fetch = Object.assign(fn, { preconnect: originalFetch.preconnect });
};

test('Hermes 409 maps to permission_denied', async () => {
  stubFetch(async () => new Response('denied', { status: 409 }));
  try {
    const result = await new HermesRunsHttpAdapter('http://hermes.test', 'test-only').createRun({ sessionRef: 's', inputRef: 'i', idempotencyKey: 'k', role: 'lead' });
    expect(result).toEqual({ kind: 'permission_denied' });
  } finally { globalThis.fetch = originalFetch; }
});

test('transport timeout maps to unknown and is never retried', async () => {
  let calls = 0;
  stubFetch(async () => { calls++; throw new Error('timeout'); });
  try {
    const result = await new HermesRunsHttpAdapter('http://hermes.test', 'test-only').createRun({ sessionRef: 's', inputRef: 'i', idempotencyKey: 'k', role: 'lead' });
    expect(result).toEqual({ kind: 'unknown', hermesRunId: 'transport-unknown' });
    expect(calls).toBe(1);
    expect(result.kind).not.toBe('failed');
  } finally { globalThis.fetch = originalFetch; }
});

test('stop and reconcile retain unknown until Hermes supplies evidence', async () => {
  stubFetch(async () => { throw new Error('transport unavailable'); });
  try {
    const adapter = new HermesRunsHttpAdapter('http://hermes.test', 'test-only');
    expect(await adapter.reconcile('run-unknown')).toBe('reconcile_required');
    expect(await adapter.stop('run-unknown')).toBe('reconcile_required');
  } finally { globalThis.fetch = originalFetch; }
});
