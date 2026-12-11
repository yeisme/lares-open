import {describe, expect, test} from 'bun:test';
import {createSeededControlPlane} from '../src/core.js';

describe('asset library v2 projections', () => {
  test('projects additive fields and strips storage-only palette/content digest', () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const artifact = c.artifacts.createArtifact('yeisme', {kind: 'image', title: '投影图', mime: 'image/png', sensitivity: 'private', preview: {}, content: {text: 'pixels'}});
    artifact.palette = {hsl: [[22, 50, 55]], weights: [1], sampler: 'canvas2d.mediancut.v1', sample_px: 64};
    (artifact as unknown as Record<string, unknown>).content_digest = 'sha256:private';
    artifact.rating = 4;
    artifact.trashed_at = '2026-11-29T00:00:00.000Z';
    artifact.seen_at = '2026-11-29T00:00:00.000Z';
    const open = c.artifacts.project(artifact, false) as Record<string, unknown>;
    expect(open).toMatchObject({rating: 4, trashed_at: artifact.trashed_at, seen_at: artifact.seen_at, palette_hsl: [[22, 50, 55]], palette_weights: [1]});
    expect(open).not.toHaveProperty('palette');
    expect(open).not.toHaveProperty('content_digest');
    const locked = c.artifacts.project(artifact, true) as Record<string, unknown>;
    expect(locked).not.toHaveProperty('palette_hsl');
    c.dispose();
  });

  test('refs filter is bounded, owner-scoped and rejects invalid values', () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const one = c.artifacts.spatialIndex('yeisme', false, {refs: 'art_seed_weekly_brief'});
    expect(one.items.map((item) => item.artifact_ref)).toEqual(['art_seed_weekly_brief']);
    expect(c.artifacts.spatialIndex('mallory', false, {refs: 'art_seed_weekly_brief'}).items).toEqual([]);
    expect(() => c.artifacts.spatialIndex('yeisme', false, {refs: 'bad_ref'})).toThrow('refs');
    expect(() => c.artifacts.spatialIndex('yeisme', false, {refs: Array.from({length: 201}, (_, i) => 'art_ref_' + i).join(',')})).toThrow('refs');
    c.dispose();
  });

  test('same content receives a duplicate group only within one owner', () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const original = c.artifacts.require('yeisme', 'art_seed_weekly_brief');
    const copy = c.artifacts.createArtifact('yeisme', {kind: original.kind, title: '副本', mime: original.mime, sensitivity: original.sensitivity, preview: original.preview, content: original.content});
    const cards = c.artifacts.spatialIndex('yeisme', false, {refs: original.artifact_ref + ',' + copy.artifact_ref}).items;
    expect(cards[0]?.dup_group).toBeTruthy();
    expect(cards[1]?.dup_group).toBe(cards[0]?.dup_group);
    c.dispose();
  });
});
