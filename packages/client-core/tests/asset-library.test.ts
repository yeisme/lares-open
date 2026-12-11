import { expect, test } from 'bun:test'
import { hueFamilyOf, parseLibraryQuery, pushRecentAssetRefs, serializeLibraryQuery } from '../src/asset-library'

test('hue boundaries and URL filters are stable', () => {
  expect([0, 15, 45, 70, 170, 200, 255, 290, 345, 360].map((h) => hueFamilyOf([h, 50, 50]))).toEqual(['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'red', 'red'])
  expect(hueFamilyOf([200, 11, 50])).toBe('neutral')
  expect(hueFamilyOf([200, 50, 95])).toBe('neutral')
  const base = new URLSearchParams('view=grid&queue=all&rating=1.5')
  const params = serializeLibraryQuery({ hue: 'blue', pocket: 'a/b/c/d' }, base)
  expect(params.get('view')).toBe('grid')
  expect(parseLibraryQuery(params)).toEqual({ hue: 'blue', pocket: 'a/b/c/d' })
})

test('recent refs preserve newest-first order, uniqueness, and the shared limit', () => {
  expect(pushRecentAssetRefs(['art_1', 'art_2'], ['art_2', 'ast_3', 'art_2'])).toEqual(['art_2', 'art_1'])
  expect(pushRecentAssetRefs([], Array.from({ length: 24 }, (_, i) => 'art_' + i))).toHaveLength(20)
})
