// assistant.bot_appearance.v1：Bot 的角色外观与动作，由控制面存储，客户端只解析与渲染。
// 解析 fail-closed：哪个字段不认识就回退到那个字段的默认值，整体不认识就回到默认外观。

const rec = (raw: unknown): Record<string, unknown> => (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {})

export const BOT_HEADS = ['round', 'capsule', 'box', 'bean'] as const
export const BOT_TORSOS = ['capsule', 'box', 'pear'] as const
export const BOT_LIMBS = ['stub', 'long'] as const
export const BOT_EARS = ['none', 'cat', 'bear', 'antenna'] as const
export const BOT_TONES = ['matte', 'glossy', 'pastel'] as const
export const BOT_EYES = ['dots', 'arcs', 'bars', 'slashes', 'visor'] as const
export const BOT_MOUTHS = ['none', 'smile', 'line', 'o'] as const
export const BOT_ACCESSORIES = ['hat', 'cap', 'headset', 'glasses', 'scarf', 'backpack', 'badge'] as const
export const BOT_POSTURES = ['seated', 'standing'] as const
export const BOT_JOINTS = ['root', 'hips', 'torso', 'head', 'arm_l', 'arm_r', 'forearm_l', 'forearm_r', 'leg_l', 'leg_r'] as const
export const BOT_CHANNELS = ['rx', 'ry', 'rz', 'py'] as const
/** 内置动作；`static` 表示静止姿态（减少动效时也用它） */
export const BOT_PRESET_ACTIONS = ['breathe', 'type', 'hold_sign', 'wave', 'stretch', 'cheer', 'nap', 'think', 'walk', 'static'] as const
export const BOT_BINDING_STATES = ['idle', 'working', 'needs_you', 'blocked', 'done', 'celebrate'] as const
export const APPEARANCE_LIMITS = { maxBytes: 16 * 1024, accessories: 3, actions: 8, tracks: 12, keys: 16, nameChars: 24, durationMs: [300, 6000], size: [0.8, 1.2], proportion: [0.7, 1.3], rot: Math.PI, pos: 0.6 } as const

export type BotHead = (typeof BOT_HEADS)[number]
export type BotTorso = (typeof BOT_TORSOS)[number]
export type BotLimbs = (typeof BOT_LIMBS)[number]
export type BotEars = (typeof BOT_EARS)[number]
export type BotTone = (typeof BOT_TONES)[number]
export type BotEyes = (typeof BOT_EYES)[number]
export type BotMouth = (typeof BOT_MOUTHS)[number]
export type BotAccessory = (typeof BOT_ACCESSORIES)[number]
export type BotPosture = (typeof BOT_POSTURES)[number]
export type BotJoint = (typeof BOT_JOINTS)[number]
export type BotChannel = (typeof BOT_CHANNELS)[number]
export type BotPresetAction = (typeof BOT_PRESET_ACTIONS)[number]
export type BotBindingState = (typeof BOT_BINDING_STATES)[number]

/** 一条关键帧轨道：keys 为 [归一化时刻 0–1, 值]，按时刻升序 */
export interface BotActionTrack {
  joint: BotJoint
  channel: BotChannel
  keys: [number, number][]
}
export interface BotAction {
  id: string
  name: string
  duration_ms: number
  loop: boolean
  tracks: BotActionTrack[]
}
export interface BotAppearance {
  v: 1
  body: { head: BotHead; torso: BotTorso; limbs: BotLimbs; ears: BotEars; size: number; proportions: { head: number; torso: number; arm: number } }
  palette: { hue: number; accent_hue: number; tone: BotTone }
  face: { eyes: BotEyes; mouth: BotMouth }
  accessories: BotAccessory[]
  posture: BotPosture
  actions: BotAction[]
  /** 绑定值：内置动作、自定义动作 id，或导入模型自带片段 `clip:<name>` */
  bindings: Partial<Record<BotBindingState, string>>
  /** assistant.asset_upload.v1：用自己的 kind=model 成果（GLB）替换参数化身体 */
  model_ref?: string
  /** 关节 → GLB 骨骼名；没写的关节按常见命名自动映射 */
  model_rig?: Partial<Record<BotJoint, string>>
}

/** 默认绑定：没设置的状态用这些内置动作 */
export const DEFAULT_BINDINGS: Record<BotBindingState, BotPresetAction> = {
  idle: 'breathe',
  working: 'type',
  needs_you: 'hold_sign',
  blocked: 'think',
  done: 'wave',
  celebrate: 'cheer',
}

export const MODEL_LIMITS = { boneName: 64, clipName: 64, refPattern: /^art_[A-Za-z0-9_-]{1,64}$/ } as const
const CLIP_RE = /^clip:[^\u0000-\u001f]{1,64}$/

const EYES_BY_HUE: BotEyes[] = ['dots', 'arcs', 'bars', 'dots', 'slashes']

/** 没有外观的 Bot：由色相推导一个稳定的默认外观（与旧头像的眼型推导一致） */
export function defaultAppearance(hue = 210): BotAppearance {
  const h = ((Math.round(hue) % 360) + 360) % 360
  return {
    v: 1,
    body: { head: 'round', torso: 'capsule', limbs: 'stub', ears: 'none', size: 1, proportions: { head: 1, torso: 1, arm: 1 } },
    palette: { hue: h, accent_hue: (h + 150) % 360, tone: 'matte' },
    face: { eyes: EYES_BY_HUE[Math.floor(h / 72) % EYES_BY_HUE.length] ?? 'dots', mouth: 'none' },
    accessories: [],
    posture: 'seated',
    actions: [],
    bindings: {},
  }
}

const pick = <T extends readonly string[]>(list: T, v: unknown, fallback: T[number]): T[number] =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T[number]) : fallback
const clamp = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback
const hueOf = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? ((Math.round(v) % 360) + 360) % 360 : fallback)

function parseAction(raw: unknown): BotAction | null {
  const r = rec(raw)
  if (typeof r.id !== 'string' || !/^act_[a-z0-9_]{1,32}$/.test(r.id)) return null
  const L = APPEARANCE_LIMITS
  const tracks: BotActionTrack[] = []
  const seen = new Set<string>()
  for (const t of Array.isArray(r.tracks) ? r.tracks.slice(0, L.tracks) : []) {
    const tr = rec(t)
    if (!(BOT_JOINTS as readonly unknown[]).includes(tr.joint) || !(BOT_CHANNELS as readonly unknown[]).includes(tr.channel)) continue
    const key = `${tr.joint}.${tr.channel}`
    if (seen.has(key)) continue
    seen.add(key)
    const lim = tr.channel === 'py' ? L.pos : L.rot
    const keys = (Array.isArray(tr.keys) ? tr.keys.slice(0, L.keys) : [])
      .filter((k): k is [number, number] => Array.isArray(k) && k.length === 2 && typeof k[0] === 'number' && typeof k[1] === 'number' && Number.isFinite(k[0]) && Number.isFinite(k[1]))
      .map(([t0, v]) => [clamp(t0, 0, 1, 0), clamp(v, -lim, lim, 0)] as [number, number])
      .sort((a, b) => a[0] - b[0])
    if (keys.length) tracks.push({ joint: tr.joint as BotJoint, channel: tr.channel as BotChannel, keys })
  }
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, L.nameChars) : '未命名动作'
  return { id: r.id, name, duration_ms: Math.round(clamp(r.duration_ms, L.durationMs[0], L.durationMs[1], 1200)), loop: r.loop === true, tracks }
}

/** 解析控制面给的外观；不是 v1 对象时返回 undefined（调用方用 defaultAppearance） */
export function parseAppearance(raw: unknown, hue?: number): BotAppearance | undefined {
  const a = rec(raw)
  if (a.v !== 1) return undefined
  const d = defaultAppearance(hue)
  const body = rec(a.body)
  const prop = rec(body.proportions)
  const palette = rec(a.palette)
  const face = rec(a.face)
  const L = APPEARANCE_LIMITS
  const actions = (Array.isArray(a.actions) ? a.actions.slice(0, L.actions) : []).map(parseAction).filter((x): x is BotAction => Boolean(x))
  const ids = new Set(actions.map((x) => x.id))
  const modelRef = typeof a.model_ref === 'string' && MODEL_LIMITS.refPattern.test(a.model_ref) ? a.model_ref : undefined
  const bindings: BotAppearance['bindings'] = {}
  for (const [k, v] of Object.entries(rec(a.bindings))) {
    if (!(BOT_BINDING_STATES as readonly string[]).includes(k) || typeof v !== 'string') continue
    // clip: 绑定只对导入模型有意义（与控制面一致）
    if ((BOT_PRESET_ACTIONS as readonly string[]).includes(v) || ids.has(v) || (modelRef && CLIP_RE.test(v))) bindings[k as BotBindingState] = v
  }
  const rig: Partial<Record<BotJoint, string>> = {}
  if (modelRef) {
    for (const [k, v] of Object.entries(rec(a.model_rig))) {
      if ((BOT_JOINTS as readonly string[]).includes(k) && typeof v === 'string' && v.trim() && v.length <= MODEL_LIMITS.boneName) rig[k as BotJoint] = v
    }
  }
  return {
    v: 1,
    body: {
      head: pick(BOT_HEADS, body.head, d.body.head),
      torso: pick(BOT_TORSOS, body.torso, d.body.torso),
      limbs: pick(BOT_LIMBS, body.limbs, d.body.limbs),
      ears: pick(BOT_EARS, body.ears, d.body.ears),
      size: clamp(body.size, L.size[0], L.size[1], 1),
      proportions: {
        head: clamp(prop.head, L.proportion[0], L.proportion[1], 1),
        torso: clamp(prop.torso, L.proportion[0], L.proportion[1], 1),
        arm: clamp(prop.arm, L.proportion[0], L.proportion[1], 1),
      },
    },
    palette: { hue: hueOf(palette.hue, d.palette.hue), accent_hue: hueOf(palette.accent_hue, d.palette.accent_hue), tone: pick(BOT_TONES, palette.tone, d.palette.tone) },
    face: { eyes: pick(BOT_EYES, face.eyes, d.face.eyes), mouth: pick(BOT_MOUTHS, face.mouth, d.face.mouth) },
    accessories: [...new Set((Array.isArray(a.accessories) ? a.accessories : []).filter((x): x is BotAccessory => (BOT_ACCESSORIES as readonly unknown[]).includes(x)))].slice(0, L.accessories),
    posture: pick(BOT_POSTURES, a.posture, d.posture),
    actions,
    bindings,
    ...(modelRef ? { model_ref: modelRef, ...(Object.keys(rig).length ? { model_rig: rig } : {}) } : {}),
  }
}

/** 某状态最终播放哪个动作 id（自定义或内置）；找不到自定义动作时退回默认绑定 */
export function resolveBinding(appearance: BotAppearance | undefined, state: BotBindingState): string {
  const id = appearance?.bindings[state]
  if (id && ((BOT_PRESET_ACTIONS as readonly string[]).includes(id) || appearance?.actions.some((a) => a.id === id))) return id
  // 模型片段只在挂了模型时有效；渲染端找不到片段时自己退回默认动作
  if (id && appearance?.model_ref && CLIP_RE.test(id)) return id
  return DEFAULT_BINDINGS[state]
}
