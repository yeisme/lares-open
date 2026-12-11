import type { ActionClass, ContextRef, IntentContract, PlannedStep } from './intent-contract.js'

export const HERDR_INTENT_SCHEMA = 'herdr.intent/v1' as const
export type HerdrIntentSchema = typeof HERDR_INTENT_SCHEMA

type HerdrQuestion = {
  question_id: string
  prompt: string
  why_it_matters: string
  options: Array<{ option_id: string; label: string; recommended: boolean; impact_summary: string }>
  allow_free_text: boolean
  answer: { option_id: string | null; free_text: string | null; answered_at_iso: string } | null
}
type HerdrStep = { step_id: string; title: string; action_class: ActionClass; target_summary: string }
export type HerdrIntentEnvelope = {
  schema: HerdrIntentSchema | string; contract_id: string; run_id: string; station_id: string; version: number; status: IntentContract['status']
  goal_restate: string; success_criteria: string[]; in_scope: string[]; out_of_scope: string[]
  assumptions: Array<{ id: string; text: string; reversible: boolean }>; key_question: HerdrQuestion | null; steps: HerdrStep[]
  context_refs: Array<{ kind: ContextRef['kind']; label: string; locator: string; stale_warning: string | null; captured_at_iso: string }>
  risk_assessment_id: string; auto_start_countdown_sec: number | null; created_at_iso: string; resolved_at_iso: string | null; resolved_by: IntentContract['resolvedBy']
}
export type HerdrIntentAdapterError = { ok: false; code: 'unsupported_protocol_version' | 'invalid_argument'; reason: string }
export type HerdrIntentAdapterResult<T> = { ok: true; value: T } | HerdrIntentAdapterError

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)
const has = (value: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)
const actionClass = (value: unknown): value is ActionClass => value === 'observe' || value === 'prepare' || value === 'side_effect'
const status = (value: unknown): value is IntentContract['status'] => value === 'drafting' || value === 'awaiting_confirmation' || value === 'confirmed' || value === 'amended' || value === 'auto_proceeded' || value === 'rejected' || value === 'expired'
const contextKind = (value: unknown): value is ContextRef['kind'] => value === 'project_state' || value === 'recent_diff' || value === 'file' || value === 'saved_preference' || value === 'last_run' || value === 'open_decision'
const nullableString = (value: unknown): value is string | null => value === null || isString(value)
const requiredString = (value: Record<string, unknown>, key: string): string | undefined => isString(value[key]) ? value[key] : undefined
const invalid = (reason: string): HerdrIntentAdapterError => ({ ok: false, code: 'invalid_argument', reason })

function normalizeAnswer(answer: Record<string, unknown>): NonNullable<IntentContract['clarifyingQuestion']>['answer'] {
  const optionId = nullableString(answer.option_id) ? answer.option_id : null
  const freeText = nullableString(answer.free_text) ? answer.free_text : null
  const answeredAtIso = isString(answer.answered_at_iso) ? answer.answered_at_iso : ''
  return { optionId, freeText, answeredAtIso }
}

function questionToHerdr(question: NonNullable<IntentContract['clarifyingQuestion']>): HerdrQuestion {
  return {
    question_id: question.questionId, prompt: question.prompt, why_it_matters: question.whyItMatters,
    options: question.options.map((option) => ({ option_id: option.optionId, label: option.label, recommended: option.recommended, impact_summary: option.impactSummary })),
    allow_free_text: question.allowFreeText,
    answer: question.answer ? { option_id: question.answer.optionId, free_text: question.answer.freeText, answered_at_iso: question.answer.answeredAtIso } : null,
  }
}

function questionFromHerdr(value: unknown): IntentContract['clarifyingQuestion'] | undefined {
  if (value === null) return null
  if (!isRecord(value) || !isString(value.question_id) || !isString(value.prompt) || !isString(value.why_it_matters) || !Array.isArray(value.options) || typeof value.allow_free_text !== 'boolean' || !has(value, 'answer')) return undefined
  const options: NonNullable<IntentContract['clarifyingQuestion']>['options'] = []
  for (const raw of value.options) {
    if (!isRecord(raw) || !isString(raw.option_id) || !isString(raw.label) || typeof raw.recommended !== 'boolean' || !isString(raw.impact_summary)) return undefined
    options.push({ optionId: raw.option_id, label: raw.label, recommended: raw.recommended, impactSummary: raw.impact_summary })
  }
  const answer = value.answer
  if (answer !== null && (!isRecord(answer) || !nullableString(answer.option_id) || !nullableString(answer.free_text) || !isString(answer.answered_at_iso))) return undefined
  const normalizedAnswer = answer === null ? null : normalizeAnswer(answer)

  return {
    questionId: value.question_id, prompt: value.prompt, whyItMatters: value.why_it_matters, options, allowFreeText: value.allow_free_text,
    answer: normalizedAnswer,
  }
}

export function toHerdrIntent(contract: IntentContract): HerdrIntentEnvelope {
  return {
    schema: HERDR_INTENT_SCHEMA, contract_id: contract.contractId, run_id: contract.runId, station_id: contract.stationId, version: contract.version, status: contract.status,
    goal_restate: contract.goal, success_criteria: [...contract.successCriteria], in_scope: [...contract.inScope], out_of_scope: [...contract.outOfScope],
    assumptions: contract.assumptions.map((assumption) => ({ ...assumption })), key_question: contract.clarifyingQuestion === null ? null : questionToHerdr(contract.clarifyingQuestion),
    steps: contract.plannedSteps.map((step) => ({ step_id: step.stepId, title: step.title, action_class: step.actionClass, target_summary: step.targetSummary })),
    context_refs: contract.contextRefs.map((context) => ({ kind: context.kind, label: context.label, locator: context.locator, stale_warning: context.staleWarning, captured_at_iso: context.capturedAtIso })),
    risk_assessment_id: contract.riskAssessmentId, auto_start_countdown_sec: contract.autoStartCountdownSec, created_at_iso: contract.createdAtIso, resolved_at_iso: contract.resolvedAtIso, resolved_by: contract.resolvedBy,
  }
}

export function fromHerdrIntent(envelope: unknown): HerdrIntentAdapterResult<IntentContract> {
  if (!isRecord(envelope)) return invalid('herdr intent envelope must be an object')
  if (envelope.schema !== HERDR_INTENT_SCHEMA) return { ok: false, code: 'unsupported_protocol_version', reason: `Unsupported intent schema: ${String(envelope.schema ?? 'missing')}` }
  const contractId = requiredString(envelope, 'contract_id'); const runId = requiredString(envelope, 'run_id'); const stationId = requiredString(envelope, 'station_id')
  const goal = requiredString(envelope, 'goal_restate'); const riskAssessmentId = requiredString(envelope, 'risk_assessment_id'); const createdAtIso = requiredString(envelope, 'created_at_iso')
  if (!contractId || !runId || !stationId || !goal || !riskAssessmentId || !createdAtIso) return invalid('herdr intent envelope is missing a required string field')
  if (typeof envelope.version !== 'number' || !Number.isInteger(envelope.version) || envelope.version < 1 || !status(envelope.status)) return invalid('version or status is invalid')
  if (!isStringArray(envelope.success_criteria) || !isStringArray(envelope.in_scope) || !isStringArray(envelope.out_of_scope)) return invalid('scope and success criteria must be string arrays')
  if (!Array.isArray(envelope.assumptions) || !Array.isArray(envelope.steps) || !Array.isArray(envelope.context_refs) || !has(envelope, 'key_question')) return invalid('required intent arrays or key_question are missing')
  const clarifyingQuestion = questionFromHerdr(envelope.key_question); if (clarifyingQuestion === undefined) return invalid('key_question has an invalid shape')
  const plannedSteps: PlannedStep[] = []
  for (const raw of envelope.steps) {
    if (!isRecord(raw) || !isString(raw.step_id) || !isString(raw.title) || !actionClass(raw.action_class) || !isString(raw.target_summary)) return invalid('steps has an invalid shape')
    plannedSteps.push({ stepId: raw.step_id, title: raw.title, actionClass: raw.action_class, targetSummary: raw.target_summary })
  }
  const contextRefs: ContextRef[] = []
  for (const raw of envelope.context_refs) {
    if (!isRecord(raw) || !contextKind(raw.kind) || !isString(raw.label) || !isString(raw.locator) || !nullableString(raw.stale_warning) || !isString(raw.captured_at_iso)) return invalid('context_refs has an invalid shape')
    contextRefs.push({ kind: raw.kind, label: raw.label, locator: raw.locator, staleWarning: raw.stale_warning, capturedAtIso: raw.captured_at_iso })
  }
  const assumptions: IntentContract['assumptions'] = []
  for (const raw of envelope.assumptions) {
    if (!isRecord(raw) || !isString(raw.id) || !isString(raw.text) || typeof raw.reversible !== 'boolean') return invalid('assumptions has an invalid shape')
    assumptions.push({ id: raw.id, text: raw.text, reversible: raw.reversible })
  }
  if (envelope.auto_start_countdown_sec !== null && typeof envelope.auto_start_countdown_sec !== 'number') return invalid('auto_start_countdown_sec must be a number or null')
  if (!nullableString(envelope.resolved_at_iso)) return invalid('resolved_at_iso must be a string or null')
  if (envelope.resolved_by !== null && envelope.resolved_by !== 'user' && envelope.resolved_by !== 'auto_low_risk' && envelope.resolved_by !== 'timeout_expired') return invalid('resolved_by is unknown')
  return { ok: true, value: { contractId, runId, stationId, version: envelope.version, status: envelope.status, goal, successCriteria: [...envelope.success_criteria], inScope: [...envelope.in_scope], outOfScope: [...envelope.out_of_scope], plannedSteps, assumptions, contextRefs, clarifyingQuestion, riskAssessmentId, autoStartCountdownSec: envelope.auto_start_countdown_sec, createdAtIso, resolvedAtIso: envelope.resolved_at_iso, resolvedBy: envelope.resolved_by } }
}
