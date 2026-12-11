import { describe, expect, it } from 'bun:test'
import { canAutoProceed, decisionForScore, evaluateRisk, normalizedRiskScore } from './risk-evaluator.js'
import type { HardStopReason, RiskDimensions, RiskLevel1To4 } from '../../../packages/contracts/src/proactive/risk-engine.js'

const dimensions = (uncertainty: number, errorImpact = 1, irreversibility = 1, externalImpact = 1): RiskDimensions => ({ uncertainty: uncertainty as RiskLevel1To4, errorImpact: errorImpact as RiskLevel1To4, irreversibility: irreversibility as RiskLevel1To4, externalImpact: externalImpact as RiskLevel1To4 })
const input = (d: RiskDimensions, hardStops: HardStopReason[] = [], actionClass: 'observe' | 'prepare' | 'side_effect' = 'observe') => ({ actionClass, dimensions: d, detectedHardStops: hardStops, summaryContext: 'test', assessmentId: 'risk_test', evaluatedAtIso: '2026-11-22T00:00:00.000Z' })

describe('proactive risk evaluator', () => {
  it('uses the plan product and normalization formula', () => {
    expect(normalizedRiskScore(1)).toBe(0)
    expect(normalizedRiskScore(256)).toBe(100)
    expect(evaluateRisk(input(dimensions(2, 2, 2, 2))).rawScore).toBe(16)
    expect(evaluateRisk(input(dimensions(2, 2, 2, 2))).normalizedScore).toBe(6)
  })

  it('holds exact decision boundaries at 15/16, 39/40, and 69/70', () => {
    expect(decisionForScore(15, false)).toBe('auto_proceed')
    expect(decisionForScore(16, false)).toBe('proceed_with_notice')
    expect(decisionForScore(39, false)).toBe('proceed_with_notice')
    expect(decisionForScore(40, false)).toBe('soft_pause')
    expect(decisionForScore(69, false)).toBe('soft_pause')
    expect(decisionForScore(70, false)).toBe('hard_pause')
  })

  it('covers each dimension at its maximum without losing the product', () => {
    for (const value of [dimensions(4), dimensions(1, 4), dimensions(1, 1, 4), dimensions(1, 1, 1, 4)]) {
      const assessment = evaluateRisk(input(value))
      expect(assessment.rawScore).toBe(4)
      expect(assessment.dimensions).toMatchObject(value)
    }
  })

  it('forces hard_pause for all seven Hard-Stop reasons even at score zero', () => {
    const reasons: HardStopReason[] = ['external_send', 'destructive_mutation', 'financial_commit', 'prod_deploy_or_merge', 'sensitive_read', 'security_acl_change', 'irreversible_other']
    for (const reason of reasons) {
      const assessment = evaluateRisk(input(dimensions(1), [reason]))
      expect(assessment.decision, reason).toBe('hard_pause')
      expect(assessment.hardStopReasons).toContain(reason)
      expect(canAutoProceed(assessment, false)).toBe(false)
    }
  })

  it('adds irreversible_other for an explicitly irreversible side effect', () => {
    const assessment = evaluateRisk({ ...input(dimensions(1), [], 'side_effect'), reversibleOverride: false })
    expect(assessment.hardStopReasons).toEqual(['irreversible_other'])
    expect(assessment.decision).toBe('hard_pause')
  })

  it('defaults an undeclared action to side_effect and uncertainty three', () => {
    const assessment = evaluateRisk({ dimensions: dimensions(1), detectedHardStops: [], summaryContext: 'missing declaration' })
    expect(assessment.dimensions.uncertainty).toBe(3)
    expect(assessment.rawScore).toBe(3)
    expect(assessment.rationale).toContain('side_effect')
  })

  it('blocks auto proceed when a clarifying question exists', () => {
    const assessment = evaluateRisk(input(dimensions(1)))
    expect(assessment.decision).toBe('auto_proceed')
    expect(canAutoProceed(assessment, true)).toBe(false)
    expect(canAutoProceed(assessment, false)).toBe(true)
  })

  it('matches the six plan examples', () => {
    expect(evaluateRisk(input(dimensions(1, 1, 1, 1))).decision).toBe('auto_proceed')
    expect(evaluateRisk(input(dimensions(2, 1, 2, 2))).normalizedScore).toBe(3)
    expect(evaluateRisk(input(dimensions(3, 3, 2, 3))).decision).toBe('proceed_with_notice')
    expect(evaluateRisk(input(dimensions(1, 3, 3, 2), ['destructive_mutation'])).decision).toBe('hard_pause')
    expect(evaluateRisk(input(dimensions(2, 3, 3, 1), ['external_send', 'financial_commit'], 'side_effect')).decision).toBe('hard_pause')
    expect(evaluateRisk(input(dimensions(3, 4, 3, 3), ['security_acl_change'])).decision).toBe('hard_pause')
  })
})
