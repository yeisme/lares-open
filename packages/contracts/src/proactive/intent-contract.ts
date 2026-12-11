import { z } from 'zod'

export const ACTION_CLASSES = ['observe', 'prepare', 'side_effect'] as const
export type ActionClass = (typeof ACTION_CLASSES)[number]
export const INTENT_CONTRACT_STATUSES = ['drafting', 'awaiting_confirmation', 'confirmed', 'amended', 'auto_proceeded', 'rejected', 'expired'] as const
export type IntentContractStatus = (typeof INTENT_CONTRACT_STATUSES)[number]

export interface ContextRef {
  kind: 'project_state' | 'recent_diff' | 'file' | 'saved_preference' | 'last_run' | 'open_decision'
  label: string
  locator: string
  /** 三态：缺失=未接入，null=明确没有过时警告，字符串=存在过时风险。 */
  staleWarning: string | null
  capturedAtIso: string
}
export interface PlannedStep { stepId: string; title: string; actionClass: ActionClass; targetSummary: string }
export interface ClarifyingQuestion {
  questionId: string; prompt: string; whyItMatters: string
  options: Array<{ optionId: string; label: string; recommended: boolean; impactSummary: string }>
  allowFreeText: boolean
  /** 三态：缺失=未接入，null=明确尚未回答，对象=已回答。 */
  answer: { optionId: string | null; freeText: string | null; answeredAtIso: string } | null
}
export interface IntentContract {
  contractId: string; runId: string; stationId: string; version: number; status: IntentContractStatus
  goal: string; successCriteria: string[]; inScope: string[]; outOfScope: string[]; plannedSteps: PlannedStep[]
  assumptions: Array<{ id: string; text: string; reversible: boolean }>; contextRefs: ContextRef[]
  /** 三态：缺失=未接入，null=明确无需澄清，对象=有一个待回答问题。 */
  clarifyingQuestion: ClarifyingQuestion | null
  riskAssessmentId: string
  /** Optional full risk projection. Legacy producers may omit it. */
  riskAssessment?: {
    dimensions?: { uncertainty: 1 | 2 | 3 | 4; errorImpact: 1 | 2 | 3 | 4; irreversibility: 1 | 2 | 3 | 4; externalImpact: 1 | 2 | 3 | 4 }
    rawScore?: number
    normalizedScore?: number
    decision: string
    hardStopReasons?: string[]
    raw?: number
    normalized?: number
  }
  /** 三态：缺失=未接入，null=没有自动倒计时，数字=倒计时秒数。 */
  autoStartCountdownSec: number | null
  createdAtIso: string
  /** 三态：缺失=未接入，null=尚未解决，字符串=解决时间。 */
  resolvedAtIso: string | null
  /** 三态：缺失=未接入，null=尚未解决，枚举=解决者。 */
  resolvedBy: 'user' | 'auto_low_risk' | 'timeout_expired' | null
  resolutionSource?: 'countdown' | 'user'
}
export interface ValidationIssue { fieldPath: string; message: string }
export type ProactiveParseResult<T> = { ok: true; value: T } | { ok: false; code: 'invalid_argument'; reason: string; issues: ValidationIssue[] }
const text = z.string().trim().min(1)
const iso = text
const actionClass = z.enum(ACTION_CLASSES)
export const intentContractSchema = z.object({
  contractId: text, runId: text, stationId: text, version: z.number().int().positive(), status: z.enum(INTENT_CONTRACT_STATUSES), goal: text,
  successCriteria: z.array(text).min(1), inScope: z.array(text), outOfScope: z.array(text).min(1),
  plannedSteps: z.array(z.object({ stepId: text, title: text, actionClass, targetSummary: text }).passthrough()),
  assumptions: z.array(z.object({ id: text, text, reversible: z.boolean() }).passthrough()),
  contextRefs: z.array(z.object({ kind: z.enum(['project_state', 'recent_diff', 'file', 'saved_preference', 'last_run', 'open_decision']), label: text, locator: text, staleWarning: z.string().nullable(), capturedAtIso: iso }).passthrough()),
  clarifyingQuestion: z.object({ questionId: text, prompt: text, whyItMatters: text, options: z.array(z.object({ optionId: text, label: text, recommended: z.boolean(), impactSummary: text }).passthrough()).min(1), allowFreeText: z.boolean(), answer: z.object({ optionId: z.string().nullable(), freeText: z.string().nullable(), answeredAtIso: iso }).passthrough().nullable() }).passthrough().nullable(),
  riskAssessmentId: text,
  riskAssessment: z.object({
    dimensions: z.object({ uncertainty: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), errorImpact: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), irreversibility: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), externalImpact: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) }).passthrough().optional(),
    rawScore: z.number().optional(), normalizedScore: z.number().optional(), decision: text, hardStopReasons: z.array(z.string()).optional(), raw: z.number().optional(), normalized: z.number().optional(),
  }).passthrough().optional(),
  autoStartCountdownSec: z.number().int().nonnegative().nullable(), createdAtIso: iso, resolvedAtIso: iso.nullable(), resolvedBy: z.enum(['user', 'auto_low_risk', 'timeout_expired']).nullable(), resolutionSource: z.enum(['countdown', 'user']).optional(),
}).passthrough()
function parse<T>(schema: z.ZodType<T>, raw: unknown): ProactiveParseResult<T> {
  const result = schema.safeParse(raw)
  if (result.success) return { ok: true, value: result.data }
  const issues = result.error.issues.map((issue) => ({ fieldPath: issue.path.join('.') || '$', message: issue.message }))
  return { ok: false, code: 'invalid_argument', reason: issues.map((issue) => issue.fieldPath + ': ' + issue.message).join('; '), issues }
}
export function parseIntentContract(raw: unknown): ProactiveParseResult<IntentContract> { return parse(intentContractSchema, raw) }
