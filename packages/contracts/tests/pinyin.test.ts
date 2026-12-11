import { describe, expect, test } from 'bun:test'
import { matchPinyin, pinyinKeys } from '../src/pinyin'

describe('deterministic pinyin keys', () => {
  test('returns stable full and initial keys', () => {
    const keys = pinyinKeys('品牌海报 2026')
    expect(keys.full).toContain('pinpaihaibao')
    expect(keys.initials).toContain('pphb')
    expect(matchPinyin('pphb', keys)).toBe(true)
    expect(matchPinyin('haibao', keys)).toBe(true)
  })
})
