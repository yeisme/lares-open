export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

export function cycleSpeed(current: number, dir: 1 | -1 = 1): number {
  const i = PLAYBACK_SPEEDS.findIndex((s) => s >= current)
  const at = i === -1 ? PLAYBACK_SPEEDS.length - 1 : i
  const next = Math.min(PLAYBACK_SPEEDS.length - 1, Math.max(0, at + dir))
  return PLAYBACK_SPEEDS[next]!
}

/** 点倍速按钮：依次切到下一档，到顶回到最慢一档。 */
export function cycleSpeedWrap(current: number): number {
  const last = PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1]!
  return current >= last ? PLAYBACK_SPEEDS[0]! : cycleSpeed(current, 1)
}

export function clampVolume(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1
}

export function clampSeek(ms: number, totalMs: number): number {
  const max = totalMs > 0 ? totalMs : Number.MAX_SAFE_INTEGER
  return Math.min(max, Math.max(0, ms))
}

export type PlayerKeyAction =
  | { type: 'toggle' }
  | { type: 'seek'; deltaMs: number }
  | { type: 'volume'; delta: number }
  | { type: 'mute' }
  | { type: 'loop' }
  | { type: 'speed'; dir: 1 | -1 }
  | { type: 'fullscreen' }
  | { type: 'pip' }
  | { type: 'prev' }
  | { type: 'next' }

/** 播放器快捷键：空格播放 / 方向键快进快退 / M 静音 / L 循环 / ,. 调速 / F 全屏 / P 画中画 / N·B 下一个·上一个 */
export function playerKeyAction(e: { key: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }): PlayerKeyAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  const big = e.shiftKey ? 2 : 1
  switch (e.key) {
    case ' ':
    case 'k':
      return { type: 'toggle' }
    case 'ArrowRight':
      return { type: 'seek', deltaMs: 5000 * big }
    case 'ArrowLeft':
      return { type: 'seek', deltaMs: -5000 * big }
    case 'ArrowUp':
      return { type: 'volume', delta: 0.1 }
    case 'ArrowDown':
      return { type: 'volume', delta: -0.1 }
    case 'm':
      return { type: 'mute' }
    case 'l':
      return { type: 'loop' }
    case '.':
    case '>':
      return { type: 'speed', dir: 1 }
    case ',':
    case '<':
      return { type: 'speed', dir: -1 }
    case 'f':
      return { type: 'fullscreen' }
    case 'p':
      return { type: 'pip' }
    case 'n':
      return { type: 'next' }
    case 'b':
      return { type: 'prev' }
    default:
      return null
  }
}

/** 播放列表：只取可播放的音视频，保持列表顺序；到头回环由 wrap 决定。 */
export function playableRefs<T extends { kind: string }>(items: T[]): T[] {
  return items.filter((i) => i.kind === 'audio' || i.kind === 'video')
}

export function stepPlaylist(index: number, count: number, dir: 1 | -1, wrap = false): number | null {
  if (count <= 0 || index < 0) return null
  const n = index + dir
  if (n >= 0 && n < count) return n
  return wrap ? (n + count) % count : null
}
