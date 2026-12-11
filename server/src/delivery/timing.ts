import type { LaresImPacing, LaresWebPacing } from '../contracts/lares-bot.js';
import type { Scene } from '../persona/scene.js';

export type Rng = () => number;

export function createSeededRandom(seed: number): Rng {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DeliveryState {
  energy: number;
}

export const BASE_DELAY_MS = 800;
export const PER_CHAR_MS = 60;
export const MIN_FIRST_DELAY_MS = 700;
export const JITTER_P = 0.35;
export const LOW_ENERGY_THRESHOLD = 30;
export const GAP_NORMAL_MS = 900;
export const GAP_LOW_ENERGY_MS = 1800;
export const MIN_BUBBLE_GAP_MS = 600;

export function visibleLength(text: string): number {
  return Array.from(text).length;
}

export function baseDelay(len: number): number {
  const n = Number.isFinite(len) ? Math.max(0, len) : 0;
  return BASE_DELAY_MS + n * PER_CHAR_MS;
}

export function gap(state: DeliveryState): number {
  return state.energy < LOW_ENERGY_THRESHOLD ? GAP_LOW_ENERGY_MS : GAP_NORMAL_MS;
}

export function jitter(x: number, p: number = JITTER_P, rng: Rng = Math.random): number {
  return x * (1 + (rng() * 2 - 1) * p);
}

export function rawDelayFor(
  index: number,
  len: number,
  state: DeliveryState,
  rng: Rng = Math.random,
  imPacing: LaresImPacing = 'human_delay',
): number {
  if (imPacing === 'instant') return index * 120;
  const x = baseDelay(len) + index * gap(state);
  return jitter(x, JITTER_P, rng);
}

export function clampDelays(rawDelays: number[], imPacing: LaresImPacing = 'human_delay'): number[] {
  if (rawDelays.length === 0) return [];
  if (imPacing === 'instant') return rawDelays.map((d) => Math.max(0, Math.round(d)));

  const out: number[] = [];
  for (let i = 0; i < rawDelays.length; i++) {
    const raw = Math.round(rawDelays[i]!);
    if (i === 0) {
      out.push(Math.max(MIN_FIRST_DELAY_MS, raw));
    } else {
      out.push(Math.max(out[i - 1]! + MIN_BUBBLE_GAP_MS, raw));
    }
  }
  return out;
}

/**
 * Web workbench fast rhythm:
 * - deliver / audit: 0ms (streams immediately)
 * - dm / group with fast_split: 400..650ms first bubble, +450..900ms cumulative offset
 */
export function computeWebDelays(
  lengths: number[],
  scene: Scene,
  webPacing: LaresWebPacing = 'fast_split',
  rng: Rng = Math.random,
): number[] {
  if (lengths.length === 0) return [];
  if (scene === 'deliver' || scene === 'audit' || webPacing === 'stream_deliver') {
    return lengths.map(() => 0);
  }
  const out: number[] = [];
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i] ?? 0;
    if (i === 0) {
      out.push(Math.round(400 + Math.min(250, len * 8) * (0.8 + rng() * 0.4)));
    } else {
      const step = Math.round(450 + Math.min(450, len * 14) * (0.8 + rng() * 0.4));
      out.push(out[i - 1]! + step);
    }
  }
  return out;
}
