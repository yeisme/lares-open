/**
 * Media Studio `?mode=mock` fixtures (Lane D · items 9–10).
 *
 * Every asset is an inline data URL (SVG / Canvas-pixel / generated WAV / generated PDF / CSV / GLB /
 * a tiny real MP4) so all 6 top-level categories + the Other bucket render vividly with zero broken
 * URLs. Only used when the URL explicitly carries `?mode=mock`; Live Mode never reads this module.
 */
import type { AudioTranscriptCue, MediaAnnotation, VideoCutSegment } from '@pa/contracts'
import type { MediaItem } from './media-utils'

// 96×54 · 8 fps · 2 s · H.264 · silent — a real, decodable MP4 generated with ffmpeg (≈2.6 KB).
const MOCK_MP4_BASE64 = [
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAANjbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAA' +
  'AAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAA' +
  'Ao50cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAA' +
  'AAAAAAAAAAAAAABAAAAAAGAAAAA2AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAAAAABAAAAAAIGbWRpYQAAACBtZGhk' +
  'AAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABsW1p' +
  'bmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAXFzdGJsAAAAuXN0c2QA' +
  'AAAAAAAAAQAAAKlhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAGAANgBIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMiBsaWJ4' +
  'MjY0AAAAAAAAAAAAAAAAGP//AAAAL2F2Y0MBQsAK/+EAF2dCwAraGJ+bARAAAAMAEAAAAwEA8SJqAQAFaM4BhyAAAAAQcGFzcAAA' +
  'AAEAAAABAAAAFGJ0cnQAAAAAAAAbVAAAAAAAAAAYc3R0cwAAAAAAAAABAAAAEAAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxz' +
  'dHNjAAAAAAAAAAEAAAABAAAAEAAAAAEAAABUc3RzegAAAAAAAAAAAAAAEAAABCkAAAAXAAAAIAAAACsAAAA0AAAAKAAAACcAAABa' +
  'AAAAMAAAACoAAAAsAAAAMQAAACsAAAA8AAAAIAAAAC8AAAAUc3RjbwAAAAAAAAABAAADkwAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAA' +
  'IWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjMuMS4xMDIA' +
  'AAAIZnJlZQAABt1tZGF0AAACUgYF//9O3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4y' +
  'NjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRt' +
  'bCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTEgZGVibG9jaz0wOjE6MSBhbmFseXNlPTA6MCBtZT1kaWEgc3VibWU9MCBwc3k9MSBw' +
  'c3lfcmQ9MC40MDowLjAwIG1peGVkX3JlZj0wIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MCA4eDhkY3Q9MCBjcW09' +
  'MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0wIHRocmVhZHM9MiBsb29rYWhlYWRfdGhyZWFk' +
  'cz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWlu' +
  'ZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0xNiBrZXlpbnRfbWluPTkgc2NlbmVjdXQ9MCBpbnRyYV9yZWZy' +
  'ZXNoPTAgcmM9Y3JmIG1idHJlZT0wIGNyZj01MC4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRp' +
  'bz0xLjQwIGFxPTAAgAAAAc9liIQ6DGA6mANM//7lgUJVjl+IBYgDsm154MYCd9KPT8///4FAhAglBfCqg+B82Iynj/jMB6QaYCQx' +
  'AgW94kLGJCxGYD2gABACTBoAAgPxAze8SFiJCwGMBL5OPfy//AoFgiYAMGiH+AhUhkMvXwxgOtgEmf73+BgZgkAXPMPV3FAsYC9N' +
  'rLcLYDqaTP6/WoiohPu+nJuJ4WDOvPT08Laf4Cf1Np3l5f+C5juEm4H/cAkSAmdviQmcLOC4mmL5C7c/JO3JJ25+iax8j5Dq5h3V' +
  'zCzgFsxsjev76ZtzabQkLFEAERahWsEjbXRxbgOoFYMVkEpMJCxdbLK+X1ijfUBfAGDW49f/NubTaLANQaeN/QlaBIWKXQ3QthKB' +
  'f1f/by62DgAI7IFxiugYroiQsB1oajC+A9z72aoNH0ummJZCcGEyipaqXH5Y6thbAPfoxI8vfCm5+SbkwUl26XQ84GE58qeFiUVL' +
  'VSxThxTBgGIArffZwsOcLAXJC9Md/vfwYEaNARWoJbCQgPsCOCXsCCuYolwaKHT81Jg0jPLGKcQeMAANxAmzrk+wp9gL4HVJn7/v' +
  'eGDfEE1nvivAGr8gLNdABuCsQFg4CAOc1vAsZwLGAAAAE0GaIOhvUq/qlXqZPqmXqmXqVJ4AAAAcQZpAShvBHVTU0q9aVepk+Ci7' +
  'tI3fyZeqZesU8AAAACdBmmBaNy8Vz8N1yEEqjl1/8Ee98lXqZPgovLS85B0y9Sq+CPdqVJ4AAAAwQZqAahvBRqQg4vIRlEYrw3e8' +
  'y/7Z/4JN7mT4I95yDky8EeqrE58EmrBqVSXk3bqAAAAAJEGaoGobwR1WTEq9aQ+CS74slHwR3d5hMvP4s/jUufBJrUqMTwAAACNB' +
  'msBqG88olX5dLvnlP3Pn+HN3LQyv5cf1TLwR1s0hTfUqTwAAAFZBmuB6Xe63iD0Vr4Q4c8f1Ty4k04wTgABQ6P/gorJl3ulXgjve' +
  'ZFfgo3Jm9G0cit+GLx9lqLqsmX5DJt8Fs0IC8mRahcvDF1LSg1UXNTgI6Rd9d4vlgAAAACxBmwBaF8VwCBv3tv76mY1bTNdUq9TJ' +
  '8El3fTL1TLwRQ6/xu+Lyp8ElVyoqPAAAACZBmyBqG9Uq9TL+GLvfacyMsQmimv9cGXnlTm4d0f4KKqq6kwq54AAAAChBm0BqG8FG' +
  '93fMir1MoR7hG3qKwgs5fwJGw7XfqVGXqVPn6Vfow7oPAAAALUGbYGobz0q/SHZXqZMe4RsS1oQUd/wJGw7XfhytUioy1F/9SqfB' +
  'RVarWVFR4AAAACdBm4BqG9QDnx+ET+sMGEhIkfd+Bt9Hq3wR4utnwSa1KseCPUmcCo8AAAA4QZugahvDd3zIh3HV+P0QgiQHDn7f' +
  'gbfRHuGklOAgx7+QeH1fhuuoCJl+KoprwSVXKp8EdbNdKjwAAAAcQZvAahvXIr+CTe5krqVCw8EnUmFRV4I65wKjwAAAACtBm+Bq' +
  'G9RdfXJl4KL3rXIjLzyrOpd/w5VbMqOGDfL8XXw5vfSrH5Lx0ziP',
].join('')


// ---------------------------------------------------------------------------
// Image (inline SVG data URLs — crisp at any zoom)
// ---------------------------------------------------------------------------

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}`
}

/** Hero: a gradient landscape with a sun, mountains, and a labelled rect region (for annotations). */
const HERO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgb(30,58,138)"/><stop offset="1" stop-color="rgb(245,158,11)"/></linearGradient>
    <linearGradient id="m1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="rgb(55,65,81)"/><stop offset="1" stop-color="rgb(17,24,39)"/></linearGradient>
    <linearGradient id="m2" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="rgb(75,85,99)"/><stop offset="1" stop-color="rgb(31,41,55)"/></linearGradient>
  </defs>
  <rect width="800" height="500" fill="url(#sky)"/>
  <circle cx="600" cy="140" r="60" fill="rgb(254,243,199)"/>
  <polygon points="0,500 220,220 420,500" fill="url(#m1)"/>
  <polygon points="260,500 520,260 800,500" fill="url(#m2)"/>
  <rect x="0" y="420" width="800" height="80" fill="rgb(11,18,32)"/>
  <rect x="40" y="40" width="240" height="64" rx="8" fill="rgb(0,0,0)" fill-opacity="0.35"/>
  <text x="60" y="80" font-family="monospace" font-size="28" fill="rgb(255,255,255)">HERO · 800×500</text>
</svg>`

/** "Before" variant for the drag-compare slider: same composition, desaturated + no sun. */
const BEFORE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgb(156,163,175)"/><stop offset="1" stop-color="rgb(229,231,235)"/></linearGradient>
    <linearGradient id="m1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="rgb(107,114,128)"/><stop offset="1" stop-color="rgb(55,65,81)"/></linearGradient>
    <linearGradient id="m2" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="rgb(156,163,175)"/><stop offset="1" stop-color="rgb(75,85,99)"/></linearGradient>
  </defs>
  <rect width="800" height="500" fill="url(#sky)"/>
  <polygon points="0,500 220,220 420,500" fill="url(#m1)"/>
  <polygon points="260,500 520,260 800,500" fill="url(#m2)"/>
  <rect x="0" y="420" width="800" height="80" fill="rgb(31,41,55)"/>
  <rect x="40" y="40" width="240" height="64" rx="8" fill="rgb(0,0,0)" fill-opacity="0.25"/>
  <text x="60" y="80" font-family="monospace" font-size="28" fill="rgb(17,17,17)">BEFORE · raw</text>
</svg>`

/** Transparent logo (checkerboard shows through) — a crisp vector mark on no background. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
  <circle cx="200" cy="200" r="150" fill="none" stroke="rgb(59,130,246)" stroke-width="18"/>
  <path d="M130 250 L200 130 L270 250 Z" fill="rgb(245,158,11)"/>
  <rect x="175" y="220" width="50" height="50" rx="6" fill="rgb(16,185,129)"/>
  <text x="200" y="380" text-anchor="middle" font-family="monospace" font-size="22" fill="rgb(31,41,55)">transparent</text>
</svg>`

/** Pixel-art sprite (image-rendering: pixelated kicks in at zoom ≥ 3). */
const SPRITE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" shape-rendering="crispEdges">
  <rect width="16" height="16" fill="rgb(34,211,238)"/>
  <rect x="2" y="3" width="4" height="4" fill="rgb(15,23,42)"/><rect x="10" y="3" width="4" height="4" fill="rgb(15,23,42)"/>
  <rect x="3" y="9" width="10" height="3" fill="rgb(15,23,42)"/>
  <rect x="0" y="0" width="16" height="2" fill="rgb(8,145,178)"/>
</svg>`

// ---------------------------------------------------------------------------
// Audio: a deterministic 6-second WAV generated in code (sine sweep + beats) — a pure "Data" asset.
// ---------------------------------------------------------------------------

function makeWavDataUrl(durationSec = 6, sampleRate = 16000): string {
  const n = Math.floor(durationSec * sampleRate)
  const bytes = 44 + n * 2
  const buf = new ArrayBuffer(bytes)
  const v = new DataView(buf)
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i))
  }
  str(0, 'RIFF')
  v.setUint32(4, bytes - 8, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    // two "speakers": low tone for the first half, high tone for the second, with short pauses between cues
    const phase = t < 2.5 ? 0 : 1
    const f = phase === 0 ? 220 : 440
    const env = 0.5 + 0.5 * Math.sin(t * 9)
    const gate = (t % 1.25) < 0.15 ? 0.15 : 1
    const s = Math.sin(2 * Math.PI * f * t) * 0.35 * env * gate + Math.sin(2 * Math.PI * (f * 2) * t) * 0.05
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true)
  }
  let bin = ''
  const u8 = new Uint8Array(buf)
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000))
  return `data:audio/wav;base64,${btoa(bin)}`
}

// ---------------------------------------------------------------------------
// PDF: a minimal valid 1-page PDF generated in code (text + a box).
// ---------------------------------------------------------------------------

function makePdfDataUrl(): string {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null as unknown as string, // content stream (filled below)
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const stream = `BT /F1 24 Tf 72 720 Td (Lares Architecture Spec v7) Tj ET
BT /F1 12 Tf 72 690 Td (Mock PDF generated in code - 1 page, 612x792.) Tj ET
0.1 0.3 0.9 RG 2 w 72 560 468 100 re S
BT /F1 12 Tf 84 620 Td (Control plane: Bun + TypeScript + Drizzle / PGlite) Tj ET
BT /F1 12 Tf 84 600 Td (Node: Go lares-node, stdio NDJSON, zero listening ports) Tj ET
BT /F1 12 Tf 84 580 Td (Web: React 19 + Vite + Tailwind v4) Tj ET`
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return `data:application/pdf;base64,${btoa(pdf)}`
}

// ---------------------------------------------------------------------------
// Table (CSV), SVG file, HTML (source only), 3D model (minimal GLB built in code)
// ---------------------------------------------------------------------------

const METRICS_CSV = `week,commits,prs_merged,typecheck_s,test_s,flaky
2026-W49,118,14,41.2,312,2
2026-W50,142,19,38.7,298,1
2026-W51,97,11,44.1,355,4
2026-W52,163,23,35.9,276,0
`

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <path d="M0 0h24v24H0z" fill="currentColor"/>
  <circle cx="12" cy="12" r="6" fill="none" stroke="rgb(255,255,255)" stroke-width="2"/>
  <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="rgb(245,158,11)" stroke-width="2"/>
</svg>`

const PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Lares 预览</title>
  <style>body{font-family:system-ui;margin:2rem;color:rgb(17,24,39)}code{background:rgb(243,244,246);padding:2px 4px}</style>
</head>
<body>
  <h1>Lares 本地预览</h1>
  <p>此文件仅以<b>源码</b>形式展示，绝不会被执行。</p>
  <pre><code>const ok = true</code></pre>
  <script>console.log("never runs")</script>
</body>
</html>
`

/** Minimal valid GLB 2.0: 12-byte header + JSON chunk + an empty BIN chunk. Shown as a download in the Other bucket. */
function makeGlbDataUrl(): string {
  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'lares-mock' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Cube' }],
    meshes: [{ name: 'Cube', primitives: [{ attributes: { POSITION: 0 }, indices: 0, material: 0 }] }],
    materials: [{ name: 'Brand', pbrMetallicRoughness: { baseColorFactor: [0.23, 0.51, 0.96, 1], metallicFactor: 0.1, roughnessFactor: 0.6 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 96 }],
    buffers: [{ byteLength: 96 }],
  })
  const jsonPadded = json.padEnd(Math.ceil(json.length / 4) * 4, ' ')
  const enc = new TextEncoder()
  const jsonBytes = enc.encode(jsonPadded)
  const binBytes = new Uint8Array(96)
  const total = 12 + 8 + jsonBytes.length + 8 + binBytes.length
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true) // 'glTF'
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonBytes.length, true)
  dv.setUint32(16, 0x4e4f534a, true) // 'JSON'
  out.set(jsonBytes, 20)
  dv.setUint32(20 + jsonBytes.length, binBytes.length, true)
  dv.setUint32(24 + jsonBytes.length, 0x004e4942, true) // 'BIN\0'
  out.set(binBytes, 28 + jsonBytes.length)
  let bin = ''
  for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000))
  return `data:model/gltf-binary;base64,${btoa(bin)}`
}

// ---------------------------------------------------------------------------
// Fixture items + transcripts / cut segments / annotations
// ---------------------------------------------------------------------------

export const MEDIA_MOCK_ITEMS: MediaItem[] = [
  { path: 'assets/hero.svg', name: 'hero.svg', category: 'image', size_bytes: 1840, mtime_ms: 1700000000001 },
  { path: 'assets/hero-before.svg', name: 'hero-before.svg', category: 'image', size_bytes: 1560, mtime_ms: 1700000000000 },
  { path: 'assets/logo-transparent.svg', name: 'logo-transparent.svg', category: 'image', size_bytes: 620, mtime_ms: 1700000000002 },
  { path: 'assets/sprite-16.svg', name: 'sprite-16.svg', category: 'image', size_bytes: 410, mtime_ms: 1700000000003 },
  { path: 'demo/reel.mp4', name: 'reel.mp4', category: 'video', size_bytes: 2664, mtime_ms: 1700000000004 },
  { path: 'demo/voice.wav', name: 'voice.wav', category: 'audio', size_bytes: 192044, mtime_ms: 1700000000005 },
  { path: 'docs/spec.pdf', name: 'spec.pdf', category: 'pdf', size_bytes: 980, mtime_ms: 1700000000006 },
  { path: 'data/metrics.csv', name: 'metrics.csv', category: 'table', size_bytes: 220, mtime_ms: 1700000000007 },
  { path: 'assets/icon-24.svg', name: 'icon-24.svg', category: 'svg', size_bytes: 330, mtime_ms: 1700000000008 },
  { path: 'site/index.html', name: 'index.html', category: 'html', size_bytes: 520, mtime_ms: 1700000000009 },
  { path: 'assets/cube.glb', name: 'cube.glb', category: 'model3d', size_bytes: 640, mtime_ms: 1700000000010 },
]

/** Map from fixture path → inline data URL. */
export const MEDIA_MOCK_DATA: Record<string, string> = {
  'assets/hero.svg': svgDataUrl(HERO_SVG),
  'assets/hero-before.svg': svgDataUrl(BEFORE_SVG),
  'assets/logo-transparent.svg': svgDataUrl(LOGO_SVG),
  'assets/sprite-16.svg': svgDataUrl(SPRITE_SVG),
  'demo/reel.mp4': `data:video/mp4;base64,${MOCK_MP4_BASE64}`,
  'demo/voice.wav': makeWavDataUrl(),
  'docs/spec.pdf': makePdfDataUrl(),
  'data/metrics.csv': `data:text/csv;charset=utf-8,${encodeURIComponent(METRICS_CSV)}`,
  'assets/icon-24.svg': svgDataUrl(ICON_SVG),
  'site/index.html': `data:text/html;charset=utf-8,${encodeURIComponent(PAGE_HTML)}`,
  'assets/cube.glb': makeGlbDataUrl(),
}

/** Two speakers, 6 cues covering the 6 s WAV; the two-tone gate pattern lines up with the cue starts. */
export const MEDIA_MOCK_TRANSCRIPTS: Record<string, AudioTranscriptCue[]> = {
  'demo/voice.wav': [
    { id: 'c1', start_sec: 0, end_sec: 1.1, speaker: '产品', text: '我们先过一下本周的目标。' },
    { id: 'c2', start_sec: 1.25, end_sec: 2.4, speaker: '工程', text: '类型检查已经全绿，构建还差一点。' },
    { id: 'c3', start_sec: 2.5, end_sec: 3.65, speaker: '设计', text: '媒体工作台的对比滑杆需要默认开启。' },
    { id: 'c4', start_sec: 3.75, end_sec: 4.9, speaker: '产品', text: '好，那 Before/After 作为默认态。' },
    { id: 'c5', start_sec: 5, end_sec: 5.6, speaker: '工程', text: '收到，我来收尾。' },
    { id: 'c6', start_sec: 5.6, end_sec: 6, speaker: '设计', text: '辛苦。' },
  ],
}

/** Three Gemini Decision zones across the 2 s clip: keep / review / cut. */
export const MEDIA_MOCK_CUT_SEGMENTS: Record<string, VideoCutSegment[]> = {
  'demo/reel.mp4': [
    { id: 's1', label: '开场', start_sec: 0, end_sec: 0.75, decision: 'keep', confidence: 0.93 },
    { id: 's2', label: '中段', start_sec: 0.75, end_sec: 1.5, decision: 'review', confidence: 0.58 },
    { id: 's3', label: '片尾', start_sec: 1.5, end_sec: 2, decision: 'cut', confidence: 0.21 },
  ],
}

/** Pre-drawn percentage annotations on the hero (rect over the title, arrow to the sun, point at the peak). */
export const MEDIA_MOCK_ANNOTATIONS: MediaAnnotation[] = [
  { id: 'ma-rect', media_ref: 'hero.svg', kind: 'rect', x_pct: 5, y_pct: 8, w_pct: 30, h_pct: 13, note: '标题区域' },
  { id: 'ma-arrow', media_ref: 'hero.svg', kind: 'arrow', x_pct: 50, y_pct: 40, w_pct: 25, h_pct: -12, note: '指向太阳' },
  { id: 'ma-point', media_ref: 'hero.svg', kind: 'point', x_pct: 27.5, y_pct: 44, note: '山峰顶点' },
]

/** EXIF-like metadata strip for the hero image (real SVG has no EXIF; this is the mock's stand-in). */
export const MEDIA_MOCK_EXIF: Record<string, Array<[string, string]>> = {
  'hero.svg': [
    ['Format', 'SVG 1.1'],
    ['Dimensions', '800 × 500'],
    ['Color', 'sRGB'],
    ['Generator', 'lares-mock'],
    ['Software', 'Lanes D · Media Studio'],
  ],
}

/** Compare source: `hero.svg` ↔ `hero-before.svg` share a composition so the drag slider is meaningful. */
export const MEDIA_MOCK_COMPARE: Record<string, string> = {
  'assets/hero.svg': MEDIA_MOCK_DATA['assets/hero-before.svg']!,
}
