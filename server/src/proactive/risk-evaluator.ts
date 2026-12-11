import type { ActionClass, ProactiveParseResult } from '../../../packages/contracts/src/proactive/intent-contract.js'
import { HARD_STOP_REASONS, type HardStopReason, type RiskAssessment, type RiskDecision, type RiskDimensions } from '../../../packages/contracts/src/proactive/risk-engine.js'

export interface RiskEvalInput {
  /** 缺失动作声明按 side_effect 处理，不能默认放行。 */
  actionClass?: ActionClass | null
  dimensions: Partial<RiskDimensions>
  detectedHardStops: HardStopReason[]
  reversibleOverride?: boolean
  summaryContext: string
  assessmentId?: string
  evaluatedAtIso?: string
}

const clampLevel = (value: unknown, fallback: 1 | 2 | 3 | 4): 1 | 2 | 3 | 4 => {
  if (value === 1 || value === 2 || value === 3 || value === 4) return value
  return fallback
}

export function normalizedRiskScore(rawScore: number): number {
  return Math.round(((rawScore - 1) / 255) * 100)
}

export function decisionForScore(score: number, hardStop: boolean): RiskDecision {
  if (hardStop || score >= 70) return 'hard_pause'
  if (score >= 40) return 'soft_pause'
  if (score >= 16) return 'proceed_with_notice'
  return 'auto_proceed'
}

export function evaluateRisk(input: RiskEvalInput): RiskAssessment {
  const actionClass = input.actionClass ?? 'side_effect'
  const dimensions: RiskDimensions = {
    uncertainty: input.actionClass ? clampLevel(input.dimensions.uncertainty, 1) : 3,
    errorImpact: clampLevel(input.dimensions.errorImpact, 1),
    irreversibility: clampLevel(input.dimensions.irreversibility, 1),
    externalImpact: clampLevel(input.dimensions.externalImpact, 1),
  }
  const hardStopReasons = [...new Set(input.detectedHardStops.filter((reason): reason is HardStopReason => (HARD_STOP_REASONS as readonly string[]).includes(reason)))]
  if (input.reversibleOverride === false && actionClass === 'side_effect' && !hardStopReasons.includes('irreversible_other')) hardStopReasons.push('irreversible_other')
  const rawScore = dimensions.uncertainty * dimensions.errorImpact * dimensions.irreversibility * dimensions.externalImpact
  const normalizedScore = normalizedRiskScore(rawScore)
  const decision = decisionForScore(normalizedScore, hardStopReasons.length > 0)
  const rationale = hardStopReasons.length > 0
    ? `Hard-Stop: ${hardStopReasons.join(', ')}`
    : `${actionClass} action scored ${normalizedScore}/100 across uncertainty, impact, irreversibility, and external reach`
  return {
    assessmentId: input.assessmentId ?? 'risk_pending',
    dimensions,
    rawScore,
    normalizedScore,
    hardStopReasons,
    decision,
    rationale: input.summaryContext ? `${input.summaryContext}: ${rationale}` : rationale,
    evaluatedAtIso: input.evaluatedAtIso ?? new Date().toISOString(),
  }
}

export function canAutoProceed(assessment: RiskAssessment, hasClarifyingQuestion: boolean): boolean {
  if (hasClarifyingQuestion || assessment.hardStopReasons.length > 0) return false
  return assessment.decision === 'auto_proceed' || assessment.decision === 'proceed_with_notice'
}
