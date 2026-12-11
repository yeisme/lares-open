import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';

const owner = 'yeisme';
const fresh = () => createSeededControlPlane(undefined, owner);
const pileBody = (refs: string[], cover: string) => ({
  schema: 'lares.asset_batch.v1',
  intent: 'pile',
  atomic: true,
  ops: refs.map((artifact_ref, pile_order) => ({ artifact_ref, expected_revision: 1, set: { pile_ref: 'pile_m2_demo1234', pile_cover: artifact_ref === cover, pile_order } })),
});

describe('asset library M2 piles', () => {
  test('exposes an independent fail-closed piles capability switch', () => {
    const previous = process.env.LARES_ASSET_LIBRARY_V2_PILES;
    process.env.LARES_ASSET_LIBRARY_V2_PILES = 'false';
    try {
      const c = fresh();
      expect(c.capabilities(owner).features.asset_library_v2_piles).toBe(false);
      c.dispose();
    } finally {
      if (previous === undefined) delete process.env.LARES_ASSET_LIBRARY_V2_PILES;
      else process.env.LARES_ASSET_LIBRARY_V2_PILES = previous;
    }
  });

  test('piles and unpiles atomically with projected fields and inverse', () => {
    const c = fresh();
    const refs = ['art_seed_expense', 'art_seed_weekly_brief'];
    const result = c.assetLibrary.batch(owner, pileBody(refs, refs[0]!), 'm2-pile-1', false, () => c.assertWritable());
    expect(result.applied).toBe(2);
    expect(c.artifacts.spatialIndex(owner, false, { refs: refs.join(',') }).items).toEqual(expect.arrayContaining([expect.objectContaining({ pile_ref: 'pile_m2_demo1234', pile_cover: true, pile_order: 0 }), expect.objectContaining({ pile_ref: 'pile_m2_demo1234', pile_cover: false, pile_order: 1 })]));
    expect(result.inverse?.ops).toHaveLength(2);
    const unpile = c.assetLibrary.batch(owner, { schema: 'lares.asset_batch.v1', intent: 'unpile', atomic: true, ops: refs.map((artifact_ref) => ({ artifact_ref, expect: { pile_ref: 'pile_m2_demo1234' }, set: { pile_ref: null, pile_cover: false, pile_order: 0 } })) }, 'm2-unpile-1', false, () => c.assertWritable());
    expect(unpile.applied).toBe(2);
    c.dispose();
  });

  test('rejects missing cover without writing any member', () => {
    const c = fresh();
    const refs = ['art_seed_expense', 'art_seed_weekly_brief'];
    expect(() => c.assetLibrary.batch(owner, { ...pileBody(refs, refs[0]!), ops: refs.map((artifact_ref, pile_order) => ({ artifact_ref, expected_revision: 1, set: { pile_ref: 'pile_m2_demo1234', pile_cover: false, pile_order } })) }, 'm2-pile-invalid', false, () => c.assertWritable())).toThrow('Each pile must have exactly one cover.');
    expect(c.artifacts.require(owner, refs[0]!).pile_ref).toBeUndefined();
    c.dispose();
  });
});
