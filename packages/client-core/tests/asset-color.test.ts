import { expect, test } from 'bun:test'
import { computeHistogram, computePalette, rgbToHsl } from '../src/asset-color'

test('RGB and luma bins include opaque pixels and report clipping', () => {
  const h = computeHistogram(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255, 255, 255, 255, 127]))
  expect(h.bins).toBe(64)
  expect(h.total).toBe(3)
  for (const channel of [h.r, h.g, h.b, h.luma]) expect([channel[0], channel[32], channel[63]]).toEqual([1, 1, 1])
  expect(h.shadowClipRatio).toBe(1 / 3)
  expect(h.highlightClipRatio).toBe(1 / 3)
})

test('median cut finds two equally represented chessboard colors', () => {
  const rgba = new Uint8ClampedArray(Array.from({ length: 64 }, (_, i) => i % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255]).flat())
  const { hsl, weights } = computePalette(rgba)
  expect(hsl.map(([h]) => h).sort((a, b) => a - b)).toEqual([0, 240])
  expect(weights).toEqual([0.5, 0.5])
  expect(computePalette(new Uint8ClampedArray([255, 0, 0, 0]))).toEqual({ hsl: [], weights: [] })
  expect(rgbToHsl(1, 0, 0)[1]).toBe(100)
})
