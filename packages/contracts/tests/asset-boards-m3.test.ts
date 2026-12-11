import { describe, expect, test } from 'bun:test'
import { ASSET_LIBRARY_M2_CAPABILITY_FLAGS, ASSET_LIBRARY_M3_CAPABILITY_FLAGS, ERROR_LOCALIZATION_ZH, assetBoardCreateRequestSchema, assetBoardItemsPatchRequestSchema, assetBoardPatchRequestSchema, formatBoardEtag, parseAssetBoardDetail, parseBoardIfMatch } from '../src'

describe('asset board M3 contracts', () => {
  test('keeps capability generations independent', () => {
    expect(ASSET_LIBRARY_M2_CAPABILITY_FLAGS).toEqual(['asset_library_v2_piles', 'asset_library_v2_dedupe'])
    expect(ASSET_LIBRARY_M3_CAPABILITY_FLAGS).toEqual(['asset_library_v2_boards'])
  })
  test('strictly validates bounded board payloads and rejects host paths', () => {
    expect(assetBoardCreateRequestSchema.safeParse({ name: '灵感情绪板' }).success).toBe(true)
    expect(assetBoardCreateRequestSchema.safeParse({ name: '/Users/private' }).success).toBe(false)
    expect(assetBoardPatchRequestSchema.safeParse({}).success).toBe(false)
    const rows = Array.from({ length: 501 }, (_, index) => ({ artifact_ref: 'art_' + String(index).padStart(3, '0'), x: 0, y: 0, w: 10, h: 10 }))
    expect(assetBoardItemsPatchRequestSchema.safeParse({ upserts: rows }).success).toBe(false)
  })
  test('parses If-Match variants and board detail without unknown keys', () => {
    expect(formatBoardEtag(3)).toBe('"r3"')
    expect(parseBoardIfMatch('"r3"')).toBe(3)
    expect(parseBoardIfMatch('W/"r3"')).toBe(3)
    expect(parseBoardIfMatch('r3')).toBe(3)
    expect(parseBoardIfMatch('3')).toBe(3)
    const parsed = parseAssetBoardDetail({ schema: 'lares.asset_board.v1', board_ref: 'brd_asset_demo_01', name: 'Demo', revision: 1, data: {}, item_count: 0, created_at: '2026-11-29T00:00:00Z', updated_at: '2026-11-29T00:00:00Z', items: [], extra: true })
    expect(parsed.ok).toBe(false)
    expect(ERROR_LOCALIZATION_ZH.name_taken.retryable).toBe(false)
    expect(ERROR_LOCALIZATION_ZH.precondition_required.retryable).toBe(false)
  })
})
