import { describe, expect, test } from 'bun:test'
import {
  ASSET_LIBRARY_V2_CAPABILITY_FLAGS,
  ASSET_BATCH_MAX_OPS,
  assetBatchRequestSchema,
  assetBatchItemResultSchema,
  assetBatchResponseSchema,
  assetDerivedRequestSchema,
  assetDerivedResponseSchema,
  assetPaletteSchema,
  assetTagSuggestionsSchema,
  assetFieldExpectSchema,
  assetFieldRestoreSchema,
  assetFieldSetSchema,
  assetFieldsMatchExpect,
  assetCardTags,
  assetCardTextView,
  buildAssetInverseOp,
  applyAssetFieldSet,
  ASSET_CARD_TEXT_VECTORS,
  collectionAncestors,
  isInCollectionScope,
  normalizeCollectionPath,
  normalizeArtifact,
  normalizeCapabilities,
  normalizeSpatialAssetCard,
  STABLE_ERROR_CODES,
  ERROR_LOCALIZATION_ZH,
} from '../src/index'

describe('lares asset library v2 contracts', () => {
  test('normalizes safe collection paths and scopes', () => {
    expect(normalizeCollectionPath('  灵感 / 电影 / 分镜  ')).toBe('灵感/电影/分镜')
    expect(collectionAncestors('灵感/电影/分镜')).toEqual(['灵感', '灵感/电影', '灵感/电影/分镜'])
    expect(isInCollectionScope('灵感/电影/分镜/镜头一', '灵感/电影', true)).toBe(true)
    expect(normalizeCollectionPath('/Users/private')).toBeUndefined()
    for (const path of ['a/b/c/d', '/a', 'a//b', 'a/ /b', '../x', 'a /Users/b']) {
      expect(normalizeCollectionPath(path)).toBeUndefined()
    }
  })

  test('uses card-view text for legacy values without leaking paths', () => {
    expect(assetCardTextView('旧\u0000  标签', 64)).toBe('旧 标签')
    expect(assetCardTags(['普通', '旧标签'.repeat(20), '/Users/secret'])).toEqual(['普通', '旧标签'.repeat(20).slice(0, 64)])
  })

  test('keeps three field schemas distinct', () => {
    expect(assetFieldSetSchema.safeParse({ collection: 'a/b', tags: ['新标签'], rating: 4 }).success).toBe(true)
    expect(assetFieldSetSchema.safeParse({ collection: 'a/b/c/d' }).success).toBe(false)
    expect(assetFieldExpectSchema.safeParse({ collection: '旧/归档/2024/草稿' }).success).toBe(true)
    expect(assetFieldRestoreSchema.safeParse({ collection: '自由/旧值', tags: ['旧标签'] }).success).toBe(true)
    expect(assetBatchRequestSchema.safeParse({ schema: 'lares.asset_batch.v1', intent: 'collect', ops: [{ artifact_ref: 'art_demo', expected_revision: 1, set: { collection: 'a' } }] }).success).toBe(true)
    expect(ASSET_BATCH_MAX_OPS).toBe(500)
  })

  test('matches legacy card values and builds safe inverse', () => {
    const item = { collection: '旧/归档/2024/草稿', tags: ['长标签'.repeat(12)], rating: 4, note: '备注' }
    expect(assetFieldsMatchExpect(item, { tags: ['长标签'.repeat(12).slice(0, 64)], rating: 4 })).toBe(true)
    expect(assetFieldsMatchExpect({ collection: '品牌  海报' }, { collection: '品牌 海报' })).toBeTrue()
    expect(buildAssetInverseOp('art_demo', item, { ...item, rating: 5 }, ['rating'])?.set).toEqual({ rating: 4 })
    expect(buildAssetInverseOp('art_demo', { ...item, note: '/Users/private' }, item, ['note'])).toBeNull()
  })

  test('rejects unknown wire keys and invalid derived weights', () => {
    const palette = { hsl: [[15, 50, 50]], weights: [1], sampler: 'canvas2d.mediancut.v1', sample_px: 5 }
    const cases = [
      [assetFieldSetSchema, { rating: 1 }],
      [assetFieldExpectSchema, { rating: 0 }],
      [assetFieldRestoreSchema, { collection: 'a/b/c/d' }],
      [assetBatchRequestSchema, { schema: 'lares.asset_batch.v1', intent: 'seen', ops: [{ artifact_ref: 'art_demo', set: { seen: true } }] }],
      [assetBatchItemResultSchema, { artifact_ref: 'art_demo', outcome: 'noop' }],
      [assetBatchResponseSchema, { schema: 'lares.asset_batch.v1', batch_ref: 'abt_batch_demo', intent: 'rate', status: 'applied', applied: 0, noop: 1, conflicts: 0, failed: 0, results: [{ artifact_ref: 'art_demo', outcome: 'noop' }], inverse: null, library_revision: 0 }],
      [assetPaletteSchema, palette],
      [assetDerivedRequestSchema, { schema: 'lares.asset_derived.v1', items: [{ artifact_ref: 'art_demo', palette }] }],
      [assetDerivedResponseSchema, { schema: 'lares.asset_derived.v1', results: [{ artifact_ref: 'art_demo', outcome: 'stored' }], library_revision: 1 }],
      [assetTagSuggestionsSchema, { schema: 'lares.asset_tag_suggestions.v1', artifact_ref: 'art_demo', device_locked: false, suggestions: [{ tag: '海报', source: 'same_run', score: 1 }] }],
    ] as const
    for (const [schema, fixture] of cases) {
      expect(schema.safeParse(fixture).success).toBeTrue()
      expect(schema.safeParse({ ...fixture, extra: true }).success).toBeFalse()
    }
    expect(assetPaletteSchema.safeParse({ ...palette, weights: [0.3] }).success).toBeFalse()
    expect(assetFieldRestoreSchema.safeParse({ collection: '/Users/private' }).success).toBeFalse()
    expect(normalizeCapabilities({ features: {} }).features.asset_library_v2).toBeFalse()
  })

  test('enforces intent and precondition rules', () => {
    const op = { artifact_ref: 'art_demo', set: { rating: 3 } }
    const valid = (intent: string, ...ops: object[]) => assetBatchRequestSchema.safeParse({ schema: 'lares.asset_batch.v1', intent, ops }).success
    expect(valid('rate', op)).toBeFalse()
    expect(valid('rate', { ...op, expect: {}, expected_revision: 1 })).toBeFalse()
    expect(valid('rate', { ...op, expect: {}, set: { seen: true } })).toBeFalse()
    expect(valid('seen', { ...op, expected_revision: 1, set: { seen: true } })).toBeFalse()
    expect(valid('seen', { ...op, set: { seen: true } })).toBeTrue()
    expect(valid('undo', { ...op, expected_revision: 1 })).toBeFalse()
    expect(valid('undo', { ...op, expect: { collection: null }, set: { collection: 'a/b/c/d' } })).toBeTrue()
    expect(valid('rate', { ...op, expect: {} }, { ...op, expect: {} })).toBeFalse()
    for (const { raw, maxLen, expected } of ASSET_CARD_TEXT_VECTORS) expect(assetCardTextView(raw, maxLen)).toBe(expected)
  })

  test('round-trips touched values, including legacy text', () => {
    let seed = 29
    const now = '2026-01-01T00:00:00Z'
    const deps = { sanitizeText: (text: string) => text }
    for (let i = 0; i < 1_000; i += 1) {
      seed = Math.imul(seed, 1664525) + 1013904223 >>> 0
      const legacyTag = '旧'.repeat(40)
      const before = { collection: seed % 2 ? 'a/b/c/d' : '品牌  海报', tags: [legacyTag], rating: seed % 5 + 1 }
      const result = applyAssetFieldSet(before, { tags_remove: [legacyTag], tags_add: ['海报'], collection: '新/海报' }, 'forward', now, deps)
      if (!result.ok) throw new Error(result.reason)
      const inverse = buildAssetInverseOp('art_demo', before, result.next, result.touched)
      if (!inverse) throw new Error('Expected inverse')
      expect(assetFieldsMatchExpect(result.next, inverse.expect)).toBeTrue()
      const restored = applyAssetFieldSet(result.next, inverse.set, 'restore', now, deps)
      expect(restored.ok && restored.next).toEqual(before)
    }
  })

  test('normalizes additive projections and capabilities', () => {
    const at = '2026-01-01T00:00:00.000Z'
    const base = { artifact_ref: 'art_demo', kind: 'image', title: '图', mime: 'image/png', size_bytes: 1, created_at: at, sensitivity: 'public', content_path: '/v1/artifacts/art_demo/content' }
    const fields = { rating: 4, trashed_at: at, seen_at: at, palette_hsl: [[12, 50, 50]], palette_weights: [1], dup_group: 'dup_0123456789abcdef' }
    const invalid = { rating: 6, trashed_at: 'yesterday', seen_at: 'invalid', palette_hsl: [[500, 50, 50]], palette_weights: [1, 0], dup_group: 'dup_invalid' }
    for (const normalize of [normalizeArtifact, normalizeSpatialAssetCard]) {
      expect(normalize({ ...base, ...fields })).toMatchObject(fields)
      const rejected = normalize({ ...base, ...invalid })
      expect(rejected).toBeDefined()
      for (const key of Object.keys(fields)) expect(rejected).not.toHaveProperty(key)
    }
    expect(normalizeCapabilities({ features: { asset_library_v2: true }, limits: { max_asset_batch_ops: 500 } }).features.asset_library_v2).toBe(true)
    expect(ASSET_LIBRARY_V2_CAPABILITY_FLAGS).toEqual(['asset_library_v2'])
    expect(STABLE_ERROR_CODES).toContain('batch_conflict')
    expect(ERROR_LOCALIZATION_ZH.batch_conflict.retryable).toBe(true)
  })
})
