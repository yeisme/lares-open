import { describe, expect, test } from 'bun:test'
import { ASSET_LIBRARY_V2_CAPABILITY_FLAGS, ASSET_LIBRARY_M2_CAPABILITY_FLAGS, assetBatchRequestSchema, assetDuplicateProposalRequestSchema, parseAssetDuplicateProposalRequest } from '../src/asset-library'

describe('lares asset library v2 M2 contracts', () => {
  test('keeps capability generations additive', () => {
    expect(ASSET_LIBRARY_V2_CAPABILITY_FLAGS).toEqual(['asset_library_v2'])
    expect(ASSET_LIBRARY_M2_CAPABILITY_FLAGS).toEqual(['asset_library_v2_piles', 'asset_library_v2_dedupe'])
  })
  test('requires atomic pile operations and the pile field allowlist', () => {
    const base = { schema: 'lares.asset_batch.v1', intent: 'pile', ops: [{ artifact_ref: 'art_demo', expect: { pile_ref: null, pile_cover: false, pile_order: 0 }, set: { pile_ref: 'pile_demo_12345678', pile_cover: true } }] }
    expect(assetBatchRequestSchema.safeParse(base).success).toBe(false)
    expect(assetBatchRequestSchema.safeParse({ ...base, atomic: true }).success).toBe(true)
    expect(assetBatchRequestSchema.safeParse({ ...base, atomic: true, ops: [{ ...base.ops[0], set: { collection: 'x' } }] }).success).toBe(false)
  })
  test('validates duplicate proposal groups without host paths', () => {
    const request = { schema: 'lares.asset_duplicate_proposal.v1', groups: [{ dup_group: 'dup_0123456789abcdef', keep_ref: 'art_keep', member_refs: ['art_keep', 'art_copy'] }] }
    expect(parseAssetDuplicateProposalRequest(request).ok).toBe(true)
    expect(assetDuplicateProposalRequestSchema.safeParse({ ...request, extra: true }).success).toBe(false)
    expect(assetDuplicateProposalRequestSchema.safeParse({ ...request, groups: [{ ...request.groups[0], member_refs: ['/Users/private'] }] }).success).toBe(false)
  })
})
