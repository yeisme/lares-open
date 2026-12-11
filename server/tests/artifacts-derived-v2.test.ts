import {describe, expect, test} from 'bun:test';
import {createSeededControlPlane} from '../src/core.js';

const owner = 'yeisme';
describe('asset library derived palettes', () => {
  test('stores palette without revision bump and A5 replay stays strict', () => {
    const c = createSeededControlPlane(undefined, owner);
    const ref = 'art_seed_dawn_gradient';
    const image = [...c.store.artifacts.values()].find((artifact) => artifact.owner_ref === owner && artifact.kind === 'image' && artifact.mime !== 'image/svg+xml');
    expect(image).toBeDefined();
    const target = image!.artifact_ref;
    const before = c.artifacts.require(owner, target).revision ?? 1;
    const request = {schema: 'lares.asset_derived.v1', items: [{artifact_ref: target, palette: {hsl: [[22, 50, 55]], weights: [1], sampler: 'canvas2d.mediancut.v1', sample_px: 64}}]};
    const first = c.assetLibrary.derived(owner, request, 'derived-1', false, () => c.assertWritable());
    expect(first.results[0]?.outcome).toBe('stored');
    expect(c.artifacts.require(owner, target).revision ?? 1).toBe(before);
    expect(Object.keys(c.assetLibrary.derived(owner, request, 'derived-1', false, () => c.assertWritable())).sort()).toEqual(['library_revision', 'results', 'schema']);
    expect(c.artifacts.project(c.artifacts.require(owner, target), false)).not.toHaveProperty('palette');
    c.dispose();
  });

  test('locked derived writes fail before idempotency receipt', () => {
    const c = createSeededControlPlane(undefined, owner);
    c.store.deviceLocked.set(owner, true);
    expect(() => c.assetLibrary.derived(owner, {schema: 'lares.asset_derived.v1', items: []}, 'locked-derived', true, () => c.assertWritable())).toThrow('locked');
    expect([...c.store.mutationIdempotency.keys()].some((key) => key.includes('locked-derived'))).toBe(false);
    c.dispose();
  });
});
