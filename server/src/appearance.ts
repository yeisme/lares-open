// assistant.bot_appearance.v1：Bot 的角色外观与动作。只收枚举 id、有界数字和有界关键帧；
// 任何越界、未知枚举或超长都整体拒绝（400），不做部分接受。客户端解析器另有 fail-closed 回退。
import {ControlPlaneApiError} from './errors.js';

export const APPEARANCE_MAX_BYTES = 16 * 1024;
export const HEADS = ['round', 'capsule', 'box', 'bean'] as const;
export const TORSOS = ['capsule', 'box', 'pear'] as const;
export const LIMBS = ['stub', 'long'] as const;
export const EARS = ['none', 'cat', 'bear', 'antenna'] as const;
export const TONES = ['matte', 'glossy', 'pastel'] as const;
export const EYES = ['dots', 'arcs', 'bars', 'slashes', 'visor'] as const;
export const MOUTHS = ['none', 'smile', 'line', 'o'] as const;
export const ACCESSORIES = ['hat', 'cap', 'headset', 'glasses', 'scarf', 'backpack', 'badge'] as const;
export const POSTURES = ['seated', 'standing'] as const;
export const JOINTS = ['root', 'hips', 'torso', 'head', 'arm_l', 'arm_r', 'forearm_l', 'forearm_r', 'leg_l', 'leg_r'] as const;
export const CHANNELS = ['rx', 'ry', 'rz', 'py'] as const;
export const PRESET_ACTIONS = ['breathe', 'type', 'hold_sign', 'wave', 'stretch', 'cheer', 'nap', 'think', 'walk', 'static'] as const;
export const BINDING_STATES = ['idle', 'working', 'needs_you', 'blocked', 'done', 'celebrate'] as const;
/** 旋转通道上限（弧度）与位移通道上限（单位长度） */
export const ROT_LIMIT = Math.PI;
export const POS_LIMIT = 0.6;

export type BotAction = {id: string; name: string; duration_ms: number; loop: boolean; tracks: {joint: string; channel: string; keys: [number, number][]}[]};
export type BotAppearance = {
  v: 1;
  body: {head: string; torso: string; limbs: string; ears: string; size: number; proportions: {head: number; torso: number; arm: number}};
  palette: {hue: number; accent_hue: number; tone: string};
  face: {eyes: string; mouth: string};
  accessories: string[];
  posture: string;
  actions: BotAction[];
  bindings: Partial<Record<(typeof BINDING_STATES)[number], string>>;
  /** assistant.asset_upload.v1：自己的 kind=model 成果；归属与类型由 ControlPlane 校验 */
  model_ref?: string;
  /** 关节 → GLB 骨骼名 */
  model_rig?: Partial<Record<(typeof JOINTS)[number], string>>;
};
export const MODEL_REF_RE = /^art_[A-Za-z0-9_-]{1,64}$/;
const CLIP_RE = /^clip:[^\u0000-\u001f]{1,64}$/;

const bad = (msg: string): never => {
  throw new ControlPlaneApiError(400, 'invalid_argument', `appearance: ${msg}`);
};
const rec = (v: unknown, at: string): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${at} must be an object`);
const oneOf = <T extends readonly string[]>(list: T, v: unknown, at: string, fallback?: T[number]): T[number] => {
  if (v === undefined && fallback !== undefined) return fallback;
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? v : bad(`${at} must be one of ${list.join('|')}`);
};
const num = (v: unknown, lo: number, hi: number, at: string, fallback?: number): number => {
  if (v === undefined && fallback !== undefined) return fallback;
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : bad(`${at} must be a number in [${lo}, ${hi}]`);
};
const hue = (v: unknown, at: string) => Math.round(num(v, 0, 359, at));

/** 校验并规范化；返回可直接存的对象（多余字段丢弃） */
export function validateAppearance(raw: unknown): BotAppearance {
  if (JSON.stringify(raw ?? null).length > APPEARANCE_MAX_BYTES) bad(`must be at most ${APPEARANCE_MAX_BYTES} bytes`);
  const a = rec(raw, 'appearance');
  if (a.v !== 1) bad('v must be 1');
  const body = rec(a.body, 'body');
  const prop = body.proportions === undefined ? {} : rec(body.proportions, 'body.proportions');
  const palette = rec(a.palette, 'palette');
  const face = rec(a.face, 'face');
  const acc = a.accessories === undefined ? [] : Array.isArray(a.accessories) ? a.accessories : bad('accessories must be an array');
  if (acc.length > 3) bad('at most 3 accessories');
  const accessories = [...new Set(acc.map((x, i) => oneOf(ACCESSORIES, x, `accessories[${i}]`)))];
  const rawActions = a.actions === undefined ? [] : Array.isArray(a.actions) ? a.actions : bad('actions must be an array');
  if (rawActions.length > 8) bad('at most 8 actions');
  const ids = new Set<string>();
  const actions = rawActions.map((x, i): BotAction => {
    const r = rec(x, `actions[${i}]`);
    const id = typeof r.id === 'string' && /^act_[a-z0-9_]{1,32}$/.test(r.id) ? r.id : bad(`actions[${i}].id must match act_[a-z0-9_]{1,32}`);
    if (ids.has(id) || (PRESET_ACTIONS as readonly string[]).includes(id)) bad(`actions[${i}].id is duplicated`);
    ids.add(id);
    const name = typeof r.name === 'string' && r.name.trim() && r.name.trim().length <= 24 ? r.name.trim() : bad(`actions[${i}].name must be 1-24 characters`);
    const tracksRaw = Array.isArray(r.tracks) ? r.tracks : bad(`actions[${i}].tracks must be an array`);
    if (tracksRaw.length > 12) bad(`actions[${i}] has more than 12 tracks`);
    const seen = new Set<string>();
    const tracks = tracksRaw.map((t, j) => {
      const tr = rec(t, `actions[${i}].tracks[${j}]`);
      const joint = oneOf(JOINTS, tr.joint, `actions[${i}].tracks[${j}].joint`);
      const channel = oneOf(CHANNELS, tr.channel, `actions[${i}].tracks[${j}].channel`);
      if (seen.has(`${joint}.${channel}`)) bad(`actions[${i}] repeats track ${joint}.${channel}`);
      seen.add(`${joint}.${channel}`);
      const keysRaw = Array.isArray(tr.keys) ? tr.keys : bad(`actions[${i}].tracks[${j}].keys must be an array`);
      if (keysRaw.length < 1 || keysRaw.length > 16) bad(`actions[${i}].tracks[${j}] must have 1-16 keys`);
      const lim = channel === 'py' ? POS_LIMIT : ROT_LIMIT;
      const keys = keysRaw.map((k, n): [number, number] => {
        if (!Array.isArray(k) || k.length !== 2) bad(`actions[${i}].tracks[${j}].keys[${n}] must be [t, value]`);
        const kk = k as unknown[];
        return [num(kk[0], 0, 1, `key t`), num(kk[1], -lim, lim, `key value`)];
      });
      keys.sort((p, q) => p[0] - q[0]);
      return {joint, channel, keys};
    });
    return {id, name, duration_ms: Math.round(num(r.duration_ms, 300, 6000, `actions[${i}].duration_ms`)), loop: r.loop === true, tracks};
  });
  let modelRef: string | undefined;
  if (a.model_ref !== undefined && a.model_ref !== null) {
    if (typeof a.model_ref !== 'string' || !MODEL_REF_RE.test(a.model_ref)) bad('model_ref must be an artifact ref');
    modelRef = a.model_ref as string;
  }
  const rig: NonNullable<BotAppearance['model_rig']> = {};
  if (a.model_rig !== undefined && a.model_rig !== null) {
    if (!modelRef) bad('model_rig requires model_ref');
    for (const [k, v] of Object.entries(rec(a.model_rig, 'model_rig'))) {
      const joint = oneOf(JOINTS, k, 'model_rig key');
      if (typeof v !== 'string' || !v.trim() || v.length > 64) bad(`model_rig.${k} must be a bone name of 1-64 characters`);
      rig[joint] = v as string;
    }
  }
  const bindingsRaw = a.bindings === undefined ? {} : rec(a.bindings, 'bindings');
  const bindings: BotAppearance['bindings'] = {};
  for (const [k, v] of Object.entries(bindingsRaw)) {
    const state = oneOf(BINDING_STATES, k, `bindings key`);
    const ok = typeof v === 'string' && ((PRESET_ACTIONS as readonly string[]).includes(v) || ids.has(v) || (modelRef !== undefined && CLIP_RE.test(v)));
    if (!ok) bad(`bindings.${k} must name a preset, own action, or clip:<name> of the bound model`);
    bindings[state] = v as string;
  }
  return {
    v: 1,
    body: {
      head: oneOf(HEADS, body.head, 'body.head'),
      torso: oneOf(TORSOS, body.torso, 'body.torso'),
      limbs: oneOf(LIMBS, body.limbs, 'body.limbs', 'stub'),
      ears: oneOf(EARS, body.ears, 'body.ears', 'none'),
      size: num(body.size, 0.8, 1.2, 'body.size', 1),
      proportions: {
        head: num(prop.head, 0.7, 1.3, 'proportions.head', 1),
        torso: num(prop.torso, 0.7, 1.3, 'proportions.torso', 1),
        arm: num(prop.arm, 0.7, 1.3, 'proportions.arm', 1),
      },
    },
    palette: {hue: hue(palette.hue, 'palette.hue'), accent_hue: hue(palette.accent_hue, 'palette.accent_hue'), tone: oneOf(TONES, palette.tone, 'palette.tone', 'matte')},
    face: {eyes: oneOf(EYES, face.eyes, 'face.eyes'), mouth: oneOf(MOUTHS, face.mouth, 'face.mouth', 'none')},
    accessories,
    posture: oneOf(POSTURES, a.posture, 'posture', 'seated'),
    actions,
    bindings,
    ...(modelRef ? {model_ref: modelRef, ...(Object.keys(rig).length ? {model_rig: rig} : {})} : {}),
  };
}
