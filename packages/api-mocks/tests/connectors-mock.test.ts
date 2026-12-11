import { describe, expect, it } from 'bun:test'
import {
  CONNECTOR_HEALTH_STATES,
  CONNECTOR_V2_SCHEMA,
  connectorRecordToV2,
  connectorV2RecordSchema,
  connectorV2ToLegacyRecord,
  normalizeConnectorHealthState,
  sanitizeConnectorConfigSummary,
} from '@pa/contracts'
import {
  CONNECTOR_MOCK_SCENARIO_IDS,
  MockConnectorsGateError,
  MockConnectorsTransport,
  createMockConnectorsTransport,
  resolveConnectorMockScenario,
} from '../src/connectors-mock'

describe('connectors-v2 contract & MockConnectorsTransport', () => {
  it('defines all 10 canonical ConnectorHealthState values and fail-closed normalizer', () => {
    expect(CONNECTOR_HEALTH_STATES).toEqual([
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
    ])
    expect(normalizeConnectorHealthState('connected')).toBe('ready')
    expect(normalizeConnectorHealthState('unauthenticated')).toBe('unauthorized')
    expect(normalizeConnectorHealthState('auth_expired')).toBe('expired_token')
    expect(normalizeConnectorHealthState('config_missing')).toBe('unconfigured')
    expect(normalizeConnectorHealthState('degraded_partial')).toBe('degraded')
    expect(normalizeConnectorHealthState('timeout_unreachable')).toBe('unreachable')
    expect(normalizeConnectorHealthState('mystery_state')).toBe('unknown')
    expect(normalizeConnectorHealthState(null)).toBe('unknown')
  })

  it('redacts secret-looking config_summary keys and values', () => {
    const clean = sanitizeConnectorConfigSummary({
      app_id_hint: 'cli_••••9a2f',
      app_secret: 'super_plain_secret_value_123456',
      api_token: 'sk-1234567890abcdef1234567890abcdef',
      webhook_verified: true,
      agent_id: 1000012,
    })
    expect(clean.app_id_hint).toBe('cli_••••9a2f')
    expect(clean.app_secret).toBe('[REDACTED]')
    expect(clean.api_token).toBe('[REDACTED]')
    expect(clean.webhook_verified).toBe(true)
    expect(clean.agent_id).toBe(1000012)
  })

  it('strictly gates MockConnectorsTransport behind ?mode=mock unless forced', () => {
    expect(() => createMockConnectorsTransport('')).toThrow(MockConnectorsGateError)
    expect(() => createMockConnectorsTransport('?mode=live')).toThrow(MockConnectorsGateError)
    expect(() => createMockConnectorsTransport('?scenario=connector_matrix')).toThrow(MockConnectorsGateError)

    const allowed = createMockConnectorsTransport('?mode=mock&scenario=connector_matrix')
    expect(allowed.getScenario()).toBe('connector_matrix')
  })

  it('resolves default and alias scenario names deterministically', () => {
    expect(resolveConnectorMockScenario('?mode=mock')).toBe('agent_team_ops')
    expect(resolveConnectorMockScenario('?mode=mock&scenario=normal')).toBe('agent_team_ops')
    expect(resolveConnectorMockScenario('?mode=mock&scenario=unknown_preset')).toBe('agent_team_ops')
    expect(resolveConnectorMockScenario('?mode=mock&scenario=connector_rate_limited_429')).toBe(
      'connector_rate_limited_429',
    )
  })

  it('validates every preset scenario against connectorV2RecordSchema with zero secret leaks', async () => {
    for (const scenario of CONNECTOR_MOCK_SCENARIO_IDS) {
      const transport = createMockConnectorsTransport(`?mode=mock&scenario=${scenario}`)
      const list = await transport.listConnectors()
      expect(list.schema).toBe(CONNECTOR_V2_SCHEMA)
      expect(list.total).toBe(list.items.length)
      if (scenario === 'connector_empty_catalog') {
        expect(list.items).toHaveLength(0)
      } else {
        expect(list.items.length).toBeGreaterThan(0)
      }
      for (const item of list.items) {
        expect(() => connectorV2RecordSchema.parse(item)).not.toThrow()
        const serialized = JSON.stringify(item.config_summary)
        expect(serialized).not.toContain('sk-')
        expect(serialized).not.toContain('Bearer ')
      }
    }
  })

  it('simulates all 9 core scenarios + connector_matrix health states and actions', async () => {
    // 1. ready / agent_team_ops
    const readyT = createMockConnectorsTransport('?mode=mock&scenario=agent_team_ops')
    const readyList = await readyT.listConnectors()
    expect(readyList.items.every((i) => i.health_state === 'ready')).toBe(true)
    const readyTest = await readyT.testConnector(readyList.items[0]!.id)
    expect(readyTest.ok).toBe(true)
    expect(readyTest.http_status).toBe(200)
    expect(readyTest.latency_ms).toBeGreaterThan(0)

    // 2. unauthorized 401
    const unauthT = createMockConnectorsTransport('?mode=mock&scenario=connector_unauthorized_401')
    const unauthItem = (await unauthT.listConnectors()).items[0]!
    expect(unauthItem.health_state).toBe('unauthorized')
    expect(unauthItem.diagnostic.remediation_action).toBe('reauth')
    const unauthTest = await unauthT.testConnector(unauthItem.id)
    expect(unauthTest.ok).toBe(false)
    expect(unauthTest.http_status).toBe(401)
    expect(unauthTest.error_code).toBe('unauthorized')

    // 3. expired_token + reauth recovery
    const expT = createMockConnectorsTransport('?mode=mock&scenario=connector_expired_token')
    const expItem = (await expT.listConnectors()).items[0]!
    expect(expItem.health_state).toBe('expired_token')
    expect(expItem.diagnostic.remediation_action).toBe('refresh_token')
    const reauthRes = await expT.reauthConnector(expItem.id)
    expect(reauthRes.ok).toBe(true)
    expect(reauthRes.connector?.health_state).toBe('ready')

    // 4. rate_limited 429
    const rlT = createMockConnectorsTransport('?mode=mock&scenario=connector_rate_limited_429')
    const rlItem = (await rlT.listConnectors()).items[0]!
    expect(rlItem.health_state).toBe('rate_limited')
    expect(rlItem.diagnostic.retry_after_ms).toBeGreaterThanOrEqual(1000)
    const rlSync = await rlT.syncConnector(rlItem.id)
    expect(rlSync.ok).toBe(false)
    expect(rlSync.http_status).toBe(429)
    expect(rlSync.retry_after_ms).toBe(45_000)

    // 5. config_missing
    const cfgT = createMockConnectorsTransport('?mode=mock&scenario=connector_config_missing')
    const cfgItem = (await cfgT.listConnectors()).items[0]!
    expect(cfgItem.health_state).toBe('unconfigured')
    const cfgTest = await cfgT.testConnector(cfgItem.id)
    expect(cfgTest.http_status).toBe(400)
    expect(cfgTest.error_code).toBe('config_missing')

    // 6. degraded_partial (inbound sync still works, outbound test returns 502)
    const degT = createMockConnectorsTransport('?mode=mock&scenario=connector_degraded_partial')
    const degItem = (await degT.listConnectors()).items[0]!
    expect(degItem.health_state).toBe('degraded')
    expect(degItem.capability_scopes.inbound).toBe(true)
    expect(degItem.capability_scopes.outbound).toBe(false)
    const degTest = await degT.testConnector(degItem.id)
    expect(degTest.ok).toBe(false)
    expect(degTest.http_status).toBe(502)
    const degSync = await degT.syncConnector(degItem.id)
    expect(degSync.ok).toBe(true)
    expect(degSync.scanned).toBe(3)

    // 7. timeout_unreachable
    const toT = createMockConnectorsTransport('?mode=mock&scenario=connector_timeout_unreachable')
    const toItem = (await toT.listConnectors()).items[0]!
    expect(toItem.health_state).toBe('unreachable')
    const toTest = await toT.testConnector(toItem.id)
    expect(toTest.http_status).toBe(504)
    expect(toTest.error_code).toBe('upstream_timeout')

    // 8. reconcile_required (unknown deliveries block retry until reconciled)
    const recT = createMockConnectorsTransport('?mode=mock&scenario=connector_reconcile_unknown')
    const recItem = (await recT.listConnectors()).items[0]!
    expect(recItem.health_state).toBe('reconcile_required')
    expect(recItem.stats_24h.unknown).toBe(2)
    const recBlocked = await recT.syncConnector(recItem.id)
    expect(recBlocked.ok).toBe(false)
    expect(recBlocked.http_status).toBe(409)
    const logsBefore = await recT.listDeliveries(recItem.id)
    expect(logsBefore.filter((l) => l.status === 'unknown')).toHaveLength(2)
    const recDone = await recT.reconcileConnector(recItem.id)
    expect(recDone.ok).toBe(true)
    expect(recDone.reconciled_count).toBe(2)
    expect(recDone.connector?.health_state).toBe('ready')
    expect(recDone.connector?.stats_24h.unknown).toBe(0)

    // 9. connector_matrix covers heterogeneous states
    const matrixT = createMockConnectorsTransport('?mode=mock&scenario=connector_matrix')
    const matrixItems = (await matrixT.listConnectors()).items
    const states = new Set(matrixItems.map((i) => i.health_state))
    expect(states.has('ready')).toBe(true)
    expect(states.has('unauthorized')).toBe(true)
    expect(states.has('expired_token')).toBe(true)
    expect(states.has('rate_limited')).toBe(true)
    expect(states.has('unconfigured')).toBe(true)
    expect(states.has('degraded')).toBe(true)
    expect(states.has('unreachable')).toBe(true)
    expect(states.has('reconcile_required')).toBe(true)
    expect(states.has('disabled')).toBe(true)
  })

  it('supports create (with secret redaction), saveRoutes, delete, and legacy round-trip', async () => {
    const transport = new MockConnectorsTransport({ scenario: 'connector_empty_catalog', force: true })
    const created = await transport.createConnector({
      kind: 'feishu',
      name: '飞书测试通道',
      config: { app_id_hint: 'cli_••••1234', app_secret: 'very_secret_plain_value' },
    })
    expect(created.config_summary.app_secret).toBe('[REDACTED]')
    expect(created.config_summary.app_id_hint).toBe('cli_••••1234')

    const withRoutes = await transport.saveRoutes(created.id, [
      {
        id: 'r1',
        enabled: true,
        match_keyword: '审批',
        target_kind: 'bot',
        target_ref: 'bot_1',
        target_label: '审批 Bot',
      },
    ])
    expect(withRoutes.routes).toHaveLength(1)

    const legacy = connectorV2ToLegacyRecord(withRoutes)
    const upgraded = connectorRecordToV2(legacy)
    expect(upgraded.id).toBe(created.id)
    expect(upgraded.health_state).toBe('ready')

    const deleted = await transport.deleteConnector(created.id)
    expect(deleted.deleted).toBe(true)
    expect((await transport.listConnectors()).items).toHaveLength(0)
  })
})

it('exposes the result-based registry transport while retaining the legacy mock methods', async () => {
  const legacy = createMockConnectorsTransport('?mode=mock&scenario=connector_reconcile_unknown')
  const api = legacy.asTransport()
  const [existing] = (await legacy.listConnectors()).items
  expect(await api.probeConnector(existing.id)).toMatchObject({ ok: false, tone: 'unknown', code: 'reconcile_required' })
  expect(await api.reconcileConnector(existing.id)).toMatchObject({ ok: true, data: { ok: true, connector: { health_state: 'ready' } } })
  const created = await api.createConnector({ name: 'Demo', kind: 'webhook', enabled: false })
  expect(created).toMatchObject({ ok: true, data: { enabled: false, health_state: 'disabled', revision: 1 } })
  if (!created.ok) throw new Error(created.message)
  const id = created.data.id
  expect(await api.updateConnector(id, { name: 'Edited', config: { secret: 'fixture' } })).toMatchObject({ ok: true, data: { display_name: 'Edited', revision: 2, config_summary: { secret: '[REDACTED]' } } })
  expect(await api.deleteConnector(id)).toEqual({ ok: true, data: { deleted: true, id } })
  expect(await api.listDeliveries(id)).toMatchObject({ ok: false, code: 'not_found' })
  expect(await api.deleteConnector(id)).toMatchObject({ ok: false, http_status: 404 })
})
