/**
 * Wave 5 Phase 0 Contract: Connector Center & Omnichannel Inbox
 *
 * Independent connector registry, routing rules, redacted config summaries,
 * delivery logs, and unified omnichannel inbox items.
 */

export const CONNECTOR_KINDS = [
  'feishu',
  'email',
  'telegram',
  'slack',
  'discord',
  'wecom',
  'github',
  'gitea',
  'webhook',
] as const
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number]

export const CONNECTOR_STATUSES = ['connected', 'degraded', 'disconnected', 'unconfigured'] as const
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number]

export const CONNECTOR_ROUTE_TARGET_KINDS = ['inbox', 'task_template', 'bot'] as const
export type ConnectorRouteTargetKind = (typeof CONNECTOR_ROUTE_TARGET_KINDS)[number]

export const CONNECTOR_DELIVERY_DIRECTIONS = ['inbound', 'outbound'] as const
export type ConnectorDeliveryDirection = (typeof CONNECTOR_DELIVERY_DIRECTIONS)[number]

export const CONNECTOR_DELIVERY_STATUSES = ['ok', 'failed', 'retrying'] as const
export type ConnectorDeliveryStatus = (typeof CONNECTOR_DELIVERY_STATUSES)[number]

export const OMNICHANNEL_INBOX_CHANNELS = [...CONNECTOR_KINDS, 'approval', 'system'] as const
export type OmnichannelInboxChannel = ConnectorKind | 'approval' | 'system'

export const OMNICHANNEL_INBOX_STATUSES = ['unread', 'snoozed', 'settled'] as const
export type OmnichannelInboxStatus = (typeof OMNICHANNEL_INBOX_STATUSES)[number]

export interface ConnectorRouteRule {
  id: string
  enabled: boolean
  match_channel?: string
  match_keyword?: string
  match_sender?: string
  target_kind: ConnectorRouteTargetKind
  target_ref: string
  target_label: string
}

export interface ConnectorRecord {
  id: string
  kind: ConnectorKind
  name: string
  status: ConnectorStatus
  enabled: boolean
  /** Redacted summary only — must never contain plaintext secrets or credentials */
  config_summary: Record<string, string | number | boolean>
  routes: ConnectorRouteRule[]
  messages_24h: number
  last_sync_at?: string
  last_error?: string
}

export interface ConnectorDeliveryLog {
  id: string
  connector_id: string
  direction: ConnectorDeliveryDirection
  status: ConnectorDeliveryStatus
  summary: string
  created_at: string
  error?: string
}

export interface OmnichannelInboxItem {
  id: string
  channel: OmnichannelInboxChannel
  connector_id?: string
  sender: string
  subject: string
  preview: string
  body?: string
  status: OmnichannelInboxStatus
  snooze_until?: string
  thread_ref?: string
  linked_task_ref?: string
  linked_bot_ref?: string
  created_at: string
}
