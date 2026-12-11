import { expect, test } from 'bun:test'
import { createAutomationTransport, type AutomationTransport } from '../src'

const at = '2026-03-08T07:00:00.000Z'
const draft = { name: 'Quota', target_ref: 'ops', action: 'wake_bot' as const, trigger: { kind: 'once' as const, at },
  execution_mode: 'no_agent' as const, probe: { metric: 'queued_runs' as const, threshold: 3 } }
const rule = { ...draft, rule_id: 'a/b', topic_pattern: 'trigger.once', next_fire_at: at, target_type: 'bot' }
const event = { event_id: 'e', seq: 1, topic: 'trigger.once', source: 'trigger_dispatcher', owner_ref: 'owner', correlation_id: 'c', idempotency_key: 'k', payload: {}, occurred_at: at }
const dead = { dlq_id: 'd/e', event_id: 'e', owner_ref: 'owner', correlation_id: 'c', rule_id: 'a/b', topic: event.topic,
  source: event.source, payload: {}, attempts: 3, error_code: 'quota', failed_at: at, status: 'pending' }
const dry = { rule_id: 'a/b', matched: true, matched_topic: true, matched_filters: true, dedupe_blocked: false, quiet_hours_queued: false, approval_required: false, evaluated_at: at }

test('all automation operations use their wire routes, validate replies and forward cancellation/keys', async () => {
  const resource = '/v1/events/triggers/a%2Fb', checkpoint = '/v1/runs/r%2F1/checkpoints/c%2F1'
  const signal = new AbortController().signal
  const cases: Array<[string, string, unknown, unknown, (api: AutomationTransport) => Promise<unknown>]> = [
    ['GET', '/v1/events/triggers', undefined, { items: [rule] }, api => api.listTriggerRules(signal)],
    ['GET', resource, undefined, rule, api => api.getTriggerRule('a/b')],
    ['POST', '/v1/events/triggers', draft, rule, api => api.createTriggerRule(draft)],
    ['PATCH', resource, { enabled: false }, rule, api => api.updateTriggerRule('a/b', { enabled: false })],
    ['DELETE', resource, undefined, undefined, api => api.deleteTriggerRule('a/b')],
    ['POST', resource + '/dry-run', { event, draft }, dry, api => api.dryRunTriggerRule('a/b', event, draft)],
    ['GET', '/v1/events', undefined, { events: [event] }, api => api.listRecentEvents()],
    ['GET', '/v1/events/dlq', undefined, { items: [dead] }, api => api.listDeadLetters()],
    ['POST', '/v1/events/dlq/d%2Fe/replay', undefined, { entry: { ...dead, status: 'replaying' } }, api => api.replayDeadLetter('d/e')],
    ['GET', '/v1/kernel/runs', undefined, { runs: [{ run_id: 'r', title: 'probe', status: 'running', updated_at: at, checkpoints: [], hook_audits: [], guard: {} }] }, api => api.listKernelRuns()],
    ['POST', checkpoint + '/resume', undefined, { ok: true, run_id: 'r/1', checkpoint_id: 'c/1' }, api => api.resumeFromCheckpoint('r/1', 'c/1')],
    ['POST', checkpoint + '/fork', undefined, { ok: true, forked_run_id: 'child', source_checkpoint_id: 'c/1' }, api => api.forkFromCheckpoint('r/1', 'c/1', 'click')],
    ['POST', '/v1/runs/r%2F1/guard/override', { extra_tokens: 20, extra_steps: 3 }, { ok: true }, api => api.overrideGuardBudget('r/1', 20, 3)],
  ]
  for (const [method, path, body, reply, invoke] of cases) {
    const api = createAutomationTransport({ baseUrl: 'https://lares.example', fetch: (async (url, init) => {
      expect(url).toBe('https://lares.example' + path)
      expect(init?.method).toBe(method)
      expect(init?.body && JSON.parse(String(init.body))).toEqual(body)
      expect(init?.credentials).toBe('include')
      expect(new Headers(init?.headers).has('x-user-ref')).toBe(true)
      if (path === '/v1/events/triggers' && method === 'GET') expect(init?.signal).toBe(signal)
      if (path.endsWith('/fork')) expect(new Headers(init?.headers).get('idempotency-key')).toBe('click')
      return reply === undefined ? new Response(null, { status: 204 }) : Response.json(reply)
    }) as typeof fetch })
    const result = await invoke(api)
    expect(result).toMatchObject({ ok: true })
    if (path === resource && method === 'GET') expect(result).toMatchObject({ data: draft })
    if (path === '/v1/events') expect(result).toEqual({ ok: true, data: [event] })
  }
})

test('unknown writes and malformed successful responses are never retried or replaced with fixtures', async () => {
  for (const [reply, code] of [
    [Response.json({ error: { code: 'reconcile_required' } }, { status: 409 }), 'reconcile_required'],
    [Response.json({ ok: true }), 'invalid_response'],
    [new Response(null, { status: 204 }), 'invalid_response'],
    [null, 'network_unavailable'],
  ] as const) {
    let calls = 0
    const api = createAutomationTransport({ fetch: (async () => { calls++; if (!reply) throw Error('offline'); return reply }) as typeof fetch })
    expect(await api.replayDeadLetter('d')).toMatchObject({ ok: false, error: { code, ...(code === 'reconcile_required' ? { http_status: 409, tone: 'unknown' } : {}) } })
    expect(calls).toBe(1)
  }
})
