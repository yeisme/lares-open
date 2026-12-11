import { expect, spyOn, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSeededControlPlane, ControlPlane, FakeHermesAdapter } from '../src/core.js'
import { createPgliteAssistantDb } from '../src/db/client.js'
import { ControlPlaneApiError } from '../src/errors.js'
import { AgentEventBus, type Delivery } from '../src/events/bus.js'
import { EventTriggerRouter } from '../src/events/router.js'
import { agentEventsFor, attachAgentEventsDb } from '../src/events/routes.js'
import { createHttpHandler } from '../src/http/server.js'
import { triggerDispatcherFor, startScheduler } from '../src/runtime/scheduler.js'
import { budgetsFor } from '../src/routines/budgets.js'
import { stagedFor } from '../src/routines/orchestrator.js'
import { routinesFor } from '../src/routines/service.js'

const owner = 'scheduler-test'
const base = { name: 'Inspect', rule_id: 'inspect', action: 'create_task', target_ref: 'me' }
const probe = { execution_mode: 'no_agent', probe: { metric: 'unknown_runs', threshold: 0 }, action: 'wake_bot' }
const domain = { kind: 'domain_event' }
const event = (at: number, payload = {}) => ({ topic: 'quota.changed', source: 'quota', owner_ref: owner, correlation_id: 'source',
  occurred_at: new Date(at).toISOString(), idempotency_key: crypto.randomUUID(), payload })

test('the public facades and repeated starts share one control-plane dispatcher', async () => {
  const c = new ControlPlane(), host = triggerDispatcherFor(c)
  expect(routinesFor(c)).toBe(host.routines)
  expect(budgetsFor(c)).toBe(host.budgets)
  expect(stagedFor(c)).toBe(host.staged)
  expect(agentEventsFor(c)).toBe(host.events)
  const first = startScheduler(c, owner)
  expect(startScheduler(c, owner)).toBe(first)
  await first.stop()
  host.events.stop()
  c.dispose()
})

test('cron schedules skip missing wall minutes and fire only the first occurrence during a fold', async () => {
  for (const [before, expr, first, next] of [
    ['2026-03-07T09:30Z', '30 2 * * *', '2026-03-09T06:30Z', '2026-03-10T06:30Z'],
    ['2026-10-31T10:00Z', '30 1 * * *', '2026-11-01T05:30Z', '2026-11-02T06:30Z'],
  ]) {
    let clock = Date.parse(before)
    const bus = new AgentEventBus(), seen: Delivery[] = []
    const router = new EventTriggerRouter(bus, async job => { seen.push(job) }, () => clock)
    try {
      const rule = await router.save(owner, { ...base, trigger: { kind: 'cron', expr, timezone: 'America/New_York' } })
      expect(rule.next_fire_at).toBe(new Date(first).toISOString())
      clock = Date.parse(first)
      await Promise.all([router.scan(owner), router.scan(owner)])
      await router.settle()
      clock += 3600_000
      expect(await router.scan(owner)).toEqual([])
      expect((await bus.state(owner)).rules[0].next_fire_at).toBe(new Date(next).toISOString())
      expect(seen.map(j => j.bucket_key)).toEqual(['inspect:' + new Date(first).toISOString()])
    } finally { router.stop() }
  }
})

test('healthy once probe consumes zero tokens and a threshold breach starts one causally linked run', async () => {
  const adapter = new FakeHermesAdapter(), c = createSeededControlPlane(adapter, owner), svc = agentEventsFor(c)
  const start = spyOn(c, 'startRun'), model = spyOn(adapter, 'createRun')
  try {
    const bot = c.createBot(owner, { display_name: 'Inspector' }, 'inspector').bot
    const at = new Date(Date.now() + 60000).toISOString()
    const before = c.usage.listUsage(owner).entries.length
    const runs = c.store.runs.size
    // The seeded workspace may already have unknown runs. Use a separate threshold for this healthy check.
    await svc.router.save(owner, { ...base, ...probe, probe: { metric: 'unknown_runs', threshold: runs }, target_ref: bot.bot_ref, trigger: { kind: 'once', at } })
    await Promise.all([svc.router.scan(owner, Date.parse(at)), svc.router.scan(owner, Date.parse(at))])
    await svc.settle()
    const state = await svc.bus.state(owner)
    expect(state.rules[0].next_fire_at).toBeUndefined()
    expect(state.buckets?.['inspect:' + at]).toMatchObject({ decision: 'probe_healthy', tokens_used: 0 })
    expect(start).toHaveBeenCalledTimes(0)
    expect(model).toHaveBeenCalledTimes(0)
    expect(c.store.runs.size).toBe(runs)
    expect(c.usage.listUsage(owner).entries).toHaveLength(before)

    const anchor = c.createGoal(owner, { title: 'Unconfirmed', success_criteria: 'receipt' })
    const uncertain = await c.startRun(owner, anchor, 'lead', 'user', 'uncertain-run')
    uncertain.status = 'unknown'
    await svc.router.save(owner, { ...base, ...probe, rule_id: 'alert', target_ref: bot.bot_ref, topic_pattern: 'quota.changed', trigger: domain })
    const source = await svc.bus.publish(event(Date.parse(at)))
    await svc.settle()
    expect(start).toHaveBeenCalledTimes(2)
    const trace = await svc.bus.read(owner, 0, source.correlation_id)
    expect(trace.some(item => item.causation_id === source.event_id && item.payload.run_ref)).toBe(true)
    const receipt = Object.values((await svc.bus.state(owner)).buckets!).find(r => r.event_id === source.event_id)
    expect(receipt?.decision).toBe('delivered')
    expect(c.store.runs.get(receipt!.run_ref!)?.dispatched_by).toEqual({ kind: 'schedule', ref: 'alert' })
  } finally { start.mockRestore(); model.mockRestore(); svc.stop(); c.dispose() }
})

test('signed webhook buckets survive PGlite restart; changing bytes, key, or timestamp fails closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lares-dispatch-'))
  let db = await createPgliteAssistantDb(dir)
  const clock = Date.parse('2026-12-01T12:00:43Z'), timestamp = String(clock / 1000)
  const body = '{"count":1}', seen: string[] = []
  const deliver = async (job: Delivery) => { seen.push(job.bucket_key!) }
  let bus = await AgentEventBus.open(db.db)
  let router = new EventTriggerRouter(bus, deliver, () => clock)
  try {
    await router.save(owner, { ...base, trigger: { kind: 'webhook' } })
    const key = await router.rotateWebhookKey(owner, base.rule_id)
    const signature = createHmac('sha256', key).update(timestamp + '.' + body).digest('hex')
    const submit = () => router.webhook(owner, base.rule_id, timestamp, signature, body)
    await expect(router.webhook(owner, base.rule_id, timestamp, signature, body + ' ')).rejects.toMatchObject({ status: 401 })
    const stale = String(clock / 1000 - 301)
    await expect(router.webhook(owner, base.rule_id, stale, createHmac('sha256', key).update(stale + '.' + body).digest('hex'), body)).rejects.toMatchObject({ status: 401 })
    expect((await Promise.all([submit(), submit(), submit()])).map(r => r.decision).sort()).toEqual(['deduped', 'deduped', 'queued'])
    await router.settle()
    router.stop(); await db.close()
    db = await createPgliteAssistantDb(dir)
    bus = await AgentEventBus.open(db.db)
    router = new EventTriggerRouter(bus, deliver, () => clock)
    await router.recover()
    expect(await submit()).toMatchObject({ decision: 'deduped', idempotency_key: 'inspect:2026-12-01T12:00:00.000Z' })
    await router.rotateWebhookKey(owner, 'inspect')
    await expect(submit()).rejects.toMatchObject({ status: 401 })
    expect(seen).toEqual(['inspect:2026-12-01T12:00:00.000Z'])
    expect((await bus.recent(owner)).length).toBe(1)
  } finally { router.stop(); await router.settle(); await db.close(); rmSync(dir, { recursive: true, force: true }) }
}, 30000)

test('quiet policies drop, release queued deliveries, and route urgent hard stops to approval', async () => {
  let clock = Date.parse('2026-11-02T04:30Z')
  const bus = new AgentEventBus(), delivered: string[] = []
  const router = new EventTriggerRouter(bus, async job => { delivered.push(job.rule.rule_id) }, () => clock)
  try {
    for (const policy of ['drop', 'queue_until_end', 'urgent_hard_stop_only']) {
      await router.save(owner, { ...base, rule_id: policy, trigger: domain, topic_pattern: 'quota.changed', quiet_policy: policy,
        quiet_hours: { start: '22:00', end: '08:00', timezone: 'America/New_York' } })
    }
    await Promise.all(Array.from({ length: 6 }, () => bus.publish(event(clock))))
    await router.settle()
    let state = await bus.state(owner)
    expect(Object.values(state.buckets!).map(b => b.decision).sort()).toEqual(['quiet_dropped', 'quiet_dropped', 'quiet_queued'])
    expect(state.jobs).toHaveLength(1)
    clock += 60000
    await bus.publish(event(clock, { hard_stop: true })); await router.settle()
    state = await bus.state(owner)
    expect(state.jobs.find(j => j.rule.rule_id === 'urgent_hard_stop_only')?.status).toBe('awaiting_approval')
    expect(delivered).toEqual([])
    clock = Date.parse('2026-11-02T13:00Z')
    await router.scan(owner); await router.settle()
    expect(delivered).toEqual(['queue_until_end'])
    expect((await bus.state(owner)).jobs.filter(j => j.status === 'awaiting_approval')).toHaveLength(2)
  } finally { router.stop() }
})

test('safe rejections back off exponentially, timeouts enter the DLQ immediately', async () => {
  let clock = 0, calls = 0
  const bus = new AgentEventBus()
  const router = new EventTriggerRouter(bus, async () => { calls++; throw new ControlPlaneApiError(calls > 3 ? 408 : 429, 'rate_limited', 'busy') }, () => clock)
  try {
    await router.save(owner, { ...base, trigger: domain, topic_pattern: 'quota.changed', retry_policy: { backoff_sec: 2, max_retries: 2 } })
    await bus.publish(event(clock)); await router.settle()
    for (const [time, count] of [[1999, 1], [2000, 2], [5999, 2], [6000, 3]]) {
      clock = time; await router.scan(owner); await router.settle(); expect(calls).toBe(count)
    }
    expect(await router.dlq.list(owner)).toMatchObject([{ status: 'pending', attempts: 3 }])
    clock += 60000
    await bus.publish(event(clock)); await router.settle()
    expect((await router.dlq.list(owner))[1]).toMatchObject({ status: 'reconcile_required', attempts: 1 })
    expect((await bus.state(owner)).jobs).toHaveLength(0)
  } finally { router.stop() }
})

test('mounted DLQ replay returns HTTP 409 for an unknown run even when the entry was pending', async () => {
  const c = new ControlPlane(), handler = createHttpHandler(c), svc = agentEventsFor(c)
  try {
    const run = await c.startRun(owner, c.createGoal(owner, { title: 'Observe', success_criteria: 'receipt' }), 'lead', 'user', 'source-run')
    await svc.router.save(owner, { ...base, target_ref: 'missing', trigger: domain, topic_pattern: 'quota.changed' })
    await svc.bus.publish(event(Date.now(), { run_ref: run.ref })); await svc.settle()
    const [dead] = await svc.router.dlq.list(owner)
    expect(dead.status).toBe('pending')
    for (const status of ['unknown', 'reconcile_required'] as const) {
      run.status = status
      const res = await handler(new Request('http://local/v1/events/dlq/' + dead.dlq_id + '/replay', { method: 'POST', headers: { 'x-user-ref': owner } }))
      expect(res?.status).toBe(409)
      expect(await res?.json()).toMatchObject({ error: { code: 'reconcile_required' } })
      expect((await svc.bus.state(owner)).jobs).toHaveLength(0)
    }
  } finally { svc.stop(); c.dispose() }
})

test('concurrent domain events report the rule and canonical bucket decision to the producer', async () => {
  const bus = new AgentEventBus(), router = new EventTriggerRouter(bus, async () => {})
  try {
    await router.save(owner, { ...base, topic_pattern: 'quota.*', trigger: domain })
    const results = await Promise.all([bus.dispatchDomainEvent(event(1100)), bus.dispatchDomainEvent(event(59000))])
    expect(results.map(r => r.deliveries[0])).toEqual([
      { rule_id: 'inspect', idempotency_key: 'inspect:1970-01-01T00:00:00.000Z', decision: 'queued' },
      { rule_id: 'inspect', idempotency_key: 'inspect:1970-01-01T00:00:00.000Z', decision: 'deduped' },
    ])
  } finally { await router.settle(); router.stop() }
})

test('HTTP authenticates webhook bytes and exposes a probe receipt without exposing the signing key', async () => {
  const c = new ControlPlane(), handler = createHttpHandler(c), svc = agentEventsFor(c)
  const call = async (path: string, method: string, headers: Record<string, string>, body?: string) =>
    (await handler(new Request('http://local/v1/events/' + path, { method, headers, body })))!
  try {
    const headers = { 'x-user-ref': owner }
    const created = await call('triggers', 'POST', headers, JSON.stringify({ ...base, ...probe, trigger: { kind: 'webhook' } }))
    expect(created.status).toBe(201)
    const rotation = await call('triggers/inspect/rotate-key', 'POST', headers)
    expect(rotation.status).toBe(200)
    const { key } = await rotation.json()
    const timestamp = String(Math.floor(Date.now() / 1000)), body = '{ "fixture": "é" }'
    const signed = { 'x-trigger-timestamp': timestamp, 'x-trigger-signature': createHmac('sha256', key).update(timestamp + '.' + body).digest('hex') }
    const path = 'webhooks/' + owner + '/inspect'
    expect((await call(path, 'POST', signed, body.trim() + ' ')).status).toBe(401)
    expect((await call(path, 'POST', signed, body)).status).toBe(202)
    const replay = await call(path, 'POST', signed, body)
    expect(await replay.json()).toMatchObject({ decision: 'deduped' })
    await svc.settle()
    const firings = await call('triggers/inspect/firings', 'GET', headers)
    expect(await firings.json()).toMatchObject({ items: [{ rule_id: 'inspect', decision: 'probe_healthy', tokens_used: 0 }] })
    expect(await (await call('triggers/inspect', 'GET', headers)).text()).not.toContain(key)
    expect((await call('triggers/inspect/firings', 'GET', { 'x-user-ref': 'other' })).status).toBe(404)
  } finally { svc.stop(); c.dispose() }
})

test('an unconfirmed 5xx delivery stays fenced at the HTTP replay endpoint after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lares-dispatch-dlq-'))
  let db = await createPgliteAssistantDb(dir)
  const c = new ControlPlane()
  const bus = await AgentEventBus.open(db.db)
  const first = new EventTriggerRouter(bus, async () => { throw new ControlPlaneApiError(502, 'upstream_error', 'Unconfirmed') })
  let runtime: ReturnType<typeof agentEventsFor> | undefined
  try {
    await first.save(owner, { ...base, trigger: domain, topic_pattern: 'quota.*', retry_policy: { max_retries: 4, backoff_sec: 1 } })
    await bus.publish(event(Date.now())); await first.settle()
    const [entry] = await first.dlq.list(owner)
    expect(entry).toMatchObject({ status: 'reconcile_required', attempts: 1 })
    first.stop(); await db.close()
    db = await createPgliteAssistantDb(dir)
    await attachAgentEventsDb(c, db.db)
    const handler = createHttpHandler(c)
    runtime = agentEventsFor(c)
    const response = await handler(new Request('http://local/v1/events/dlq/' + entry.dlq_id + '/replay', { method: 'POST', headers: { 'x-user-ref': owner } }))
    expect(response?.status).toBe(409)
    expect(await response?.json()).toMatchObject({ error: { code: 'reconcile_required' } })
    await runtime.settle()
    expect((await runtime.bus.state(owner)).jobs).toHaveLength(0)
    expect(await runtime.router.dlq.list(owner)).toEqual([entry])
  } finally { first.stop(); runtime?.stop(); await runtime?.settle(); c.dispose(); await db.close(); rmSync(dir, { recursive: true, force: true }) }
}, 30000)

test('the single runtime clock scans due persisted rules for a different owner', async () => {
  const c = new ControlPlane(), svc = agentEventsFor(c)
  const at = new Date(Date.now() + 80).toISOString()
  const key = 'inspect:' + at
  await svc.router.save(owner, { ...base, ...probe, trigger: { kind: 'once', at } })
  const handle = startScheduler(c, 'host-owner', { intervalMs: 15, reconcileMs: 30 })
  try {
    for (let attempt = 0; attempt < 100 && (await svc.bus.state(owner)).buckets?.[key]?.decision !== 'probe_healthy'; attempt++) await Bun.sleep(10)
    expect((await svc.bus.state(owner)).buckets?.[key]).toMatchObject({ decision: 'probe_healthy', tokens_used: 0 })
    expect(await svc.bus.recent('host-owner')).toEqual([])
    expect(await svc.bus.recent(owner)).toHaveLength(1)
  } finally { await handle.stop(); svc.stop(); await svc.settle(); c.dispose() }
})
