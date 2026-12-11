import { describe, expect, test } from 'bun:test'
import {
  ASSET_BASE_RADIUS,
  ASSET_GAP_DEFAULT,
  ASSET_GAP_MAX,
  ASSET_GAP_MIN,
  ASSET_RADIUS_THRESHOLD,
  ASSET_VIEW_MODES,
  INFINITE_CARD_WIDTH,
  INFINITE_OVERVIEW_ENTER_ZOOM,
  INFINITE_OVERVIEW_EXIT_ZOOM,
  INFINITE_ZOOM_MAX,
  INFINITE_ZOOM_MIN,
  aspectRatioForAsset,
  clampCameraWithRubberBand,
  cleanPrefs,
  computeAssetGapGeometry,
  computeCameraResetTarget,
  computeJustifiedLayout,
  computeRadialInfiniteLayout,
  computeWaterfallLayout,
  getInfiniteContentBounds,
  getInfiniteItemRect,
  hitTestInfiniteItem,
  isAssetViewMode,
  loadSafePreferences,
  queryMarqueeInfiniteItems,
  queryVisibleInfiniteItems,
  queryVisibleJustifiedItems,
  queryVisibleWaterfallItems,
  resolveInfiniteLod,
  screenToWorld,
  worldToScreen,
} from '../src/index'

function makeDeterministicRatios(count: number): Float32Array {
  const out = new Float32Array(count)
  let seed = 1337
  for (let i = 0; i < count; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0
    const u = seed / 0xffffffff
    // Span [0.45, 2.2] with varied portrait/square/landscape ratios
    out[i] = 0.45 + u * 1.75
  }
  return out
}

describe('asset view modes & gap geometry coupling', () => {
  test('validates all 5 asset view modes', () => {
    expect(ASSET_VIEW_MODES).toEqual(['waterfall', 'grid', 'justified', 'list', 'infinite'])
    for (const mode of ASSET_VIEW_MODES) {
      expect(isAssetViewMode(mode)).toBe(true)
    }
    expect(isAssetViewMode('masonry')).toBe(false)
    expect(isAssetViewMode('')).toBe(false)
    expect(isAssetViewMode(null)).toBe(false)
    expect(isAssetViewMode(42)).toBe(false)
  })

  test('computes continuous smoothstep gap <-> radius geometry across gap & zoom matrix', () => {
    expect(ASSET_GAP_MIN).toBe(0)
    expect(ASSET_GAP_MAX).toBe(48)
    expect(ASSET_GAP_DEFAULT).toBe(8)
    expect(ASSET_RADIUS_THRESHOLD).toBe(8)
    expect(ASSET_BASE_RADIUS).toBe(8)
    expect(INFINITE_ZOOM_MIN).toBe(0.25)
    expect(INFINITE_ZOOM_MAX).toBe(2.5)
    expect(INFINITE_OVERVIEW_ENTER_ZOOM).toBe(0.55)
    expect(INFINITE_OVERVIEW_EXIT_ZOOM).toBe(0.57)
    expect(INFINITE_CARD_WIDTH).toBe(240)

    const g48 = computeAssetGapGeometry(48, 1.0)
    expect(g48).toEqual({
      gapPx: 48,
      effectiveGapPx: 48,
      cornerFactor: 1,
      cardRadiusPx: 8,
      ringOffsetPx: 2,
      ringMode: 'outer',
      ringRadiusPx: 10,
      stackEdgePx: 3,
      hairlineAlpha: 1,
    })

    const g8 = computeAssetGapGeometry(8, 1.0)
    expect(g8.effectiveGapPx).toBe(8)
    expect(g8.cornerFactor).toBe(1)
    expect(g8.cardRadiusPx).toBe(8)
    expect(g8.ringOffsetPx).toBe(2)
    expect(g8.ringMode).toBe('outer')
    expect(g8.ringRadiusPx).toBe(10)
    expect(g8.stackEdgePx).toBe(3)
    expect(g8.hairlineAlpha).toBe(1)

    const g4 = computeAssetGapGeometry(4, 1.0)
    expect(g4.effectiveGapPx).toBe(4)
    expect(g4.cornerFactor).toBe(0.5)
    expect(g4.cardRadiusPx).toBe(4)
    expect(g4.ringOffsetPx).toBe(1)
    expect(g4.ringMode).toBe('outer')
    expect(g4.ringRadiusPx).toBe(5)
    expect(g4.stackEdgePx).toBe(1.5)
    expect(g4.hairlineAlpha).toBe(0.5)

    const g2 = computeAssetGapGeometry(2, 1.0)
    expect(g2.effectiveGapPx).toBe(2)
    expect(g2.cornerFactor).toBeCloseTo(0.15625, 6)
    expect(g2.cardRadiusPx).toBe(1.25)
    expect(g2.ringOffsetPx).toBe(0.25)
    expect(g2.ringMode).toBe('inset')
    expect(g2.ringRadiusPx).toBe(1.25)
    expect(g2.stackEdgePx).toBe(0.5)
    expect(g2.hairlineAlpha).toBe(0.16)

    const g0 = computeAssetGapGeometry(0, 1.0)
    expect(g0).toEqual({
      gapPx: 0,
      effectiveGapPx: 0,
      cornerFactor: 0,
      cardRadiusPx: 0,
      ringOffsetPx: 0,
      ringMode: 'inset',
      ringRadiusPx: 0,
      stackEdgePx: 0,
      hairlineAlpha: 0,
    })

    // Zoom coupling: gap=8 at zoom=0.5 behaves like effectiveGap=4; at zoom=0.25 like effectiveGap=2
    const g8z05 = computeAssetGapGeometry(8, 0.5)
    expect(g8z05.effectiveGapPx).toBe(4)
    expect(g8z05.cardRadiusPx).toBe(4)
    expect(g8z05.ringMode).toBe('outer')

    const g8z025 = computeAssetGapGeometry(8, 0.25)
    expect(g8z025.effectiveGapPx).toBe(2)
    expect(g8z025.cardRadiusPx).toBe(1.25)
    expect(g8z025.ringMode).toBe('inset')
    expect(g8z025.ringRadiusPx).toBe(g8z025.cardRadiusPx)

    // Zoom > 1 does not expand effective gap beyond logical gap
    const g4z2 = computeAssetGapGeometry(4, 2.0)
    expect(g4z2.effectiveGapPx).toBe(4)
    expect(g4z2.cardRadiusPx).toBe(4)

    // Monotonicity from gap=0 to gap=48 across zoom=1.0, 0.5, 0.25
    for (const z of [1.0, 0.5, 0.25]) {
      let prevRadius = -1
      let prevFactor = -1
      for (let gap = 0; gap <= 48; gap++) {
        const geo = computeAssetGapGeometry(gap, z)
        expect(geo.cardRadiusPx).toBeGreaterThanOrEqual(prevRadius)
        expect(geo.cornerFactor).toBeGreaterThanOrEqual(prevFactor)
        prevRadius = geo.cardRadiusPx
        prevFactor = geo.cornerFactor
      }
    }

    // Out-of-range & non-finite safety
    expect(computeAssetGapGeometry(-10, 1).gapPx).toBe(0)
    expect(computeAssetGapGeometry(999, 1).gapPx).toBe(48)
    expect(computeAssetGapGeometry(Number.NaN, Number.NaN).gapPx).toBe(ASSET_GAP_DEFAULT)
  })

  test('computes aspect ratio with clamping and sensible kind defaults without mutating input', () => {
    const input = Object.freeze({ kind: 'image', width: 1600, height: 900 })
    expect(aspectRatioForAsset(input)).toBeCloseTo(900 / 1600, 6)

    // Clamping extremes
    expect(aspectRatioForAsset({ width: 1000, height: 100 })).toBe(0.45)
    expect(aspectRatioForAsset({ width: 100, height: 1000 })).toBe(2.2)

    // Unknown/invalid dims fallback to kind defaults
    expect(aspectRatioForAsset({ kind: 'image' })).toBe(0.75)
    expect(aspectRatioForAsset({ kind: 'video', width: 0, height: 1080 })).toBe(0.75)
    expect(aspectRatioForAsset({ kind: 'audio' })).toBe(0.62)
    expect(aspectRatioForAsset({ kind: 'code' })).toBe(1.15)
    expect(aspectRatioForAsset({ kind: 'document' })).toBe(1.15)
    expect(aspectRatioForAsset({ kind: 'markdown' })).toBe(1.15)
    expect(aspectRatioForAsset({ kind: 'table' })).toBe(0.85)
    expect(aspectRatioForAsset({ kind: 'model' })).toBe(1.0)
    expect(aspectRatioForAsset({ kind: 'web_link' })).toBe(0.72)
    expect(aspectRatioForAsset({})).toBe(0.75)
  })

  test('LOD hysteresis prevents flickering between 0.55 and 0.57', () => {
    expect(resolveInfiniteLod(0.6, 'detail')).toBe('detail')
    expect(resolveInfiniteLod(0.55, 'detail')).toBe('detail')
    expect(resolveInfiniteLod(0.54, 'detail')).toBe('overview')
    expect(resolveInfiniteLod(0.55, 'overview')).toBe('overview')
    expect(resolveInfiniteLod(0.569, 'overview')).toBe('overview')
    expect(resolveInfiniteLod(0.57, 'overview')).toBe('detail')
  })
})

describe('radial infinite layout & zero-overlap invariants', () => {
  test('places first item centered at (0,0) and grows symmetrically outward with zero overlap at gap=0, 8, 48', () => {
    const ratios = makeDeterministicRatios(2000)
    const layout = computeRadialInfiniteLayout(ratios)

    expect(layout.count).toBe(2000)
    expect(layout.cardWidth).toBe(INFINITE_CARD_WIDTH)
    expect(layout.minCol).toBeLessThan(0)
    expect(layout.maxCol).toBeGreaterThan(0)
    // Symmetric radial spread around column 0
    expect(Math.abs(layout.maxCol + layout.minCol)).toBeLessThanOrEqual(2)

    // Card 0 is centered at world origin (0, 0) for any gap
    for (const gap of [0, 8, 48]) {
      const r0 = getInfiniteItemRect(layout, 0, gap)
      expect(r0.x + r0.w * 0.5).toBe(0)
      expect(r0.y + r0.h * 0.5).toBe(0)
    }

    // Zero overlap across all 2,000 items at gap=0, 8, 48
    for (const gap of [0, 8, 48]) {
      // 1. Check strict vertical non-overlap & exact gap separation within every column
      for (let ci = 0; ci < layout.colCount; ci++) {
        const start = layout.colStart[ci]
        const len = layout.colLen[ci]
        expect(len).toBeGreaterThan(0)
        for (let pos = start; pos < start + len - 1; pos++) {
          const a = getInfiniteItemRect(layout, layout.colOrder[pos], gap)
          const b = getInfiniteItemRect(layout, layout.colOrder[pos + 1], gap)
          expect(a.x).toBe(b.x)
          expect(b.y - (a.y + a.h)).toBe(gap)
        }
      }

      // 2. Check exact horizontal non-overlap across adjacent columns
      for (let col = layout.minCol; col < layout.maxCol; col++) {
        const ciLeft = col - layout.minCol
        const ciRight = ciLeft + 1
        const leftRect = getInfiniteItemRect(layout, layout.colOrder[layout.colStart[ciLeft]], gap)
        const rightRect = getInfiniteItemRect(layout, layout.colOrder[layout.colStart[ciRight]], gap)
        expect(rightRect.x - (leftRect.x + leftRect.w)).toBe(gap)
      }

      // 3. Bounds match exact min/max across all items
      const bounds = getInfiniteContentBounds(layout, gap)
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (let i = 0; i < layout.count; i++) {
        const r = getInfiniteItemRect(layout, i, gap)
        if (r.x < minX) minX = r.x
        if (r.y < minY) minY = r.y
        if (r.x + r.w > maxX) maxX = r.x + r.w
        if (r.y + r.h > maxY) maxY = r.y + r.h
      }
      expect(bounds.minX).toBe(minX)
      expect(bounds.minY).toBe(minY)
      expect(bounds.maxX).toBe(maxX)
      expect(bounds.maxY).toBe(maxY)
      expect(bounds.width).toBe(maxX - minX)
      expect(bounds.height).toBe(maxY - minY)
    }
  })

  test('100,000-item scale test: fast build, <5ms viewport query, exact match vs brute-force', () => {
    const N = 100_000
    const ratios = makeDeterministicRatios(N)

    const t0 = performance.now()
    const layout = computeRadialInfiniteLayout(ratios)
    const buildMs = performance.now() - t0

    expect(layout.count).toBe(N)
    // Build should stay fast even on loaded CI machines
    expect(buildMs).toBeLessThan(1500)

    const gap = 12
    const viewport = { width: 1440, height: 900 }
    const camera = { panX: 720, panY: 450, zoom: 0.75 }
    const overscan = 240

    const q0 = performance.now()
    const visible = queryVisibleInfiniteItems(layout, camera, gap, viewport, overscan)
    const queryMs = performance.now() - q0

    expect(queryMs).toBeLessThan(5)
    expect(visible.length).toBeGreaterThan(20)

    // Brute-force ground-truth verification on the same viewport
    const worldMinX = (-overscan - camera.panX) / camera.zoom
    const worldMaxX = (viewport.width + overscan - camera.panX) / camera.zoom
    const worldMinY = (-overscan - camera.panY) / camera.zoom
    const worldMaxY = (viewport.height + overscan - camera.panY) / camera.zoom
    const bruteForce: number[] = []
    for (let i = 0; i < N; i++) {
      const r = getInfiniteItemRect(layout, i, gap)
      if (r.x + r.w > worldMinX && r.x < worldMaxX && r.y + r.h > worldMinY && r.y < worldMaxY) {
        bruteForce.push(i)
      }
    }

    expect([...visible].sort((a, b) => a - b)).toEqual(bruteForce)

    // Overview zoom (0.25) query also stays <5ms and matches brute-force exactly
    const ovCam = { panX: 720, panY: 450, zoom: 0.25 }
    const ov0 = performance.now()
    const ovVisible = queryVisibleInfiniteItems(layout, ovCam, gap, viewport, 0)
    const ovMs = performance.now() - ov0
    expect(ovMs).toBeLessThan(5)
    expect(ovVisible.length).toBeGreaterThan(200)

    const ovMinX = (0 - ovCam.panX) / ovCam.zoom
    const ovMaxX = (viewport.width - ovCam.panX) / ovCam.zoom
    const ovMinY = (0 - ovCam.panY) / ovCam.zoom
    const ovMaxY = (viewport.height - ovCam.panY) / ovCam.zoom
    const ovBrute: number[] = []
    for (let i = 0; i < N; i++) {
      const r = getInfiniteItemRect(layout, i, gap)
      if (r.x + r.w > ovMinX && r.x < ovMaxX && r.y + r.h > ovMinY && r.y < ovMaxY) {
        ovBrute.push(i)
      }
    }
    expect([...ovVisible].sort((a, b) => a - b)).toEqual(ovBrute)
  })

  test('hitTestInfiniteItem and queryMarqueeInfiniteItems match geometry exactly', () => {
    const ratios = makeDeterministicRatios(500)
    const layout = computeRadialInfiniteLayout(ratios)

    for (const gap of [0, 8, 24]) {
      // Hit test centers of 50 sampled items
      for (let i = 0; i < 50; i++) {
        const idx = i * 9
        const r = getInfiniteItemRect(layout, idx, gap)
        expect(hitTestInfiniteItem(layout, r.x + r.w * 0.5, r.y + r.h * 0.5, gap)).toBe(idx)
      }

      // Hit test inside horizontal & vertical gap must miss when gap > 0
      if (gap > 0) {
        const r0 = getInfiniteItemRect(layout, 0, gap)
        expect(hitTestInfiniteItem(layout, r0.x + r0.w + gap * 0.5, r0.y + r0.h * 0.5, gap)).toBe(-1)
        expect(hitTestInfiniteItem(layout, r0.x + r0.w * 0.5, r0.y + r0.h + gap * 0.5, gap)).toBe(-1)
      }

      // Far outside content misses
      expect(hitTestInfiniteItem(layout, 1_000_000, 1_000_000, gap)).toBe(-1)
    }

    // Marquee query works even with inverted (right-to-left / bottom-to-top) worldRect
    const gap = 8
    const marquee = { minX: 400, minY: 300, maxX: -300, maxY: -250 }
    const hits = queryMarqueeInfiniteItems(layout, marquee, gap).sort((a, b) => a - b)
    const expected: number[] = []
    for (let i = 0; i < layout.count; i++) {
      const r = getInfiniteItemRect(layout, i, gap)
      if (r.x + r.w > -300 && r.x < 400 && r.y + r.h > -250 && r.y < 300) {
        expected.push(i)
      }
    }
    expect(hits).toEqual(expected)
    expect(hits.length).toBeGreaterThan(5)
  })

  test('handles empty layout safely across all queries', () => {
    const empty = computeRadialInfiniteLayout([])
    expect(empty.count).toBe(0)
    expect(getInfiniteContentBounds(empty, 8)).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 })
    expect(queryVisibleInfiniteItems(empty, { panX: 500, panY: 400, zoom: 1 }, 8, { width: 1000, height: 800 })).toEqual([])
    expect(queryMarqueeInfiniteItems(empty, { minX: -100, minY: -100, maxX: 100, maxY: 100 }, 8)).toEqual([])
    expect(hitTestInfiniteItem(empty, 0, 0, 8)).toBe(-1)
  })
})

describe('camera reset (Cmd+0 dual semantics), projection & rubber-band clamping', () => {
  test('implements Cmd+0 dual semantics for empty, single, and multi selection', () => {
    const ratios = makeDeterministicRatios(200)
    const layout = computeRadialInfiniteLayout(ratios)
    const viewport = { width: 1200, height: 800 }
    const gap = 8

    // Semantic B: no selection -> origin (0, 0) centered at zoom = 1.0
    const originTarget = computeCameraResetTarget(layout, [], gap, viewport, 0.35)
    expect(originTarget).toEqual({
      mode: 'origin',
      zoom: 1,
      panX: 600,
      panY: 400,
    })

    // Semantic A1: single selection when zoomed out (< 0.85) zooms in to 1.0 and centers item
    const singleIdx = 25
    const rSingle = getInfiniteItemRect(layout, singleIdx, gap)
    const singleFromOut = computeCameraResetTarget(layout, [singleIdx], gap, viewport, 0.4)
    expect(singleFromOut.mode).toBe('selection')
    expect(singleFromOut.zoom).toBe(1.0)
    const projectedSingle = worldToScreen(singleFromOut, rSingle.x + rSingle.w * 0.5, rSingle.y + rSingle.h * 0.5)
    expect(projectedSingle.x).toBeCloseTo(600, 4)
    expect(projectedSingle.y).toBeCloseTo(400, 4)

    // Semantic A1b: single selection within [0.85, 2.0] preserves current zoom
    const singlePreserve = computeCameraResetTarget(layout, [singleIdx], gap, viewport, 1.35)
    expect(singlePreserve.zoom).toBe(1.35)

    // Semantic A2: multi selection fits union bounding box within [0.25, 1.5] and centers it
    const multiIndices = [0, 15, 42, 99, 150]
    const multiTarget = computeCameraResetTarget(layout, multiIndices, gap, viewport, 1.0)
    expect(multiTarget.mode).toBe('selection')
    expect(multiTarget.zoom).toBeGreaterThanOrEqual(INFINITE_ZOOM_MIN)
    expect(multiTarget.zoom).toBeLessThanOrEqual(1.5)
    expect(multiTarget.focusBounds).toBeDefined()
    const fb = multiTarget.focusBounds!
    const projectedMulti = worldToScreen(multiTarget, (fb.minX + fb.maxX) * 0.5, (fb.minY + fb.maxY) * 0.5)
    expect(projectedMulti.x).toBeCloseTo(600, 4)
    expect(projectedMulti.y).toBeCloseTo(400, 4)

    // Screen <-> world round-trip
    const pt = screenToWorld(multiTarget, 412, 287)
    const back = worldToScreen(multiTarget, pt.x, pt.y)
    expect(back.x).toBeCloseTo(412, 6)
    expect(back.y).toBeCloseTo(287, 6)
  })

  test('applies smooth rubber-band resistance on drag and snaps to valid bounds on rebound', () => {
    const ratios = makeDeterministicRatios(400)
    const layout = computeRadialInfiniteLayout(ratios)
    const bounds = getInfiniteContentBounds(layout, 8)
    const viewport = { width: 1200, height: 800 }

    // Inside valid bounds -> unchanged, not overscrolled
    const inside = clampCameraWithRubberBand(600, 400, 1.0, bounds, viewport, 'drag')
    expect(inside.overscrolled).toBe(false)
    expect(inside.panX).toBe(600)
    expect(inside.panY).toBe(400)

    // Beyond maxPanX by 160px -> hyperbolic damping adds exactly 160 * 160 / 320 = 80px
    const overX = inside.maxPanX + 160
    const overY = inside.minPanY - 160
    const dragged = clampCameraWithRubberBand(overX, overY, 1.0, bounds, viewport, 'drag')
    expect(dragged.overscrolled).toBe(true)
    expect(dragged.panX).toBeCloseTo(inside.maxPanX + 80, 5)
    expect(dragged.panY).toBeCloseTo(inside.minPanY - 80, 5)
    expect(dragged.clampedX).toBe(inside.maxPanX)
    expect(dragged.clampedY).toBe(inside.minPanY)

    // Rebound snaps strictly to boundary
    const rebounded = clampCameraWithRubberBand(overX, overY, 1.0, bounds, viewport, 'rebound')
    expect(rebounded.overscrolled).toBe(true)
    expect(rebounded.panX).toBe(inside.maxPanX)
    expect(rebounded.panY).toBe(inside.minPanY)

    // Small single-card content keeps centered origin valid without inverted bounds
    const smallLayout = computeRadialInfiniteLayout([0.75])
    const smallBounds = getInfiniteContentBounds(smallLayout, 8)
    const smallRes = clampCameraWithRubberBand(600, 400, 1.0, smallBounds, viewport, 'rebound')
    expect(smallRes.minPanX).toBeLessThanOrEqual(smallRes.maxPanX)
    expect(smallRes.minPanY).toBeLessThanOrEqual(smallRes.maxPanY)
    expect(smallRes.overscrolled).toBe(false)
  })
})

describe('waterfall & justified virtualized layouts', () => {
  test('computeWaterfallLayout balances columns with zero overlap and exact vertical culling', () => {
    const ratios = makeDeterministicRatios(300)
    const layout = computeWaterfallLayout(ratios, 1000, 12, 200)

    expect(layout.count).toBe(300)
    expect(layout.colCount).toBe(4)
    expect(layout.totalHeight).toBeGreaterThan(1000)

    // Zero overlap within every column and exact gap spacing
    for (let c = 0; c < layout.colCount; c++) {
      const start = layout.colStart[c]
      const len = layout.colLen[c]
      for (let pos = start; pos < start + len - 1; pos++) {
        const a = layout.colOrder[pos]
        const b = layout.colOrder[pos + 1]
        expect(layout.itemY[b] - (layout.itemY[a] + layout.itemH[a])).toBe(12)
      }
    }

    // Virtualization query matches brute force
    const visible = queryVisibleWaterfallItems(layout, 1200, 800, 100).sort((a, b) => a - b)
    const expected: number[] = []
    for (let i = 0; i < layout.count; i++) {
      if (layout.itemY[i] + layout.itemH[i] > 1100 && layout.itemY[i] < 2100) {
        expected.push(i)
      }
    }
    expect(visible).toEqual(expected)
    expect(visible.length).toBeGreaterThan(8)
  })

  test('computeJustifiedLayout fills row widths cleanly, preserves last-row height, and culls accurately', () => {
    const ratios = makeDeterministicRatios(200)
    const containerWidth = 1000
    const gap = 8
    const targetRowHeight = 200
    const layout = computeJustifiedLayout(ratios, containerWidth, gap, targetRowHeight)

    expect(layout.count).toBe(200)
    expect(layout.rowCount).toBeGreaterThan(20)

    // Non-final rows align flush with containerWidth and have zero horizontal/vertical overlap
    for (let r = 0; r < layout.rowCount; r++) {
      const start = layout.rowStart[r]
      const len = layout.rowLen[r]
      const last = start + len - 1
      for (let k = start; k < last; k++) {
        const rightEdge = layout.itemX[k] + layout.itemW[k]
        expect(layout.itemX[k + 1] - rightEdge).toBeCloseTo(gap, 3)
        expect(layout.itemY[k]).toBe(layout.rowTop[r])
        expect(layout.itemH[k]).toBe(layout.rowHeight[r])
      }
      const rowRight = layout.itemX[last] + layout.itemW[last]
      if (r < layout.rowCount - 1) {
        expect(rowRight).toBeCloseTo(containerWidth, 3)
        expect(layout.rowTop[r + 1] - (layout.rowTop[r] + layout.rowHeight[r])).toBe(gap)
      } else {
        expect(rowRight).toBeLessThanOrEqual(containerWidth + 0.01)
        expect(layout.rowHeight[r]).toBeLessThanOrEqual(targetRowHeight)
      }
    }

    // Virtualization query matches brute force
    const visible = queryVisibleJustifiedItems(layout, 900, 600, 120)
    const expected: number[] = []
    for (let i = 0; i < layout.count; i++) {
      if (layout.itemY[i] + layout.itemH[i] > 780 && layout.itemY[i] < 1620) {
        expected.push(i)
      }
    }
    expect(visible).toEqual(expected)
    expect(visible.length).toBeGreaterThan(6)
  })
})

describe('SafeUiPreferences backward compatibility for assetsView & assetsGap', () => {
  test('preserves legacy grid/list defaults, accepts all 5 views, and clamps assetsGap into 0..48', () => {
    const defaults = loadSafePreferences()
    expect(defaults.assetsView).toBe('grid')
    expect(defaults.assetsGap).toBe(8)

    // Legacy prefs without assetsGap
    const legacyList = cleanPrefs({ assetsView: 'list' })
    expect(legacyList.assetsView).toBe('list')
    expect(legacyList.assetsGap).toBe(8)

    const legacyGrid = cleanPrefs({ assetsView: 'grid' })
    expect(legacyGrid.assetsView).toBe('grid')
    expect(legacyGrid.assetsGap).toBe(8)

    // All 5 view modes accepted
    for (const mode of ASSET_VIEW_MODES) {
      expect(cleanPrefs({ assetsView: mode }).assetsView).toBe(mode)
    }

    // Unknown view safely falls back to 'grid'
    expect(cleanPrefs({ assetsView: 'invalid_mode' }).assetsView).toBe('grid')
    expect(cleanPrefs({ assetsView: 123 }).assetsView).toBe('grid')

    // Gap clamping & fallback
    expect(cleanPrefs({ assetsGap: 0 }).assetsGap).toBe(0)
    expect(cleanPrefs({ assetsGap: 24 }).assetsGap).toBe(24)
    expect(cleanPrefs({ assetsGap: 48 }).assetsGap).toBe(48)
    expect(cleanPrefs({ assetsGap: -12 }).assetsGap).toBe(0)
    expect(cleanPrefs({ assetsGap: 99 }).assetsGap).toBe(48)
    expect(cleanPrefs({ assetsGap: 11.6 }).assetsGap).toBe(12)
    expect(cleanPrefs({ assetsGap: Number.NaN }).assetsGap).toBe(8)
    expect(cleanPrefs({ assetsGap: Number.POSITIVE_INFINITY }).assetsGap).toBe(8)
    expect(cleanPrefs({ assetsGap: '16' }).assetsGap).toBe(8)
  })
})
