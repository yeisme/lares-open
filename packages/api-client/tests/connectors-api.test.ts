import { expect, test } from 'bun:test'
import { HttpConnectorsTransport } from '../src'
import { connectorRecordToV2, type ConnectorRecord } from '@pa/contracts'

const row: ConnectorRecord = {
  id: 'conn_mail', kind: 'email', name: 'Mail', status: 'connected', enabled: true,
  config_summary: { configured: true }, routes: [], messages_24h: 2,
}

test('registry methods use their wire envelopes, methods and encoded resource paths', async () => {
  const versioned = connectorRecordToV2(row)
  const action = { ok: true, connector: row, scanned: 3 }
  const log = { id: 'log1', connector_id: row.id, direction: 'inbound', status: 'unknown', summary: 'Pending', created_at: versioned.updated_at }
  const replies = [
    { items: [row, versioned], total: 2, connectors: [{ connector_ref: 'framework' }] },
    { connector: row }, { connector: row }, action, action, action, action,
    { connector: row, routes: [] }, { deliveries: [log], logs: [log], total: 1 }, { deleted: true, id: row.id },
  ]
  const calls: unknown[] = []
  const http = new HttpConnectorsTransport('https://lares.example/', (async (url, init) => {
    calls.push([String(url).replace('https://lares.example', ''), init?.method, init?.body ? JSON.parse(String(init.body)) : undefined])
    expect(init?.credentials).toBe('include')
    expect(new Headers(init?.headers).has('X-User-Ref')).toBe(true)
    return Response.json(replies.shift())
  }) as typeof fetch)
  const input = { kind: row.kind, name: row.name }
  const id = 'mail/one'
  const path = '/v1/connectors/mail%2Fone'
  expect(await http.listConnectors()).toEqual({ ok: true, data: { items: [row, versioned], total: 2 } })
  expect(await http.createConnector(input)).toEqual({ ok: true, data: row })
  expect(await http.updateConnector(id, { enabled: false })).toEqual({ ok: true, data: row })
  for (const request of [() => http.probeConnector(id), () => http.syncConnector(id), () => http.reconcileConnector(id), () => http.reauthConnector(id)]) {
    expect(await request()).toEqual({ ok: true, data: action })
  }
  expect(await http.saveRoutes(id, [])).toEqual({ ok: true, data: row })
  expect(await http.listDeliveries(id)).toEqual({ ok: true, data: [log] })
  expect(await http.deleteConnector(id)).toEqual({ ok: true, data: { deleted: true, id: row.id } })
  expect(calls).toEqual([
    ['/v1/connectors', 'GET', undefined], ['/v1/connectors', 'POST', input], [path, 'PATCH', { enabled: false }],
    ...['test', 'sync', 'reconcile', 'reauth'].map(action => [path + '/' + action, 'POST', undefined]),
    [path + '/routes', 'PUT', { routes: [] }], [path + '/deliveries', 'GET', undefined], [path, 'DELETE', undefined],
  ])
})

test('HTTP, schema, JSON, unknown receipts and network failures remain structured with no retries', async () => {
  for (const [response, expected] of [
    [Response.json({ error: { code: 'rate_limited', message: 'Wait' } }, { status: 429, headers: { 'retry-after': '2' } }), { tone: 'error', code: 'rate_limited', http_status: 429, retry_after_ms: 2000 }],
    [Response.json({ error: { code: 'reconcile_required' } }, { status: 409 }), { tone: 'unknown', code: 'reconcile_required', http_status: 409 }],
    [new Response('bad'), { tone: 'error', code: 'invalid_response' }],
    [Response.json({ items: [null], total: 1 }), { tone: 'error', code: 'invalid_response' }],
    [Response.json({ connectors: [] }), { tone: 'error', code: 'invalid_response' }],
    [new Response(null, { status: 204 }), { tone: 'error', code: 'invalid_response' }],
    [null, { tone: 'unknown', code: 'network_unavailable' }],
  ] as const) {
    let attempts = 0
    const http = new HttpConnectorsTransport('', (async () => { attempts++; if (!response) throw new Error('Offline'); return response }) as typeof fetch)
    expect(await http.listConnectors()).toMatchObject({ ok: false, ...expected, error: expected })
    expect(attempts).toBe(1)
  }
})
