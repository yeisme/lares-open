export const ECOSYSTEM_JOB_SCHEMA = 'assistant.ecosystem_job.v1' as const
export const ECOSYSTEM_JOB_DELEGATOR = 'sonora' as const
export const ECOSYSTEM_JOB_KIND = 'read' as const

export const ECOSYSTEM_JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'unknown'] as const
export type EcosystemJobStatus = (typeof ECOSYSTEM_JOB_STATUSES)[number]

export const ECOSYSTEM_JOB_ERROR_CODES = [
  'idempotency_key_required',
  'idempotency_conflict',
  'not_found',
  'device_locked',
  'reconcile_required',
  'invalid_argument',
  'cli_unavailable',
] as const
export type EcosystemJobErrorCode = (typeof ECOSYSTEM_JOB_ERROR_CODES)[number]

export interface EcosystemJobParams {
  [key: string]: string
}

export interface EcosystemJobView {
  schema: typeof ECOSYSTEM_JOB_SCHEMA
  job_ref: string
  delegator: typeof ECOSYSTEM_JOB_DELEGATOR
  kind: typeof ECOSYSTEM_JOB_KIND
  status: EcosystemJobStatus
  reconcile_required: boolean
  revision: number
  created_at: string
  updated_at: string
  params?: EcosystemJobParams
  title?: string
  query?: string
  artifact_ref?: string
  receipt_ref?: string
  call_ref?: string
  data?: Record<string, unknown>
  redacted_preview?: string
  error_code?: EcosystemJobErrorCode | string
}

export interface EcosystemJobAllowedActions {
  canReconcile: boolean
  canResubmit: boolean
}

export function ecosystemJobAllowedActions(
  job: Pick<EcosystemJobView, 'status' | 'reconcile_required'>,
): EcosystemJobAllowedActions {
  if (job.status === 'unknown' || job.reconcile_required === true) {
    return { canReconcile: true, canResubmit: false }
  }
  return { canReconcile: false, canResubmit: false }
}

export interface EcosystemJobEvent {
  schema: 'assistant.event.v1'
  event_type: 'ecosystem.job.updated'
  aggregate_ref: string
  aggregate_revision: number
  occurred_at: string
  cursor: string
  correlation: { owner_ref: string; job_ref: string }
  data: EcosystemJobView
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function stringMap(value: unknown): EcosystemJobParams | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const out: EcosystemJobParams = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') return undefined
    out[key] = item
  }
  return out
}

/** Fail-closed wire normalizer. Unknown statuses become failed rather than executable. */
export function normalizeEcosystemJob(raw: unknown): EcosystemJobView {
  const value = objectOf(raw)
  const status = (ECOSYSTEM_JOB_STATUSES as readonly string[]).includes(String(value.status))
    ? value.status as EcosystemJobStatus
    : 'failed'
  const result: EcosystemJobView = {
    schema: ECOSYSTEM_JOB_SCHEMA,
    job_ref: typeof value.job_ref === 'string' ? value.job_ref : '',
    delegator: ECOSYSTEM_JOB_DELEGATOR,
    kind: ECOSYSTEM_JOB_KIND,
    status,
    reconcile_required: value.reconcile_required === true || status === 'unknown',
    revision: typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision > 0 ? value.revision : 1,
    created_at: typeof value.created_at === 'string' ? value.created_at : '',
    updated_at: typeof value.updated_at === 'string' ? value.updated_at : '',
  }
  const params = stringMap(value.params)
  if (params) result.params = params
  for (const key of ['title', 'query', 'artifact_ref', 'receipt_ref', 'call_ref', 'redacted_preview', 'error_code'] as const) {
    if (typeof value[key] === 'string') result[key] = value[key]
  }
  if (typeof value.data === 'object' && value.data !== null && !Array.isArray(value.data)) result.data = value.data as Record<string, unknown>
  return result
}

/** Returns null for action or malformed requests; callers must not silently downgrade action to read. */
export function normalizeEcosystemJobRequest(raw: unknown): { delegator: typeof ECOSYSTEM_JOB_DELEGATOR; kind: typeof ECOSYSTEM_JOB_KIND; params: EcosystemJobParams } | null {
  const value = objectOf(raw)
  if (value.delegator !== ECOSYSTEM_JOB_DELEGATOR || value.kind !== ECOSYSTEM_JOB_KIND) return null
  const params = stringMap(value.params) ?? {}
  return { delegator: ECOSYSTEM_JOB_DELEGATOR, kind: ECOSYSTEM_JOB_KIND, params }
}
