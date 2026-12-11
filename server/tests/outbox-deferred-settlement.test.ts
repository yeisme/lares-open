import { expect, test } from 'bun:test';
import { OutboxService } from '../src/runtime/outbox.js';
import { InMemoryRuntimeRepository } from '../src/db/runtime-repository.js';

for (const outcome of ['completed', 'unknown', 'throws'] as const) {
  test(`deferred ${outcome} preserves durable lease until aggregate settlement`, async () => {
    const repository = new InMemoryRuntimeRepository();
    const service = new OutboxService(new Map(), new Map(), () => {}, repository);
    const effect = service.enqueueEffect('owner', 'hermes_create_run', {}, 'run');
    const execution = service.executeEffect(effect, async () => {
      if (outcome === 'throws') throw new Error('interrupted');
      return { status: outcome, value: 'result' };
    }, { deferDurableSettlement: true });
    if (outcome === 'throws') await expect(execution).rejects.toThrow('interrupted');
    else expect(await execution).toBe('result');
    expect(effect.lease_token).toBeTruthy();
    expect(repository.outbox[0]?.status).toBe('claimed');
    expect(repository.outbox[0]?.leaseToken).toBe(effect.lease_token!);
    expect(effect.status).toBe(outcome === 'completed' ? 'completed' : 'unknown');
  });
}
