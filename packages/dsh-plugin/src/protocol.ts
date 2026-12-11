/**
 * Shared protocol for `@yeisme/dsh-personal-assistant`.
 *
 * Both halves (host fetch route + client panel) speak one envelope:
 * `{ ok: true, data }` or `{ ok: false, error: { code, message } }`.
 * Fail-closed by construction: unknown actions, malformed payloads, plaintext credentials and
 * malformed upstream responses all degrade to a typed error instead of a bare HTTP 400.
 *
 * Design constraints (verified against dsh 0.2.1-rc.2, see the dsh-plugin-development skill):
 * - `ctx.connection.rpc.handle` is NOT usable by third-party plugins; the only transport here is
 *   the exact buffered fetch route `/api/pa-bridge/rpc`.
 * - No plaintext credentials ever cross this bridge: no `sk-*`, bearer tokens, cookies or
 *   private keys in either direction.
 */

export const PLUGIN_NAME = '@yeisme/dsh-personal-assistant'

/** Exact fetch route registered by the host half (must stay under `/api`). */
export const RPC_PATH = '/api/pa-bridge/rpc'

/** Sidebar entry id and `main` slot key (one id for both, as the host requires). */
export const PANEL_ID = 'personal-assistant'

/** Conversation right-pane Companion tab id; also the keyed `sidebar.right.pane.tab` slot key. */
export const COMPANION_ID = 'personal-assistant/companion'

/** Dictionary namespace for every user-visible string. */
export const LOCALE_NS = 'paBridge'

/** Loopback BFF origin; env override is `PA_BFF_URL`. */
export const DEFAULT_BFF_URL = 'http://127.0.0.1:28878'

/** Default upstream timeout; the fetch route answers fail-closed instead of hanging. */
export const DEFAULT_TIMEOUT_MS = 8_000

export const MAX_REQUEST_BYTES = 256 * 1024

export const BRIDGE_ACTIONS = [
  'snapshot.get',
  'triage.list',
  'prompt_apps.list',
  'prompt_apps.run',
  'approval.decide',
  'todo.create',
] as const

export type BridgeAction = (typeof BRIDGE_ACTIONS)[number]

export interface BridgeError {
  code: string
  message: string
}

export type BridgeEnvelope<T> = { ok: true; data: T } | { ok: false; error: BridgeError }

export function bridgeOk<T>(data: T): BridgeEnvelope<T> {
  return { ok: true, data }
}

export function bridgeFail(code: string, message: string): BridgeEnvelope<never> {
  return { ok: false, error: { code, message } }
}

export function isBridgeAction(value: unknown): value is BridgeAction {
  return typeof value === 'string' && (BRIDGE_ACTIONS as readonly string[]).includes(value)
}

/** BFF path for one action; the plugin never forwards arbitrary paths or owner argv. */
export function actionPath(action: BridgeAction): string {
  return `/v1/bridge/${action}`
}

// ============================================================================
// Credential fence
// ============================================================================

const CREDENTIAL_KEYS = new Set([
  'authorization',
  'cookie',
  'set_cookie',
  'password',
  'passwd',
  'api_key',
  'apikey',
  'access_token',
  'refresh_token',
  'id_token',
  'client_secret',
  'private_key',
  'secret_key',
  'session_token',
  'bearer',
  'credentials',
])

const CREDENTIAL_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
]

/**
 * Deep scan for anything that looks like a plaintext credential. Only the first match is
 * reported; the value itself is never echoed back.
 */
export function findCredential(value: unknown, depth = 0): string | undefined {
  if (depth > 6) return 'depth'
  if (typeof value === 'string') {
    return CREDENTIAL_PATTERNS.some((pattern) => pattern.test(value)) ? 'value' : undefined
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findCredential(entry, depth + 1)
      if (found) return found
    }
    return undefined
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (CREDENTIAL_KEYS.has(key.toLowerCase())) return `key:${key.toLowerCase()}`
      const found = findCredential(entry, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

// ============================================================================
// Request validation (fail-closed)
// ============================================================================

export interface BridgeRequest<A extends BridgeAction = BridgeAction> {
  action: A
  payload: unknown
}

export type ParsedRequest =
  | { ok: true; request: BridgeRequest }
  | { ok: false; error: BridgeError }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

export function parseBridgeRequest(body: unknown): ParsedRequest {
  if (!isPlainObject(body)) return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'request body must be a JSON object' } }
  if (!isBridgeAction(body.action)) {
    return { ok: false, error: { code: 'pa-bridge/unknown_action', message: 'action is not on the allowlist' } }
  }
  const credential = findCredential(body.payload)
  if (credential) {
    return { ok: false, error: { code: 'pa-bridge/plaintext_credential', message: 'payload must not contain credentials' } }
  }
  const payload = body.payload
  switch (body.action) {
    case 'snapshot.get':
    case 'prompt_apps.list':
      if (payload !== undefined && !(isPlainObject(payload) && Object.keys(payload).length === 0)) {
        return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'this action takes no payload' } }
      }
      return { ok: true, request: { action: body.action, payload: {} } }
    case 'triage.list': {
      if (payload === undefined) return { ok: true, request: { action: body.action, payload: { scope: 'all' } } }
      const scope = isPlainObject(payload) ? payload.scope : undefined
      if (!isPlainObject(payload) || (scope !== undefined && scope !== 'all' && scope !== 'session')) {
        return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'triage.list only accepts { scope }' } }
      }
      if (Object.keys(payload).some((key) => key !== 'scope')) {
        return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'triage.list only accepts { scope }' } }
      }
      return { ok: true, request: { action: body.action, payload: { scope: scope ?? 'all' } } }
    }
    case 'prompt_apps.run': {
      if (!isPlainObject(payload) || !isText(payload.app_id, 120) || !isPlainObject(payload.inputs ?? {})) {
        return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'prompt_apps.run needs app_id and inputs' } }
      }
      const inputs: Record<string, string> = {}
      for (const [key, value] of Object.entries(payload.inputs ?? {})) {
        if (typeof value !== 'string' || value.length > 4_000) {
          return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'prompt app inputs must be short strings' } }
        }
        inputs[key] = value
      }
      return { ok: true, request: { action: body.action, payload: { app_id: payload.app_id, inputs } } }
    }
    case 'approval.decide': {
      if (
        !isPlainObject(payload) ||
        !isText(payload.intent_ref, 120) ||
        typeof payload.revision !== 'number' ||
        !Number.isInteger(payload.revision) ||
        payload.revision < 0 ||
        !isDigest(payload.payload_digest) ||
        (payload.decision !== 'approve' && payload.decision !== 'reject')
      ) {
        return {
          ok: false,
          error: { code: 'pa-bridge/invalid_request', message: 'approval.decide needs intent_ref, revision, payload_digest and decision' },
        }
      }
      return {
        ok: true,
        request: {
          action: body.action,
          payload: {
            intent_ref: payload.intent_ref,
            revision: payload.revision,
            payload_digest: payload.payload_digest,
            decision: payload.decision,
          },
        },
      }
    }
    case 'todo.create': {
      if (!isPlainObject(payload) || !isText(payload.title, 200)) {
        return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'todo.create needs a title' } }
      }
      if (payload.due_at !== undefined && !isIsoTimestamp(payload.due_at)) {
        return { ok: false, error: { code: 'pa-bridge/invalid_request', message: 'due_at must be an ISO timestamp' } }
      }
      return {
        ok: true,
        request: {
          action: body.action,
          payload: { title: payload.title, ...(payload.due_at ? { due_at: payload.due_at } : {}) },
        },
      }
    }
    default:
      return { ok: false, error: { code: 'pa-bridge/unknown_action', message: 'unsupported action' } }
  }
}

// ============================================================================
// Response data shapes (normalized, fail-closed)
// ============================================================================

export interface BridgeSnapshot {
  captured_at: string
  sessions: { total: number; running: number; waiting: number }
  triage: { needs_you: number; unknown: number }
}

export type BridgeTriageKind = 'question' | 'approval' | 'reconcile_required'

export interface BridgeTriageItem {
  item_id: string
  kind: BridgeTriageKind
  title: string
  updated_at: string
  status: string
  question_id?: string
  intent_ref?: string
  risk_tier?: number
}

export interface BridgeTriageList {
  items: BridgeTriageItem[]
}

export interface BridgePromptAppSummary {
  app_id: string
  title: string
  description?: string
  inputs: string[]
}

export interface BridgePromptAppList {
  apps: BridgePromptAppSummary[]
}

export interface BridgePromptAppRun {
  run_ref: string
  app_id: string
  status: string
}

export interface BridgeApprovalDecision {
  intent_ref: string
  revision: number
  decision: 'approve' | 'reject'
  receipt_ref?: string
}

export interface BridgeTodo {
  todo_ref: string
  title: string
  status: string
}

export interface BridgeDataByAction {
  'snapshot.get': BridgeSnapshot
  'triage.list': BridgeTriageList
  'prompt_apps.list': BridgePromptAppList
  'prompt_apps.run': BridgePromptAppRun
  'approval.decide': BridgeApprovalDecision
  'todo.create': BridgeTodo
}

function nonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0
}

function optionalText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max ? value : undefined
}

export function normalizeSnapshot(raw: unknown): BridgeSnapshot | undefined {
  if (!isPlainObject(raw) || !isIsoTimestamp(raw.captured_at)) return undefined
  const sessions = isPlainObject(raw.sessions) ? raw.sessions : {}
  const triage = isPlainObject(raw.triage) ? raw.triage : {}
  return {
    captured_at: raw.captured_at,
    sessions: {
      total: nonNegInt(sessions.total),
      running: nonNegInt(sessions.running),
      waiting: nonNegInt(sessions.waiting),
    },
    triage: { needs_you: nonNegInt(triage.needs_you), unknown: nonNegInt(triage.unknown) },
  }
}

const TRIAGE_KINDS: readonly BridgeTriageKind[] = ['question', 'approval', 'reconcile_required']

export function normalizeTriageList(raw: unknown): BridgeTriageList | undefined {
  if (!isPlainObject(raw) || !Array.isArray(raw.items)) return undefined
  const items: BridgeTriageItem[] = []
  for (const entry of raw.items.slice(0, 200)) {
    if (!isPlainObject(entry)) continue
    const item_id = optionalText(entry.item_id, 120)
    const title = optionalText(entry.title, 240)
    if (!item_id || !title) continue
    const kind = TRIAGE_KINDS.includes(entry.kind as BridgeTriageKind) ? (entry.kind as BridgeTriageKind) : 'reconcile_required'
    const question_id = optionalText(entry.question_id, 120)
    const intent_ref = optionalText(entry.intent_ref, 120)
    items.push({
      item_id,
      kind,
      title,
      updated_at: isIsoTimestamp(entry.updated_at) ? entry.updated_at : new Date(0).toISOString(),
      status: optionalText(entry.status, 40) ?? 'unknown',
      ...(question_id ? { question_id } : {}),
      ...(intent_ref ? { intent_ref } : {}),
      ...(typeof entry.risk_tier === 'number' ? { risk_tier: nonNegInt(entry.risk_tier) } : {}),
    })
  }
  return { items }
}

export function normalizePromptAppList(raw: unknown): BridgePromptAppList | undefined {
  if (!isPlainObject(raw) || !Array.isArray(raw.apps)) return undefined
  const apps: BridgePromptAppSummary[] = []
  for (const entry of raw.apps.slice(0, 200)) {
    if (!isPlainObject(entry)) continue
    const app_id = optionalText(entry.app_id, 120)
    const title = optionalText(entry.title, 160)
    if (!app_id || !title) continue
    const description = optionalText(entry.description, 240)
    apps.push({
      app_id,
      title,
      ...(description ? { description } : {}),
      inputs: Array.isArray(entry.inputs) ? entry.inputs.filter((value): value is string => isText(value, 80)).slice(0, 12) : [],
    })
  }
  return { apps }
}

export function normalizePromptAppRun(raw: unknown): BridgePromptAppRun | undefined {
  if (!isPlainObject(raw)) return undefined
  const run_ref = optionalText(raw.run_ref, 120)
  const app_id = optionalText(raw.app_id, 120)
  if (!run_ref || !app_id) return undefined
  return { run_ref, app_id, status: optionalText(raw.status, 40) ?? 'unknown' }
}

export function normalizeApprovalDecision(raw: unknown): BridgeApprovalDecision | undefined {
  if (!isPlainObject(raw)) return undefined
  const intent_ref = optionalText(raw.intent_ref, 120)
  if (!intent_ref || typeof raw.revision !== 'number' || !Number.isInteger(raw.revision) || raw.revision < 0) return undefined
  if (raw.decision !== 'approve' && raw.decision !== 'reject') return undefined
  const receipt_ref = optionalText(raw.receipt_ref, 120)
  return { intent_ref, revision: raw.revision, decision: raw.decision, ...(receipt_ref ? { receipt_ref } : {}) }
}

export function normalizeTodo(raw: unknown): BridgeTodo | undefined {
  if (!isPlainObject(raw)) return undefined
  const todo_ref = optionalText(raw.todo_ref, 120)
  const title = optionalText(raw.title, 200)
  if (!todo_ref || !title) return undefined
  return { todo_ref, title, status: optionalText(raw.status, 40) ?? 'pending' }
}

const NORMALIZERS: { [A in BridgeAction]: (raw: unknown) => BridgeDataByAction[A] | undefined } = {
  'snapshot.get': normalizeSnapshot,
  'triage.list': normalizeTriageList,
  'prompt_apps.list': normalizePromptAppList,
  'prompt_apps.run': normalizePromptAppRun,
  'approval.decide': normalizeApprovalDecision,
  'todo.create': normalizeTodo,
}

export function normalizeBridgeData<A extends BridgeAction>(
  action: A,
  raw: unknown,
): { ok: true; data: BridgeDataByAction[A] } | { ok: false; error: BridgeError } {
  const normalized = NORMALIZERS[action](raw) as BridgeDataByAction[A] | undefined
  if (normalized === undefined) {
    return { ok: false, error: { code: 'pa-bridge/invalid_response', message: 'upstream response did not match the contract' } }
  }
  return { ok: true, data: normalized }
}

/**
 * Accept either a bridge envelope from the BFF or a bare payload. A `{ ok:false }` envelope is
 * propagated verbatim; credentials in the response are rejected.
 */
export function unwrapBridgeResponse(raw: unknown): { ok: true; data: unknown } | { ok: false; error: BridgeError } {
  const credential = findCredential(raw)
  if (credential) {
    return { ok: false, error: { code: 'pa-bridge/plaintext_credential', message: 'upstream response contains credentials' } }
  }
  if (isPlainObject(raw) && raw.ok === false) {
    const error = isPlainObject(raw.error) ? raw.error : {}
    return {
      ok: false,
      error: {
        code: optionalText(error.code, 80) ?? 'pa-bridge/upstream_error',
        message: optionalText(error.message, 200) ?? 'upstream refused the request',
      },
    }
  }
  if (isPlainObject(raw) && raw.ok === true && 'data' in raw) return { ok: true, data: raw.data }
  return { ok: true, data: raw }
}

/** Validate the configured BFF origin; invalid or credential-bearing URLs fail closed to loopback. */
export function readBffUrl(raw: string | undefined): string {
  if (!raw) return DEFAULT_BFF_URL
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULT_BFF_URL
    if (url.username || url.password) return DEFAULT_BFF_URL
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return DEFAULT_BFF_URL
  }
}
