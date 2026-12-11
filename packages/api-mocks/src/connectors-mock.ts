import {
  CONNECTOR_V2_SCHEMA,
  sanitizeConnectorConfigSummary,
  type ConnectorErrorCode,
  type ConnectorHealthState,
  type ConnectorKind,
  type ConnectorRouteRule,
  type ConnectorV2DeliveryLog,
  type ConnectorV2ListResponse,
  type ConnectorV2Record,
} from '@pa/contracts'
import type { ConnectorPatch, ConnectorsTransport } from '@pa/api-client/connectors-api'
import { transportFailure, type TransportResult } from '@pa/api-client/transport-result'
import type { ConnectorActionReceipt } from '@pa/contracts'
import { isMockModeEnabled, mockQueryParams } from '@pa/api-client/mock-mode'

export const CONNECTOR_MOCK_SCENARIO_IDS = [
  'agent_team_ops',
  'connector_ready',
  'connector_unauthorized_401',
  'connector_expired_token',
  'connector_rate_limited_429',
  'connector_config_missing',
  'connector_degraded_partial',
  'connector_timeout_unreachable',
  'connector_reconcile_unknown',
  'connector_empty_catalog',
  'connector_matrix',
] as const
export type ConnectorMockScenarioId = (typeof CONNECTOR_MOCK_SCENARIO_IDS)[number]

export interface ConnectorMockActionResult {
  ok: boolean
  http_status: number
  error_code: ConnectorErrorCode
  latency_ms?: number
  scanned?: number
  retry_after_ms?: number
  reconciled_count?: number
  message: string
  connector?: ConnectorV2Record
}

export interface MockConnectorsTransportOptions {
  /** Query string or URL checked against `?mode=mock`. */
  search?: string
  /** Optional explicit scenario override. */
  scenario?: ConnectorMockScenarioId
  /** Explicit override for unit tests that instantiate the transport directly without a URL. */
  force?: boolean
}

export class MockConnectorsGateError extends Error {
  readonly code = 'mock_mode_required'
  constructor(message = 'MockConnectorsTransport is strictly gated behind ?mode=mock.') {
    super(message)
    this.name = 'MockConnectorsGateError'
  }
}

const FIXED_PROBE_ISO = '2026-12-03T10:00:00.000Z'

export function resolveConnectorMockScenario(search?: string): ConnectorMockScenarioId {
  const params = mockQueryParams(search)
  const raw = params.get('scenario')?.trim()
  if (!raw || raw === 'normal') return 'agent_team_ops'
  if ((CONNECTOR_MOCK_SCENARIO_IDS as readonly string[]).includes(raw)) {
    return raw as ConnectorMockScenarioId
  }
  return 'agent_team_ops'
}

function makeReadyFeishu(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_feishu_ready',
    kind: 'feishu',
    display_name: '飞书 / Lark · 运营主群',
    enabled: true,
    health_state: 'ready',
    config_summary: {
      app_id_hint: 'cli_••••9a2f',
      mode: 'long_connection',
      webhook_verified: true,
    },
    capability_scopes: {
      inbound: true,
      outbound: true,
      sync: true,
      interactive_form: true,
      webhook: true,
    },
    diagnostic: {
      error_code: 'none',
      http_status: 200,
      diagnostic_hint: '长连接与 Webhook 签名校验正常',
      remediation_action: 'none',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [
      {
        id: 'route_mock_feishu_1',
        enabled: true,
        match_channel: '运营值班群',
        match_keyword: '审批',
        target_kind: 'bot',
        target_ref: 'bot_steward',
        target_label: '大管家 Bot',
      },
    ],
    stats_24h: { received: 42, sent: 18, failed: 0, unknown: 0 },
    revision: 3,
    updated_at: FIXED_PROBE_ISO,
    last_sync_at: FIXED_PROBE_ISO,
  }
}

function makeReadyDiscord(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_discord_ready',
    kind: 'discord',
    display_name: 'Discord · Agent Ops',
    enabled: true,
    health_state: 'ready',
    config_summary: {
      guild_id_hint: 'gld_••••3104',
      mode: 'gateway',
      slash_registered: true,
    },
    capability_scopes: {
      inbound: true,
      outbound: true,
      sync: true,
      interactive_form: false,
      webhook: true,
    },
    diagnostic: {
      error_code: 'none',
      http_status: 200,
      diagnostic_hint: 'Gateway 心跳稳定，入站与出站健康',
      remediation_action: 'none',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [
      {
        id: 'route_mock_discord_1',
        enabled: true,
        match_channel: '#ops-triage',
        target_kind: 'inbox',
        target_ref: 'inbox_default',
        target_label: '董事会收件箱',
      },
    ],
    stats_24h: { received: 29, sent: 14, failed: 0, unknown: 0 },
    revision: 2,
    updated_at: FIXED_PROBE_ISO,
    last_sync_at: FIXED_PROBE_ISO,
  }
}

function makeUnauthorizedGitea(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_gitea_401',
    kind: 'gitea',
    display_name: 'Gitea · 内部代码仓',
    enabled: true,
    health_state: 'unauthorized',
    config_summary: {
      base_url: 'https://git.internal.example',
      token_hint: 'gt_••••41ab',
    },
    capability_scopes: {
      inbound: false,
      outbound: false,
      sync: false,
      interactive_form: false,
      webhook: true,
    },
    diagnostic: {
      error_code: 'unauthorized',
      http_status: 401,
      diagnostic_hint: 'API Token 被上游拒绝（401 Unauthorized），请检查或重新绑定凭据',
      remediation_action: 'reauth',
      remediation_target: 'credentials:gitea.access_token',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [],
    stats_24h: { received: 0, sent: 0, failed: 3, unknown: 0 },
    revision: 2,
    updated_at: FIXED_PROBE_ISO,
  }
}

function makeExpiredTokenFeishu(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_feishu_expired',
    kind: 'feishu',
    display_name: '飞书 / Lark · 审批中心',
    enabled: true,
    health_state: 'expired_token',
    config_summary: {
      app_id_hint: 'cli_••••7c81',
      tenant_key_hint: 'tn_••••12ef',
    },
    capability_scopes: {
      inbound: false,
      outbound: false,
      sync: false,
      interactive_form: true,
      webhook: true,
    },
    diagnostic: {
      error_code: 'token_expired',
      http_status: 401,
      diagnostic_hint: 'OAuth 访问令牌已于 2 小时前过期，需刷新授权恢复同步',
      remediation_action: 'refresh_token',
      remediation_target: 'oauth:feishu.tenant_access_token',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [
      {
        id: 'route_mock_feishu_exp_1',
        enabled: true,
        match_keyword: '发布',
        target_kind: 'bot',
        target_ref: 'bot_release',
        target_label: '发布值班 Bot',
      },
    ],
    stats_24h: { received: 16, sent: 7, failed: 2, unknown: 0 },
    revision: 4,
    updated_at: FIXED_PROBE_ISO,
  }
}

function makeRateLimitedGithub(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_github_429',
    kind: 'github',
    display_name: 'GitHub · Issues & PRs',
    enabled: true,
    health_state: 'rate_limited',
    config_summary: {
      org: 'yeisme',
      installation_hint: 'inst_••••8812',
    },
    capability_scopes: {
      inbound: true,
      outbound: false,
      sync: false,
      interactive_form: false,
      webhook: true,
    },
    diagnostic: {
      error_code: 'rate_limited',
      http_status: 429,
      retry_after_ms: 45_000,
      rate_limit_remaining: 0,
      diagnostic_hint: '已触达 GitHub API 速率上限，冷却 45 秒后恢复',
      remediation_action: 'wait_retry',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [],
    stats_24h: { received: 84, sent: 12, failed: 1, unknown: 0 },
    revision: 5,
    updated_at: FIXED_PROBE_ISO,
  }
}

function makeConfigMissingSlack(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_slack_unconfigured',
    kind: 'slack',
    display_name: 'Slack · 工作区频道',
    enabled: false,
    health_state: 'unconfigured',
    config_summary: {
      mode: 'not_configured',
      required_fields: 'bot_token,signing_secret',
    },
    capability_scopes: {
      inbound: false,
      outbound: false,
      sync: false,
      interactive_form: false,
      webhook: false,
    },
    diagnostic: {
      error_code: 'config_missing',
      diagnostic_hint: '尚未配置 Bot Token 与 Signing Secret',
      remediation_action: 'configure',
      remediation_target: 'credentials:slack.bot_token',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [],
    stats_24h: { received: 0, sent: 0, failed: 0, unknown: 0 },
    revision: 1,
    updated_at: FIXED_PROBE_ISO,
  }
}

function makeDegradedEmail(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_email_degraded',
    kind: 'email',
    display_name: 'Email (IMAP/SMTP) · 值班收件箱',
    enabled: true,
    health_state: 'degraded',
    config_summary: {
      imap_host: 'imap.ops.example',
      smtp_host: 'smtp.ops.example',
      imap_ok: true,
      smtp_ok: false,
    },
    capability_scopes: {
      inbound: true,
      outbound: false,
      sync: true,
      interactive_form: false,
      webhook: false,
    },
    diagnostic: {
      error_code: 'partial_capability_degraded',
      http_status: 502,
      diagnostic_hint: 'IMAP 收信正常，但 SMTP 发信端口连接被拒，出站投递已暂停',
      remediation_action: 'inspect_logs',
      remediation_target: 'config:email.smtp_port',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [
      {
        id: 'route_mock_email_1',
        enabled: true,
        match_sender: 'alerts@ops.example',
        target_kind: 'inbox',
        target_ref: 'inbox_ops',
        target_label: '运维告警收件箱',
      },
    ],
    stats_24h: { received: 21, sent: 0, failed: 4, unknown: 0 },
    revision: 6,
    updated_at: FIXED_PROBE_ISO,
    last_sync_at: FIXED_PROBE_ISO,
  }
}

function makeUnreachableWebhook(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_webhook_unreachable',
    kind: 'webhook',
    display_name: '通用 Webhook · 外部事件钩子',
    enabled: true,
    health_state: 'unreachable',
    config_summary: {
      endpoint: 'https://hooks.partner.example/lares',
      hmac_configured: true,
    },
    capability_scopes: {
      inbound: false,
      outbound: false,
      sync: false,
      interactive_form: false,
      webhook: false,
    },
    diagnostic: {
      error_code: 'upstream_timeout',
      http_status: 504,
      diagnostic_hint: '探测目标端点超时（> 8000ms），请检查网络连通性或服务存活',
      remediation_action: 'inspect_logs',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [],
    stats_24h: { received: 5, sent: 2, failed: 6, unknown: 0 },
    revision: 3,
    updated_at: FIXED_PROBE_ISO,
  }
}

function makeReconcileWecom(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_wecom_reconcile',
    kind: 'wecom',
    display_name: '企业微信 · 内部应用',
    enabled: true,
    health_state: 'reconcile_required',
    config_summary: {
      corp_id_hint: 'ww_••••5d21',
      agent_id: 1000012,
    },
    capability_scopes: {
      inbound: true,
      outbound: false,
      sync: false,
      interactive_form: false,
      webhook: true,
    },
    diagnostic: {
      error_code: 'reconcile_required',
      diagnostic_hint: '有 2 条出站投递状态未知（网络中断于回执前），禁止盲目重发，请先对账确认',
      remediation_action: 'reconcile',
      unknown_delivery_refs: ['dlv_unk_01', 'dlv_unk_02'],
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [],
    stats_24h: { received: 10, sent: 4, failed: 0, unknown: 2 },
    revision: 7,
    updated_at: FIXED_PROBE_ISO,
  }
}

function makeDisabledTelegram(): ConnectorV2Record {
  return {
    schema: CONNECTOR_V2_SCHEMA,
    id: 'conn_mock_telegram_disabled',
    kind: 'telegram',
    display_name: 'Telegram · Bot 通道',
    enabled: false,
    health_state: 'disabled',
    config_summary: {
      bot_username: '@lares_ops_bot',
      kill_switch: true,
    },
    capability_scopes: {
      inbound: false,
      outbound: false,
      sync: false,
      interactive_form: false,
      webhook: false,
    },
    diagnostic: {
      error_code: 'kill_switch_blocked',
      diagnostic_hint: '通道已被手动停用或处于 Kill-Switch 保护态',
      remediation_action: 'enable',
      last_probe_at: FIXED_PROBE_ISO,
    },
    routes: [],
    stats_24h: { received: 0, sent: 0, failed: 0, unknown: 0 },
    revision: 2,
    updated_at: FIXED_PROBE_ISO,
  }
}

function buildScenarioRecords(scenario: ConnectorMockScenarioId): ConnectorV2Record[] {
  switch (scenario) {
    case 'agent_team_ops':
    case 'connector_ready':
      return [makeReadyFeishu(), makeReadyDiscord()]
    case 'connector_unauthorized_401':
      return [makeUnauthorizedGitea()]
    case 'connector_expired_token':
      return [makeExpiredTokenFeishu()]
    case 'connector_rate_limited_429':
      return [makeRateLimitedGithub()]
    case 'connector_config_missing':
      return [makeConfigMissingSlack()]
    case 'connector_degraded_partial':
      return [makeDegradedEmail()]
    case 'connector_timeout_unreachable':
      return [makeUnreachableWebhook()]
    case 'connector_reconcile_unknown':
      return [makeReconcileWecom()]
    case 'connector_empty_catalog':
      return []
    case 'connector_matrix':
      return [
        makeReadyDiscord(),
        makeUnauthorizedGitea(),
        makeExpiredTokenFeishu(),
        makeRateLimitedGithub(),
        makeConfigMissingSlack(),
        makeDegradedEmail(),
        makeUnreachableWebhook(),
        makeReconcileWecom(),
        makeDisabledTelegram(),
      ]
  }
}

function buildInitialDeliveries(records: ConnectorV2Record[]): Map<string, ConnectorV2DeliveryLog[]> {
  const map = new Map<string, ConnectorV2DeliveryLog[]>()
  for (const rec of records) {
    if (rec.health_state === 'reconcile_required') {
      map.set(rec.id, [
        {
          id: 'dlv_unk_01',
          connector_id: rec.id,
          direction: 'outbound',
          status: 'unknown',
          summary: '审批通知卡片投递回执超时，结果未知（待对账）',
          created_at: FIXED_PROBE_ISO,
          error: 'reconcile_required',
        },
        {
          id: 'dlv_unk_02',
          connector_id: rec.id,
          direction: 'outbound',
          status: 'unknown',
          summary: '日报摘要出站连接中断，结果未知（待对账）',
          created_at: FIXED_PROBE_ISO,
          error: 'reconcile_required',
        },
      ])
    } else if (rec.health_state === 'ready') {
      map.set(rec.id, [
        {
          id: `dlv_ok_${rec.kind}_1`,
          connector_id: rec.id,
          direction: 'inbound',
          status: 'ok',
          summary: '入站事件验签通过并已路由至目标会话',
          created_at: FIXED_PROBE_ISO,
        },
      ])
    } else if (rec.health_state === 'degraded') {
      map.set(rec.id, [
        {
          id: `dlv_in_${rec.kind}_1`,
          connector_id: rec.id,
          direction: 'inbound',
          status: 'ok',
          summary: 'IMAP 入站拉取 3 封告警邮件',
          created_at: FIXED_PROBE_ISO,
        },
        {
          id: `dlv_out_${rec.kind}_2`,
          connector_id: rec.id,
          direction: 'outbound',
          status: 'failed',
          summary: 'SMTP 发信连接被拒（502）',
          created_at: FIXED_PROBE_ISO,
          error: 'ECONNREFUSED',
        },
      ])
    } else {
      map.set(rec.id, [])
    }
  }
  return map
}

function cloneRecord(rec: ConnectorV2Record): ConnectorV2Record {
  return {
    ...rec,
    config_summary: { ...rec.config_summary },
    capability_scopes: { ...rec.capability_scopes },
    diagnostic: {
      ...rec.diagnostic,
      ...(rec.diagnostic.unknown_delivery_refs
        ? { unknown_delivery_refs: [...rec.diagnostic.unknown_delivery_refs] }
        : {}),
    },
    routes: rec.routes.map((r) => ({ ...r })),
    stats_24h: { ...rec.stats_24h },
  }
}

/**
 * In-memory mock transport for Wave 14 Connectors V2 (`lares.connector.v2`).
 * Strictly gated behind `?mode=mock` unless `force: true` is explicitly passed in tests.
 */
export class MockConnectorsTransport {
  private readonly scenario: ConnectorMockScenarioId
  private records: ConnectorV2Record[]
  private deliveries: Map<string, ConnectorV2DeliveryLog[]>
  private seq = 1

  constructor(options: MockConnectorsTransportOptions | string = {}) {
    const opts: MockConnectorsTransportOptions =
      typeof options === 'string' ? { search: options } : options
    if (!opts.force && !isMockModeEnabled(opts.search)) {
      throw new MockConnectorsGateError()
    }
    this.scenario = opts.scenario ?? resolveConnectorMockScenario(opts.search)
    this.records = buildScenarioRecords(this.scenario)
    this.deliveries = buildInitialDeliveries(this.records)
  }

  getScenario(): ConnectorMockScenarioId {
    return this.scenario
  }

  async listConnectors(): Promise<ConnectorV2ListResponse> {
    const items = this.records.map(cloneRecord)
    return {
      schema: CONNECTOR_V2_SCHEMA,
      items,
      total: items.length,
    }
  }

  async createConnector(payload: {
    kind: ConnectorKind
    name: string
    config?: Record<string, unknown>
    enabled?: boolean
    routes?: ConnectorRouteRule[]
  }): Promise<ConnectorV2Record> {
    const now = new Date().toISOString()
    const id = `conn_mock_${payload.kind}_${this.seq++}`
    const created: ConnectorV2Record = {
      schema: CONNECTOR_V2_SCHEMA,
      id,
      kind: payload.kind,
      display_name: payload.name,
      enabled: true,
      health_state: 'ready',
      config_summary: sanitizeConnectorConfigSummary(payload.config ?? { configured: true }),
      capability_scopes: {
        inbound: true,
        outbound: true,
        sync: true,
        interactive_form: payload.kind === 'feishu' || payload.kind === 'slack',
        webhook: payload.kind === 'webhook' || payload.kind === 'github' || payload.kind === 'gitea',
      },
      diagnostic: {
        error_code: 'none',
        http_status: 200,
        diagnostic_hint: '已通过 Mock 连接器注册并验证就绪',
        remediation_action: 'none',
        last_probe_at: now,
      },
      routes: [],
      stats_24h: { received: 0, sent: 0, failed: 0, unknown: 0 },
      revision: 1,
      updated_at: now,
      last_sync_at: now,
    }
    this.applyPatch(created, { enabled: payload.enabled, routes: payload.routes })
    this.records = [created, ...this.records]
    this.deliveries.set(id, [])
    return cloneRecord(created)
  }

  /** Result-based adapter for new clients. The Wave 14 methods retain their return shapes. */
  asTransport(): ConnectorsTransport {
    const success = <T>(data: T): TransportResult<T> => ({ ok: true, data })
    const withRecord = async <T>(id: string, work: (rec: ConnectorV2Record) => Promise<T>): Promise<TransportResult<T>> => {
      const rec = this.records.find(row => row.id === id)
      if (!rec) return transportFailure({ tone: 'error', code: 'not_found', message: 'Connector not found.', http_status: 404 })
      return success(await work(rec))
    }
    const action = async (pending: Promise<ConnectorMockActionResult>): Promise<TransportResult<ConnectorActionReceipt>> => {
      const r = await pending
      if (r.ok && r.connector) return success({ ...r, ok: true, connector: r.connector })
      return transportFailure({ tone: r.http_status === 504 || r.error_code === 'reconcile_required' ? 'unknown' : 'error',
        code: r.http_status === 404 ? 'not_found' : r.error_code, message: r.message, http_status: r.http_status,
        ...(r.retry_after_ms !== undefined ? { retry_after_ms: r.retry_after_ms } : {}),
      })
    }
    return {
      listConnectors: async () => success(await this.listConnectors()),
      createConnector: async input => success(await this.createConnector(input)),
      updateConnector: (id, patch) => withRecord(id, async rec => {
        this.applyPatch(rec, patch)
        rec.revision++
        rec.updated_at = new Date().toISOString()
        return cloneRecord(rec)
      }),
      deleteConnector: id => withRecord(id, () => this.deleteConnector(id)),
      probeConnector: id => action(this.testConnector(id)),
      syncConnector: id => action(this.syncConnector(id)),
      reconcileConnector: id => action(this.reconcileConnector(id)),
      reauthConnector: id => action(this.reauthConnector(id)),
      listDeliveries: id => withRecord(id, () => this.listDeliveries(id)),
      saveRoutes: (id, routes) => withRecord(id, () => this.saveRoutes(id, routes)),
    }
  }

  private applyPatch(rec: ConnectorV2Record, patch: ConnectorPatch) {
    if (patch.name !== undefined) rec.display_name = patch.name
    if (patch.config) rec.config_summary = sanitizeConnectorConfigSummary({ ...rec.config_summary, ...patch.config })
    if (patch.routes) rec.routes = structuredClone(patch.routes)
    if (patch.enabled !== undefined && patch.enabled !== rec.enabled) {
      rec.enabled = patch.enabled
      rec.health_state = patch.enabled ? 'unknown' : 'disabled'
      rec.diagnostic = { last_probe_at: rec.diagnostic.last_probe_at,
        error_code: patch.enabled ? 'reconcile_required' : 'kill_switch_blocked', diagnostic_hint: '',
        remediation_action: patch.enabled ? 'reconcile' : 'enable',
      }
    }
  }

  async testConnector(id: string): Promise<ConnectorMockActionResult> {
    const rec = this.records.find((r) => r.id === id)
    if (!rec) {
      return {
        ok: false,
        http_status: 404,
        error_code: 'control_plane_error',
        message: '未找到目标连接器',
      }
    }
    switch (rec.health_state) {
      case 'ready':
        return {
          ok: true,
          http_status: 200,
          error_code: 'none',
          latency_ms: 85,
          message: '连通正常 (85ms)',
          connector: cloneRecord(rec),
        }
      case 'unauthorized':
        return {
          ok: false,
          http_status: 401,
          error_code: 'unauthorized',
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
      case 'expired_token':
        return {
          ok: false,
          http_status: 401,
          error_code: 'token_expired',
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
      case 'rate_limited':
        return {
          ok: false,
          http_status: 429,
          error_code: 'rate_limited',
          retry_after_ms: rec.diagnostic.retry_after_ms ?? 45_000,
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
      case 'unconfigured':
        return {
          ok: false,
          http_status: 400,
          error_code: 'config_missing',
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
      case 'degraded':
        return {
          ok: false,
          http_status: 502,
          error_code: 'partial_capability_degraded',
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
      case 'unreachable':
        return {
          ok: false,
          http_status: 504,
          error_code: 'upstream_timeout',
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
      case 'reconcile_required':
      case 'unknown':
        return {
          ok: false,
          http_status: 409,
          error_code: 'reconcile_required',
          message: '存在未知状态投递，请先执行对账确认，禁止盲目重试',
          connector: cloneRecord(rec),
        }
      case 'disabled':
        return {
          ok: false,
          http_status: 403,
          error_code: 'kill_switch_blocked',
          message: rec.diagnostic.diagnostic_hint,
          connector: cloneRecord(rec),
        }
    }
  }

  async syncConnector(id: string): Promise<ConnectorMockActionResult> {
    const rec = this.records.find((r) => r.id === id)
    if (!rec) {
      return {
        ok: false,
        http_status: 404,
        error_code: 'control_plane_error',
        message: '未找到目标连接器',
      }
    }
    if (rec.health_state === 'ready' || (rec.health_state === 'degraded' && rec.capability_scopes.sync)) {
      const scanned = rec.health_state === 'degraded' ? 3 : 6
      rec.stats_24h = { ...rec.stats_24h, received: rec.stats_24h.received + scanned }
      rec.last_sync_at = new Date().toISOString()
      rec.revision += 1
      return {
        ok: true,
        http_status: 200,
        error_code: 'none',
        scanned,
        message: `同步完成（扫描 ${scanned} 条）`,
        connector: cloneRecord(rec),
      }
    }
    return this.testConnector(id)
  }

  async reauthConnector(id: string): Promise<ConnectorMockActionResult> {
    const rec = this.records.find((r) => r.id === id)
    if (!rec) {
      return {
        ok: false,
        http_status: 404,
        error_code: 'control_plane_error',
        message: '未找到目标连接器',
      }
    }
    const now = new Date().toISOString()
    rec.health_state = 'ready'
    rec.enabled = true
    rec.capability_scopes = { ...rec.capability_scopes, inbound: true, outbound: true, sync: true }
    rec.diagnostic = {
      error_code: 'none',
      http_status: 200,
      diagnostic_hint: '授权已刷新，连接器恢复在线',
      remediation_action: 'none',
      last_probe_at: now,
    }
    rec.revision += 1
    rec.updated_at = now
    return {
      ok: true,
      http_status: 200,
      error_code: 'none',
      message: '授权已刷新，连接器已恢复在线',
      connector: cloneRecord(rec),
    }
  }

  async reconcileConnector(id: string): Promise<ConnectorMockActionResult> {
    const rec = this.records.find((r) => r.id === id)
    if (!rec) {
      return {
        ok: false,
        http_status: 404,
        error_code: 'control_plane_error',
        message: '未找到目标连接器',
      }
    }
    const now = new Date().toISOString()
    const unknownCount = rec.diagnostic.unknown_delivery_refs?.length ?? rec.stats_24h.unknown
    const logs = this.deliveries.get(id) ?? []
    this.deliveries.set(
      id,
      logs.map((entry) =>
        entry.status === 'unknown'
          ? { ...entry, status: 'ok', summary: `${entry.summary} → 已对账确认送达`, error: undefined }
          : entry,
      ),
    )
    rec.health_state = 'ready'
    rec.capability_scopes = { ...rec.capability_scopes, outbound: true, sync: true }
    rec.stats_24h = {
      ...rec.stats_24h,
      sent: rec.stats_24h.sent + unknownCount,
      unknown: 0,
    }
    rec.diagnostic = {
      error_code: 'none',
      http_status: 200,
      diagnostic_hint: `已完成 ${unknownCount} 条未知投递对账，状态恢复健康`,
      remediation_action: 'none',
      last_probe_at: now,
    }
    rec.revision += 1
    rec.updated_at = now
    return {
      ok: true,
      http_status: 200,
      error_code: 'none',
      reconciled_count: unknownCount,
      message: `已完成 ${unknownCount} 条未知投递对账`,
      connector: cloneRecord(rec),
    }
  }

  async deleteConnector(id: string): Promise<{ deleted: true; id: string }> {
    this.records = this.records.filter((r) => r.id !== id)
    this.deliveries.delete(id)
    return { deleted: true, id }
  }

  async listDeliveries(id: string): Promise<ConnectorV2DeliveryLog[]> {
    return (this.deliveries.get(id) ?? []).map((entry) => ({ ...entry }))
  }

  async saveRoutes(id: string, routes: ConnectorRouteRule[]): Promise<ConnectorV2Record> {
    const rec = this.records.find((r) => r.id === id)
    if (!rec) {
      throw new Error(`Connector ${id} not found`)
    }
    rec.routes = routes.map((r) => ({ ...r }))
    rec.revision += 1
    rec.updated_at = new Date().toISOString()
    return cloneRecord(rec)
  }
}

/**
 * Factory gated strictly behind `?mode=mock`.
 */
export function createMockConnectorsTransport(search?: string): MockConnectorsTransport {
  return new MockConnectorsTransport({ search })
}

export type { ConnectorHealthState }
