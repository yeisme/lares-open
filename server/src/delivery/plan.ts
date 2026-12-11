import type { LaresDeliveryMechanism, LaresRealismTier } from '../contracts/lares-bot.js';
import type { Scene } from '../persona/scene.js';
import { shouldGhost, type GhostReason } from './ghost.js';
import { retractAfterMs, shortenForRetract, shouldRetract } from './retract.js';
import { splitBubbles } from './split.js';
import {
  clampDelays,
  computeWebDelays,
  createSeededRandom,
  rawDelayFor,
  visibleLength,
  type DeliveryState,
  type Rng,
} from './timing.js';

export interface ChatBubbleProjection {
  bubble_id: string;
  text: string;
  delay_ms: number;
  web_delay_ms: number;
  retract_after_ms?: number;
  replacement_text?: string;
}

export interface PlanOptions {
  scene: Scene;
  chatType: 'dm' | 'group';
  state: DeliveryState;
  realismTier: LaresRealismTier;
  delivery: LaresDeliveryMechanism;
  userText?: string;
  seed?: number;
  idPrefix?: string;
  mentionsBot?: boolean;
}

export interface DeliveryPlan {
  bubbles: ChatBubbleProjection[];
  ghosted: boolean;
  ghost_reason?: GhostReason;
  retracted: boolean;
}

const NOTHING: DeliveryPlan = { bubbles: [], ghosted: false, retracted: false };

/**
 * Deterministic delivery planner (draw order: 1. ghost -> 2. retract -> 3. retractAfterMs -> 4. jitters).
 * Enforces honest_partner zero-ghost / zero-retract invariant.
 */
export function planDelivery(text: string, opts: PlanOptions): DeliveryPlan {
  const rng: Rng = opts.seed === undefined ? Math.random : createSeededRandom(opts.seed);
  const source = (text ?? '').trim();
  if (!source) return { ...NOTHING };

  const ghostCheck = shouldGhost(
    {
      text: opts.userText ?? source,
      chatType: opts.chatType,
      scene: opts.scene,
      state: opts.state,
      realismTier: opts.realismTier,
      allowGhost: opts.delivery.allow_ghost,
      ghostRatePct: opts.delivery.ghost_rate_pct,
      mentionsBot: opts.mentionsBot,
    },
    rng,
  );
  if (ghostCheck.ghosted) {
    return {
      bubbles: [],
      ghosted: true,
      ghost_reason: ghostCheck.reason,
      retracted: false,
    };
  }

  const segments = splitBubbles(source, {
    scene: opts.scene,
    maxLen: opts.delivery.max_bubble_chars,
    maxBubbles: opts.delivery.max_bubbles,
  });
  if (segments.length === 0) return { ...NOTHING };

  const retracted = shouldRetract(
    {
      chatType: opts.chatType,
      scene: opts.scene,
      text: source,
      realismTier: opts.realismTier,
      allowRetract: opts.delivery.allow_retract,
      retractRatePct: opts.delivery.retract_rate_pct,
    },
    rng,
  );
  const correction = retracted ? shortenForRetract(source) : null;
  const willRetract = retracted && correction !== null;
  const retractAt = willRetract ? retractAfterMs(rng) : undefined;

  const lengths = segments.map((s) => visibleLength(s));
  const imDelays = clampDelays(
    lengths.map((len, i) => rawDelayFor(i, len, opts.state, rng, opts.delivery.im_pacing)),
    opts.delivery.im_pacing,
  );
  const webDelays = computeWebDelays(lengths, opts.scene, opts.delivery.web_pacing, rng);

  const prefix = opts.idPrefix ?? 'bbl';
  const lastIdx = segments.length - 1;
  const bubbles: ChatBubbleProjection[] = segments.map((seg, i) => {
    const bubble: ChatBubbleProjection = {
      bubble_id: `${prefix}_${i + 1}`,
      text: seg,
      delay_ms: imDelays[i] ?? 0,
      web_delay_ms: webDelays[i] ?? 0,
    };
    if (willRetract && i === lastIdx && retractAt !== undefined && correction) {
      bubble.retract_after_ms = retractAt;
      bubble.replacement_text = correction;
    }
    return bubble;
  });

  return {
    bubbles,
    ghosted: false,
    retracted: willRetract,
  };
}
