/**
 * Media Studio — pure helpers (M7). No React, no DOM; shared by every viewer.
 */
import type { AudioTranscriptCue, MediaAnnotation, VideoCutSegment } from '@pa/contracts'

/**
 * The 6 top-level categories. `html` and `model3d` are contract categories but MUST NOT appear at the
 * top level — they live in the `Other` overflow bucket together with everything uncategorised.
 */
export const TOP_LEVEL_MEDIA_CATEGORIES = ['image', 'video', 'audio', 'pdf', 'table', 'svg'] as const
export type TopLevelMediaCategory = (typeof TOP_LEVEL_MEDIA_CATEGORIES)[number]

export const OTHER_BUCKET_ID = 'other' as const
export type MediaTabId = TopLevelMediaCategory | typeof OTHER_BUCKET_ID

/** Categories routed into the `Other` bucket. */
export const OTHER_BUCKET_CATEGORIES = ['html', 'model3d', 'other'] as const
export type OtherBucketCategory = (typeof OTHER_BUCKET_CATEGORIES)[number]

export type MediaItemCategory = TopLevelMediaCategory | OtherBucketCategory

export interface MediaItem {
  path: string
  name: string
  category: MediaItemCategory
  size_bytes: number
  mtime_ms: number
}

export const MEDIA_TAB_LABEL: Record<MediaTabId, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  table: '表格',
  svg: 'SVG',
  other: '其他',
}

export const MEDIA_TAB_HINT: Record<MediaTabId, string> = {
  image: '缩放 / 平移 / 棋盘格 / Before-After / 百分比标注',
  video: '±1 帧 / 倍速 / A-B 循环 / 抓帧 / 三段剪辑时间轴',
  audio: 'SVG 波形 / 可点击字幕联动',
  pdf: '分页阅读',
  table: '可筛选原生表格',
  svg: '源码信息 / viewBox / 预览',
  other: 'html · model3d 溢出桶',
}

/** Routes a server category to the tab that displays it. */
export function mediaTabOf(category: string): MediaTabId {
  return (TOP_LEVEL_MEDIA_CATEGORIES as readonly string[]).includes(category) ? (category as TopLevelMediaCategory) : OTHER_BUCKET_ID
}

export function groupMediaByTab(items: MediaItem[]): Record<MediaTabId, MediaItem[]> {
  const out: Record<MediaTabId, MediaItem[]> = {
    image: [],
    video: [],
    audio: [],
    pdf: [],
    table: [],
    svg: [],
    other: [],
  }
  for (const it of items) out[mediaTabOf(it.category)].push(it)
  return out
}

/** Ordered list of tabs to render: exactly the 6 top-level categories, then `Other` only when non-empty. */
export function orderedMediaTabs(items: MediaItem[]): Array<{ id: MediaTabId; count: number }> {
  const grouped = groupMediaByTab(items)
  const tabs: Array<{ id: MediaTabId; count: number }> = TOP_LEVEL_MEDIA_CATEGORIES.map((id) => ({ id, count: grouped[id].length }))
  if (grouped.other.length > 0) tabs.push({ id: OTHER_BUCKET_ID, count: grouped.other.length })
  return tabs
}

// ---------------------------------------------------------------------------
// Percentage-space annotation geometry (0..100 on both axes, relative to the media box).
// ---------------------------------------------------------------------------

export interface PctPoint {
  x: number
  y: number
}

export interface PixelBox {
  width: number
  height: number
}

export function clampPct(v: number): number {
  return Math.min(100, Math.max(0, Number.isFinite(v) ? v : 0))
}

export function roundPct(v: number, digits = 2): number {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

/** Pixel → percentage relative to the displayed media box. */
export function pixelToPct(px: number, py: number, box: PixelBox): PctPoint {
  if (box.width <= 0 || box.height <= 0) return { x: 0, y: 0 }
  return { x: roundPct(clampPct((px / box.width) * 100)), y: roundPct(clampPct((py / box.height) * 100)) }
}

/** Normalises a drag into a contract-valid `MediaAnnotation` (rect/arrow carry w/h in 0..100). */
export function annotationFromDrag(
  kind: MediaAnnotation['kind'],
  start: PctPoint,
  end: PctPoint,
  note: string,
  mediaRef: string,
  id: string,
): MediaAnnotation {
  if (kind === 'point') {
    return { id, media_ref: mediaRef, kind, x_pct: clampPct(start.x), y_pct: clampPct(start.y), note }
  }
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  const w = Math.abs(end.x - start.x)
  const h = Math.abs(end.y - start.y)
  return { id, media_ref: mediaRef, kind, x_pct: roundPct(x), y_pct: roundPct(y), w_pct: roundPct(w), h_pct: roundPct(h), note }
}

/** Validates that every coordinate is strictly within 0..100 (used before `@media` attach). */
export function isAnnotationInBounds(a: MediaAnnotation): boolean {
  const vals = [a.x_pct, a.y_pct, a.w_pct ?? 0, a.h_pct ?? 0]
  return vals.every((v) => v >= 0 && v <= 100)
}

/** Formats an annotation as the `@media` mention payload handed to the Agent composer. */
export function formatMediaMention(a: MediaAnnotation, mediaName: string): string {
  const at = a.kind === 'point' ? `@${a.x_pct}%,${a.y_pct}%` : `@${a.x_pct}%,${a.y_pct}% ${a.w_pct ?? 0}%×${a.h_pct ?? 0}%`
  return `@media ${mediaName} ${a.kind} ${at} — ${a.note}`
}

// ---------------------------------------------------------------------------
// Video helpers
// ---------------------------------------------------------------------------

export const FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60] as const

export function frameDurationSec(fps: number): number {
  return fps > 0 ? 1 / fps : 1 / 30
}

/** `±1f` step: snaps `t` to the nearest frame boundary and moves one frame in `dir`. */
export function stepOneFrame(t: number, fps: number, dir: -1 | 1): number {
  const fd = frameDurationSec(fps)
  const snapped = Math.round(t / fd) * fd
  return Math.max(0, snapped + dir * fd)
}

export function nearestFrameTime(t: number, fps: number): number {
  const fd = frameDurationSec(fps)
  return Math.round(t / fd) * fd
}

export function currentFrameIndex(t: number, fps: number): number {
  return Math.max(0, Math.round(t / frameDurationSec(fps)))
}

export function formatTimestamp(sec: number, withFrames?: { fps: number }): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  const base = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  if (!withFrames) return `${base}.${String(Math.floor((sec % 1) * 1000)).padStart(3, '0')}`
  return `${base}:${String(currentFrameIndex(sec % 1, withFrames.fps)).padStart(2, '0')}f`
}

export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const

export type CutDecision = VideoCutSegment['decision']

export const CUT_DECISION_META: Record<CutDecision, { label: string; tone: string; bar: string }> = {
  keep: { label: '保留', tone: 'text-success', bar: 'var(--bg-success)' },
  review: { label: '待审', tone: 'text-warning', bar: 'var(--bg-warning)' },
  cut: { label: '剪掉', tone: 'text-destructive', bar: 'var(--bg-destructive)' },
}

/** Maps a confidence (0..1) to a decision using the 3-zone Gemini Decision thresholds. */
export function decisionFromConfidence(confidence: number): CutDecision {
  if (confidence >= 0.75) return 'keep'
  if (confidence >= 0.4) return 'review'
  return 'cut'
}

// ---------------------------------------------------------------------------
// Audio helpers
// ---------------------------------------------------------------------------

/** Deterministic pseudo-waveform (no decoding) so the SVG preview is stable across renders. */
export function synthWaveform(seedText: string, bars: number, height: number): number[] {
  if (bars <= 0) return []
  let h = 2166136261
  for (let i = 0; i < seedText.length; i++) {
    h ^= seedText.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  const out: number[] = []
  for (let i = 0; i < bars; i++) {
    h ^= h << 13
    h >>>= 0
    h ^= h >>> 17
    h ^= h << 5
    h >>>= 0
    const noise = (h % 1000) / 1000
    const envelope = 0.55 + 0.45 * Math.sin((i / bars) * Math.PI * 2 + (h % 7))
    out.push(Math.max(0.06, Math.min(1, noise * envelope)))
  }
  void height
  return out
}

export function activeCueIndex(cues: AudioTranscriptCue[], t: number): number {
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]
    if (t >= c.start_sec && t < c.end_sec) return i
  }
  // Between cues: the last cue that ended before t, or -1
  let last = -1
  for (let i = 0; i < cues.length; i++) if (cues[i].end_sec <= t) last = i
  return last
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i + 1).toLowerCase() : ''
}

/** Lightweight CSV/TSV parser (quoted fields, escaped quotes) — enough for the table viewer. */
export function parseDelimited(text: string, delimiter: ',' | '\t' = ','): { headers: string[]; rows: string[][] } {
  const rows: string[][] = []
  let cur: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
      continue
    }
    if (ch === '"') {
      quoted = true
      continue
    }
    if (ch === delimiter) {
      cur.push(field)
      field = ''
      continue
    }
    if (ch === '\r') continue
    if (ch === '\n') {
      cur.push(field)
      rows.push(cur)
      cur = []
      field = ''
      continue
    }
    field += ch
  }
  if (field.length || cur.length) {
    cur.push(field)
    rows.push(cur)
  }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim().length > 0))
  const headers = (nonEmpty[0] ?? []).map((h, i) => h.trim() || `列 ${i + 1}`)
  return { headers, rows: nonEmpty.slice(1) }
}

/** Parses an SVG's `viewBox`, `width`, `height` and counts elements without executing anything. */
export function inspectSvg(source: string): { viewBox: string | null; width: string | null; height: string | null; elements: Record<string, number>; bytes: number; hasScript: boolean } {
  const tag = /<svg\b([^>]*)>/i.exec(source)
  const attrs = tag?.[1] ?? ''
  const vb = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? null
  const w = /\bwidth\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? null
  const h = /\bheight\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? null
  const elements: Record<string, number> = {}
  for (const m of source.matchAll(/<\s*([a-zA-Z][\w:-]*)/g)) {
    const name = m[1]!.toLowerCase()
    if (name === 'svg') continue
    elements[name] = (elements[name] ?? 0) + 1
  }
  return {
    viewBox: vb,
    width: w,
    height: h,
    elements,
    bytes: new TextEncoder().encode(source).length,
    hasScript: /<\s*script\b/i.test(source),
  }
}
