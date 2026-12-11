import { describe, expect, test } from 'bun:test';
import { OutboxService, type OutboxEffect } from '../src/runtime/outbox.js';
import { OutboxWorker } from '../src/runtime/outbox-worker.js';

const effect = (id: string, retry_policy: OutboxEffect['retry_policy']['mode'] = 'safe_retry'): OutboxEffect => ({
  schema: 'assistant.outbox_effect.v1', effect_id: id, owner_ref: 'owner', effect_kind: 'herdr_send', payload: {},
  status: 'pending', attempt_count: 0, priority: 0, available_at: '2025-01-01T00:00:00.000Z', retry_policy: { mode: retry_policy },
  created_at: '2025-01-01T00:00:00.000Z', updated_at: '2025-01-01T00:00:00.000Z',
});

describe('in-memory outbox worker', () => {
  test('extends effects while preserving the legacy enqueue signature', () => {
    const service = new OutboxService(new Map(), new Map());
    const item = service.enqueueEffect('owner', 'herdr_send', { message: 'hello' });
    expect(item.priority).toBe(0);
    expect(item.available_at).toBeTruthy();
    expect(item.retry_policy.mode).toBe('uncertain_no_replay');

    const safe = service.enqueueEffect('owner', 'herdr_send', {}, undefined, { priority: 9, retry_policy: 'safe_retry' });
    expect(safe.priority).toBe(9);
    expect(safe.retry_policy.mode).toBe('safe_retry');
  });

  test('claims by priority, heartbeats, and settles only with the lease owner', () => {
    const effects = new Map([['low', effect('low')], ['high', { ...effect('high'), priority: 10 }]]);
    const worker = new OutboxWorker(effects, async () => ({ status: 'completed', summary: 'sent' }), { lease_ms: 1000 });
    const claimed = worker.claim('worker-a', { limit: 1, now: new Date('2025-01-01T00:00:01Z') });
    expect(claimed.map((item) => item.effect_id)).toEqual(['high']);
    expect(worker.heartbeat('high', 'worker-b')).toBeUndefined();
    expect(worker.heartbeat('high', 'worker-a', 1000, new Date('2025-01-01T00:00:01Z'))?.lease_owner).toBe('worker-a');
    expect(worker.settle('high', 'worker-b')).toBeUndefined();
    expect(worker.settle('high', 'worker-a', {}, new Date('2025-01-01T00:00:01Z'))?.status).toBe('completed');
  });

  test('reclaims safe retries after lease expiry but retires uncertain effects', () => {
    const effects = new Map([
      ['safe', effect('safe', 'safe_retry')],
      ['uncertain', effect('uncertain', 'uncertain_no_replay')],
    ]);
    const worker = new OutboxWorker(effects, async () => ({ status: 'completed' }), { lease_ms: 100 });
    const first = new Date('2025-01-01T00:00:01Z');
    worker.claim('worker-a', { limit: 2, now: first });
    const reclaimed = worker.claim('worker-b', { limit: 2, now: new Date(first.getTime() + 101) });
    expect(reclaimed.map((item) => item.effect_id)).toEqual(['safe']);
    expect(effects.get('safe')?.attempt_count).toBe(2);
    expect(effects.get('uncertain')?.status).toBe('unknown');
    expect(effects.get('uncertain')?.last_error).toContain('reconcile');
  });

  test('drains with bounded concurrency and retries safe failures', async () => {
    const effects = new Map([
      ['one', { ...effect('one', 'safe_retry'), retry_policy: { mode: 'safe_retry', max_attempts: 2 } }],
      ['two', { ...effect('two', 'safe_retry'), retry_policy: { mode: 'safe_retry', max_attempts: 2 } }],
      ['three', { ...effect('three', 'reconcile_only') }],
    ]) as Map<string, OutboxEffect>;
    let running = 0;
    let maximum = 0;
    const attempts = new Map<string, number>();
    const worker = new OutboxWorker(effects, async (item) => {
      running += 1;
      maximum = Math.max(maximum, running);
      await Promise.resolve();
      running -= 1;
      const attempt = (attempts.get(item.effect_id) ?? 0) + 1;
      attempts.set(item.effect_id, attempt);
      if (item.effect_id === 'one' && attempt === 1) throw new Error('temporary');
      return { status: 'completed' };
    }, { concurrency: 2, clock: () => new Date('2025-01-01T00:00:01Z') });

    await worker.drain('worker-a');
    expect(maximum).toBeLessThanOrEqual(2);
    expect(attempts.get('one')).toBe(2);
    expect(effects.get('one')?.status).toBe('completed');
    expect(effects.get('two')?.status).toBe('completed');
    expect(effects.get('three')?.status).toBe('unknown');
  });

  test('stop performs a graceful drain without claiming new work', async () => {
    const effects = new Map([['one', effect('one')], ['two', effect('two')]]);
    let resolve!: () => void;
    const blocker = new Promise<void>((r) => { resolve = r; });
    const worker = new OutboxWorker(effects, async () => { await blocker; return { status: 'completed' }; }, { concurrency: 1 });
    const draining = worker.start('worker-a');
    await Promise.resolve();
    worker.stop();
    resolve();
    await draining;
    expect([...effects.values()].filter((item) => item.status === 'completed')).toHaveLength(1);
    expect([...effects.values()].filter((item) => item.status === 'pending')).toHaveLength(1);
  });
});
