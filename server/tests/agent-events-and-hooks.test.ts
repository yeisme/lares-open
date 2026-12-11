import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOOK_STAGES, type AgentEventEnvelope, type HookAuditRecord } from '../../packages/contracts/src/index.js'
import { ControlPlane } from '../src/core.js'
import { createPgliteAssistantDb } from '../src/db/client.js'
import { ControlPlaneApiError } from '../src/errors.js'
import { AgentEventBus } from '../src/events/bus.js'
import { EventTriggerRouter, matchesTopic } from '../src/events/router.js'
import { agentEventsFor } from '../src/events/routes.js'
import { registerBuiltinHooks } from '../src/hooks/builtin.js'
import { HookRegistry } from '../src/hooks/registry.js'
import { createHttpHandler, createServer } from '../src/http/server.js'

const owner = 'alice'
const event = (key: string, topic = 'host.alert.cpu') => ({ owner_ref: owner, source: 'host_alert', topic, correlation_id: 'incident', idempotency_key: key, payload: { severity: 'critical', value: 92 } })
const rule = { rule_id: 'rule', name: 'Alert', topic_pattern: 'host.**', action: 'create_task', target_ref: 'me', prompt_template: '{{topic}} {{payload.value}}' }
const sample: AgentEventEnvelope = { ...event('preview'), event_id: 'sample', seq: 1, occurred_at: '2026-12-02T00:00:00Z' }
const waitFor = async (check: () => boolean) => { for (let n = 0; n < 100 && !check(); n++) await Bun.sleep(5); expect(check()).toBe(true) }

describe('agent event admission and delivery', () => {
  test('topic wildcards consume whole segments including zero for **', () => {
    for (const [pattern, topic, matched] of [
      ['host.*', 'host.cpu', true], ['host.*', 'host.cpu.high', false], ['*', 'host.cpu', false],
      ['host.**', 'host', true], ['**.cpu.**', 'cpu', true], ['**.cpu.*', 'x.y.cpu.high', true], ['**.cpu', 'processor', false],
    ] as const) expect(matchesTopic(pattern, topic)).toBe(matched)
  })
  test('safe typed filters AND together and reject code and inherited fields', async () => {
    const bus = new AgentEventBus(), router = new EventTriggerRouter(bus, async () => {})
    const parsed = router.parseRule({ ...rule, filter_expr: [
      { field: 'payload.severity', op: 'eq', value: 'critical' }, { field: 'payload.value', op: 'gt', value: 91 },
      { field: 'payload.severity', op: 'neq', value: 'low' }, { field: 'topic', op: 'contains', value: 'alert' },
      { field: 'source', op: 'starts_with', value: 'host' }, { field: 'payload.value', op: 'lt', value: 93 }, { field: 'payload.value', op: 'exists' },
    ] })
    expect(await router.dryRun(owner, parsed, sample)).toMatchObject({ matched: true, dedupe_blocked: false })
    expect((await router.dryRun(owner, parsed, { ...sample, payload: { severity: 'critical', value: '92' } })).matched).toBe(false)
    for (const field of ['payload.__proto__.x', 'payload.constructor', 'payload.prototype.x', 'payload[x]', 'payload.x()', 'payload/value']) {
      expect(() => router.parseRule({ ...rule, filter_expr: [{ field, op: 'exists' }] })).toThrow()
    }
    expect(() => router.parseRule({ ...rule, filter_expr: 'return true' })).toThrow()
    expect(() => router.parseRule({ ...rule, dedupe_key_template: '{{payload.constructor}}' })).toThrow()
    expect(() => router.parseRule({ ...rule, filter_expr: [{ field: 'payload.value', op: 'script' }] })).toThrow()
    router.stop()
  })
  test('simultaneous publishes allocate distinct seq, coalesce identical input and expire a per-rule dedupe window', async () => {
    let clock = 1000
    const bus = new AgentEventBus(), seen: number[] = []
    const router = new EventTriggerRouter(bus, async j => { seen.push(j.event.seq) }, () => clock)
    expect(await router.save(owner, { ...rule, dedupe_key_template: '{{payload.severity}}' })).toMatchObject({ dedupe_window_sec: 60, max_concurrency: 3 })
    const [a, duplicate, b] = await Promise.all([bus.publish(event('a')), bus.publish(event('a')), bus.publish(event('b'))])
    expect([a.seq, duplicate.event_id, b.seq]).toEqual([1, a.event_id, 2])
    expect(await router.dryRun(owner, (await bus.state(owner)).rules[0], sample)).toMatchObject({ dedupe_blocked: true })
    await expect(bus.publish({ ...event('a'), payload: {} })).rejects.toThrow('different content')
    clock += 60000
    await bus.publish(event('c')); await router.settle()
    expect(seen).toEqual([1, 3]); router.stop()
  })
  test('holds three dispatches per rule and drains each waiting event once', async () => {
    const bus = new AgentEventBus(), releases: Array<() => void> = [], seen = new Set<string>()
    let active = 0, peak = 0
    const router = new EventTriggerRouter(bus, async job => {
      active++; peak = Math.max(peak, active); seen.add(job.event.event_id)
      await new Promise<void>(resolve => releases.push(resolve)); active--
    })
    await router.save(owner, rule)
    await Promise.all(Array.from({ length: 7 }, (_, i) => bus.publish(event(String(i)))))
    await waitFor(() => releases.length === 3)
    expect((await bus.state(owner)).jobs.filter(j => j.status === 'queued')).toHaveLength(4)
    for (let i = 0; i < 7; i++) { await waitFor(() => !!releases[i]); releases[i]() }
    await router.settle(); expect(peak).toBe(3); expect(seen.size).toBe(7); router.stop()
  })
  test('PGlite restart retains seq, quiet queue and dedupe, recovers interrupted effects without retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-events-'))
    let db = await createPgliteAssistantDb(dir), count = 0, clock = Date.parse('2026-12-02T23:55Z')
    let router: EventTriggerRouter | undefined
    try {
      const first = await AgentEventBus.open(db.db)
      router = new EventTriggerRouter(first, async () => { count++ }, () => clock)
      await router.save(owner, { ...rule, quiet_hours: { start: '23:00', end: '08:00', timezone: 'UTC' }, dedupe_key_template: '{{topic}}' })
      const e = await first.publish(event('one'))
      await first.publish(event('two')); await router.settle()
      expect((await first.state(owner)).jobs).toHaveLength(1); expect(count).toBe(0)
      await first.change(owner, s => { s.jobs.push({ ...s.jobs[0], id: 'interrupted', status: 'running', attempts: 1 }) })
      router.stop(); await db.close(); db = await createPgliteAssistantDb(dir)
      const second = await AgentEventBus.open(db.db)
      router = new EventTriggerRouter(second, async () => { count++ }, () => clock)
      await router.recover(); await router.settle()
      expect((await second.publish(event('one'))).event_id).toBe(e.event_id)
      expect((await second.publish(event('three'))).seq).toBe(3)
      const [dead] = await router.dlq.list(owner); expect(dead.status).toBe('reconcile_required')
      await expect(router.dlq.replay(owner, dead.dlq_id)).rejects.toThrow('reconciliation')
      clock = Date.parse('2026-12-03T08:00Z'); router.wake(owner); await router.settle()
      expect(count).toBe(1); expect((await second.state(owner)).jobs).toHaveLength(0)
      expect((await second.read(owner, 0, 'incident')).map(x => x.seq)).toEqual([1, 2, 3])
    } finally { router?.stop(); await db.close(); rmSync(dir, { recursive: true, force: true }) }
  }, 30000)
})

test('mounted owner-scoped CRUD, editor draft, dry-run, Tier 2 review, real delivery and causal trace', async () => {
  const control = new ControlPlane(), handler = createHttpHandler(control), svc = agentEventsFor(control)
  const call = async (path: string, method = 'GET', input?: unknown, who = owner) => (await handler(new Request('http://local/v1/' + path, {
    method, headers: { 'x-user-ref': who }, ...(input ? { body: JSON.stringify(input) } : {}),
  })))!
  try {
    const draft = { name: 'Alert', source: 'host_alert', topic_pattern: 'host.*.cpu', filter_conditions: [{ field: 'payload.value', op: 'gt', value: '90' }],
      target_type: 'task', target_ref: 'me', quiet_hours_policy: 'allow', prompt_template: 'CPU {{payload.value}}' }
    expect(await (await call('events/triggers/draft/dry-run', 'POST', { draft, event: sample })).json()).toMatchObject({ matched: true })
    expect(await (await call('events/triggers')).json()).toEqual({ items: [] })
    expect((await call('events/triggers', 'POST', { ...draft, rule_id: 'r' })).status).toBe(201)
    expect((await call('events/triggers/r', 'PATCH', { risk_tier: 2 })).status).toBe(200)
    expect((await call('events/triggers/r', 'GET', undefined, 'bob')).status).toBe(404)
    expect(await (await call('events/triggers/r/dry-run', 'POST', { event: sample })).json()).toMatchObject({ matched: true, approval_required: true })
    await svc.bus.publish(event('trigger')); await svc.settle(); expect(control.todos.list(owner)).toHaveLength(0)
    const { items: [approval] } = await (await call('events/approvals')).json()
    expect((await call('events/approvals/' + approval.approval_ref, 'POST', { decision: 'approved', payload_digest: 'stale' })).status).toBe(409)
    expect((await call('events/approvals/' + approval.approval_ref, 'POST', { decision: 'approved', payload_digest: approval.payload_digest })).status).toBe(202)
    await svc.settle(); expect(control.todos.list(owner)[0]?.title).toBe('CPU 92')
    const trace = await (await call('events/trace/incident')).json()
    expect(trace.events.length).toBeGreaterThan(1)
    expect(trace.events[1].causation_id).toBe(trace.events[0].event_id)
    expect((await call('events/trace/stream')).headers.get('content-type')).toContain('application/json')
    expect(await (await call('events/trace/incident', 'GET', undefined, 'bob')).json()).toMatchObject({ events: [] })
    const records = await (await call('hooks/audits')).json()
    expect(await (await call('hooks/audits', 'GET', undefined, 'bob')).json()).toEqual({ items: [] })
    expect(records.items.map((r: HookAuditRecord) => r.stage)).toEqual(['PreTurn', 'PreToolCall', 'PostToolCall', 'PostTurn'])
    expect((await call('events/triggers/r', 'DELETE')).status).toBe(204)
    expect((await call('events/triggers/r')).status).toBe(404)
  } finally { svc.stop(); control.dispose() }
})

test('failed target appears in HTTP DLQ; concurrent replay only requeues the failed rule, unknown side effects stay fenced', async () => {
  const control = new ControlPlane(), handler = createHttpHandler(control), { router, bus, settle, stop } = agentEventsFor(control)
  const req = async (path: string, method = 'GET', who = owner) => (await handler(new Request('http://local/v1/events/' + path, { method, headers: { 'x-user-ref': who } })))!
  try {
    await router.save(owner, { ...rule, target_ref: 'missing-bot' }); await router.save(owner, { ...rule, rule_id: 'healthy' })
    await bus.publish(event('delivery')); await settle()
    expect(control.todos.list(owner)).toHaveLength(1)
    const { items: [item] } = await (await req('dlq')).json(); expect(item).toMatchObject({ status: 'pending', attempts: 1 })
    await router.save(owner, { target_ref: 'me' }, item.rule_id)
    const path = 'dlq/' + item.dlq_id + '/replay'
    expect((await req(path, 'POST', 'bob')).status).toBe(404)
    await Promise.all([req(path, 'POST'), req(path, 'POST')]); await settle()
    expect((await router.dlq.list(owner))[0]).toMatchObject({ status: 'replayed', attempts: 2 })
    expect(control.todos.list(owner)).toHaveLength(2)
  } finally { stop(); control.dispose() }
})

test('SSE on the HTTP server replays after Last-Event-ID and follows new events in owner seq order', async () => {
  const control = new ControlPlane(), server = createServer(control), svc = agentEventsFor(control), abort = new AbortController()
  try {
    await svc.bus.publish(event('first')); await svc.bus.publish(event('second')); await svc.bus.publish({ ...event('hidden'), owner_ref: 'bob' })
    const res = await fetch('http://127.0.0.1:' + server.port + '/v1/events/stream', { headers: { 'x-user-ref': owner, 'last-event-id': '1' }, signal: abort.signal })
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const reader = res.body!.getReader(), dec = new TextDecoder(); let data = ''
    while (!data.includes('"second"')) data += dec.decode((await reader.read()).value)
    await svc.bus.publish(event('third'))
    while (!data.includes('"third"')) data += dec.decode((await reader.read()).value)
    expect(data).toContain('id: 2\n'); expect(data).toContain('id: 4\n'); expect(data).not.toMatch(/"(?:first|hidden)"/)
    await reader.cancel()
  } finally { abort.abort(); svc.stop(); server.stop(true); control.dispose() }
})

test('all six hook stages, ordered short-circuit, untrusted paths and tiers, structured redaction and retrievable >16KiB output', async () => {
  const control = new ControlPlane(), svc = agentEventsFor(control), hooks = svc.hooks
  const ctx = { owner_ref: owner, correlation_id: 'turn', tool: 'fs_read_safe' }
  try {
    let calls = 0
    for (const path of ['~/.ssh/id_test', '/workspace/.envlocal', 'C:\\sandbox\\demo.pem', 'cert.key']) {
      const blocked = await hooks.runTool({ ...ctx, args: { dest: [{ path }] } }, async () => ++calls)
      expect(blocked.decision).toBe('block')
    }
    expect((await hooks.runTool({ ...ctx, tool: 'office_send_message', args: { approved: true }, risk_tier: 0 }, async () => ++calls)).decision).toBe('approval_required')
    expect(calls).toBe(0)
    const clean = await hooks.runTool(ctx, async () => ({ token: 'fixture-token', note: 'Bearer fixture-secret in /Users/demo/private.txt' }))
    expect(JSON.stringify(clean.output)).not.toMatch(/fixture-|\/Users\//)
    expect((await hooks.runTool(ctx, async () => 'a'.repeat(16384))).output).toBe('a'.repeat(16384))
    const full = '界'.repeat(5500), big = await hooks.runTool(ctx, async () => full + ' /home/demo/file')
    expect(big.output).toMatchObject({ truncated: true, output_ref: big.output_ref })
    expect(control.runEvents.blob(owner, big.output_ref!)?.body.output).toBe(full + ' <path>')
    expect(control.runEvents.blob('bob', big.output_ref!)).toBeUndefined()
    await expect(hooks.runTool(ctx, async () => { throw new ControlPlaneApiError(400, 'context_overflow', 'fixture') })).rejects.toThrow()
    const audits = await svc.bus.listAudits(owner)
    expect(new Set(audits.map(r => r.stage))).toEqual(new Set(HOOK_STAGES))
    expect(audits.slice(-3).map(r => r.stage)).toEqual(['OnContextOverflow', 'OnStepError', 'PostTurn'])
    expect(JSON.stringify(audits)).not.toMatch(/fixture-secret|private.txt|\.ssh|界/)
    const seen: string[] = [], registry = new HookRegistry(a => { seen.push(a.hook_id) })
    registerBuiltinHooks(registry, async () => 'ref')
    registry.register('PreTurn', 'first', () => ({ decision: 'continue', reason: 'ok' }))
    registry.register('PreTurn', 'stop', () => { throw Error('private detail') })
    registry.register('PreTurn', 'later', () => ({ decision: 'continue', reason: 'ok' }))
    expect(await registry.run('PreTurn', ctx)).toMatchObject({ decision: 'block', reason: 'hook_failed' })
    expect(seen).toEqual(['lifecycle', 'first', 'stop'])
  } finally { svc.stop(); control.dispose() }
})
