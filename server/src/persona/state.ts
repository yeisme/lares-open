import type { LaresPersonaFeelingView, LaresRealismTier } from '../contracts/lares-bot.js';

export interface PersonaState {
  valence: number;
  energy: number;
  fatigue: number;
  closeness: number;
  lastInteractionAt: number;
  recentTopics: string[];
  moodReason?: string;
  turnCount: number;
}

export const STATE_RANGE = {
  valence: [0, 10],
  energy: [0, 100],
  fatigue: [0, 100],
  closeness: [0, 100],
} as const;

export const INITIAL_STATE: PersonaState = {
  valence: 6,
  energy: 70,
  fatigue: 20,
  closeness: 0,
  lastInteractionAt: 0,
  recentTopics: [],
  turnCount: 0,
};

export function createInitialState(now: number = Date.now()): PersonaState {
  return { ...INITIAL_STATE, lastInteractionAt: now, recentTopics: [] };
}

const HOUR_MS = 60 * 60 * 1000;
const MAX_ELAPSED_HOURS = 240;
const VALENCE_HOME = 6;
const NIGHT_START_HOUR = 0;
const NIGHT_END_HOUR = 6;

export const CLOSENESS_CURVE = {
  earlyTurns: 20,
  earlyGain: 2.4,
  earlySharedBonus: 1.2,
  lateGain: 0.18,
  lateSharedBonus: 0.4,
  headroomScale: 110,
} as const;

export interface TurnEffect {
  effort?: number;
  sentiment?: number;
  sharedPersonal?: boolean;
  topic?: string;
  moodReason?: string;
  now?: number;
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Clamp state respecting realism tier bounds:
 * - honest_partner: never dips into sleep/exhaustion so task/steward bots never refuse real work.
 * - immersive_role: mild fatigue/energy variation without total blackout.
 * - full_human_sim: full 0..100 human-like energy/fatigue range.
 */
export function clampState(state: PersonaState, realismTier: LaresRealismTier = 'honest_partner'): PersonaState {
  const minEnergy = realismTier === 'honest_partner' ? 30 : realismTier === 'immersive_role' ? 25 : STATE_RANGE.energy[0];
  const maxFatigue = realismTier === 'honest_partner' ? 65 : realismTier === 'immersive_role' ? 75 : STATE_RANGE.fatigue[1];
  return {
    ...state,
    valence: round2(clamp(state.valence, STATE_RANGE.valence[0], STATE_RANGE.valence[1])),
    energy: round2(clamp(state.energy, minEnergy, STATE_RANGE.energy[1])),
    fatigue: round2(clamp(state.fatigue, STATE_RANGE.fatigue[0], maxFatigue)),
    closeness: round2(clamp(state.closeness, STATE_RANGE.closeness[0], STATE_RANGE.closeness[1])),
    recentTopics: state.recentTopics.slice(-5),
  };
}

export function localHour(now: number): number {
  return new Date(now).getHours();
}

export function isNightHour(now: number): boolean {
  const hour = localHour(now);
  return hour >= NIGHT_START_HOUR && hour <= NIGHT_END_HOUR;
}

export function decayByTime(
  state: PersonaState,
  now: number,
  realismTier: LaresRealismTier = 'honest_partner',
): PersonaState {
  if (state.lastInteractionAt <= 0) return clampState(state, realismTier);
  const hours = Math.min(MAX_ELAPSED_HOURS, Math.max(0, (now - state.lastInteractionAt) / HOUR_MS));
  if (hours === 0) return clampState(state, realismTier);

  const sleeping = isNightHour(now);
  const next: PersonaState = { ...state, recentTopics: [...state.recentTopics] };

  next.energy = state.energy + hours * (sleeping ? 12 : 2);
  next.fatigue = state.fatigue + hours * (sleeping ? -8 : 1.5);

  if (sleeping && !isNightHour(state.lastInteractionAt)) {
    next.energy -= 8;
  }

  if (hours >= 6) {
    const pull = Math.min(1, (hours - 6) / 18);
    next.valence = state.valence + (VALENCE_HOME - state.valence) * pull;
  }

  return clampState(next, realismTier);
}

export function evolve(
  state: PersonaState,
  effect: TurnEffect = {},
  realismTier: LaresRealismTier = 'honest_partner',
): PersonaState {
  const now = effect.now ?? Date.now();
  const effort = effect.effort ?? 2;
  const next = decayByTime({ ...state, recentTopics: [...state.recentTopics] }, now, realismTier);

  next.energy -= effort;
  next.fatigue += effort * 0.5;
  next.valence += effect.sentiment ?? 0;

  const early = next.turnCount < CLOSENESS_CURVE.earlyTurns;
  const baseGain = early ? CLOSENESS_CURVE.earlyGain : CLOSENESS_CURVE.lateGain;
  const sharedBonus = early ? CLOSENESS_CURVE.earlySharedBonus : CLOSENESS_CURVE.lateSharedBonus;
  const gain = baseGain + (effect.sharedPersonal ? sharedBonus : 0);
  const headroom = Math.max(0, 1 - next.closeness / CLOSENESS_CURVE.headroomScale);
  next.closeness += Math.max(0.05, gain * headroom);
  next.turnCount += 1;

  if (effect.topic) {
    next.recentTopics = [...next.recentTopics, effect.topic].slice(-5);
  }
  if (effect.moodReason) {
    next.moodReason = effect.moodReason;
  }

  next.lastInteractionAt = now;
  return clampState(next, realismTier);
}

export function peekState(
  state: PersonaState,
  now: number = Date.now(),
  realismTier: LaresRealismTier = 'honest_partner',
): PersonaState {
  return decayByTime(state, now, realismTier);
}

export function isAsleep(state: PersonaState, realismTier: LaresRealismTier = 'honest_partner'): boolean {
  return realismTier === 'full_human_sim' && state.fatigue > 90;
}

/** Natural-language state description. Never contains digits or field names. */
export function stateSentence(state: PersonaState): string {
  const clauses: string[] = [];
  const { valence, energy, fatigue, closeness } = state;

  const tiredFirst = fatigue >= 90;
  const lowEnergy = energy <= 20;
  const sleepy = fatigue >= 70;
  const weary = energy <= 35;
  const cheerful = valence >= 8;
  const cold = valence <= 3;

  if (tiredFirst) {
    clauses.push('已经困到脑子转不动');
  } else if (lowEnergy) {
    clauses.push('很没精神，只想回一两个字');
  } else if (sleepy) {
    clauses.push('有点困了');
  } else if (weary) {
    clauses.push('有点累');
  } else if (cheerful) {
    clauses.push('今天心情不错');
  } else if (cold) {
    clauses.push('心情一般');
  } else {
    clauses.push('状态正常，按平时那样说话');
  }

  if (state.moodReason) {
    const safeReason = state.moodReason.replace(/[0-9]/g, '').trim();
    if (safeReason) clauses[0] = `${clauses[0]}（${safeReason}）`;
  }

  const extras: string[] = [];
  if (cheerful && !(lowEnergy || tiredFirst)) extras.push('话会比平时多一点');
  if (cold && !tiredFirst) extras.push('不太想接废话');
  if (sleepy && !tiredFirst) extras.push('不太想展开说');
  if (weary && !lowEnergy && !tiredFirst) extras.push('句子会短一些');
  if (closeness >= 76) extras.push('跟对方很熟，可以开点玩笑');
  else if (closeness <= 20) extras.push('刚搭档不久，客气但简短');

  for (const extra of extras.slice(0, 2)) {
    if (!clauses.some((c) => c.includes(extra))) clauses.push(extra);
  }

  return `${clauses.join('，')}。`;
}

export function timeSentence(now: number = Date.now()): string {
  const hour = localHour(now);
  if (hour <= 4) return '现在是后半夜';
  if (hour <= 6) return '天快亮了';
  if (hour <= 9) return '现在是早上';
  if (hour <= 11) return '现在是上午';
  if (hour <= 13) return '中午了';
  if (hour <= 17) return '现在是下午';
  if (hour <= 19) return '天刚黑';
  return '现在是晚上';
}

export function relationSentence(closeness: number): string {
  if (closeness <= 20) return '刚磨合，还不算太熟';
  if (closeness <= 50) return '搭档一阵了，能顺手接话';
  if (closeness <= 75) return '老熟人了，说话随意';
  return '很熟，能互损，也能翻旧账';
}

export function addressSentence(closeness: number): string {
  if (closeness <= 20) return '直接用「你」，不用「您」，别乱叫昵称';
  if (closeness <= 50) return '平时叫名字或「你」，随口一点，不用「您」';
  if (closeness <= 75) return '用平时习惯的称呼，顺口就行';
  return '喊外号或直接调侃都行';
}

export function toPersonaFeelingView(
  state: PersonaState,
  realismTier: LaresRealismTier,
  now: number = Date.now(),
): LaresPersonaFeelingView {
  const moodLabel =
    state.valence >= 8 ? '心情挺好' : state.valence <= 3 ? '有点冷淡' : '心情平稳';
  const energyLabel =
    isAsleep(state, realismTier)
      ? '快睡着了'
      : state.energy <= 25 || state.fatigue >= 75
        ? '有点疲惫'
        : state.energy >= 75
          ? '精力充沛'
          : '状态在线';
  return {
    schema: 'lares.persona_feeling.v1',
    mood_label: moodLabel,
    energy_label: energyLabel,
    relation_label: relationSentence(state.closeness),
    state_sentence: stateSentence(state),
    time_sentence: timeSentence(now),
    sleeping: isAsleep(state, realismTier),
    updated_at: new Date(now).toISOString(),
  };
}
