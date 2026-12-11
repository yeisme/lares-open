import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPgliteAssistantDb, type AssistantDb } from '../db/client.js'
import { migrateAssistantDb } from '../db/migrate.js'
import { createSeededControlPlane } from '../core.js'
import { createServer } from '../http/server.js'
import { authStore } from '../auth/store.js'
import { proactiveStoreFor, attachProactiveDb } from './http-routes.js'
import { ProactiveStore } from './store.js'
import type { OutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'
import type { ProactiveTrigger } from '../../../packages/contracts/src/proactive/trigger.js'

const servers: Array<ReturnType<typeof createServer>> = []
const previous = { mode: process.env.PA_AUTH_MODE, node: process.env.NODE_ENV, seed: process.env.LARES_PROACTIVE_TEST_SEED }

afterEach(() => {
  for (const server of servers.splice(0)) server.stop()
  authStore.reset()
  if (previous.mode === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = previous.mode
  if (previous.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.node
  if (previous.seed === undefined) delete process.env.LARES_PROACTIVE_TEST_SEED; else process.env.LARES_PROACTIVE_TEST_SEED = previous.seed
})

const report = (id: string, owner: string): OutcomeReport => ({
  reportId: id, runId: `${owner}-run`, contractId: `${owner}-contract`, stationId: `${owner}-pane`, status: 'partial_blocked',
  doneItems: [{ id: 'done', summary: `Done for ${owner}`, artifactLocator: null }],
  notDoneItems: [{ id: 'not-done', summary: 'Deployment not performed.', reason: 'blocked' }],
  sourcesAndTools: [{ name: 'snapshot', kind: 'data_source', actionClass: 'observe', callCount: 1, locator: 'snapshot://1' }],
  claims: [{ id: 'claim', statement: 'Observed state is recorded.', certainty: 'verified', evidenceRef: 'snapshot://1' }],
  verifications: [{ id: 'verification', kind: 'manual_check', label: 'Review', commandOrTarget: 'review://1', passed: true, rawOutputExcerpt: 'checked' }],
  pendingHumanDecisions: [{ decisionId: 'decision', prompt: 'Continue?', defaultRecommendation: 'Defer', impactIfSkipped: 'The blocked work remains undone.', resolved: false }],
  undoOrContinue: { canRollback: false, rollbackSnapshotId: null, rollbackPreview: '不可撤销：没有产生可回滚的写入快照。', suggestedNextActions: [{ label: 'Open diff', kind: 'open_diff' }] },
  costSummary: { totalTokens: 1, estimatedUsd: 0, durationSec: 1 }, generatedAtIso: '2026-11-22T00:00:00.000Z',
})

async function start(db?: AssistantDb) {
  process.env.PA_AUTH_MODE = 'dev_owner'
  process.env.NODE_ENV = 'test'
  const control = createSeededControlPlane(undefined, 'alice')
  if (db) await attachProactiveDb(control, db)
  const server = createServer(control, 0)
  servers.push(server)
  return { control, server, base: `http://127.0.0.1:${server.port}` }
}

async function request<T>(base: string, path: string, owner: string, init: RequestInit = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { accept: 'application/json', 'content-type': 'application/json', 'x-user-ref': owner, ...(init.headers ?? {}) } })
  const body = response.status === 204 ? undefined : await response.json()
  return { response, body: body as T }
}

test('HTTP trigger state survives a control-plane restart on the lazy store path', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lares-proactive-http-restart-'))
  const path = '/v1/proactive/triggers'
  const trigger: ProactiveTrigger = {
    triggerId: 'restart-trigger', name: 'Restart trigger', stationId: 'pane-a', category: 'event', lifecycle: 'enabled',
    condition: { expression: 'ready', summary: 'ready' }, checkIntervalSec: 60,
    dedupeRule: { keyTemplate: 'item:{id}', windowSec: 60 },
    quietHours: { enabled: false, timezone: 'UTC', startHHMM: '22:00', endHHMM: '08:00', policyDuringQuiet: 'drop' },
    stopCondition: { kind: 'manual_only_with_max_runs', untilIso: null, goalExpression: null }, maxRuns: 3,
    retryPolicy: { retryOnFailure: true, maxRetries: 1, backoffSec: 30 },
    notifyPolicy: { onStart: true, onCheckpoint: true, onComplete: true, onFailure: true, channel: 'in_app_hud' },
    runCount: 0, lastTriggeredAtIso: null, lastRunId: null, consecutiveFailures: 0,
  }
  const post = (base: string, item: ProactiveTrigger) => request<ProactiveTrigger>(base, path, 'alice', { method: 'POST', body: JSON.stringify(item) })
  const list = (base: string) => request<ProactiveTrigger[]>(base, path, 'alice')
  const withServer = async (db: AssistantDb, run: (base: string) => Promise<void>) => {
    const { server, control, base } = await start(db)
    try { await run(base) } finally {
      server.stop(true)
      servers.splice(servers.indexOf(server), 1)
      control.dispose()
    }
  }
  try {
    const first = await createPgliteAssistantDb(join(dir, 'pgdata'))
    try {
      await migrateAssistantDb(first.db)
      await withServer(first.db, async (base) => {
        expect((await post(base, trigger)).response.status).toBe(201)
        expect((await list(base)).body).toEqual([trigger])
      })
    } finally { await first.close() }

    const reopened = await createPgliteAssistantDb(join(dir, 'pgdata'))
    try {
      let selectCount = 0
      const countedDb = new Proxy(reopened.db, {
        get(target, key) {
          if (key === 'select') selectCount++
          return Reflect.get(target, key)
        },
      })
      await withServer(countedDb, async (base) => {
        const reads = await Promise.all([list(base), list(base)])
        for (const { response, body } of reads) {
          expect(response.status).toBe(200)
          expect(body).toEqual([trigger])
        }
        expect(selectCount).toBe(1)
      })

      const uninitialized = new ProactiveStore('alice', reopened.db)
      uninitialized.triggers.set('not-saved', { ...trigger, triggerId: 'not-saved' })
      await expect(uninitialized.save()).rejects.toThrow('proactive_store_not_loaded')

      await withServer(reopened.db, async (base) => {
        const next = { ...trigger, triggerId: 'after-restart' }
        expect((await post(base, next)).response.status).toBe(201)
        expect((await list(base)).body).toEqual([trigger, next])
      })
      await withServer(reopened.db, async (base) => {
        expect((await list(base)).body.map((item) => item.triggerId)).toEqual(['restart-trigger', 'after-restart'])
      })
    } finally { await reopened.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 15_000)

test('reports are owner-scoped and report resolution is idempotent', async () => {
  const { base } = await start()
  const aliceReport = report('report-alice', 'alice')
  const first = await request<{ report: OutcomeReport; replayed: boolean }>(base, '/v1/proactive/reports', 'alice', { method: 'POST', headers: { 'idempotency-key': 'resolution-alice' }, body: JSON.stringify({ report: aliceReport }) })
  expect(first.response.status).toBe(201)
  expect(first.body.replayed).toBe(false)
  const replay = await request<{ report: OutcomeReport; replayed: boolean }>(base, '/v1/proactive/reports', 'alice', { method: 'POST', headers: { 'idempotency-key': 'resolution-alice' }, body: JSON.stringify({ report: { ...aliceReport, reportId: 'report-other' } }) })
  expect(replay.response.status).toBe(200)
  expect(replay.body.replayed).toBe(true)
  expect(replay.body.report.reportId).toBe('report-alice')

  const aliceView = await request<OutcomeReport>(base, '/v1/proactive/reports/report-alice', 'alice')
  expect(aliceView.response.status).toBe(200)
  expect(aliceView.body.reportId).toBe('report-alice')
  const bobView = await request(base, '/v1/proactive/reports/report-alice', 'bob')
  expect(bobView.response.status).toBe(404)
  const bobSnapshot = await request<{ recentReports: OutcomeReport[] }>(base, '/v1/proactive/snapshot', 'bob')
  expect(bobSnapshot.response.status).toBe(200)
  expect(bobSnapshot.body.recentReports).toEqual([])

  const decision = await request<{ report: OutcomeReport; replayed: boolean }>(base, '/v1/proactive/reports/report-alice/decisions', 'alice', { method: 'POST', headers: { 'idempotency-key': 'decision-alice' }, body: JSON.stringify({ decisionId: 'decision', resolved: true }) })
  expect(decision.response.status).toBe(200)
  expect(decision.body.replayed).toBe(false)
  expect(decision.body.report.pendingHumanDecisions[0]?.resolved).toBe(true)
  const decisionReplay = await request<{ report: OutcomeReport; replayed: boolean }>(base, '/v1/proactive/reports/report-alice/decisions', 'alice', { method: 'POST', headers: { 'idempotency-key': 'decision-alice' }, body: JSON.stringify({ decisionId: 'decision', resolved: true }) })
  expect(decisionReplay.response.status).toBe(200)
  expect(decisionReplay.body.replayed).toBe(true)
})

test('proactive SSE replay is delivered only to the same owner', async () => {
  const { base, control } = await start()
  const aliceStore = await proactiveStoreFor(control, 'alice')
  const bobStore = await proactiveStoreFor(control, 'bob')
  aliceStore.publish('report.ready', { reportId: 'alice-only' })
  bobStore.publish('report.ready', { reportId: 'bob-only' })

  const readAfterConnected = async (response: Response, marker: string): Promise<{ connected: string; event: string }> => {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    while (!text.includes(marker)) {
      const chunk = await reader.read()
      if (chunk.done) break
      text += decoder.decode(chunk.value, { stream: true })
    }
    await reader.cancel()
    const split = text.indexOf('id: ')
    return { connected: split >= 0 ? text.slice(0, split) : text, event: split >= 0 ? text.slice(split) : text }
  }
  const alice = await fetch(`${base}/v1/proactive/events?cursor=0`, { headers: { accept: 'text/event-stream', 'x-user-ref': 'alice' } })
  expect(alice.status).toBe(200)
  const aliceFrames = await readAfterConnected(alice, 'alice-only')
  expect(aliceFrames.connected).toContain('retry: 3000')
  expect(aliceFrames.connected).toContain(': connected')
  expect(aliceFrames.event).toContain('alice-only')
  expect(aliceFrames.event).not.toContain('bob-only')
  aliceStore.publish('checkpoint.opened', { checkpointId: 'alice-next' })
  const resumed = await fetch(`${base}/v1/proactive/events?cursor=1`, { headers: { accept: 'text/event-stream', 'x-user-ref': 'alice' } })
  const resumedFrames = await readAfterConnected(resumed, 'alice-next')
  expect(resumedFrames.event).toContain('alice-next')
  expect(resumedFrames.event).not.toContain('alice-only')

  const bob = await fetch(`${base}/v1/proactive/events?cursor=0`, { headers: { accept: 'text/event-stream', 'x-user-ref': 'bob' } })
  expect(bob.status).toBe(200)
  const bobFrames = await readAfterConnected(bob, 'bob-only')
  expect(bobFrames.event).toContain('bob-only')
  expect(bobFrames.event).not.toContain('alice-only')
})

test('proactive SSE flushes a connected first frame when replay is empty', async () => {
  const { base } = await start()
  const response = await fetch(`${base}/v1/proactive/events?cursor=0`, { headers: { accept: 'text/event-stream', 'x-user-ref': 'alice' } })
  expect(response.status).toBe(200)
  const reader = response.body!.getReader()
  const first = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE first frame timeout')), 500)),
  ])
  await reader.cancel()
  const text = new TextDecoder().decode(first.value)
  expect(text).toContain('retry: 3000')
  expect(text).toContain(': connected')
})

test('rollback endpoint exposes explicit unavailable error and invalid report is rejected', async () => {
  const { base } = await start()
  const invalid = await request(base, '/v1/proactive/reports', 'alice', { method: 'POST', headers: { 'idempotency-key': 'invalid' }, body: JSON.stringify({ report: { reportId: 'incomplete' } }) })
  expect(invalid.response.status).toBe(400)
  const created = await request(base, '/v1/proactive/reports', 'alice', { method: 'POST', headers: { 'idempotency-key': 'resolution-rollback' }, body: JSON.stringify({ report: report('report-rollback', 'alice') }) })
  expect(created.response.status).toBe(201)
  const unavailable = await request<{ error: { code: string; message: string } }>(base, '/v1/proactive/reports/report-rollback/rollback', 'alice', { method: 'POST', headers: { 'idempotency-key': 'rollback-1' }, body: JSON.stringify({}) })
  expect(unavailable.response.status).toBe(409)
  expect(unavailable.body.error.code).toBe('ROLLBACK_UNAVAILABLE')
  expect(unavailable.body.error.message).toContain('cannot be rolled back')
})

test('test seed endpoint is double-gated, seeds live projections, and exposes real rollback plus lock behavior', async () => {
  const { base, control } = await start()
  const contract = {
    contractId: 'seed-contract', runId: 'seed-run', stationId: 'seed-station', version: 1, status: 'awaiting_confirmation',
    goal: 'Seeded browser contract', successCriteria: ['seed visible'], inScope: ['fixture'], outOfScope: ['external send'],
    plannedSteps: [{ stepId: 'seed-step', title: 'Inspect', actionClass: 'observe', targetSummary: 'fixture' }],
    assumptions: [], contextRefs: [], clarifyingQuestion: null, riskAssessmentId: 'hard:seed_external_write',
    autoStartCountdownSec: null, createdAtIso: '2026-11-28T00:00:00.000Z', resolvedAtIso: null, resolvedBy: null,
    riskAssessment: { decision: 'hard_pause', normalizedScore: 90 },
  }
  const checkpoint = {
    checkpointId: 'seed-checkpoint', runId: 'seed-run', stationId: 'seed-station', kind: 'untrusted_instruction_detected',
    status: 'open', continuationToken: 'seed-continuation', rollbackSnapshotId: null,
    riskAssessment: { assessmentId: 'seed-risk', dimensions: { uncertainty: 4, errorImpact: 4, irreversibility: 4, externalImpact: 4 }, rawScore: 256, normalizedScore: 100, hardStopReasons: ['external_send'], decision: 'hard_pause', rationale: 'seed', evaluatedAtIso: '2026-11-28T00:00:00.000Z' },
    summary: 'Seeded untrusted instruction checkpoint', evidencePayload: { marker: 'seed' }, allowedActions: ['reject', 'defer', 'observe_only'], recommendedAction: 'defer', createdAtIso: '2026-11-28T00:00:00.000Z', resolution: null,
  }

  delete process.env.LARES_PROACTIVE_TEST_SEED
  const closed = await request(base, '/v1/proactive/__test/seed', 'alice', { method: 'POST', body: JSON.stringify({ contracts: [contract] }) })
  expect(closed.response.status).toBe(404)
  process.env.LARES_PROACTIVE_TEST_SEED = '1'
  process.env.NODE_ENV = 'development'
  const wrongNode = await request(base, '/v1/proactive/__test/seed', 'alice', { method: 'POST', body: JSON.stringify({ contracts: [contract] }) })
  expect(wrongNode.response.status).toBe(404)
  process.env.NODE_ENV = 'test'

  const seeded = await request<{ contracts: typeof contract[]; checkpoints: typeof checkpoint[]; reports: OutcomeReport[]; snapshot: { contracts: unknown[]; checkpoints: unknown[]; recentReports: OutcomeReport[] } }>(base, '/v1/proactive/__test/seed', 'alice', {
    method: 'POST',
    body: JSON.stringify({ contracts: [contract], checkpoints: [checkpoint], reports: [{ report: report('seed-report', 'alice'), rollbackable: true }] }),
  })
  expect(seeded.response.status).toBe(200)
  expect(seeded.body.contracts[0]?.riskAssessment).toEqual({ decision: 'hard_pause', normalizedScore: 90 })
  expect(seeded.body.checkpoints[0]?.kind).toBe('untrusted_instruction_detected')
  expect(seeded.body.reports[0]?.undoOrContinue.canRollback).toBe(true)
  expect(seeded.body.snapshot.contracts).toHaveLength(1)
  expect(seeded.body.snapshot.checkpoints).toHaveLength(1)
  expect(seeded.body.snapshot.recentReports[0]?.reportId).toBe('seed-report')

  const events = await request<{ events: Array<{ event: string; payload: Record<string, unknown> }> }>(base, '/v1/proactive/events?cursor=0', 'alice')
  expect(events.response.status).toBe(200)
  expect(events.body.events.map((item) => item.event)).toEqual(['contract.updated', 'checkpoint.opened', 'report.ready'])

  const rollback = await request<{ rolledBack: boolean; auditId: string }>(base, '/v1/proactive/reports/seed-report/rollback', 'alice', { method: 'POST', headers: { 'idempotency-key': 'seed-rollback' }, body: '{}' })
  expect(rollback.response.status).toBe(200)
  expect(rollback.body.rolledBack).toBe(true)
  const replay = await request<{ rolledBack: boolean; auditId: string }>(base, '/v1/proactive/reports/seed-report/rollback', 'alice', { method: 'POST', headers: { 'idempotency-key': 'seed-rollback' }, body: '{}' })
  expect(replay.body).toEqual(rollback.body)
  const rolledBack = await request<OutcomeReport>(base, '/v1/proactive/reports/seed-report', 'alice')
  expect(rolledBack.body.status).toBe('rolled_back')
  expect((await proactiveStoreFor(control, 'alice')).rollbackAudits).toHaveLength(1)

  const locked = await request(base, '/v1/proactive/__test/seed', 'alice', { method: 'POST', body: JSON.stringify({ deviceLocked: true }) })
  expect(locked.response.status).toBe(200)
  const blocked = await request(base, '/v1/proactive/__test/seed', 'alice', { method: 'POST', body: JSON.stringify({ contracts: [contract] }) })
  expect(blocked.response.status).toBe(423)
  expect((blocked.body as { error: { code: string; recovery: string } }).error).toMatchObject({ code: 'device_locked', recovery: 'unlock_device' })
  const unlocked = await request(base, '/v1/proactive/__test/seed', 'alice', { method: 'POST', body: JSON.stringify({ deviceLocked: false }) })
  expect(unlocked.response.status).toBe(200)
})
