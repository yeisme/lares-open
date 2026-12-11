import { z } from 'zod'
import type { ProactiveParseResult, ValidationIssue } from './intent-contract.js'
export type RiskLevel1To4 = 1 | 2 | 3 | 4
export const HARD_STOP_REASONS = ['external_send', 'destructive_mutation', 'financial_commit', 'prod_deploy_or_merge', 'sensitive_read', 'security_acl_change', 'irreversible_other'] as const
export type HardStopReason = (typeof HARD_STOP_REASONS)[number]
export const RISK_DECISIONS = ['auto_proceed', 'proceed_with_notice', 'soft_pause', 'hard_pause'] as const
export type RiskDecision = (typeof RISK_DECISIONS)[number]
export interface RiskDimensions { uncertainty: RiskLevel1To4; errorImpact: RiskLevel1To4; irreversibility: RiskLevel1To4; externalImpact: RiskLevel1To4 }
export interface RiskAssessment { assessmentId: string; dimensions: RiskDimensions; rawScore: number; normalizedScore: number; hardStopReasons: HardStopReason[]; decision: RiskDecision; rationale: string; evaluatedAtIso: string }
export const riskDimensionsSchema = z.object({ uncertainty: z.number().int().min(1).max(4), errorImpact: z.number().int().min(1).max(4), irreversibility: z.number().int().min(1).max(4), externalImpact: z.number().int().min(1).max(4) }).passthrough()
export const riskAssessmentSchema = z.object({ assessmentId: z.string().trim().min(1), dimensions: riskDimensionsSchema, rawScore: z.number().int().min(1).max(256), normalizedScore: z.number().int().min(0).max(100), hardStopReasons: z.array(z.enum(HARD_STOP_REASONS)), decision: z.enum(RISK_DECISIONS), rationale: z.string().trim().min(1), evaluatedAtIso: z.string().trim().min(1) }).passthrough()
export function parseRiskAssessment(raw: unknown): ProactiveParseResult<RiskAssessment> {
  const result = riskAssessmentSchema.safeParse(raw)
  if (result.success) return { ok: true, value: result.data as RiskAssessment }
  const issues: ValidationIssue[] = result.error.issues.map((issue) => ({ fieldPath: issue.path.join('.') || '$', message: issue.message }))
  return { ok: false, code: 'invalid_argument', reason: issues.map((issue) => issue.fieldPath + ': ' + issue.message).join('; '), issues }
}
