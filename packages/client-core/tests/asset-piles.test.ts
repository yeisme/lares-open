import { describe, expect, test } from 'bun:test'
import { buildPileIndex } from '../src/asset-piles'
import { cleanPrefs } from '../src/index'
import type { ArtifactItem } from '@pa/contracts'

const item = (ref: string, extra: Partial<ArtifactItem> = {}): ArtifactItem => ({
  schema: 'assistant.artifact.v1', artifact_ref: ref, kind: 'image', title: ref, mime: 'image/png', size_bytes: 1,
  created_at: '2026-11-29T00:00:00Z', sensitivity: 'public', preview: {}, content_path: '/v1/artifacts/' + ref + '/content', ...extra,
})

describe('asset pile index', () => {
  test('manual piles collapse and expand in place', () => {
    const items = [item('art_a', { pile_ref: 'pile_demo_12345678', pile_cover: true }), item('art_b', { pile_ref: 'pile_demo_12345678' }), item('art_c')]
    expect(buildPileIndex(items, 'manual').order).toEqual(['pile_demo_12345678', 'art_c'])
    expect(buildPileIndex(items, 'manual', new Set(['pile_demo_12345678'])).order).toEqual(['art_a', 'art_b', 'art_c'])
    expect(buildPileIndex(items).cover.get('pile_demo_12345678')).toBe('art_a')
  })
  test('by_run groups only unpiled members and preserves manual groups', () => {
    const items = [item('art_a', { run_ref: 'run_1', pile_ref: 'pile_manual_12345678', pile_cover: true }), item('art_b', { run_ref: 'run_1', pile_ref: 'pile_manual_12345678' }), item('art_c', { run_ref: 'run_1' }), item('art_d', { run_ref: 'run_1' })]
    const index = buildPileIndex(items, 'by_run')
    expect(index.order).toEqual(['pile_manual_12345678', 'run:run_1'])
    expect(index.members.get('run:run_1')).toEqual(['art_c', 'art_d'])
  })
  test('invalid or absent pile policy stays absent from clean preferences', () => {
    expect(Object.keys(cleanPrefs({}))).not.toContain('assetsPilePolicy')
    expect(cleanPrefs({ assetsPilePolicy: 'by_run' }).assetsPilePolicy).toBe('by_run')
    expect(cleanPrefs({ assetsPilePolicy: 'invalid' }).assetsPilePolicy).toBeUndefined()
  })
})
