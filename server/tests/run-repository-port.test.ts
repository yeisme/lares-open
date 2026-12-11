import { describe, expect, test } from 'bun:test';
import {
  InMemoryGoalEvidencePort, InMemoryReceiptRepository, InMemoryRunEventRepository, InMemoryRunOutboxRepository,
  InMemoryRunRepository, RunKernelError, assertRunEventContract, normalizeEventPath, normalizeRunEventPaths,
} from '../src/run-kernel/index.js';
import type { ExecutionReceipt, GoalEvidence, OutboxEntry, RunEventAppend } from '../src/run-kernel/index.js';

const event = (owner_ref: string, dedupe_key: string, seq: number): RunEventAppend => ({
  schema: 'assistant.run_event.v1', observation_kind: 'run_event', event_ref: `evt-${dedupe_key}`, owner_ref, dedupe_key, run_id: 'run-1', kind: 'tool.finished', source: 'native', started_at: '2026-01-01T00:00:00.000Z', seq,
});
const receipt: ExecutionReceipt = { receipt_ref: 'receipt-1', owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1', acceptance_ref: 'acceptance-1', verification: 'passed', digest: 'receipt-digest' };
const outbox: OutboxEntry = { effect_ref: 'effect-1', owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1', status: 'pending', fencing_token: 'worker-a' };
const evidence: GoalEvidence = { evidence_ref: 'evidence-1', owner_ref: 'owner-a', goal_ref: 'goal-1', run_ref: 'run-1', receipt_ref: 'receipt-1', kind: 'run_receipt', digest: 'evidence-digest' };

describe('Run repository ports and in-memory contracts', () => {
  test('RunRepository admission, transition, transaction rollback, and scoped reads', async () => {
    const repo = new InMemoryRunRepository();
    const admitted = await repo.admit({ owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1' });
    expect(admitted.replayed).toBe(false);
    expect((await repo.admit({ owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1' })).replayed).toBe(true);
    await repo.transition({ owner_ref: 'owner-a', run_ref: 'run-1', expected_revision: 0, event: { event_ref: 'evt-1', to: 'queued' } });
    await expect(repo.withTransaction(async (tx) => {
      await tx.transition({ owner_ref: 'owner-a', run_ref: 'run-1', expected_revision: 1, event: { event_ref: 'evt-2', to: 'running' } });
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    expect((await repo.read('run-1', 'owner-a'))?.status).toBe('queued');
    expect(await repo.read('run-1', 'owner-b')).toBeNull();
  });

  test('RunEventRepository dedupes by owner and dedupe key, sequences, and cursors', async () => {
    const events = new InMemoryRunEventRepository();
    expect((await events.append(event('owner-a', 'same', 1))).replayed).toBe(false);
    expect((await events.append(event('owner-a', 'same', 99))).replayed).toBe(true);
    expect((await events.append(event('owner-b', 'same', 1))).replayed).toBe(false);
    expect((await events.read('run-1', 'owner-a', { owner_ref: 'owner-a', seq: 0 }))).toHaveLength(1);
    expect((await events.read('run-1', 'owner-a', { owner_ref: 'owner-a', seq: 1 }))).toHaveLength(0);
    expect(await events.cursor('owner-a')).toEqual({ owner_ref: 'owner-a', seq: 1 });
    expect(await events.read('run-1', 'owner-c')).toEqual([]);
  });

  test('event contract freezes metadata-only identity, source priority, and redaction', async () => {
    const events = new InMemoryRunEventRepository();
    const low = { ...event('owner-a', 'priority', 1), source: 'transcript' as const, status: 'error' as const };
    const high = { ...event('owner-a', 'priority', 2), source: 'native' as const, status: 'ok' as const };
    await events.append(low);
    expect((await events.append(high)).event.status).toBe('ok');
    expect((await events.append({ ...event('owner-a', 'safe', 3), target: 'tool output summary' })).event.target).toBe('tool output summary');
    expect(() => assertRunEventContract({ ...event('owner-a', 'prompt', 4), target: 'prompt=do not retain' })).toThrow('redacted metadata');
    const normalized = { ...event('owner-a', 'absolute', 4), target: '/home/user/private.txt' };
    expect(() => assertRunEventContract(normalized)).not.toThrow();
    expect(normalized.target).toBe('$WT/private.txt');
    expect(() => assertRunEventContract({ ...event('owner-a', 'payload', 4), target: 'Authorization: Bearer secret' })).toThrow('redacted metadata');
  });

  test('normalizes host paths but preserves valid URLs in event metadata', async () => {
    const events = new InMemoryRunEventRepository();
    const cases = [
      String.raw`C:\Users\alice\secret`,
      '/root/x',
      String.raw`\\srv\share\a`,
    ];
    for (const [seq, target] of cases.entries()) {
      const stored = (await events.append({ ...event('owner-a', `path-${seq}`, seq + 1), target })).event;
      expect(stored.target).not.toContain(target);
      expect(JSON.stringify(stored)).not.toContain(target);
    }
    const url = 'https://host/path';
    const storedUrl = (await events.append({ ...event('owner-a', 'url', 4), target: url, cwd: 'http://127.0.0.1:1234/x' })).event;
    expect(storedUrl.target).toBe(url);
    expect(storedUrl.cwd).toBe('http://127.0.0.1:1234/x');
    expect(normalizeEventPath(String.raw`~/private/file.txt`)).toBe('$WT/file.txt');
  });

  test('normalizes embedded, file-URL and gap paths and rejects nested transactions', async () => {
    // file: URLs name local paths, so they are normalized rather than preserved.
    expect(normalizeEventPath('file:///home/u/x')).toBe('$WT/x');
    expect(normalizeEventPath('file://srv/share/x')).toBe('$WT/x');
    // An embedded UNC share is not a URL and must not survive.
    expect(normalizeEventPath('see //server/share/x now')).toBe('see $WT/x now');
    // Scheme URLs keep their slashes; a real path next to one is still rewritten.
    expect(normalizeEventPath('see https://host/a/b and /root/x')).toBe('see https://host/a/b and $WT/x');
    // A quoted path may contain spaces; the whole value must collapse to its basename,
    // not leave trailing segments behind the first space.
    expect(normalizeEventPath('"' + '/home/a b/c d.txt' + '"')).toBe('"$WT/c d.txt"');
    // Free-text gap fields can quote paths too.
    const gapEvent = {
      schema: 'assistant.run_event.v1', observation_kind: 'run_event', event_ref: 'e', owner_ref: 'owner-a',
      dedupe_key: 'k', run_id: 'r', kind: 'status', source: 'native', started_at: 't',
      gap: { reason: 'lost at /home/u/x', from: 'file:///tmp/a/b' },
    } as unknown as Parameters<typeof normalizeRunEventPaths>[0];
    normalizeRunEventPaths(gapEvent);
    expect(JSON.stringify(gapEvent)).not.toContain('/home/u/x');
    expect(JSON.stringify(gapEvent)).not.toContain('/tmp/a/b');
    // A nested boundary would await its own outer transaction; reject instead of deadlocking.
    const repo = new InMemoryRunRepository();
    await expect(repo.withTransaction(async () => repo.withTransaction(async () => undefined))).rejects.toMatchObject({ code: 'nested_transaction' });
  });

  test('serializes concurrent transactions so a rollback keeps another commit', async () => {
    const repo = new InMemoryRunRepository();
    await repo.admit({ owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1' });
    const failed = repo.withTransaction(async (tx) => {
      await tx.transition({ owner_ref: 'owner-a', run_ref: 'run-1', expected_revision: 0, event: { event_ref: 'failed', to: 'queued' } });
      await Promise.resolve();
      throw new Error('rollback');
    });
    const committed = repo.withTransaction(async (tx) => {
      await tx.admit({ owner_ref: 'owner-a', run_ref: 'run-2', command_ref: 'cmd-2', payload_digest: 'digest-2' });
      return 'committed';
    });
    await expect(failed).rejects.toThrow('rollback');
    await expect(committed).resolves.toBe('committed');
    expect(await repo.read('run-2', 'owner-a')).toMatchObject({ status: 'accepted' });
    expect((await repo.read('run-1', 'owner-a'))?.status).toBe('accepted');
  });

  test('receipt, outbox, and evidence ports are owner scoped and reference-only', async () => {
    const receipts = new InMemoryReceiptRepository();
    await receipts.put(receipt);
    expect(await receipts.read('receipt-1', 'owner-b')).toBeNull();
    expect(await receipts.read('receipt-1', 'owner-a')).toEqual(receipt);

    const outboxes = new InMemoryRunOutboxRepository();
    await outboxes.enqueue(outbox);
    expect(await outboxes.read('effect-1', 'owner-b')).toBeNull();
    await expect(outboxes.ack('effect-1', 'owner-a', 'worker-b')).rejects.toThrow(RunKernelError);
    expect((await outboxes.ack('effect-1', 'owner-a', 'worker-a'))?.status).toBe('acked');

    const goals = new InMemoryGoalEvidencePort();
    await goals.append(evidence);
    expect(await goals.read('goal-1', 'owner-b')).toEqual([]);
    expect(await goals.read('goal-1', 'owner-a')).toEqual([evidence]);
  });
});
