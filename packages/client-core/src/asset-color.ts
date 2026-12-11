import type { DominantHsl } from '@pa/contracts'

export interface AssetHistogram {
  bins: 64
  r: Uint32Array
  g: Uint32Array
  b: Uint32Array
  luma: Uint32Array
  total: number
  shadowClipRatio: number
  highlightClipRatio: number
}
export function computeHistogram(rgba: Uint8ClampedArray, stride = 1): AssetHistogram {
  const r = new Uint32Array(64)
  const g = new Uint32Array(64)
  const b = new Uint32Array(64)
  const luma = new Uint32Array(64)
  const step = 4 * (Number.isFinite(stride) ? Math.max(1, Math.floor(stride)) : 1)
  let total = 0
  let shadows = 0
  let highlights = 0
  for (let i = 0; i + 3 < rgba.length; i += step) {
    if (rgba[i + 3] < 128) continue
    const light = Math.round(0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2])
    r[rgba[i] >> 2] += 1
    g[rgba[i + 1] >> 2] += 1
    b[rgba[i + 2] >> 2] += 1
    luma[light >> 2] += 1
    total += 1
    if (light <= 2) shadows += 1
    if (light >= 253) highlights += 1
  }
  return { bins: 64, r, g, b, luma, total, shadowClipRatio: shadows / (total || 1), highlightClipRatio: highlights / (total || 1) }
}

export function rgbToHsl(red: number, green: number, blue: number): DominantHsl {
  const r = red / 255
  const g = green / 255
  const b = blue / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const light = (max + min) / 2
  const delta = max - min
  if (delta === 0) return [0, 0, light * 100]
  const hue = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta
  const saturation = delta / (1 - Math.abs(2 * light - 1)) * 100
  return [(hue * 60 + 360) % 360, Math.min(100, saturation), light * 100]
}

type Pixel = [number, number, number]
function widestChannel(pixels: Pixel[]): { channel: number; range: number } {
  const low = [255, 255, 255]
  const high = [0, 0, 0]
  for (const pixel of pixels) {
    for (let i = 0; i < 3; i += 1) {
      low[i] = Math.min(low[i], pixel[i])
      high[i] = Math.max(high[i], pixel[i])
    }
  }
  const ranges = high.map((max, i) => max - low[i])
  const range = Math.max(...ranges)
  return { channel: ranges.indexOf(range), range }
}
export function computePalette(rgba: Uint8ClampedArray, k = 5): { hsl: DominantHsl[]; weights: number[] } {
  const pixels: Pixel[] = []
  const step = 4 * Math.max(1, Math.ceil(rgba.length / (4 * 16_384)))
  for (let i = 0; i + 3 < rgba.length; i += step) {
    if (rgba[i + 3] >= 128) pixels.push([rgba[i], rgba[i + 1], rgba[i + 2]])
  }
  if (!pixels.length) return { hsl: [], weights: [] }
  const boxes = [{ pixels, ...widestChannel(pixels) }]
  const count = Number.isFinite(k) ? Math.min(5, Math.max(1, Math.floor(k))) : 5
  while (boxes.length < count) {
    boxes.sort((a, b) => b.range - a.range || b.pixels.length - a.pixels.length)
    const box = boxes[0]
    if (box.range === 0) break
    box.pixels.sort((a, b) => a[box.channel] - b[box.channel])
    const middle = Math.floor(box.pixels.length / 2)
    const halves = [box.pixels.slice(0, middle), box.pixels.slice(middle)]
    boxes.splice(0, 1, ...halves.map((half) => ({ pixels: half, ...widestChannel(half) })))
  }
  const merged: { hsl: DominantHsl; population: number }[] = []
  for (const box of boxes.sort((a, b) => b.pixels.length - a.pixels.length)) {
    const sum = [0, 0, 0]
    for (const pixel of box.pixels) for (let i = 0; i < 3; i += 1) sum[i] += pixel[i]
    const population = box.pixels.length
    const hsl = rgbToHsl(sum[0] / population, sum[1] / population, sum[2] / population)
    const similar = merged.find((swatch) => {
      const hueDelta = Math.abs(swatch.hsl[0] - hsl[0])
      return Math.min(hueDelta, 360 - hueDelta) < 8 && Math.abs(swatch.hsl[1] - hsl[1]) < 6 && Math.abs(swatch.hsl[2] - hsl[2]) < 6
    })
    if (similar) similar.population += population
    else merged.push({ hsl, population })
  }
  merged.sort((a, b) => b.population - a.population)
  return { hsl: merged.map((swatch) => swatch.hsl), weights: merged.map((swatch) => swatch.population / pixels.length) }
}
