import type { LaresRealismTier } from '../contracts/lares-bot.js';
import type { Scene } from '../persona/scene.js';
import type { Rng } from './timing.js';

export const RETRACT_RATE = 0.03;
export const RETRACT_MIN_MS = 1500;
export const RETRACT_MAX_MS = 2500;
export const RETRACT_FOLLOWUP_MS = 1000;
export const RETRACT_MIN_LEN = 6;
export const RETRACT_SHORTEN_MAX = 24;

export interface RetractContext {
  chatType: 'dm' | 'group';
  scene: Scene;
  text: string;
  realismTier: LaresRealismTier;
  allowRetract: boolean;
  retractRatePct?: number;
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

function firstSentence(text: string): string {
  const match = /^[^。！？!?…\n]*[。！？!?…]?/u.exec(text);
  return (match?.[0] ?? text).trim();
}

export function shortenForRetract(text: string, maxLen: number = RETRACT_SHORTEN_MAX): string | null {
  const clean = (text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return null;

  let candidate = firstSentence(clean);
  if (candidate === clean) {
    const cut = Math.max(...['，', ',', '、', '；', ';', '：', ':', '—'].map((p) => candidate.indexOf(p)));
    if (cut > 0) candidate = candidate.slice(0, cut).trim();
  }

  if (codePointLength(candidate) > maxLen) {
    const window = Array.from(candidate).slice(0, maxLen).join('');
    const cut = Math.max(...['，', ',', '、', '—', '：', ':'].map((p) => window.lastIndexOf(p)));
    candidate = cut > 0 ? window.slice(0, cut).trim() : `${Array.from(window).slice(0, maxLen - 1).join('').trim()}…`;
  }

  candidate = candidate.trim();
  if (!candidate || candidate === clean) return null;
  return candidate;
}

export function canRetract(ctx: RetractContext): boolean {
  if (ctx.realismTier === 'honest_partner') return false;
  if (!ctx.allowRetract) return false;
  if (ctx.chatType !== 'dm') return false;
  if (ctx.scene === 'deliver' || ctx.scene === 'audit') return false;
  const clean = (ctx.text ?? '').trim();
  if (codePointLength(clean) < RETRACT_MIN_LEN) return false;
  return shortenForRetract(clean) !== null;
}

export function shouldRetract(ctx: RetractContext, rng: Rng = Math.random): boolean {
  if (!canRetract(ctx)) return false;
  const rate = ctx.retractRatePct !== undefined ? Math.max(0, Math.min(10, ctx.retractRatePct)) / 100 : RETRACT_RATE;
  return rng() < rate;
}

export function retractAfterMs(rng: Rng = Math.random): number {
  return Math.round(RETRACT_MIN_MS + rng() * (RETRACT_MAX_MS - RETRACT_MIN_MS));
}
