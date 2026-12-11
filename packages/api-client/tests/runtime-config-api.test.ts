import { expect, test } from 'bun:test'
import { HttpRuntimeConfigTransport, type PiRuntimeConfig, type JevPolicy } from '../src'

const now = '2026-12-01T00:00:00Z'
const pi: PiRuntimeConfig = { model_id: 'model', provider: 'provider', reasoning_effort: 'high', context_window: 1024, temperature: 0, fallback_chain: [], updated_at: now }
const jev: JevPolicy = { enabled: false, judge_model: 'judge', eval_model: 'eval', verifier_model: 'verify', intent_routing: false, prompt_hint_assist: true, completion_gate_verify: false, max_latency_ms: 10 }
const auth = { runtime_ref: 'rt_codex', auth_state: 'unknown', login_status: 'unknown', login_command: 'codex login' }
const statuses = { items: [{ ...auth, installed: true, display_name: 'Codex', checked_at: now }] }
const guide = { ...auth, ok: true, instructions: 'Run the login command.', herdr_hint: 'Open a terminal.', herdr_command: 'Open a terminal.' }

test('six runtime operations preserve server shapes, patches and path escaping', async () => {
  const calls: unknown[] = []
  const replies = [pi, { ...pi, temperature: 1 }, statuses, guide, jev, { ...jev, enabled: true }]
  const http = new HttpRuntimeConfigTransport('https://lares.example', (async (input, init) => {
    calls.push([new URL(String(input)).pathname, init?.method, init?.body ? JSON.parse(String(init.body)) : null])
    return Response.json(replies.shift())
  }) as typeof fetch)
  expect(await http.getPiConfig()).toEqual({ ok: true, data: pi })
  expect(await http.updatePiConfig({ temperature: 1 })).toEqual({ ok: true, data: { ...pi, temperature: 1 } })
  expect(await http.getAcpAuthStatus()).toEqual({ ok: true, data: statuses })
  expect(await http.loginAcpRuntime('runtime/a')).toEqual({ ok: true, data: guide })
  expect(await http.getJevPolicy()).toEqual({ ok: true, data: jev })
  expect(await http.updateJevPolicy({ enabled: true })).toEqual({ ok: true, data: { ...jev, enabled: true } })
  expect(calls).toEqual([
    ['/v1/runtimes/pi/config', 'GET', null], ['/v1/runtimes/pi/config', 'PUT', { temperature: 1 }],
    ['/v1/runtimes/acp/auth-status', 'GET', null], ['/v1/runtimes/acp/runtime%2Fa/login', 'POST', null],
    ['/v1/kernel/jev-policy', 'GET', null], ['/v1/kernel/jev-policy', 'PUT', { enabled: true }],
  ])
})

test('runtime reads reject malformed fields and fail closed on login rejection', async () => {
  const replies = [Response.json({ ...pi, context_window: 0 }), Response.json({ items: [auth] }), Response.json({ ...jev, enabled: 1 }), Response.json({ error: { code: 'runtime_not_installed', message: 'Missing' } }, { status: 400 })]
  const http = new HttpRuntimeConfigTransport('', (async () => replies.shift()!) as typeof fetch)
  for (const read of [() => http.getPiConfig(), () => http.getAcpAuthStatus(), () => http.getJevPolicy()]) {
    expect(await read()).toMatchObject({ ok: false, error: { code: 'invalid_response', tone: 'error' } })
  }
  expect(await http.loginAcpRuntime('rt_opencode')).toMatchObject({ ok: false, error: { code: 'runtime_not_installed', http_status: 400, message: 'Missing' } })
})
