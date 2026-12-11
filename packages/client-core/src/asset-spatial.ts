import { isAssetOption } from './asset-options'
/**
 * Pure, zero-DOM spatial geometry, radial infinite canvas layout,
 * gap-radius coupling, and 1D/2D virtualization math for Lares Assets.
 *
 * Safe to run on both the main thread and inside a Web Worker.
 */

export const ASSET_VIEW_MODES = ['waterfall', 'grid', 'justified', 'list', 'infinite'] as const
export type AssetViewMode = (typeof ASSET_VIEW_MODES)[number]

export function isAssetViewMode(value: unknown): value is AssetViewMode {
  return isAssetOption(ASSET_VIEW_MODES, value)
}

export const ASSET_GAP_MIN = 0
export const ASSET_GAP_MAX = 48
export const ASSET_GAP_DEFAULT = 8
export const ASSET_RADIUS_THRESHOLD = 8
export const ASSET_BASE_RADIUS = 8
export const ASSET_CORNER_POLICIES = ['micro', 'gap_coupled'] as const
export type AssetCornerPolicy = (typeof ASSET_CORNER_POLICIES)[number]
export const ASSET_CORNER_POLICY_DEFAULT: AssetCornerPolicy = 'micro'
export const ASSET_MICRO_RADIUS_MIN = 4
export interface AssetGapGeometryOptions { cornerPolicy?: AssetCornerPolicy; screenScale?: number }
export function isAssetCornerPolicy(value: unknown): value is AssetCornerPolicy {
  return isAssetOption(ASSET_CORNER_POLICIES, value)
}

export const INFINITE_ZOOM_MIN = 0.25
export const INFINITE_ZOOM_MAX = 2.5
export const INFINITE_OVERVIEW_ENTER_ZOOM = 0.55
export const INFINITE_OVERVIEW_EXIT_ZOOM = 0.57
export const INFINITE_CARD_WIDTH = 240

export const ASSET_RATIO_MIN = 0.45
export const ASSET_RATIO_MAX = 2.2
export const INFINITE_DEFAULT_ASPECT_BIAS = 1.35
export const INFINITE_DEFAULT_OVERSCAN_PX = 240
export const RUBBER_BAND_VIEWPORT_MARGIN_RATIO = 0.35
export const RUBBER_BAND_RESISTANCE_PX = 160

export type InfiniteLodMode = 'detail' | 'overview'

export interface AssetGapGeometry {
  /** User-selected logical gap in px (0..48) */
  gapPx: number
  /** Visual effective gap accounting for canvas zoom-out (px) */
  effectiveGapPx: number
  /** Smoothstep corner factor in [0, 1] */
  cornerFactor: number
  /** Card corner radius in px: effectiveGap >= 8 -> 8px; effectiveGap -> 0 -> 0px */
  cardRadiusPx: number
  /** Selection ring outer offset in px: effectiveGap >= 8 -> 2px; effectiveGap -> 0 -> 0px */
  ringOffsetPx: number
  /** Selection ring placement: inset when effectiveGap < 4 to avoid covering adjacent cards */
  ringMode: 'outer' | 'inset'
  /** Concentric selection ring radius in px */
  ringRadiusPx: number
  /** Stack/group deck edge offset in px: converges to 0 with gap */
  stackEdgePx: number
  /** Hairline border alpha (0..1): fades to 0 in seamless mosaic mode */
  hairlineAlpha: number
}

export interface AssetAspectInput {
  kind?: string
  width?: number
  height?: number
}

export interface RadialInfiniteLayoutOptions {
  cardWidth?: number
  aspectBias?: number
}

export interface RadialInfiniteLayout {
  count: number
  cardWidth: number
  aspectBias: number
  minCol: number
  maxCol: number
  colCount: number
  /** Per-item signed column index centered around 0 */
  itemCol: Int16Array
  /** Per-item zero-gap top Y coordinate in world units */
  itemRawY: Float32Array
  /** Per-item signed vertical gap rank from column anchor (0 = anchor, >0 down, <0 up) */
  itemGapRank: Int16Array
  /** Per-item world height (positive rounded integer) */
  itemH: Float32Array
  /** Per-column starting offset into colOrder (indexed by col - minCol) */
  colStart: Uint32Array
  /** Per-column item count (indexed by col - minCol) */
  colLen: Uint32Array
  /** Flat CSR item indices sorted strictly top-to-bottom within every column */
  colOrder: Uint32Array
  /** Per-column starting offset in colOrder for upward-growing items (rank < 0) */
  colStartUp: Uint32Array
  /** Per-column count of upward-growing items (rank < 0) */
  colLenUp: Uint32Array
  /** Per-column starting offset in colOrder for anchor + downward-growing items (rank >= 0) */
  colStartDown: Uint32Array
  /** Per-column count of anchor + downward-growing items (rank >= 0) */
  colLenDown: Uint32Array
}

export interface SpatialRect {
  x: number
  y: number
  w: number
  h: number
}

export interface SpatialBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export interface WorldRect {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface InfiniteCamera {
  panX: number
  panY: number
  zoom: number
}

export interface SpatialViewport {
  width: number
  height: number
}

export interface CameraResetTarget extends InfiniteCamera {
  mode: 'origin' | 'selection'
  focusBounds?: SpatialBounds
}

export interface RubberBandResult {
  panX: number
  panY: number
  clampedX: number
  clampedY: number
  overscrolled: boolean
  minPanX: number
  maxPanX: number
  minPanY: number
  maxPanY: number
}

export interface WaterfallLayout {
  count: number
  containerWidth: number
  gap: number
  colCount: number
  colWidth: number
  totalHeight: number
  itemCol: Uint16Array
  itemX: Float32Array
  itemY: Float32Array
  itemW: Float32Array
  itemH: Float32Array
  colStart: Uint32Array
  colLen: Uint32Array
  colOrder: Uint32Array
}

export interface JustifiedLayout {
  count: number
  containerWidth: number
  gap: number
  targetRowHeight: number
  rowCount: number
  totalHeight: number
  itemRow: Uint32Array
  itemX: Float32Array
  itemY: Float32Array
  itemW: Float32Array
  itemH: Float32Array
  rowStart: Uint32Array
  rowLen: Uint32Array
  rowTop: Float32Array
  rowHeight: Float32Array
}

/** Clamp a gap value into [ASSET_GAP_MIN, ASSET_GAP_MAX], falling back to ASSET_GAP_DEFAULT. */
export function clampAssetGap(gapPx: number): number {
  if (!Number.isFinite(gapPx)) return ASSET_GAP_DEFAULT
  return Math.max(ASSET_GAP_MIN, Math.min(ASSET_GAP_MAX, gapPx))
}

/** Sanitize a persisted/untrusted asset gap preference into an integer in [0, 48]. */
export function cleanAssetGap(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ASSET_GAP_DEFAULT
  return Math.round(Math.max(ASSET_GAP_MIN, Math.min(ASSET_GAP_MAX, value)))
}

/** Clamp canvas zoom into [INFINITE_ZOOM_MIN, INFINITE_ZOOM_MAX], falling back to 1. */
export function clampInfiniteZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.max(INFINITE_ZOOM_MIN, Math.min(INFINITE_ZOOM_MAX, zoom))
}

/** Hysteresis LOD resolver preventing flicker around the 55% Overview threshold. */
export function resolveInfiniteLod(zoom: number, currentLod: InfiniteLodMode): InfiniteLodMode {
  const z = clampInfiniteZoom(zoom)
  if (currentLod === 'detail') {
    return z < INFINITE_OVERVIEW_ENTER_ZOOM ? 'overview' : 'detail'
  }
  return z >= INFINITE_OVERVIEW_EXIT_ZOOM ? 'detail' : 'overview'
}

/** Convert screen coordinates (relative to canvas top-left) to world coordinates. */
export function screenToWorld(camera: InfiniteCamera, screenX: number, screenY: number): { x: number; y: number } {
  const z = clampInfiniteZoom(camera.zoom)
  return {
    x: (screenX - camera.panX) / z,
    y: (screenY - camera.panY) / z,
  }
}

/** Convert world coordinates to screen coordinates (relative to canvas top-left). */
export function worldToScreen(camera: InfiniteCamera, worldX: number, worldY: number): { x: number; y: number } {
  const z = clampInfiniteZoom(camera.zoom)
  return {
    x: worldX * z + camera.panX,
    y: worldY * z + camera.panY,
  }
}

/**
 * Single source of truth for continuous gap <-> corner-radius coupling across
 * Waterfall, Grid, Justified, Infinite DOM, Infinite Overview Canvas, and Hero Zoom.
 */
export function computeAssetGapGeometry(gapPx: number, zoom = 1, options?: AssetGapGeometryOptions): AssetGapGeometry {
  const clampedGap = clampAssetGap(gapPx)
  const safeZoom = Number.isFinite(zoom) ? zoom : 1
  const effectiveGapPx = clampedGap * Math.min(1, Math.max(INFINITE_ZOOM_MIN, safeZoom))
  const rawT = Math.max(0, Math.min(1, effectiveGapPx / ASSET_RADIUS_THRESHOLD))
  const cornerFactor = rawT * rawT * (3 - 2 * rawT)
  const roundQ = (n: number) => Math.round(n * 4) / 4
  const policy = options?.cornerPolicy ?? 'gap_coupled'
  const scale = Number.isFinite(options?.screenScale) ? Math.min(1, Math.max(INFINITE_ZOOM_MIN, options?.screenScale as number)) : 1
  const cardRadiusPx = policy === 'micro' ? roundQ(Math.max(ASSET_MICRO_RADIUS_MIN / scale, ASSET_MICRO_RADIUS_MIN + 4 * cornerFactor)) : roundQ(ASSET_BASE_RADIUS * cornerFactor)
  const ringOffsetPx = roundQ(2 * cornerFactor)
  const ringMode: 'outer' | 'inset' = effectiveGapPx < 4 ? 'inset' : 'outer'
  const ringRadiusPx = policy === 'micro' ? (ringMode === 'outer' ? roundQ(cardRadiusPx + ringOffsetPx) : cardRadiusPx) : cardRadiusPx === 0 ? 0 : ringMode === 'outer' ? roundQ(cardRadiusPx + ringOffsetPx) : cardRadiusPx
  const stackEdgePx = policy === 'micro' ? roundQ(1.5 + 1.5 * cornerFactor) : roundQ(3 * cornerFactor)
  const hairlineAlpha = Math.round(cornerFactor * 100) / 100
  return {
    gapPx: clampedGap,
    effectiveGapPx,
    cornerFactor,
    cardRadiusPx,
    ringOffsetPx,
    ringMode,
    ringRadiusPx,
    stackEdgePx,
    hairlineAlpha,
  }
}

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0.75
  return Math.max(ASSET_RATIO_MIN, Math.min(ASSET_RATIO_MAX, ratio))
}

/**
 * Compute normalized height/width aspect ratio in [0.45, 2.2] without mutating input
 * or fabricating zero dimensions.
 */
export function aspectRatioForAsset(input: AssetAspectInput): number {
  const w = input.width
  const h = input.height
  if (typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return clampRatio(h / w)
  }
  switch (input.kind) {
    case 'image':
    case 'video':
      return 0.75
    case 'audio':
      return 0.62
    case 'code':
    case 'document':
    case 'markdown':
      return 1.15
    case 'table':
      return 0.85
    case 'model':
      return 1.0
    case 'web_link':
      return 0.72
    default:
      return 0.75
  }
}

function colToSlot(col: number): number {
  if (col === 0) return 0
  return col > 0 ? col * 2 - 1 : -col * 2
}

/**
 * Radial dual-frontier masonry starting centered at world origin (0, 0).
 *
 * Uses a flat primitive binary min-heap keyed by elliptical distance
 * (cx / aspectBias)^2 + cy^2 and stores per-item gap ranks so changing gap
 * in [0, 48] requires zero relayout and guarantees zero card overlap.
 */
export function computeRadialInfiniteLayout(
  ratios: Float32Array | readonly number[],
  options?: RadialInfiniteLayoutOptions,
): RadialInfiniteLayout {
  const count = ratios.length
  const rawCardW = options?.cardWidth ?? INFINITE_CARD_WIDTH
  const cardWidth = Number.isFinite(rawCardW) && rawCardW >= 32 ? Math.round(rawCardW) : INFINITE_CARD_WIDTH
  const rawBias = options?.aspectBias ?? INFINITE_DEFAULT_ASPECT_BIAS
  const aspectBias = Number.isFinite(rawBias) ? Math.max(0.5, Math.min(3.0, rawBias)) : INFINITE_DEFAULT_ASPECT_BIAS

  if (count === 0) {
    return {
      count: 0,
      cardWidth,
      aspectBias,
      minCol: 0,
      maxCol: -1,
      colCount: 0,
      itemCol: new Int16Array(0),
      itemRawY: new Float32Array(0),
      itemGapRank: new Int16Array(0),
      itemH: new Float32Array(0),
      colStart: new Uint32Array(0),
      colLen: new Uint32Array(0),
      colOrder: new Uint32Array(0),
      colStartUp: new Uint32Array(0),
      colLenUp: new Uint32Array(0),
      colStartDown: new Uint32Array(0),
      colLenDown: new Uint32Array(0),
    }
  }

  const itemCol = new Int16Array(count)
  const itemRawY = new Float32Array(count)
  const itemGapRank = new Int16Array(count)
  const itemH = new Float32Array(count)

  // Flat primitive binary min-heap (zero per-node GC allocations)
  let heapCap = 256
  let heapSize = 0
  let heapScore = new Float64Array(heapCap)
  let heapCol = new Int32Array(heapCap)
  let heapDir = new Int8Array(heapCap) // 0 = anchor, 1 = down, -1 = up

  const heapLess = (a: number, b: number): boolean => {
    const sa = heapScore[a]
    const sb = heapScore[b]
    if (sa !== sb) return sa < sb
    const absA = Math.abs(heapCol[a])
    const absB = Math.abs(heapCol[b])
    if (absA !== absB) return absA < absB
    if (heapCol[a] !== heapCol[b]) return heapCol[a] > heapCol[b]
    return heapDir[a] > heapDir[b]
  }

  const heapPush = (score: number, col: number, dir: number): void => {
    if (heapSize === heapCap) {
      const nextCap = heapCap * 2
      const nextScore = new Float64Array(nextCap)
      const nextCol = new Int32Array(nextCap)
      const nextDir = new Int8Array(nextCap)
      nextScore.set(heapScore)
      nextCol.set(heapCol)
      nextDir.set(heapDir)
      heapScore = nextScore
      heapCol = nextCol
      heapDir = nextDir
      heapCap = nextCap
    }
    let idx = heapSize++
    heapScore[idx] = score
    heapCol[idx] = col
    heapDir[idx] = dir
    while (idx > 0) {
      const parent = (idx - 1) >>> 1
      if (!heapLess(idx, parent)) break
      const ts = heapScore[parent]
      const tc = heapCol[parent]
      const td = heapDir[parent]
      heapScore[parent] = heapScore[idx]
      heapCol[parent] = heapCol[idx]
      heapDir[parent] = heapDir[idx]
      heapScore[idx] = ts
      heapCol[idx] = tc
      heapDir[idx] = td
      idx = parent
    }
  }

  // Per-column state indexed by colToSlot(col)
  let slotCap = 128
  let colUpEdge = new Float64Array(slotCap)
  let colDownEdge = new Float64Array(slotCap)
  let colUpRank = new Int32Array(slotCap)
  let colDownRank = new Int32Array(slotCap)
  let colUpCount = new Uint32Array(slotCap)
  let colDownCount = new Uint32Array(slotCap)

  const ensureSlot = (slot: number): void => {
    if (slot < slotCap) return
    let nextCap = slotCap
    while (nextCap <= slot) nextCap *= 2
    const nextUpEdge = new Float64Array(nextCap)
    const nextDownEdge = new Float64Array(nextCap)
    const nextUpRank = new Int32Array(nextCap)
    const nextDownRank = new Int32Array(nextCap)
    const nextUpCount = new Uint32Array(nextCap)
    const nextDownCount = new Uint32Array(nextCap)
    nextUpEdge.set(colUpEdge)
    nextDownEdge.set(colDownEdge)
    nextUpRank.set(colUpRank)
    nextDownRank.set(colDownRank)
    nextUpCount.set(colUpCount)
    nextDownCount.set(colDownCount)
    colUpEdge = nextUpEdge
    colDownEdge = nextDownEdge
    colUpRank = nextUpRank
    colDownRank = nextDownRank
    colUpCount = nextUpCount
    colDownCount = nextDownCount
    slotCap = nextCap
  }

  const invBias = 1 / aspectBias
  const halfCardW = cardWidth * 0.5
  const scoreAt = (col: number, cy: number): number => {
    const cx = col * cardWidth * invBias
    return cx * cx + cy * cy
  }
  const staggerForCol = (col: number): number => {
    if (col === 0) return 0
    return Math.round(((Math.abs(col) % 2) * 0.22 - 0.11) * cardWidth)
  }

  let maxQueuedPosCol = 0
  let minQueuedNegCol = 0
  let actualMinCol = 0
  let actualMaxCol = 0

  heapPush(0, 0, 0)

  for (let i = 0; i < count; i++) {
    // Pop minimum frontier from heap
    const col = heapCol[0]
    const dir = heapDir[0]
    heapSize -= 1
    if (heapSize > 0) {
      heapScore[0] = heapScore[heapSize]
      heapCol[0] = heapCol[heapSize]
      heapDir[0] = heapDir[heapSize]
      let pos = 0
      for (;;) {
        const left = (pos << 1) + 1
        if (left >= heapSize) break
        const right = left + 1
        let smallest = left
        if (right < heapSize && heapLess(right, left)) {
          smallest = right
        }
        if (!heapLess(smallest, pos)) break
        const ts = heapScore[pos]
        const tc = heapCol[pos]
        const td = heapDir[pos]
        heapScore[pos] = heapScore[smallest]
        heapCol[pos] = heapCol[smallest]
        heapDir[pos] = heapDir[smallest]
        heapScore[smallest] = ts
        heapCol[smallest] = tc
        heapDir[smallest] = td
        pos = smallest
      }
    }

    const h = Math.max(1, Math.round(cardWidth * clampRatio(ratios[i])))
    itemH[i] = h
    itemCol[i] = col

    const slot = colToSlot(col)
    ensureSlot(slot)

    if (dir === 0) {
      if (col < actualMinCol) actualMinCol = col
      if (col > actualMaxCol) actualMaxCol = col

      const staggerY = staggerForCol(col)
      const rawY = staggerY - h * 0.5
      itemRawY[i] = rawY
      itemGapRank[i] = 0

      const downEdge = rawY + h
      colUpEdge[slot] = rawY
      colDownEdge[slot] = downEdge
      colUpRank[slot] = -1
      colDownRank[slot] = 1
      colDownCount[slot] = 1

      heapPush(scoreAt(col, downEdge + halfCardW), col, 1)
      heapPush(scoreAt(col, rawY - halfCardW), col, -1)

      if (col === 0) {
        maxQueuedPosCol = 1
        minQueuedNegCol = -1
        heapPush(scoreAt(1, staggerForCol(1)), 1, 0)
        heapPush(scoreAt(-1, staggerForCol(-1)), -1, 0)
      } else if (col === maxQueuedPosCol) {
        maxQueuedPosCol += 1
        heapPush(scoreAt(maxQueuedPosCol, staggerForCol(maxQueuedPosCol)), maxQueuedPosCol, 0)
      } else if (col === minQueuedNegCol) {
        minQueuedNegCol -= 1
        heapPush(scoreAt(minQueuedNegCol, staggerForCol(minQueuedNegCol)), minQueuedNegCol, 0)
      }
    } else if (dir === 1) {
      const rawY = colDownEdge[slot]
      const rank = colDownRank[slot]
      itemRawY[i] = rawY
      itemGapRank[i] = rank

      const nextDown = rawY + h
      colDownEdge[slot] = nextDown
      colDownRank[slot] = rank + 1
      colDownCount[slot] += 1

      heapPush(scoreAt(col, nextDown + halfCardW), col, 1)
    } else {
      const rawY = colUpEdge[slot] - h
      const rank = colUpRank[slot]
      itemRawY[i] = rawY
      itemGapRank[i] = rank

      colUpEdge[slot] = rawY
      colUpRank[slot] = rank - 1
      colUpCount[slot] += 1

      heapPush(scoreAt(col, rawY - halfCardW), col, -1)
    }
  }

  // Build flat CSR per-column top-to-bottom sorted index arrays in O(N)
  const colCount = actualMaxCol - actualMinCol + 1
  const colStart = new Uint32Array(colCount)
  const colLen = new Uint32Array(colCount)
  const colStartUp = new Uint32Array(colCount)
  const colLenUp = new Uint32Array(colCount)
  const colStartDown = new Uint32Array(colCount)
  const colLenDown = new Uint32Array(colCount)
  const colOrder = new Uint32Array(count)

  let cursor = 0
  for (let ci = 0; ci < colCount; ci++) {
    const col = actualMinCol + ci
    const slot = colToSlot(col)
    const upN = slot < slotCap ? colUpCount[slot] : 0
    const downN = slot < slotCap ? colDownCount[slot] : 0
    const total = upN + downN
    colStart[ci] = cursor
    colLen[ci] = total
    colStartUp[ci] = cursor
    colLenUp[ci] = upN
    colStartDown[ci] = cursor + upN
    colLenDown[ci] = downN
    cursor += total
  }

  for (let i = 0; i < count; i++) {
    const ci = itemCol[i] - actualMinCol
    const pos = colStartDown[ci] + itemGapRank[i]
    colOrder[pos] = i
  }

  return {
    count,
    cardWidth,
    aspectBias,
    minCol: actualMinCol,
    maxCol: actualMaxCol,
    colCount,
    itemCol,
    itemRawY,
    itemGapRank,
    itemH,
    colStart,
    colLen,
    colOrder,
    colStartUp,
    colLenUp,
    colStartDown,
    colLenDown,
  }
}

/** O(1) closed-form world rect for an item at any gap in [0, 48]. */
export function getInfiniteItemRect(layout: RadialInfiniteLayout, index: number, gap: number): SpatialRect {
  if (index < 0 || index >= layout.count) {
    return { x: 0, y: 0, w: 0, h: 0 }
  }
  const g = clampAssetGap(gap)
  const cardW = layout.cardWidth
  const pitchX = cardW + g
  return {
    x: layout.itemCol[index] * pitchX - cardW * 0.5,
    y: layout.itemRawY[index] + layout.itemGapRank[index] * g,
    w: cardW,
    h: layout.itemH[index],
  }
}

/** O(colCount) exact world bounding box of all laid-out items at any gap in [0, 48]. */
export function getInfiniteContentBounds(layout: RadialInfiniteLayout, gap: number): SpatialBounds {
  if (layout.count === 0 || layout.colCount === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
  }
  const g = clampAssetGap(gap)
  const cardW = layout.cardWidth
  const halfW = cardW * 0.5
  const pitchX = cardW + g
  const minX = layout.minCol * pitchX - halfW
  const maxX = layout.maxCol * pitchX + halfW

  let minY = Infinity
  let maxY = -Infinity
  const { colStart, colLen, colOrder, itemRawY, itemGapRank, itemH } = layout
  for (let ci = 0; ci < layout.colCount; ci++) {
    const len = colLen[ci]
    if (len === 0) continue
    const start = colStart[ci]
    const topIdx = colOrder[start]
    const botIdx = colOrder[start + len - 1]
    const topY = itemRawY[topIdx] + itemGapRank[topIdx] * g
    const botY = itemRawY[botIdx] + itemGapRank[botIdx] * g + itemH[botIdx]
    if (topY < minY) minY = topY
    if (botY > maxY) maxY = botY
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  }
}

function queryInfiniteItemsInWorldRect(
  layout: RadialInfiniteLayout,
  rawMinX: number,
  rawMinY: number,
  rawMaxX: number,
  rawMaxY: number,
  gap: number,
): number[] {
  if (layout.count === 0 || layout.colCount === 0) return []
  if (
    !Number.isFinite(rawMinX) ||
    !Number.isFinite(rawMinY) ||
    !Number.isFinite(rawMaxX) ||
    !Number.isFinite(rawMaxY)
  ) {
    return []
  }
  const qMinX = rawMinX <= rawMaxX ? rawMinX : rawMaxX
  const qMaxX = rawMinX <= rawMaxX ? rawMaxX : rawMinX
  const qMinY = rawMinY <= rawMaxY ? rawMinY : rawMaxY
  const qMaxY = rawMinY <= rawMaxY ? rawMaxY : rawMinY

  const g = clampAssetGap(gap)
  const cardW = layout.cardWidth
  const halfW = cardW * 0.5
  const pitchX = cardW + g

  const cStart = Math.max(layout.minCol, Math.floor((qMinX - halfW) / pitchX))
  const cEnd = Math.min(layout.maxCol, Math.ceil((qMaxX + halfW) / pitchX))
  if (cStart > cEnd) return []

  const { minCol, colStart, colLen, colOrder, itemRawY, itemGapRank, itemH } = layout
  const result: number[] = []

  for (let col = cStart; col <= cEnd; col++) {
    const colLeft = col * pitchX - halfW
    const colRight = colLeft + cardW
    if (colRight <= qMinX || colLeft >= qMaxX) continue

    const ci = col - minCol
    const start = colStart[ci]
    const len = colLen[ci]
    if (len === 0) continue
    const end = start + len

    // Binary search first item in column whose bottom > qMinY
    let lo = start
    let hi = end
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const idx = colOrder[mid]
      const bot = itemRawY[idx] + itemGapRank[idx] * g + itemH[idx]
      if (bot <= qMinY) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }

    for (let pos = lo; pos < end; pos++) {
      const idx = colOrder[pos]
      const top = itemRawY[idx] + itemGapRank[idx] * g
      if (top >= qMaxY) break
      result.push(idx)
    }
  }

  return result
}

/**
 * O(visibleCols * log(itemsPerCol)) viewport culling returning indices of all items
 * intersecting the visible viewport expanded by overscanPx (screen px).
 */
export function queryVisibleInfiniteItems(
  layout: RadialInfiniteLayout,
  camera: InfiniteCamera,
  gap: number,
  viewport: SpatialViewport,
  overscanPx = INFINITE_DEFAULT_OVERSCAN_PX,
): number[] {
  if (layout.count === 0 || viewport.width <= 0 || viewport.height <= 0) return []
  const z = clampInfiniteZoom(camera.zoom)
  const pad = Number.isFinite(overscanPx) ? Math.max(0, overscanPx) : INFINITE_DEFAULT_OVERSCAN_PX
  const worldMinX = (-pad - camera.panX) / z
  const worldMaxX = (viewport.width + pad - camera.panX) / z
  const worldMinY = (-pad - camera.panY) / z
  const worldMaxY = (viewport.height + pad - camera.panY) / z
  return queryInfiniteItemsInWorldRect(layout, worldMinX, worldMinY, worldMaxX, worldMaxY, gap)
}

/** O(cols * log(itemsPerCol)) world-space marquee intersection query (for Shift+drag selection). */
export function queryMarqueeInfiniteItems(
  layout: RadialInfiniteLayout,
  worldRect: WorldRect,
  gap: number,
): number[] {
  return queryInfiniteItemsInWorldRect(layout, worldRect.minX, worldRect.minY, worldRect.maxX, worldRect.maxY, gap)
}

/** O(log(itemsPerCol)) point hit test in world coordinates. Returns item index or -1. */
export function hitTestInfiniteItem(
  layout: RadialInfiniteLayout,
  worldX: number,
  worldY: number,
  gap: number,
): number {
  if (layout.count === 0 || !Number.isFinite(worldX) || !Number.isFinite(worldY)) return -1
  const g = clampAssetGap(gap)
  const cardW = layout.cardWidth
  const halfW = cardW * 0.5
  const pitchX = cardW + g

  const col = Math.floor((worldX + halfW) / pitchX)
  if (col < layout.minCol || col > layout.maxCol) return -1

  const colLeft = col * pitchX - halfW
  const colRight = colLeft + cardW
  if (worldX < colLeft || worldX > colRight) return -1

  const ci = col - layout.minCol
  const start = layout.colStart[ci]
  const len = layout.colLen[ci]
  if (len === 0) return -1
  const end = start + len

  const { colOrder, itemRawY, itemGapRank, itemH } = layout
  let lo = start
  let hi = end
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const idx = colOrder[mid]
    const bot = itemRawY[idx] + itemGapRank[idx] * g + itemH[idx]
    if (bot < worldY) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  if (lo >= end) return -1
  const idx = colOrder[lo]
  const top = itemRawY[idx] + itemGapRank[idx] * g
  const bot = top + itemH[idx]
  return worldY >= top && worldY <= bot ? idx : -1
}

/**
 * Dual-semantic Cmd+0 / Ctrl+0 camera reset target:
 * - When selection is non-empty: center & fit selection bounding box.
 * - When selection is empty: fly back to canvas origin (0, 0) centered at zoom = 1.0.
 */
export function computeCameraResetTarget(
  layout: RadialInfiniteLayout,
  selectedIndices: readonly number[] | Iterable<number>,
  gap: number,
  viewport: SpatialViewport,
  currentZoom: number,
): CameraResetTarget {
  const vw = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 0
  const vh = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 0

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let validCount = 0

  for (const idx of selectedIndices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= layout.count) continue
    const r = getInfiniteItemRect(layout, idx, gap)
    if (r.x < minX) minX = r.x
    if (r.y < minY) minY = r.y
    if (r.x + r.w > maxX) maxX = r.x + r.w
    if (r.y + r.h > maxY) maxY = r.y + r.h
    validCount += 1
  }

  if (validCount === 0) {
    return {
      mode: 'origin',
      zoom: 1,
      panX: vw * 0.5,
      panY: vh * 0.5,
    }
  }

  const selW = Math.max(1, maxX - minX)
  const selH = Math.max(1, maxY - minY)
  const centerX = (minX + maxX) * 0.5
  const centerY = (minY + maxY) * 0.5
  const safeZoom = clampInfiniteZoom(currentZoom)

  let targetZoom: number
  if (validCount === 1) {
    if (safeZoom < 0.85) {
      targetZoom = 1.0
    } else if (safeZoom <= 2.0) {
      targetZoom = safeZoom
    } else {
      targetZoom = 2.0
    }
  } else {
    const availW = Math.max(64, vw - 128)
    const availH = Math.max(64, vh - 128)
    const fitZoom = Math.min(availW / selW, availH / selH)
    targetZoom = Math.max(INFINITE_ZOOM_MIN, Math.min(1.5, fitZoom))
  }

  return {
    mode: 'selection',
    zoom: targetZoom,
    panX: vw * 0.5 - centerX * targetZoom,
    panY: vh * 0.5 - centerY * targetZoom,
    focusBounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    },
  }
}

function rubberBandAxis(
  val: number,
  lo: number,
  hi: number,
  mode: 'drag' | 'rebound',
): { value: number; clamped: number; overscrolled: boolean } {
  if (val < lo) {
    const d = lo - val
    const damped = lo - (d * RUBBER_BAND_RESISTANCE_PX) / (d + RUBBER_BAND_RESISTANCE_PX)
    return { value: mode === 'drag' ? damped : lo, clamped: lo, overscrolled: true }
  }
  if (val > hi) {
    const d = val - hi
    const damped = hi + (d * RUBBER_BAND_RESISTANCE_PX) / (d + RUBBER_BAND_RESISTANCE_PX)
    return { value: mode === 'drag' ? damped : hi, clamped: hi, overscrolled: true }
  }
  return { value: val, clamped: val, overscrolled: false }
}

/**
 * Overscroll rubber-band clamping for Infinite canvas camera:
 * Leaves 35% viewport margin outside contentBounds, applies smooth hyperbolic
 * resistance f(d) = d*c/(d+c) (c = 160px) during drag, and resolves exact clamped
 * target on rebound.
 */
export function clampCameraWithRubberBand(
  panX: number,
  panY: number,
  zoom: number,
  bounds: SpatialBounds,
  viewport: SpatialViewport,
  mode: 'drag' | 'rebound',
): RubberBandResult {
  const z = clampInfiniteZoom(zoom)
  const vw = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 0
  const vh = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 0
  const safePanX = Number.isFinite(panX) ? panX : vw * 0.5
  const safePanY = Number.isFinite(panY) ? panY : vh * 0.5

  if (bounds.width <= 0 && bounds.height <= 0) {
    const cx = vw * 0.5
    const cy = vh * 0.5
    const rx = rubberBandAxis(safePanX, cx, cx, mode)
    const ry = rubberBandAxis(safePanY, cy, cy, mode)
    return {
      panX: rx.value,
      panY: ry.value,
      clampedX: rx.clamped,
      clampedY: ry.clamped,
      overscrolled: rx.overscrolled || ry.overscrolled,
      minPanX: cx,
      maxPanX: cx,
      minPanY: cy,
      maxPanY: cy,
    }
  }

  const marginX = vw * RUBBER_BAND_VIEWPORT_MARGIN_RATIO
  const marginY = vh * RUBBER_BAND_VIEWPORT_MARGIN_RATIO

  const rawMinPanX = vw - marginX - bounds.maxX * z
  const rawMaxPanX = marginX - bounds.minX * z
  const minPanX = Math.min(rawMinPanX, rawMaxPanX)
  const maxPanX = Math.max(rawMinPanX, rawMaxPanX)

  const rawMinPanY = vh - marginY - bounds.maxY * z
  const rawMaxPanY = marginY - bounds.minY * z
  const minPanY = Math.min(rawMinPanY, rawMaxPanY)
  const maxPanY = Math.max(rawMinPanY, rawMaxPanY)

  const rx = rubberBandAxis(safePanX, minPanX, maxPanX, mode)
  const ry = rubberBandAxis(safePanY, minPanY, maxPanY, mode)

  return {
    panX: rx.value,
    panY: ry.value,
    clampedX: rx.clamped,
    clampedY: ry.clamped,
    overscrolled: rx.overscrolled || ry.overscrolled,
    minPanX,
    maxPanX,
    minPanY,
    maxPanY,
  }
}

/**
 * Shortest-column greedy Waterfall (masonry) layout with per-column CSR index
 * for O(cols * log N) vertical virtualization.
 */
export function computeWaterfallLayout(
  ratios: Float32Array | readonly number[],
  containerWidth: number,
  gap: number,
  minColWidth = 200,
): WaterfallLayout {
  const count = ratios.length
  const safeW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 320
  const g = clampAssetGap(gap)
  const minW = Number.isFinite(minColWidth) && minColWidth >= 60 ? minColWidth : 200
  const colCount = Math.max(1, Math.floor((safeW + g) / (minW + g)))
  const colWidth = Math.max(1, (safeW - g * (colCount - 1)) / colCount)

  if (count === 0) {
    return {
      count: 0,
      containerWidth: safeW,
      gap: g,
      colCount,
      colWidth,
      totalHeight: 0,
      itemCol: new Uint16Array(0),
      itemX: new Float32Array(0),
      itemY: new Float32Array(0),
      itemW: new Float32Array(0),
      itemH: new Float32Array(0),
      colStart: new Uint32Array(colCount),
      colLen: new Uint32Array(colCount),
      colOrder: new Uint32Array(0),
    }
  }

  const itemCol = new Uint16Array(count)
  const itemX = new Float32Array(count)
  const itemY = new Float32Array(count)
  const itemW = new Float32Array(count)
  const itemH = new Float32Array(count)
  const colHeights = new Float64Array(colCount)
  const colLen = new Uint32Array(colCount)

  for (let i = 0; i < count; i++) {
    let bestCol = 0
    let bestH = colHeights[0]
    for (let c = 1; c < colCount; c++) {
      if (colHeights[c] < bestH) {
        bestH = colHeights[c]
        bestCol = c
      }
    }
    const y = colLen[bestCol] === 0 ? 0 : bestH + g
    const h = Math.max(1, Math.round(colWidth * clampRatio(ratios[i])))
    itemCol[i] = bestCol
    itemX[i] = bestCol * (colWidth + g)
    itemY[i] = y
    itemW[i] = colWidth
    itemH[i] = h
    colHeights[bestCol] = y + h
    colLen[bestCol] += 1
  }

  let totalHeight = 0
  const colStart = new Uint32Array(colCount)
  const colCursor = new Uint32Array(colCount)
  let offset = 0
  for (let c = 0; c < colCount; c++) {
    if (colHeights[c] > totalHeight) totalHeight = colHeights[c]
    colStart[c] = offset
    colCursor[c] = offset
    offset += colLen[c]
  }

  const colOrder = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const c = itemCol[i]
    colOrder[colCursor[c]++] = i
  }

  return {
    count,
    containerWidth: safeW,
    gap: g,
    colCount,
    colWidth,
    totalHeight,
    itemCol,
    itemX,
    itemY,
    itemW,
    itemH,
    colStart,
    colLen,
    colOrder,
  }
}

/** O(colCount * log(itemsPerCol)) vertical viewport culling for WaterfallLayout. */
export function queryVisibleWaterfallItems(
  layout: WaterfallLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanPx = INFINITE_DEFAULT_OVERSCAN_PX,
): number[] {
  if (layout.count === 0 || viewportHeight <= 0) return []
  const pad = Number.isFinite(overscanPx) ? Math.max(0, overscanPx) : INFINITE_DEFAULT_OVERSCAN_PX
  const topBound = scrollTop - pad
  const botBound = scrollTop + viewportHeight + pad
  const { colCount, colStart, colLen, colOrder, itemY, itemH } = layout
  const visible: number[] = []

  for (let c = 0; c < colCount; c++) {
    const start = colStart[c]
    const len = colLen[c]
    if (len === 0) continue
    const end = start + len

    let lo = start
    let hi = end
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const idx = colOrder[mid]
      if (itemY[idx] + itemH[idx] <= topBound) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }

    for (let pos = lo; pos < end; pos++) {
      const idx = colOrder[pos]
      if (itemY[idx] >= botBound) break
      visible.push(idx)
    }
  }

  return visible
}

/**
 * Flickr / Google Photos style Justified rows layout preserving aspect ratios
 * without cropping, indexed by row for O(log rows + visibleItems) virtualization.
 */
export function computeJustifiedLayout(
  ratios: Float32Array | readonly number[],
  containerWidth: number,
  gap: number,
  targetRowHeight = 220,
): JustifiedLayout {
  const count = ratios.length
  const safeW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 320
  const g = clampAssetGap(gap)
  const targetH = Number.isFinite(targetRowHeight) && targetRowHeight >= 48 ? targetRowHeight : 220

  if (count === 0) {
    return {
      count: 0,
      containerWidth: safeW,
      gap: g,
      targetRowHeight: targetH,
      rowCount: 0,
      totalHeight: 0,
      itemRow: new Uint32Array(0),
      itemX: new Float32Array(0),
      itemY: new Float32Array(0),
      itemW: new Float32Array(0),
      itemH: new Float32Array(0),
      rowStart: new Uint32Array(0),
      rowLen: new Uint32Array(0),
      rowTop: new Float32Array(0),
      rowHeight: new Float32Array(0),
    }
  }

  const itemRow = new Uint32Array(count)
  const itemX = new Float32Array(count)
  const itemY = new Float32Array(count)
  const itemW = new Float32Array(count)
  const itemH = new Float32Array(count)

  const rowStarts: number[] = []
  const rowLens: number[] = []
  const rowTops: number[] = []
  const rowHeights: number[] = []

  let y = 0
  let rowFirst = 0
  let sumInvRatio = 0

  const flushRow = (startIdx: number, endExclusive: number, invSum: number, isFinal: boolean): void => {
    const m = endExclusive - startIdx
    if (m <= 0) return
    const totalGaps = (m - 1) * g
    const availW = Math.max(1, safeW - totalGaps)
    const exactH = availW / Math.max(1e-6, invSum)
    const justify = !isFinal || exactH <= targetH
    const rowH = Math.max(1, Math.round(justify ? exactH : targetH))
    const rowIdx = rowStarts.length

    rowStarts.push(startIdx)
    rowLens.push(m)
    rowTops.push(y)
    rowHeights.push(rowH)

    let x = 0
    for (let k = startIdx; k < endExclusive; k++) {
      const invRatio = 1 / clampRatio(ratios[k])
      const isLastInRow = k === endExclusive - 1
      let w: number
      if (justify && isLastInRow) {
        w = Math.max(1, safeW - x)
      } else {
        w = Math.max(1, rowH * invRatio)
      }
      itemRow[k] = rowIdx
      itemX[k] = x
      itemY[k] = y
      itemW[k] = w
      itemH[k] = rowH
      x += w + g
    }

    y += rowH + g
  }

  for (let i = 0; i < count; i++) {
    const invRatio = 1 / clampRatio(ratios[i])
    sumInvRatio += invRatio
    const m = i - rowFirst + 1
    const availW = Math.max(1, safeW - (m - 1) * g)
    const rowH = availW / sumInvRatio
    if (rowH <= targetH) {
      flushRow(rowFirst, i + 1, sumInvRatio, false)
      rowFirst = i + 1
      sumInvRatio = 0
    }
  }

  if (rowFirst < count) {
    flushRow(rowFirst, count, sumInvRatio, true)
  }

  const rowCount = rowStarts.length
  const totalHeight = rowCount > 0 ? y - g : 0

  return {
    count,
    containerWidth: safeW,
    gap: g,
    targetRowHeight: targetH,
    rowCount,
    totalHeight,
    itemRow,
    itemX,
    itemY,
    itemW,
    itemH,
    rowStart: Uint32Array.from(rowStarts),
    rowLen: Uint32Array.from(rowLens),
    rowTop: Float32Array.from(rowTops),
    rowHeight: Float32Array.from(rowHeights),
  }
}

/** O(log rowCount + visibleItems) vertical viewport culling for JustifiedLayout. */
export function queryVisibleJustifiedItems(
  layout: JustifiedLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanPx = INFINITE_DEFAULT_OVERSCAN_PX,
): number[] {
  if (layout.count === 0 || layout.rowCount === 0 || viewportHeight <= 0) return []
  const pad = Number.isFinite(overscanPx) ? Math.max(0, overscanPx) : INFINITE_DEFAULT_OVERSCAN_PX
  const topBound = scrollTop - pad
  const botBound = scrollTop + viewportHeight + pad
  const { rowCount, rowStart, rowLen, rowTop, rowHeight } = layout

  let lo = 0
  let hi = rowCount
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rowTop[mid] + rowHeight[mid] <= topBound) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }

  const visible: number[] = []
  for (let r = lo; r < rowCount; r++) {
    if (rowTop[r] >= botBound) break
    const start = rowStart[r]
    const end = start + rowLen[r]
    for (let idx = start; idx < end; idx++) {
      visible.push(idx)
    }
  }
  return visible
}

export const ASSET_CARD_SIZE_MIN = 120
export const ASSET_CARD_SIZE_MAX = 360
export const ASSET_CARD_SIZE_DEFAULT = 200
export const ASSET_CARD_SIZE_STEP = 4

export interface AssetViewMetrics { gridMinColWidth: number; waterfallMinColWidth: number; justifiedRowHeight: number; infiniteCardWidth: number; listRowHeight: number }
export function computeAssetViewMetrics(size: number): AssetViewMetrics {
  const value = Number.isFinite(size) ? Math.max(ASSET_CARD_SIZE_MIN, Math.min(ASSET_CARD_SIZE_MAX, size)) : ASSET_CARD_SIZE_DEFAULT
  return { gridMinColWidth: Math.round(value * 0.78), waterfallMinColWidth: Math.round(value), justifiedRowHeight: Math.round(value * 1.1), infiniteCardWidth: Math.round(value * 1.2), listRowHeight: 42 }
}

export function cleanAssetCardSize(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(ASSET_CARD_SIZE_MIN, Math.min(ASSET_CARD_SIZE_MAX, value))) : undefined
}
