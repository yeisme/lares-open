import { describe, expect, test } from 'bun:test'
import {
  BOT_DND_MIME_TYPE,
  BOT_DROP_ACTIONS,
  CONNECTOR_DELIVERY_DIRECTIONS,
  CONNECTOR_DELIVERY_STATUSES,
  CONNECTOR_KINDS,
  CONNECTOR_ROUTE_TARGET_KINDS,
  CONNECTOR_STATUSES,
  ENTITY_DRAG_KINDS,
  FLEET_STATS_RANGES,
  HOST_DIRECT_AUTH_TYPES,
  HOST_DIRECT_PROTOCOLS,
  HOST_PROBE_STATUSES,
  HOST_SERVICE_KINDS,
  OMNICHANNEL_INBOX_CHANNELS,
  OMNICHANNEL_INBOX_STATUSES,
  type BotDragPayload,
  type BotDropAction,
  type ConnectorDeliveryLog,
  type ConnectorKind,
  type ConnectorRecord,
  type ConnectorRouteRule,
  type ConnectorRouteTargetKind,
  type ConnectorStatus,
  type EntityDragPayload,
  type FleetStatsResponse,
  type HostDirectAuthType,
  type HostDirectEndpoint,
  type HostDirectProtocol,
  type HostProbeRequest,
  type HostProbeResponse,
  type HostServiceDescriptor,
  type HostStatsPoint,
  type HostStatsSummary,
  type LaresDragPayload,
  type OmnichannelInboxItem,
} from '../src/index'

describe('wave 5 phase 0 contracts', () => {
  test('exports fleet-direct constants and types cleanly', () => {
    expect(HOST_DIRECT_PROTOCOLS).toEqual(['https', 'http', 'ws', 'wss', 'ssh', 'lares-node'])
    expect(HOST_DIRECT_AUTH_TYPES).toEqual(['bearer', 'setup_code', 'ssh_key', 'none'])
    expect(HOST_SERVICE_KINDS).toEqual(['lares-api', 'herdr', 'ssh', 'web-preview', 'custom'])
    expect(HOST_PROBE_STATUSES).toEqual(['reachable', 'degraded', 'unreachable', 'unknown'])
    expect(FLEET_STATS_RANGES).toEqual(['24h', '7d'])

    const protocol: HostDirectProtocol = 'https'
    const authType: HostDirectAuthType = 'bearer'
    const service: HostServiceDescriptor = {
      name: 'lares-hub',
      protocol,
      port: 8443,
      path: '/api',
      url: 'https://studio.example.internal:8443/api',
      kind: 'lares-api',
      healthy: true,
    }
    const endpoint: HostDirectEndpoint = {
      host_ref: 'host_studio_1',
      label: 'Mac Studio',
      address: 'studio.example.internal',
      port: 8443,
      protocol,
      base_path: '/api',
      auth_type: authType,
      tls_verify: true,
      services: [service],
      last_rtt_ms: 14,
      probe_status: 'reachable',
      updated_at: '2026-12-01T10:00:00Z',
    }
    const probeReq: HostProbeRequest = {
      host_ref: endpoint.host_ref,
      address: endpoint.address,
      port: endpoint.port,
      protocol: endpoint.protocol,
      tls_verify: true,
    }
    const probeRes: HostProbeResponse = {
      reachable: true,
      rtt_ms: 14,
      tls_valid: true,
      discovered_services: [service],
    }
    const point: HostStatsPoint = {
      timestamp: '2026-12-01T10:00:00Z',
      cpu_pct: 22.5,
      mem_pct: 48.1,
      active_ptys: 3,
      active_agents: 2,
    }
    const summary: HostStatsSummary = {
      host_ref: endpoint.host_ref,
      label: endpoint.label,
      online: true,
      rtt_ms: 14,
      cpu_pct: 22.5,
      mem_pct: 48.1,
      disk_pct: 61.0,
      agent_run_count: 18,
      agent_success_rate: 0.94,
      avg_duration_ms: 42000,
      total_tokens: 185000,
      total_cost_usd: 1.42,
      active_forwards: 2,
      series: [point],
    }
    const stats: FleetStatsResponse = {
      range: '24h',
      hosts: [summary],
      totals: {
        hosts_total: 1,
        hosts_online: 1,
        agent_run_count: 18,
        agent_success_rate: 0.94,
        avg_duration_ms: 42000,
        total_tokens: 185000,
        total_cost_usd: 1.42,
        active_forwards: 2,
      },
    }

    expect(probeReq.address).toBe('studio.example.internal')
    expect(probeRes.reachable).toBe(true)
    expect(stats.hosts).toHaveLength(1)
    expect(stats.totals.hosts_online).toBe(1)
  })

  test('exports connectors-inbox constants and types cleanly', () => {
    expect(CONNECTOR_KINDS).toEqual([
      'feishu',
      'email',
      'telegram',
      'slack',
      'discord',
      'wecom',
      'github',
      'gitea',
      'webhook',
    ])
    expect(CONNECTOR_STATUSES).toEqual(['connected', 'degraded', 'disconnected', 'unconfigured'])
    expect(CONNECTOR_ROUTE_TARGET_KINDS).toEqual(['inbox', 'task_template', 'bot'])
    expect(CONNECTOR_DELIVERY_DIRECTIONS).toEqual(['inbound', 'outbound'])
    expect(CONNECTOR_DELIVERY_STATUSES).toEqual(['ok', 'failed', 'retrying'])
    expect(OMNICHANNEL_INBOX_CHANNELS).toContain('approval')
    expect(OMNICHANNEL_INBOX_CHANNELS).toContain('system')
    expect(OMNICHANNEL_INBOX_STATUSES).toEqual(['unread', 'snoozed', 'settled'])

    const kind: ConnectorKind = 'feishu'
    const status: ConnectorStatus = 'connected'
    const targetKind: ConnectorRouteTargetKind = 'bot'
    const rule: ConnectorRouteRule = {
      id: 'rule_1',
      enabled: true,
      match_channel: 'ops-alerts',
      match_keyword: 'deploy',
      target_kind: targetKind,
      target_ref: 'bot_release',
      target_label: 'Release Bot',
    }
    const connector: ConnectorRecord = {
      id: 'conn_feishu_1',
      kind,
      name: 'Feishu Prod',
      status,
      enabled: true,
      config_summary: { app_id_masked: 'cli_***89', webhook_configured: true },
      routes: [rule],
      messages_24h: 42,
      last_sync_at: '2026-12-01T10:00:00Z',
    }
    const delivery: ConnectorDeliveryLog = {
      id: 'del_1',
      connector_id: connector.id,
      direction: 'inbound',
      status: 'ok',
      summary: 'Routed deploy alert to Release Bot',
      created_at: '2026-12-01T10:01:00Z',
    }
    const inboxItem: OmnichannelInboxItem = {
      id: 'inbox_1',
      channel: 'feishu',
      connector_id: connector.id,
      sender: 'Alice',
      subject: 'Deploy check',
      preview: 'Ready to promote build #42',
      body: 'Ready to promote build #42 to staging.',
      status: 'unread',
      linked_bot_ref: 'bot_release',
      created_at: '2026-12-01T10:01:00Z',
    }

    expect(connector.routes).toHaveLength(1)
    expect(delivery.status).toBe('ok')
    expect(inboxItem.status).toBe('unread')
  })

  test('exports bot-dnd constants and types cleanly', () => {
    expect(BOT_DND_MIME_TYPE).toBe('application/x-lares-dnd+json')
    expect(ENTITY_DRAG_KINDS).toEqual(['task', 'asset', 'inbox_item', 'diff', 'host'])
    expect(BOT_DROP_ACTIONS).toEqual([
      'open_pane',
      'swarm_room',
      'handoff',
      'analyze_asset',
      'draft_reply',
      'bind_host',
      'attach_context',
    ])

    const botPayload: BotDragPayload = {
      kind: 'bot',
      bot_ref: 'bot_architect',
      name: 'Architect',
      status: 'online',
    }
    const entityPayload: EntityDragPayload = {
      kind: 'host',
      ref: 'host_studio_1',
      title: 'Mac Studio',
      subtitle: '14ms · 2 agents',
      meta: { protocol: 'https' },
    }
    const action: BotDropAction = 'bind_host'
    const payloads: LaresDragPayload[] = [botPayload, entityPayload]

    expect(payloads.map((p) => p.kind)).toEqual(['bot', 'host'])
    expect(action).toBe('bind_host')
  })
})
