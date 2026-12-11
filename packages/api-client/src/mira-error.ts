/**
 * Mira Studio v7 — unified API error view + canonical control-plane stream path.
 *
 * Every API failure the web client surfaces MUST pass through `mapApiErrorToView` so the UI
 * shows one `ApiErrorView` shape (`status`, `code`, `message`, `recovery`, `correlation_id`)
 * with actionable, human-readable recovery guidance. This is the fail-closed contract from
 * ADR 0012 D3.4: when the control plane is unavailable the page shows the real state and a
 * recovery suggestion, and never silently falls back to mock data.
 */

/**
 * The single canonical SSE endpoint (ADR 0012 D3.1). Owner-scoped, cursor/seq deduped,
 * lock-screen redacted, and wrapped in exactly one `ControlPlaneStream` instance.
 * `/v1/events/stream` is internal audit-only and MUST NOT be used by the UI.
 */
export const CANONICAL_UI_SSE_PATH = '/v1/ui/events' as const

export interface ApiErrorView {
  /** HTTP status; `0` when no response was received (network failure). */
  status: number
  /** Stable machine-readable error code. */
  code: string
  /** Human-readable description of what went wrong. */
  message: string
  /** Clear, actionable, human-readable recovery guidance. */
  recovery: string
  /** Correlation id for support/log lookup; empty string when the server sent none. */
  correlation_id: string
}

type RecoveryRules = { byCode: Record<string, string>; byStatus: Record<number, string> }

const recoveryFor = (status: number, code: string, { byCode, byStatus }: RecoveryRules): string | undefined =>
  byCode[code] ?? byCode[`${status}:${code}`] ?? byStatus[status]

/** Statuses that always mean "you are not allowed to do this" regardless of the code. */
const isAuthStatus = (status: number): boolean => status === 401 || status === 403

/**
 * Recovery guidance for the codes the Mira routes actually emit. Keyed by code, or by
 * `status:code` when the same code could appear under different statuses.
 */
const RECOVERY: RecoveryRules = {
  byCode: {
    SWARM_RUNTIME_UNSUPPORTED: 'Native Swarm is exclusive to Antigravity (agy) and Kimi Code (kimi). Pick one of those runtimes or switch the task to a subagent execution tree.',
    prompt_not_open: 'The agent is no longer waiting for a choice. Refresh the transcript and pick again once the prompt card is shown.',
    agent_blocked: 'This agent is paused and cannot take free text. Choose one of the numbered options instead, or unblock the agent first.',
    mtime_conflict: 'This file changed on disk while you were editing. Reload the latest version, re-apply your change, and save again.',
    device_locked: 'This device is locked. Unlock it from the Lares desktop app, then retry.',
  },
  byStatus: {
    401: 'Your session has expired or this device is not paired. Sign in again or re-pair the device from the Lares desktop app.',
    409: 'The control plane state changed underneath this request. Refresh the view to reconcile, then retry. Nothing was applied.',
    423: 'This device is locked. Unlock it from the Lares desktop app, then retry.',
    503: 'The control plane is unavailable. Check that the Lares server is running and reachable, then reconnect.',
  },
}

const NETWORK_RECOVERY = 'Cannot reach the control plane. Check your network connection and that the Lares server is running, then retry.'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

/** Reads the error fields from any of the wire shapes the server/`ApiHttpClient` produce. */
function readErrorFields(payload: unknown): { code?: string; message?: string; recovery?: string; correlation_id?: string } {
  const rec = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  const nested = rec.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : undefined
  const flatError = str(rec.error)
  return {
    code: str(nested?.code) ?? str(rec.code) ?? flatError,
    message: str(nested?.message) ?? str(rec.message) ?? flatError,
    recovery: str(nested?.recovery) ?? str(nested?.hint) ?? str(rec.recovery) ?? str(rec.hint),
    correlation_id: str(nested?.correlation_id) ?? str(nested?.correlationId) ?? str(rec.correlation_id) ?? str(rec.correlationId),
  }
}

/** Network-level failure (`status === 0`), i.e. `fetch` itself threw. */
export const isNetworkFailure = (status: number): boolean => status === 0 || !Number.isFinite(status)

/**
 * Maps any API error to the unified `ApiErrorView`. Never throws: a malformed or missing
 * payload still yields a usable view with status-derived recovery guidance.
 *
 * @param status   HTTP status from the response, or `0` when no response was received.
 * @param payload  Raw error body (bare object, `{ error: {...} }` envelope, or `{ error: 'code' }`).
 */
export function mapApiErrorToView(status: number, payload: unknown): ApiErrorView {
  const fields = readErrorFields(payload)
  const httpStatus = Number.isFinite(status) ? Math.trunc(status) : 0
  const code = fields.code ?? defaultCodeForStatus(httpStatus)
  const recovery = resolveRecovery(httpStatus, code, fields.recovery)
  return {
    status: httpStatus,
    code,
    message: fields.message ?? defaultMessageForStatus(httpStatus),
    recovery,
    correlation_id: fields.correlation_id ?? '',
  }
}

function resolveRecovery(status: number, code: string, serverHint: string | undefined): string {
  if (isNetworkFailure(status)) return NETWORK_RECOVERY
  // A server hint wins only when it is a human sentence; bare machine hints (`unlock_device`)
  // are translated through the rule table above so the user always reads plain language.
  if (serverHint && /[\s]/.test(serverHint)) return serverHint
  return recoveryFor(status, code, RECOVERY)
    ?? (isAuthStatus(status) ? RECOVERY.byStatus[401] : undefined)
    ?? (status >= 500 ? RECOVERY.byStatus[503] : undefined)
    ?? 'Refresh the view to reconcile the current state, then retry. If it persists, check the server logs with the correlation id.'
}

function defaultCodeForStatus(status: number): string {
  if (isNetworkFailure(status)) return 'network_unavailable'
  if (status === 401) return 'authentication_required'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 423) return 'device_locked'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'control_plane_unavailable'
  return 'request_failed'
}

function defaultMessageForStatus(status: number): string {
  if (isNetworkFailure(status)) return 'Control plane unreachable.'
  if (status === 401) return 'Authentication required.'
  if (status === 423) return 'Device is locked.'
  if (status >= 500) return 'Control plane unavailable.'
  return `Request failed (HTTP ${status}).`
}
