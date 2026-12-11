import { expect, test } from 'bun:test'
import type { ProactiveTrigger } from '../../../packages/contracts/src/proactive/trigger.js'
import { ProactiveStore } from './store.js'
import { AttentionBudget } from './attention-budget.js'
import { TriggerScheduler } from './trigger-scheduler.js'

const trigger: ProactiveTrigger = {
  triggerId: 'attention-trigger', name: 'Attention trigger', stationId: 'pane-a', category: 'event', lifecycle: 'enabled', condition: { expression: 'ready', summary: 'ready' }, checkIntervalSec: 60,
  dedupeRule: { keyTemplate: 'item:{id}', windowSec: 60 }, quietHours: { enabled: false, timezone: 'UTC', startHHMM: '22:00', endHHMM: '08:00', policyDuringQuiet: 'drop' }, stopCondition: { kind: 'manual_only_with_max_runs', untilIso: null, goalExpression: null }, maxRuns: 20,
  retryPolicy: { retryOnFailure: true, maxRetries: 1, backoffSec: 30 }, notifyPolicy: { onStart: true, onCheckpoint: true, onComplete: true, onFailure: true, channel: 'in_app_hud' }, runCount: 0, lastTriggeredAtIso: null, lastRunId: null, consecutiveFailures: 0,
}

test('first eight interruptions are immediate and the ninth is digest-only', async () => {
  const store = new ProactiveStore('owner-a')
  const budget = new AttentionBudget('owner-a', store)
  const decisions = []
  for (let index = 1; index <= 9; index += 1) decisions.push(await budget.request('2026-11-23', `event-${index}`))
  expect(decisions.slice(0, 8).every((decision) => decision.mode === 'interrupt')).toBe(true)
  expect(decisions[8]?.mode).toBe('digest')
  expect(decisions[8]?.digestId).toBe('attention:owner-a:2026-11-23')
  expect(budget.count('2026-11-23')).toBe(8)
  expect(budget.digest('2026-11-23')).toEqual(['event-9'])
})

test('hard-stop remains interruptible after attention budget is exhausted', async () => {
  const store = new ProactiveStore('owner-a')
  const budget = new AttentionBudget('owner-a', store)
  for (let index = 1; index <= 8; index += 1) await budget.request('2026-11-23', `event-${index}`)
  const hardStop = await budget.request('2026-11-23', 'external write requires approval', true)
  expect(hardStop.mode).toBe('interrupt')
  expect(hardStop.hardStop).toBe(true)
  expect(budget.digest('2026-11-23')).toHaveLength(0)
})

test('trigger scheduler applies digest only after risk evaluation and keeps hard-stop checkpoint', async () => {
  const store = new ProactiveStore('owner-a')
  const budget = new AttentionBudget('owner-a', store)
  const scheduler = new TriggerScheduler(store, budget)
  await scheduler.createOrUpdate(trigger)
  for (let index = 1; index <= 8; index += 1) {
    const result = await scheduler.evaluateEvent('attention-trigger', { id: `event-${index}`, actionClass: 'observe' }, `2026-11-23T00:00:${String(index).padStart(2, '0')}.000Z`)
    expect(result.decision).toBe('fire')
  }
  const digest = await scheduler.evaluateEvent('attention-trigger', { id: 'event-9', actionClass: 'observe' }, '2026-11-23T00:01:00.000Z')
  expect(digest.decision).toBe('digest')
  const hardStop = await scheduler.evaluateEvent('attention-trigger', { id: 'hard', actionClass: 'side_effect', hardStopReasons: ['external_send'] }, '2026-11-23T00:02:00.000Z')
  expect(hardStop.decision).toBe('quiet_queued')
  expect(store.checkpoints.size).toBe(1)
})
