import { expect, test } from 'bun:test'
import { isMockRequested as clientGate } from '@pa/api-client'
import { createMockRuntimeConfigTransport, isMockModeEnabled, isMockRequested, loadDevMocks } from '../src'

test('mock gates share the same query parser across packages and ignore hash routes', async () => {
  expect(isMockModeEnabled).toBe(clientGate)
  expect(isMockRequested).toBe(clientGate)
  for (const url of ['?mode=live', 'https://example.test/#/settings?mode=mock', '?mode=live#/a?mode=mock', '']) {
    expect(isMockRequested(url)).toBe(false)
    expect(await loadDevMocks({ search: url })).toBeNull()
    expect(() => createMockRuntimeConfigTransport(url)).toThrow()
  }
  for (const url of ['?mode=mock', 'https://example.test/?mode=mock#tab', 'mode=mock']) expect(isMockRequested(url)).toBe(true)
})

test('runtime mock stores valid partial writes per instance and protects state from callers', async () => {
  const transport = createMockRuntimeConfigTransport('?mode=mock')
  const other = createMockRuntimeConfigTransport('?mode=mock')
  const chain = ['fallback']
  const write = await transport.updatePiConfig({ fallback_chain: chain, temperature: 0 })
  expect(write).toMatchObject({ ok: true, data: { provider: 'anthropic', fallback_chain: chain, temperature: 0 } })
  chain.push('mutation')
  if (write.ok) write.data.fallback_chain.push('mutation')
  const read = await transport.getPiConfig()
  expect(read).toMatchObject({ ok: true, data: { fallback_chain: ['fallback'] } })
  expect(await transport.updatePiConfig({ temperature: 3 })).toMatchObject({ ok: false, code: 'invalid_argument' })
  expect(await transport.getPiConfig()).toEqual(read)
  expect(await other.getPiConfig()).toMatchObject({ ok: true, data: { fallback_chain: ['openai/gpt-5-mini'] } })
  expect(await transport.updateJevPolicy({ enabled: false })).toMatchObject({ ok: true, data: { enabled: false } })
  expect(await transport.updateJevPolicy({ max_latency_ms: 0 })).toMatchObject({ ok: false, code: 'invalid_argument' })
  expect(await transport.getJevPolicy()).toMatchObject({ ok: true, data: { enabled: false, max_latency_ms: 850 } })
  expect(await other.getJevPolicy()).toMatchObject({ ok: true, data: { enabled: true } })
})

test('ACP login returns instructions without promoting the authorization state', async () => {
  const transport = createMockRuntimeConfigTransport('?mode=mock')
  const before = await transport.getAcpAuthStatus()
  expect(before.ok && before.data.items.map(row => row.login_status)).toEqual(['logged_in', 'logged_in', 'needs_login', 'not_installed'])
  expect(await transport.loginAcpRuntime('rt_gemini')).toMatchObject({ ok: true, data: { login_command: 'gemini auth login', auth_state: 'needs_login' } })
  expect(await transport.loginAcpRuntime('rt_opencode')).toMatchObject({ ok: false, code: 'runtime_not_installed', http_status: 400 })
  expect(await transport.loginAcpRuntime('missing')).toMatchObject({ ok: false, code: 'not_found', http_status: 404 })
  expect(await transport.getAcpAuthStatus()).toEqual(before)
})
