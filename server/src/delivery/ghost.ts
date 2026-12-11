import type { LaresRealismTier } from '../contracts/lares-bot.js';
import type { Scene } from '../persona/scene.js';
import type { DeliveryState, Rng } from './timing.js';

export type GhostReason = 'emoji' | 'ping' | 'low_energy' | 'chitchat';

export interface GhostContext {
  text: string;
  chatType: 'dm' | 'group';
  scene: Scene;
  state: DeliveryState;
  realismTier: LaresRealismTier;
  allowGhost: boolean;
  ghostRatePct?: number;
  mentionsBot?: boolean;
}

export const LOW_ENERGY_GHOST_THRESHOLD = 20;
export const GHOST_FOLLOWUP_POLICY = 'no_explain_no_apologize' as const;

const BASE_GHOST_RATE: Record<GhostReason, number> = {
  emoji: 0.35,
  ping: 0.35,
  low_energy: 0.3,
  chitchat: 0.3,
};

const PICTO = /\p{Extended_Pictographic}/u;
const PICTO_STRIP = /[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Component}]/gu;
const KAOMOJI = /^[\^_\-;:)(\[\]oO0>vV~～。.!！?？\s]+$/;
const PING_ONLY = /^(在吗|在么|在不在|在没|嗯+|哦+|噢+|喔+|呃+|嗐)[\s。.!！?？~～…，,、]*$/u;
const ASK_MARK =
  /[?？]|吗|什么|怎么|咋|为啥|为什么|啥|嘛|呢|哪|谁|多少|多久|几[点号次个天]|能不能|可不可以|是不是|要不要|帮|给|写|做|查|改|修|分析|实现|部署|解释|推荐|有没有/u;
const CHITCHAT_MAX_LEN = 16;

function isPureEmoji(text: string): boolean {
  const t = text.replace(/\s/g, '');
  if (!t || !PICTO.test(t)) return false;
  return /^[~～。.!！?？…]*$/.test(t.replace(PICTO_STRIP, ''));
}

function isPureKaomoji(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 8 && KAOMOJI.test(t) && /[\^;:)(]/.test(t);
}

function isPing(text: string): boolean {
  return PING_ONLY.test(text.trim());
}

function isChitchat(text: string): boolean {
  const t = text.trim();
  if (!t || Array.from(t).length > CHITCHAT_MAX_LEN) return false;
  return !ASK_MARK.test(t);
}

export function classifyGhostCandidate(ctx: GhostContext): GhostReason | null {
  if (ctx.realismTier === 'honest_partner') return null;
  if (!ctx.allowGhost) return null;
  if (ctx.chatType !== 'dm') return null;
  if (ctx.scene === 'deliver' || ctx.scene === 'audit') return null;

  const text = (ctx.text ?? '').trim();
  if (!text) return null;

  if (isPureEmoji(text) || isPureKaomoji(text)) return 'emoji';
  if (isPing(text)) return 'ping';
  if (ctx.state.energy < LOW_ENERGY_GHOST_THRESHOLD && !ctx.mentionsBot) return 'low_energy';
  if (isChitchat(text)) return 'chitchat';
  return null;
}

export function shouldGhost(ctx: GhostContext, rng: Rng = Math.random): { ghosted: boolean; reason?: GhostReason } {
  const reason = classifyGhostCandidate(ctx);
  if (!reason) return { ghosted: false };
  const scale = ctx.ghostRatePct !== undefined ? Math.max(0, Math.min(15, ctx.ghostRatePct)) / 8 : 1;
  const prob = Math.min(0.6, BASE_GHOST_RATE[reason] * scale);
  if (rng() < prob) return { ghosted: true, reason };
  return { ghosted: false };
}
