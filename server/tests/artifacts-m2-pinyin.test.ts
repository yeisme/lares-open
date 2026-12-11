import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';

describe('asset library M2 pinyin search', () => {
  test('matches full pinyin and initials while preserving lock redaction', () => {
    const c = createSeededControlPlane(undefined, 'yeisme');
    const publicArtifact = c.artifacts.createArtifact('yeisme', { kind: 'image', title: '品牌海报', mime: 'image/png', sensitivity: 'public', preview: { excerpt: '公开摘要' }, content: { text: 'public' } });
    const privateArtifact = c.artifacts.createArtifact('yeisme', { kind: 'image', title: '品牌海报私密', mime: 'image/png', sensitivity: 'private', preview: { excerpt: '私密摘要' }, note: '私密备注', content: { text: 'private' } });
    expect(c.artifacts.spatialIndex('yeisme', false, { q: 'haibao' }).items.map((item) => item.artifact_ref)).toContain(publicArtifact.artifact_ref);
    expect(c.artifacts.spatialIndex('yeisme', false, { q: 'pphb' }).items.map((item) => item.artifact_ref)).toContain(publicArtifact.artifact_ref);
    const locked = c.artifacts.spatialIndex('yeisme', true, { q: 'pphb' });
    const privateCard = locked.items.find((item) => item.artifact_ref === privateArtifact.artifact_ref);
    expect(privateCard).toBeDefined();
    expect(privateCard).not.toHaveProperty('excerpt');
    expect(privateCard).not.toHaveProperty('note');
    c.dispose();
  });
});
