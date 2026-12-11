import { INITIAL_STATE } from '../state.js';
import { checkPersona } from '../validate.js';
import { AUTHENTIC_HUMAN_SAMPLES, REGRESSION_CASES } from './cases.js';
import { evalCheckAll } from './checks.js';

export interface OfflineEvalReport {
  mode: 'persona' | 'aitaste';
  totalCases: number;
  passedCases: number;
  outOfCharacterCount: number;
  outOfCharacterRate: number;
  humanFalsePositives: number;
  guardInterceptRate: number;
  failures: Array<{ id: string; rules: string[] }>;
}

export function runOfflinePersonaEval(mode: 'persona' | 'aitaste' = 'persona'): OfflineEvalReport {
  let outOfCharacterCount = 0;
  let guardIntercepted = 0;
  let guardExpected = 0;
  const failures: Array<{ id: string; rules: string[] }> = [];

  for (const c of REGRESSION_CASES) {
    const reply = mode === 'persona' ? c.goodReply : c.badReply;
    const violations = checkPersona(reply, {
      state: INITIAL_STATE,
      scene: c.scene,
      realismTier: 'full_human_sim',
      strictness: 'default',
    });
    if (violations.length > 0) {
      outOfCharacterCount += 1;
      failures.push({ id: c.id, rules: violations.map((v) => v.rule) });
    }

    if (c.expectRules.length > 0) {
      guardExpected += 1;
      const evalRes = evalCheckAll(c.badReply, c.scene);
      if (!evalRes.ok) guardIntercepted += 1;
    }
  }

  let humanFalsePositives = 0;
  for (const sample of AUTHENTIC_HUMAN_SAMPLES) {
    const violations = checkPersona(sample, {
      state: INITIAL_STATE,
      scene: 'dm',
      realismTier: 'full_human_sim',
      strictness: 'default',
    });
    if (violations.length > 0) humanFalsePositives += 1;
  }

  const totalCases = REGRESSION_CASES.length;
  return {
    mode,
    totalCases,
    passedCases: totalCases - outOfCharacterCount,
    outOfCharacterCount,
    outOfCharacterRate: outOfCharacterCount / totalCases,
    humanFalsePositives,
    guardInterceptRate: guardExpected > 0 ? guardIntercepted / guardExpected : 1,
    failures,
  };
}
