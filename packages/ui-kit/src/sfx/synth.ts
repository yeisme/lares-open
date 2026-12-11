/**
 * 合成音效：五个短音（发送、回复、完成、需要你、出错）加驾驶舱三个微声（交接、合并、卡住），全部由 WebAudio 缓冲现场计算，不加载任何音频文件。
 * 音色：小木琴式（正弦泛音 + 指数包络 + 一点点种子噪声的敲击声），音高取 E 大调五声音阶。
 * 采样生成是纯函数（renderSound），同名同采样率结果逐样本相同，方便单测。
 */
export type SoundName = 'send' | 'reply' | 'done' | 'attention' | 'error' | 'handoff' | 'merge' | 'stuck'
export const SOUND_NAMES: readonly SoundName[] = ['send', 'reply', 'done', 'attention', 'error', 'handoff', 'merge', 'stuck']

/** E 大调五声音阶（E F# G# B C#），Hz */
export const PENTATONIC = { E4: 329.63, Fs4: 369.99, Gs4: 415.3, B4: 493.88, Cs5: 554.37, E5: 659.25, Fs5: 739.99, Gs5: 830.61, B5: 987.77, Cs6: 1108.73, E6: 1318.51 } as const

type Note = { f: number; at: number; dur: number; gain: number }

const SOUNDS: Record<SoundName, Note[]> = {
  send: [{ f: PENTATONIC.Gs5, at: 0, dur: 0.16, gain: 0.7 }],
  reply: [
    { f: PENTATONIC.E5, at: 0, dur: 0.16, gain: 0.6 },
    { f: PENTATONIC.B5, at: 0.09, dur: 0.22, gain: 0.7 },
  ],
  done: [
    { f: PENTATONIC.E5, at: 0, dur: 0.18, gain: 0.6 },
    { f: PENTATONIC.Gs5, at: 0.09, dur: 0.18, gain: 0.65 },
    { f: PENTATONIC.B5, at: 0.18, dur: 0.3, gain: 0.75 },
  ],
  attention: [
    { f: PENTATONIC.B5, at: 0, dur: 0.16, gain: 0.7 },
    { f: PENTATONIC.B5, at: 0.18, dur: 0.24, gain: 0.7 },
  ],
  error: [
    { f: PENTATONIC.E5, at: 0, dur: 0.18, gain: 0.6 },
    { f: PENTATONIC.B4, at: 0.12, dur: 0.3, gain: 0.7 },
  ],
  // 驾驶舱微声场：交接 = 低频轻脉冲，合并 = 清脆泛音，卡住 = 低沉的两下
  handoff: [{ f: PENTATONIC.E4, at: 0, dur: 0.14, gain: 0.45 }],
  merge: [
    { f: PENTATONIC.B5, at: 0, dur: 0.12, gain: 0.5 },
    { f: PENTATONIC.E6, at: 0.06, dur: 0.26, gain: 0.6 },
  ],
  stuck: [
    { f: PENTATONIC.Gs4, at: 0, dur: 0.2, gain: 0.5 },
    { f: PENTATONIC.E4, at: 0.26, dur: 0.3, gain: 0.5 },
  ],
}

/** 木琴泛音比与各自衰减速度（高次泛音衰减更快） */
const PARTIALS: ReadonlyArray<{ ratio: number; amp: number; decay: number }> = [
  { ratio: 1, amp: 1, decay: 1 },
  { ratio: 3.9, amp: 0.32, decay: 2.2 },
  { ratio: 9.2, amp: 0.1, decay: 4 },
]

/** mulberry32：小而确定的种子随机数 */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const seedOf = (name: string) => [...name].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7)

const PEAK = 0.8
/** 总长上限（秒）：给末尾衰减留尾巴 */
const TAIL = 0.12

export function soundDuration(name: SoundName): number {
  return Math.max(...SOUNDS[name].map((n) => n.at + n.dur)) + TAIL
}

/** 纯函数：渲染一个音效为单声道 Float32 采样；峰值被限制在 0.8 以内 */
export function renderSound(name: SoundName, sampleRate = 44100): Float32Array {
  const notes = SOUNDS[name]
  const out = new Float32Array(Math.ceil(soundDuration(name) * sampleRate))
  const rand = rng(seedOf(name))
  for (const note of notes) {
    const start = Math.floor(note.at * sampleRate)
    const len = Math.min(out.length - start, Math.floor((note.dur + TAIL) * sampleRate))
    const attack = Math.max(1, Math.floor(0.002 * sampleRate))
    for (let i = 0; i < len; i += 1) {
      const t = i / sampleRate
      let v = 0
      for (const p of PARTIALS) v += p.amp * Math.sin(2 * Math.PI * note.f * p.ratio * t) * Math.exp((-t * 9 * p.decay) / (note.dur * 4))
      // 敲击声：前 6ms 的种子噪声
      if (t < 0.006) v += (rand() * 2 - 1) * 0.25 * (1 - t / 0.006)
      // 起音淡入避免爆音；末尾线性收尾到 0
      const fadeIn = Math.min(1, (i + 1) / attack)
      const fadeOut = Math.min(1, (len - i) / Math.floor(0.01 * sampleRate))
      out[start + i] = (out[start + i] ?? 0) + v * note.gain * fadeIn * fadeOut
    }
  }
  let peak = 0
  for (const x of out) peak = Math.max(peak, Math.abs(x))
  // 归一到 0.8：各音效响度接近，且不削波
  if (peak > 0) for (let i = 0; i < out.length; i += 1) out[i] = out[i]! * (PEAK / peak)
  return out
}

let enabled = false
let ctx: AudioContext | null = null

/** 偏好 sounds（默认关）；由 WorkbenchContext 同步。关闭即静音 */
export function setSynthSoundsEnabled(on: boolean): void {
  enabled = on
}
export function synthSoundsEnabled(): boolean {
  return enabled
}

/**
 * 触感：只在触屏（pointer: coarse）且浏览器支持 navigator.vibrate 时给一下 8ms 短震；
 * 与音效共用 `sounds` 偏好开关（默认关），不另设存储键。
 */
export function haptic(kind: 'send' | 'done' = 'send'): boolean {
  if (!enabled || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !window.matchMedia('(pointer: coarse)').matches) return false
  try {
    return navigator.vibrate(kind === 'done' ? [8, 40, 8] : 8)
  } catch {
    return false
  }
}

/** 未开启、无 WebAudio 或被浏览器自动播放策略拦下时静默返回；不抛错 */
export function playSound(name: SoundName): void {
  if (!enabled) return
  if (name === 'done') haptic('done')
  try {
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext
    if (!Ctor) return
    ctx ??= new Ctor()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    const samples = renderSound(name, ctx.sampleRate)
    const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate)
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
    const src = ctx.createBufferSource()
    const gain = ctx.createGain()
    gain.gain.value = 0.35
    src.buffer = buf
    src.connect(gain).connect(ctx.destination)
    src.start()
  } catch {
    /* 音效是锦上添花，失败不影响任何流程 */
  }
}
