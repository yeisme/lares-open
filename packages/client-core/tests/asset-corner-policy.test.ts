import { expect, test } from 'bun:test'
import { ASSET_CORNER_POLICY_DEFAULT, computeAssetGapGeometry, computeAssetViewMetrics } from '../src/asset-spatial'

test('micro and legacy corner policies preserve geometry shape', () => {
  expect(ASSET_CORNER_POLICY_DEFAULT).toBe('micro')
  for (const scale of [0.25, 0.4, 0.5, 0.75, 1, 2]) {
    let previousRadius = 0
    for (let gap = 0; gap <= 48; gap += 1) {
      const legacy = computeAssetGapGeometry(gap, scale)
      const micro = computeAssetGapGeometry(gap, scale, { cornerPolicy: 'micro', screenScale: scale })
      expect(legacy).toEqual(computeAssetGapGeometry(gap, scale, { cornerPolicy: 'gap_coupled', screenScale: scale }))
      expect(Object.keys(micro)).toEqual(Object.keys(legacy))
      expect(micro.cardRadiusPx * scale).toBeGreaterThanOrEqual(3.75)
      expect(micro.cardRadiusPx).toBeGreaterThanOrEqual(previousRadius)
      previousRadius = micro.cardRadiusPx
    }
  }
  expect(computeAssetGapGeometry(0, 1, { cornerPolicy: 'bogus' as never })).toEqual(computeAssetGapGeometry(0))
  for (const [gap, radius, ring, edge] of [[0, 4, 4, 1.5], [2, 4.75, 4.75, 1.75], [4, 6, 7, 2.25], [8, 8, 10, 3], [48, 8, 10, 3]]) {
    expect(computeAssetGapGeometry(gap, 1, { cornerPolicy: 'micro' })).toMatchObject({ cardRadiusPx: radius, ringRadiusPx: ring, stackEdgePx: edge, ringMode: gap < 4 ? 'inset' : 'outer' })
  }
  expect(computeAssetViewMetrics(200)).toEqual({ gridMinColWidth: 156, waterfallMinColWidth: 200, justifiedRowHeight: 220, infiniteCardWidth: 240, listRowHeight: 42 })
})
