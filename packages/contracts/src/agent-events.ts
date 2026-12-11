import { z } from 'zod'

const ref = z.string().trim().min(1).max(256)
const segment = /^[a-z0-9_:-]+$/i
const topic = (wildcards: boolean) => z.string().max(256).refine(value => value.split('.').every(part =>
  segment.test(part) || (wildcards && (part === '*' || part === '**'))))
export const AgentEventEnvelopeSchema = z.strictObject({
  event_id: ref, seq: z.number().int().positive(), topic: topic(false), source: ref, owner_ref: ref,
  correlation_id: ref, causation_id: ref.optional(), idempotency_key: ref,
  payload: z.record(z.string(), z.json()), occurred_at: z.iso.datetime({ offset: true }),
})
export type AgentEventEnvelope = z.infer<typeof AgentEventEnvelopeSchema>

/** Paths address envelope scalars or JSON payload members. Access is restricted to own fields. */
export function isAgentEventField(path: string): boolean {
  if (['event_id', 'seq', 'topic', 'source', 'owner_ref', 'correlation_id', 'causation_id', 'idempotency_key', 'occurred_at'].includes(path)) return true
  return /^payload(?:[.][A-Za-z0-9_-]{1,64}){1,12}$/.test(path) &&
    !path.split('.').some(part => ['__proto__', 'prototype', 'constructor'].includes(part))
}
const filter = z.strictObject({
  field: z.string().refine(isAgentEventField),
  op: z.enum(['eq', 'neq', 'contains', 'starts_with', 'gt', 'lt', 'exists']),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
}).refine(f => f.op === 'exists' || f.value !== undefined)
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/)
const timezone = z.string().max(100).refine(value => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
})
export const EventTriggerRuleSchema = z.strictObject({
  rule_id: ref, name: ref, description: z.string().max(2048).optional(), target_label: z.string().max(256).optional(), enabled: z.boolean().default(true), source: ref.optional(),
  topic_pattern: topic(true), filter_expr: z.array(filter).max(32).default([]),
  dedupe_window_sec: z.number().int().nonnegative().max(31_536_000).default(60),
  dedupe_key_template: z.string().min(1).max(1024).default('{{idempotency_key}}'),
  quiet_hours: z.strictObject({ start: hhmm, end: hhmm, timezone: timezone.default('UTC') }).nullable().default(null),
  max_concurrency: z.number().int().min(1).max(128).default(3),
  action: z.enum(['wake_bot', 'execute_plan', 'create_task']), target_ref: ref,
  risk_tier: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(1),
  prompt_template: z.string().max(8192).optional(),
})
export type EventTriggerRule = z.infer<typeof EventTriggerRuleSchema>

export interface DeadLetterEntry {
  dlq_id: string
  event_id: string
  owner_ref: string
  correlation_id: string
  rule_id: string
  topic: string
  source: string
  payload: AgentEventEnvelope['payload']
  attempts: number
  error_code: string
  failed_at: string
  status: 'pending' | 'replaying' | 'replayed' | 'reconcile_required'
}

export const HOOK_STAGES = ['PreTurn', 'PreToolCall', 'PostToolCall', 'OnContextOverflow', 'OnStepError', 'PostTurn'] as const
export type HookStage = typeof HOOK_STAGES[number]
export interface HookAuditRecord {
  audit_id: string
  owner_ref: string
  correlation_id: string
  stage: HookStage
  hook_id: string
  decision: 'continue' | 'block' | 'approval_required'
  reason: string
  occurred_at: string
  output_ref?: string
}
