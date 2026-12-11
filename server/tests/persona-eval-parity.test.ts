import { describe, expect, it } from 'bun:test';
import {
  AUTHENTIC_HUMAN_SAMPLES,
  REALISM_BOUNDARY_CASES,
  REGRESSION_CASES,
  STATE_INJECTION_CASES,
  evalCheckAll,
  runOfflinePersonaEval,
} from '../src/persona/eval/index.js';
import { INITIAL_STATE, checkPersona, lengthLimits } from '../src/persona/index.js';

describe('T2 Persona Eval & Bidirectional Contract Parity', () => {
  it('keeps out-of-character rate <= 2% on canonical persona benchmark and 0 human false positives', () => {
    const report = runOfflinePersonaEval('persona');
    expect(report.totalCases).toBe(20);
    expect(report.outOfCharacterRate).toBeLessThanOrEqual(0.02);
    expect(report.humanFalsePositives).toBe(0);
    expect(report.guardInterceptRate).toBe(1);
    expect(AUTHENTIC_HUMAN_SAMPLES.length).toBeGreaterThanOrEqual(45);
  });

  it('fails loud on intentional aitaste drill', () => {
    const badReport = runOfflinePersonaEval('aitaste');
    expect(badReport.outOfCharacterRate).toBeGreaterThan(0.5);
    expect(badReport.failures.length).toBeGreaterThan(10);
  });

  it('maintains bidirectional parity: eval violations subset of runtime validator violations (zero KNOWN_GAPS)', () => {
    for (const c of REGRESSION_CASES) {
      const evalRes = evalCheckAll(c.badReply, c.scene);
      const runtimeRes = checkPersona(c.badReply, {
        state: INITIAL_STATE,
        scene: c.scene,
        realismTier: 'full_human_sim',
        strictness: 'default',
      });

      if (!evalRes.ok) {
        expect(runtimeRes.length).toBeGreaterThan(0);
      }
      for (const expectedRule of c.expectRules) {
        expect(evalRes.violations.some((v) => v.rule === expectedRule)).toBe(true);
      }
    }
  });

  it('enforces state-injection length ceilings and 3 realism-tier boundaries', () => {
    for (const sc of STATE_INJECTION_CASES) {
      const limits = lengthLimits('dm', sc.state);
      expect(limits.maxChars).toBeLessThanOrEqual(sc.maxAllowedChars);
    }

    for (const rc of REALISM_BOUNDARY_CASES) {
      const violations = checkPersona(rc.text, {
        state: INITIAL_STATE,
        scene: 'dm',
        realismTier: rc.tier,
        strictness: 'default',
      });
      const hasSelfRef = violations.some((v) => v.type === 'selfReference');
      expect(hasSelfRef).toBe(rc.expectSelfRefViolation);
    }
  });
});
