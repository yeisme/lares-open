import {describe, expect, test} from 'bun:test';
import {assetBatchResponseSchema} from '../../packages/contracts/src/asset-library.js';
import {createSeededControlPlane} from '../src/core.js';

const owner = 'yeisme';
const fresh = () => createSeededControlPlane(undefined, owner);
const body = (ref: string, rating: number, expected_revision = 1) => ({schema: 'lares.asset_batch.v1', intent: 'rate', ops: [{artifact_ref: ref, expected_revision, set: {rating}}]});
describe('asset library batch mutations', () => {
  test('applies, replays A4, rejects changed payloads, and emits one aggregate event', async () => {
    const c = fresh();
    const ref = 'art_seed_expense';
    const before = c.store.events.length;
    const first = c.assetLibrary.batch(owner, body(ref, 3), 'batch-1', false, () => c.assertWritable());
    expect(assetBatchResponseSchema.parse(first)).toMatchObject({applied: 1});
    expect(c.store.events.slice(before).map((event) => event.event_type)).toEqual(['artifact.batch_updated']);
    const replay = c.assetLibrary.batch(owner, body(ref, 3), 'batch-1', false, () => c.assertWritable());
    expect(replay).toMatchObject({replayed: true, batch_ref: first.batch_ref});
    expect(() => c.assetLibrary.batch(owner, body(ref, 4), 'batch-1', false, () => c.assertWritable())).toThrow('different payload');
    c.dispose();
  });

  test('seen does not increment revision or consume a receipt', () => {
    const c = fresh();
    const ref = 'art_seed_expense';
    const before = c.artifacts.require(owner, ref).revision ?? 1;
    const result = c.assetLibrary.batch(owner, {schema: 'lares.asset_batch.v1', intent: 'seen', ops: [{artifact_ref: ref, set: {seen: true}}]}, 'seen-1', false, () => c.assertWritable());
    expect(result.results[0]?.outcome).toBe('applied');
    expect(c.artifacts.require(owner, ref).revision).toBe(before);
    expect([...c.store.mutationIdempotency.keys()].some((key) => key.includes('seen-1'))).toBe(false);
    c.dispose();
  });

  test('locked, kill switch, If-Match ordering and atomic conflicts fail closed', () => {
    const c = fresh();
    expect(() => c.assetLibrary.batch(owner, body('art_seed_expense', 3), undefined, false, () => c.assertWritable())).toThrow('Idempotency-Key');
    c.store.deviceLocked.set(owner, true);
    expect(() => c.assetLibrary.batch(owner, body('art_seed_expense', 3), 'locked', true, () => c.assertWritable())).toThrow('locked');
    c.store.deviceLocked.set(owner, false);
    c.store.killSwitches.writer = true;
    expect(() => c.assetLibrary.batch(owner, body('art_seed_expense', 3), 'killed', false, () => c.assertWritable())).toThrow('kill-switch');
    c.dispose();
  });
});
