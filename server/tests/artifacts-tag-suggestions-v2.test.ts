import {describe, expect, test} from 'bun:test';
import {createSeededControlPlane} from '../src/core.js';

describe('asset library tag suggestions', () => {
  test('ranks contextual tags and excludes existing tags', () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const target = c.artifacts.require('yeisme', 'art_seed_weekly_brief');
    target.tags = ['运营'];
    const sibling = c.artifacts.createArtifact('yeisme', {kind: 'markdown', title: '同运行', mime: 'text/markdown', sensitivity: 'public', run_ref: target.run_ref, tags: ['运营', '周报'], preview: {}, content: {text: '同运行'}});
    const result = c.assetLibrary.tagSuggestions('yeisme', target.artifact_ref, 6, false);
    expect(result.suggestions.some((item) => item.tag === '运营')).toBe(false);
    expect(result.suggestions.find((item) => item.tag === '周报')?.source).toBe('same_run');
    expect(sibling.artifact_ref).toMatch(/^art_/);
    c.dispose();
  });

  test('private target is masked while locked', () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const result = c.assetLibrary.tagSuggestions('yeisme', 'art_seed_expense', 6, true);
    expect(result).toEqual({schema: 'lares.asset_tag_suggestions.v1', artifact_ref: 'art_seed_expense', device_locked: true, suggestions: []});
    c.dispose();
  });
});
