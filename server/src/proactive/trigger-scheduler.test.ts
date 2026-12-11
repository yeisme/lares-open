import { expect, test } from 'bun:test'
import type { ProactiveTrigger } from '../../../packages/contracts/src/proactive/trigger.js'
import { ProactiveStore } from './store.js'
import { TriggerScheduler } from './trigger-scheduler.js'

const baseTrigger = (overrides: Partial<ProactiveTrigger> = {}): ProactiveTrigger => ({
  triggerId: 'trigger-1', name: 'Matrix trigger', stationId: 'pane-a', category: 'event', lifecycle: 'enabled',
  condition: { expression: 'payload.kind == "ready"', summary: 'ready event' }, checkIntervalSec: 60,
  dedupeRule: { keyTemplate: 'item:{itemId}', windowSec: 300 }, quietHours: { enabled: false, timezone: 'UTC', startHHMM: '22:00', endHHMM: '08:00', policyDuringQuiet: 'drop' },
  stopCondition: { kind: 'manual_only_with_max_runs', untilIso: null, goalExpression: null }, maxRuns: 2,
  retryPolicy: { retryOnFailure: true, maxRetries: 1, backoffSec: 30 },
  notifyPolicy: { onStart: true, onCheckpoint: true, onComplete: true, onFailure: true, channel: 'in_app_hud' },
  runCount: 0, lastTriggeredAtIso: null, lastRunId: null, consecutiveFailures: 0, ...overrides,
})

for (const category of ['time', 'event', 'state', 'user_behavior'] as const) {
  test(`accepts ${category} triggers with all required scheduling fields`, async () => {
    const scheduler = new TriggerScheduler(new ProactiveStore('owner-a'))
    const trigger = baseTrigger({ triggerId: `trigger-${category}`, category })
    expect(await scheduler.createOrUpdate(trigger)).toEqual(trigger)
  })
}

test('dedupe window records the second evaluation as deduped without a second run', async () => {
  const scheduler = new TriggerScheduler(new ProactiveStore('owner-a'))
  await scheduler.createOrUpdate(baseTrigger())
  const first = await scheduler.evaluateEvent('trigger-1', { itemId: 'same' }, '2026-11-22T12:00:00.000Z')
  const second = await scheduler.evaluateEvent('trigger-1', { itemId: 'same' }, '2026-11-22T12:01:00.000Z')
  expect(first.decision).toBe('fire')
  expect(second.decision).toBe('deduped')
  expect(second.runId).toBeNull()
  expect((await scheduler.listAudits('trigger-1')).map((audit) => audit.decision)).toEqual(['fire', 'deduped'])
  expect(scheduler.store.triggers.get('trigger-1')?.runCount).toBe(1)
})

test('drop, queue_until_end, and urgent_hard_stop_only handle cross-midnight quiet windows', async () => {
  const now = '2026-11-22T23:30:00.000Z'
  for (const policy of ['drop', 'queue_until_end', 'urgent_hard_stop_only'] as const) {
    const scheduler = new TriggerScheduler(new ProactiveStore(`owner-${policy}`))
    await scheduler.createOrUpdate(baseTrigger({ triggerId: `trigger-${policy}`, quietHours: { enabled: true, timezone: 'UTC', startHHMM: '22:00', endHHMM: '08:00', policyDuringQuiet: policy } }))
    const result = await scheduler.evaluateEvent(`trigger-${policy}`, { itemId: policy, actionClass: 'observe' }, now)
    expect(result.decision).toBe(policy === 'queue_until_end' ? 'quiet_queued' : 'quiet_dropped')
    expect(result.runId).toBeNull()
    expect(scheduler.store.triggers.get(`trigger-${policy}`)?.runCount).toBe(0)
  }

  const urgentScheduler = new TriggerScheduler(new ProactiveStore('owner-urgent-hard'))
  await urgentScheduler.createOrUpdate(baseTrigger({ triggerId: 'urgent', quietHours: { enabled: true, timezone: 'UTC', startHHMM: '22:00', endHHMM: '08:00', policyDuringQuiet: 'urgent_hard_stop_only' } }))
  const urgent = await urgentScheduler.evaluateEvent('urgent', { itemId: 'urgent', actionClass: 'side_effect', hardStopReasons: ['external_send'] }, now)
  expect(urgent.decision).toBe('quiet_queued')
  expect(urgentScheduler.store.checkpoints.size).toBe(1)
  expect(urgentScheduler.store.triggers.get('urgent')?.runCount).toBe(0)
})

test('maxRuns exhausts the trigger and failure retry enters exponential backoff', async () => {
  const scheduler = new TriggerScheduler(new ProactiveStore('owner-a'))
  await scheduler.createOrUpdate(baseTrigger({ maxRuns: 1 }))
  const first = await scheduler.evaluateEvent('trigger-1', { itemId: 'first' }, '2026-11-22T12:00:00.000Z')
  expect(first.decision).toBe('fire')
  expect(scheduler.store.triggers.get('trigger-1')?.lifecycle).toBe('exhausted')
  expect((await scheduler.evaluateEvent('trigger-1', { itemId: 'second' }, '2026-11-22T12:01:00.000Z')).decision).toBe('exhausted')

  const retry = new TriggerScheduler(new ProactiveStore('owner-retry'))
  await retry.createOrUpdate(baseTrigger({ triggerId: 'retry', retryPolicy: { retryOnFailure: true, maxRetries: 1, backoffSec: 30 } }))
  await retry.recordFailure('retry', '2026-11-22T12:00:00.000Z')
  expect((await retry.evaluateEvent('retry', { itemId: 'retry' }, '2026-11-22T12:00:10.000Z')).decision).toBe('backoff_waiting')
  await retry.recordFailure('retry', '2026-11-22T12:01:00.000Z')
  expect(retry.store.triggers.get('retry')?.lifecycle).toBe('error_backoff')
})

test('dry-run does not consume maxRuns and paused lifecycle cannot wake', async () => {
  const scheduler = new TriggerScheduler(new ProactiveStore('owner-a'))
  await scheduler.createOrUpdate(baseTrigger({ maxRuns: 1 }))
  expect((await scheduler.dryRun('trigger-1', { itemId: 'dry' }, '2026-11-22T12:00:00.000Z')).decision).toBe('fire')
  expect(scheduler.store.triggers.get('trigger-1')?.runCount).toBe(0)
  await scheduler.setLifecycle('trigger-1', 'paused')
  expect((await scheduler.evaluateEvent('trigger-1', { itemId: 'paused' }, '2026-11-22T12:01:00.000Z')).decision).toBe('paused')
})
