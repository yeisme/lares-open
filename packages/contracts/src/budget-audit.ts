import { z } from 'zod'

const minor = z.number().int().nonnegative()
export const BudgetScopeKindSchema = z.enum(['workspace', 'team', 'bot', 'run'])
export const BudgetReservationSchema = z.object({
  reservation_ref: z.string(), owner_ref: z.string(), workspace_ref: z.string(), scope_kind: BudgetScopeKindSchema,
  scope_ref: z.string(), run_ref: z.string(), bot_ref: z.string(), team_ref: z.string().optional(), day: z.string(),
  currency: z.string(), reserved_minor: minor, spent_minor: minor, held_unknown_minor: minor, inflight_minor: minor,
  reconcile_required: z.union([z.literal(0), z.literal(1)]), state: z.string(), created_at: z.iso.datetime(),
})
export type BudgetReservation = z.infer<typeof BudgetReservationSchema>
export const BudgetReservationsSchema = z.object({ reservations: z.array(BudgetReservationSchema) })
export const ReconcileReservationSchema = z.object({ reservation: BudgetReservationSchema })

export const AuditVerificationSchema = z.object({
  valid: z.boolean(), checked: minor, broken_at_seq: z.number().int().positive().optional(),
  expected_hash: z.string().optional(), actual_hash: z.string().optional(),
})
export const AuditChainPageSchema = z.object({
  verification: AuditVerificationSchema, next_cursor: z.string().optional(), entries: z.array(z.object({
    schema: z.literal('assistant.audit_entry.v1'), entry_ref: z.string(), seq: minor, occurred_at: z.iso.datetime(),
    actor: z.object({ kind: z.enum(['user', 'bot', 'agent', 'system']), ref: z.string().optional(), label: z.string().optional() }),
    event_type: z.string(), aggregate_kind: z.string(), aggregate_ref: z.string(), summary: z.string(),
    outcome: z.enum(['ok', 'denied', 'failed', 'unknown']), detail: z.record(z.string(), z.unknown()), correlation_id: z.string().optional(),
  })),
})
export type AuditChainPage = z.infer<typeof AuditChainPageSchema>
export const AuditExportFormatSchema = z.enum(['jsonl', 'csv'])
export type AuditExportFormat = z.infer<typeof AuditExportFormatSchema>
export const ProviderQuotasSchema = z.object({
  quota_windows: z.array(z.object({
    machine_ref: z.string(), account_label: z.string(), provider: z.enum(['openai', 'anthropic', 'google', 'pi', 'xai', 'other']),
    kind: z.enum(['burst_5h', 'daily', 'weekly', 'monthly', 'credits']), used_pct: z.number().min(0).max(100).optional(),
    resets_at: z.string().optional(), source: z.enum(['measured', 'header', 'estimated']),
  })),
  header_quotas: z.array(z.object({
    route_ref: z.string(), model_ref: z.string().optional(), observed_at: z.iso.datetime(), windows: z.array(z.object({
      provider: z.enum(['openai', 'anthropic', 'google', 'byok']), kind: z.enum(['requests', 'tokens', 'input-tokens', 'output-tokens', 'quota']),
      source: z.literal('header'), remaining: minor.optional(), limit: minor.optional(), reset_at: z.iso.datetime().optional(),
    })),
  })),
})
export type ProviderQuotas = z.infer<typeof ProviderQuotasSchema>
