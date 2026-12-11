import { z } from 'zod'
import {
  CONNECTOR_KINDS,
  CONNECTOR_STATUSES,
  type ConnectorKind,
  type ConnectorRecord,
  type ConnectorRouteRule,
  type ConnectorStatus,
} from './connectors-inbox'
import { looksSecret } from './social-workos'

/**
 * Wave 14 Contract: Unified Connector Registry & Health State Machine (`lares.connector.v2`).
 *
 * Converges legacy ConnectorRecord / ConnectorItem / ChannelStatusItem health semantics
 * into 10 canonical Fail-Closed states with structured error codes and remediation actions.
 * Secret values are strictly forbidden in `config_summary` and `diagnostic_hint`.
 */

export const CONNECTOR_V2_SCHEMA = 'lares.connector.v2' as const

export const CONNECTOR_HEALTH_STATES = [
  'ready',
  'unconfigured',
  'unauthorized',
  'expired_token',
  'rate_limited',
  'degraded',
  'unreachable',
  'reconcile_required',
  'disabled',
  'unknown',
] as const
export type ConnectorHealthState = (typeof CONNECTOR_HEALTH_STATES)[number]

export const CONNECTOR_ERROR_CODES = [
  'none',
  'unauthorized',
  'token_expired',
  'scope_insufficient',
  'config_missing',
  'driver_not_installed',
  'rate_limited',
  'partial_capability_degraded',
  'upstream_timeout',
  'network_unreachable',
  'reconcile_required',
  'kill_switch_blocked',
  'control_plane_error',
] as const
export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number]

export const CONNECTOR_REMEDIATION_ACTIONS = [
  'none',
  'reauth',
  'refresh_token',
  'configure',
  'install_driver',
  'wait_retry',
  'reconcile',
  'enable',
  'inspect_logs',
] as const
export type ConnectorRemediationAction = (typeof CONNECTOR_REMEDIATION_ACTIONS)[number]

export const CONNECTOR_V2_DELIVERY_STATUSES = ['ok', 'failed', 'retrying', 'unknown'] as const
export type ConnectorV2DeliveryStatus = (typeof CONNECTOR_V2_DELIVERY_STATUSES)[number]

export interface ConnectorDiagnostic {
  error_code: ConnectorErrorCode
  http_status?: number
  /** Required (>= 1000) when `health_state === 'rate_limited'`. */
  retry_after_ms?: number
  rate_limit_remaining?: number
  /** Redacted human-readable diagnostic summary — must never contain secrets or host paths. */
  diagnostic_hint: string
  remediation_action: ConnectorRemediationAction
  /** Redacted config anchor such as `credentials:feishu.app_secret`. */
  remediation_target?: string
  /** Delivery refs whose outcome is unknown when `health_state === 'reconcile_required'`. */
  unknown_delivery_refs?: string[]
  last_probe_at: string
}

export interface ConnectorCapabilityScopes {
  inbound: boolean
  outbound: boolean
  sync: boolean
  interactive_form: boolean
  webhook: boolean
}

export interface ConnectorStats24h {
  received: number
  sent: number
  failed: number
  unknown: number
}

export type ConnectorConfigSummaryValue = string | number | boolean

export interface ConnectorV2Record {
  schema: typeof CONNECTOR_V2_SCHEMA
  id: string
  kind: ConnectorKind
  display_name: string
  enabled: boolean
  health_state: ConnectorHealthState
  /** Redacted summary only — must never contain plaintext secrets or credentials. */
  config_summary: Record<string, ConnectorConfigSummaryValue>
  capability_scopes: ConnectorCapabilityScopes
  diagnostic: ConnectorDiagnostic
  routes: ConnectorRouteRule[]
  stats_24h: ConnectorStats24h
  revision: number
  updated_at: string
  last_sync_at?: string
}

/** Alias matching R2 design spec terminology. */
export type UnifiedConnectorRecord = ConnectorV2Record

export interface ConnectorV2ListResponse {
  schema: typeof CONNECTOR_V2_SCHEMA
  items: ConnectorV2Record[]
  total: number
}

export interface ConnectorV2DeliveryLog {
  id: string
  connector_id: string
  direction: 'inbound' | 'outbound'
  status: ConnectorV2DeliveryStatus
  summary: string
  created_at: string
  error?: string
}

export const connectorHealthStateSchema = z.enum(CONNECTOR_HEALTH_STATES)
export const connectorErrorCodeSchema = z.enum(CONNECTOR_ERROR_CODES)
export const connectorRemediationActionSchema = z.enum(CONNECTOR_REMEDIATION_ACTIONS)

export const connectorDiagnosticSchema = z.object({
  error_code: connectorErrorCodeSchema,
  http_status: z.number().int().min(100).max(599).optional(),
  retry_after_ms: z.number().int().min(0).optional(),
  rate_limit_remaining: z.number().int().min(0).optional(),
  diagnostic_hint: z.string(),
  remediation_action: connectorRemediationActionSchema,
  remediation_target: z.string().optional(),
  unknown_delivery_refs: z.array(z.string()).optional(),
  last_probe_at: z.string(),
})

export const connectorV2RecordSchema = z.object({
  schema: z.literal(CONNECTOR_V2_SCHEMA),
  id: z.string().min(1),
  kind: z.enum(CONNECTOR_KINDS),
  display_name: z.string().min(1),
  enabled: z.boolean(),
  health_state: connectorHealthStateSchema,
  config_summary: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  capability_scopes: z.object({
    inbound: z.boolean(),
    outbound: z.boolean(),
    sync: z.boolean(),
    interactive_form: z.boolean(),
    webhook: z.boolean(),
  }),
  diagnostic: connectorDiagnosticSchema,
  routes: z.array(
    z.object({
      id: z.string(),
      enabled: z.boolean(),
      match_channel: z.string().optional(),
      match_keyword: z.string().optional(),
      match_sender: z.string().optional(),
      target_kind: z.enum(['inbox', 'task_template', 'bot']),
      target_ref: z.string(),
      target_label: z.string(),
    }),
  ),
  stats_24h: z.object({
    received: z.number().int().min(0),
    sent: z.number().int().min(0),
    failed: z.number().int().min(0),
    unknown: z.number().int().min(0),
  }),
  revision: z.number().int().min(0),
  updated_at: z.string(),
  last_sync_at: z.string().optional(),
})

const SECRET_SUMMARY_KEY_RE = /(secret|token|password|passwd|api_?key|private_?key|cookie|authorization|credential)/i

/**
 * Redacts any key/value in `config_summary` that looks like a plaintext secret.
 * Allows explicit boolean/hint keys (e.g., `app_id_configured: true`, `token_hint: "cli_••••9a2f"`).
 */
export function sanitizeConnectorConfigSummary(
  raw: Record<string, unknown> | undefined | null,
): Record<string, ConnectorConfigSummaryValue> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, ConnectorConfigSummaryValue> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean' || typeof value === 'number') {
      out[key] = value
      continue
    }
    if (typeof value !== 'string') continue
    const isHintKey = key.endsWith('_hint') || key.endsWith('_configured') || key === 'required_fields'
    if (!isHintKey && (SECRET_SUMMARY_KEY_RE.test(key) || looksSecret(value))) {
      out[key] = '[REDACTED]'
      continue
    }
    out[key] = looksSecret(value) ? '[REDACTED]' : value
  }
  return out
}

const HEALTH_STATE_ALIASES: Record<string, ConnectorHealthState> = {
  ready: 'ready',
  connected: 'ready',
  unconfigured: 'unconfigured',
  config_missing: 'unconfigured',
  not_configured: 'unconfigured',
  not_installed: 'unconfigured',
  needs_setup: 'unconfigured',
  unauthorized: 'unauthorized',
  unauthenticated: 'unauthorized',
  expired_token: 'expired_token',
  auth_expired: 'expired_token',
  token_expired: 'expired_token',
  rate_limited: 'rate_limited',
  degraded: 'degraded',
  degraded_partial: 'degraded',
  unreachable: 'unreachable',
  timeout_unreachable: 'unreachable',
  disconnected: 'unreachable',
  reconcile_required: 'reconcile_required',
  disabled: 'disabled',
  blocked: 'disabled',
  unknown: 'unknown',
}

/**
 * Fail-Closed normalizer from any legacy or v2 health state string into the 10 canonical states.
 * Unrecognized strings conservatively map to `'unknown'` (never optimistically to `'ready'`).
 */
export function normalizeConnectorHealthState(raw: unknown): ConnectorHealthState {
  if (typeof raw !== 'string') return 'unknown'
  return HEALTH_STATE_ALIASES[raw.trim().toLowerCase()] ?? 'unknown'
}

export function mapLegacyConnectorStatusToHealthState(
  status: ConnectorStatus | string,
  errorCode?: ConnectorErrorCode,
): ConnectorHealthState {
  if (errorCode === 'unauthorized' || errorCode === 'scope_insufficient') return 'unauthorized'
  if (errorCode === 'token_expired') return 'expired_token'
  if (errorCode === 'rate_limited') return 'rate_limited'
  if (errorCode === 'reconcile_required') return 'reconcile_required'
  if (errorCode === 'kill_switch_blocked') return 'disabled'
  return normalizeConnectorHealthState(status)
}

export function healthStateToLegacyStatus(state: ConnectorHealthState): ConnectorStatus {
  switch (state) {
    case 'ready':
      return 'connected'
    case 'degraded':
    case 'rate_limited':
    case 'expired_token':
    case 'reconcile_required':
      return 'degraded'
    case 'unconfigured':
      return 'unconfigured'
    case 'unauthorized':
    case 'unreachable':
    case 'disabled':
    case 'unknown':
    default:
      return 'disconnected'
  }
}

export function defaultRemediationForHealthState(state: ConnectorHealthState): ConnectorRemediationAction {
  switch (state) {
    case 'ready':
      return 'none'
    case 'unconfigured':
      return 'configure'
    case 'unauthorized':
      return 'reauth'
    case 'expired_token':
      return 'refresh_token'
    case 'rate_limited':
      return 'wait_retry'
    case 'degraded':
    case 'unreachable':
      return 'inspect_logs'
    case 'reconcile_required':
    case 'unknown':
      return 'reconcile'
    case 'disabled':
      return 'enable'
  }
}

export function defaultErrorCodeForHealthState(state: ConnectorHealthState): ConnectorErrorCode {
  switch (state) {
    case 'ready':
      return 'none'
    case 'unconfigured':
      return 'config_missing'
    case 'unauthorized':
      return 'unauthorized'
    case 'expired_token':
      return 'token_expired'
    case 'rate_limited':
      return 'rate_limited'
    case 'degraded':
      return 'partial_capability_degraded'
    case 'unreachable':
      return 'network_unreachable'
    case 'reconcile_required':
    case 'unknown':
      return 'reconcile_required'
    case 'disabled':
      return 'kill_switch_blocked'
  }
}

/**
 * Upgrades a legacy Wave 5 `ConnectorRecord` into a canonical `ConnectorV2Record`.
 */
export function connectorRecordToV2(record: ConnectorRecord, nowIso = new Date().toISOString()): ConnectorV2Record {
  const healthState = mapLegacyConnectorStatusToHealthState(record.status)
  const isReady = healthState === 'ready'
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: record.id,
    kind: record.kind,
    display_name: record.name,
    enabled: record.enabled,
    health_state: healthState,
    config_summary: sanitizeConnectorConfigSummary(record.config_summary),
    capability_scopes: {
      inbound: isReady || healthState === 'degraded',
      outbound: isReady,
      sync: isReady || healthState === 'degraded',
      interactive_form: isReady && (record.kind === 'feishu' || record.kind === 'slack'),
      webhook: isReady && (record.kind === 'webhook' || record.kind === 'github' || record.kind === 'gitea'),
    },
    diagnostic: {
      error_code: defaultErrorCodeForHealthState(healthState),
      diagnostic_hint: record.last_error || (isReady ? '连接器在线，入站与出站状态正常' : '请核对连接器状态与配置'),
      remediation_action: defaultRemediationForHealthState(healthState),
      last_probe_at: record.last_sync_at ?? nowIso,
    },
    routes: record.routes,
    stats_24h: {
      received: record.messages_24h,
      sent: 0,
      failed: 0,
      unknown: 0,
    },
    revision: 1,
    updated_at: record.last_sync_at ?? nowIso,
    ...(record.last_sync_at ? { last_sync_at: record.last_sync_at } : {}),
  }
}

/**
 * Downgrades a `ConnectorV2Record` into a legacy `ConnectorRecord` for backward-compatible consumers.
 */
export function connectorV2ToLegacyRecord(record: ConnectorV2Record): ConnectorRecord {
  return {
    id: record.id,
    kind: record.kind,
    name: record.display_name,
    status: healthStateToLegacyStatus(record.health_state),
    enabled: record.enabled,
    config_summary: sanitizeConnectorConfigSummary(record.config_summary),
    routes: record.routes,
    messages_24h: record.stats_24h.received + record.stats_24h.sent,
    ...(record.last_sync_at ? { last_sync_at: record.last_sync_at } : {}),
    ...(record.diagnostic.error_code !== 'none' ? { last_error: record.diagnostic.diagnostic_hint } : {}),
  }
}

// The registry endpoint can return legacy center rows or versioned records. Keep
// absent legacy statistics absent so clients can distinguish them from measured zeroes.
const legacyConnectorSchema = z.object({
  id: z.string().min(1), kind: z.enum(CONNECTOR_KINDS), name: z.string().min(1),
  status: z.enum(CONNECTOR_STATUSES), enabled: z.boolean(),
  config_summary: connectorV2RecordSchema.shape.config_summary,
  routes: connectorV2RecordSchema.shape.routes, messages_24h: z.number().int().nonnegative(),
  last_sync_at: z.string().optional(), last_error: z.string().optional(),
  schema: z.never().optional(),
})
export const connectorWireRecordSchema = z.union([connectorV2RecordSchema, legacyConnectorSchema])
  .transform(record => ({ ...record, config_summary: sanitizeConnectorConfigSummary(record.config_summary) }))
export type ConnectorWireRecord = ConnectorRecord | ConnectorV2Record
export const connectorRegistryListSchema = z.object({
  items: z.array(connectorWireRecordSchema), total: z.number().int().nonnegative(),
})
export const connectorMutationSchema = z.object({ connector: connectorWireRecordSchema })
export const connectorActionReceiptSchema = z.object({
  ok: z.literal(true), connector: connectorWireRecordSchema, message: z.string().optional(),
  scanned: z.number().int().nonnegative().optional(), latency_ms: z.number().nonnegative().optional(),
  reconciled_count: z.number().int().nonnegative().optional(),
})
export type ConnectorActionReceipt = z.infer<typeof connectorActionReceiptSchema>
export const connectorDeletionSchema = z.object({ deleted: z.literal(true), id: z.string().min(1) })
export const connectorDeliveriesSchema = z.object({ deliveries: z.array(z.object({
  id: z.string().min(1), connector_id: z.string().min(1), direction: z.enum(['inbound', 'outbound']),
  status: z.enum(CONNECTOR_V2_DELIVERY_STATUSES), summary: z.string(), created_at: z.string(), error: z.string().optional(),
})) })
