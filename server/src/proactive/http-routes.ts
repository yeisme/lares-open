import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { jsonWithCors } from '../http/responses.js'
import type { OutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'
import { parseOutcomeReport, type RollbackActionRef } from '../../../packages/contracts/src/proactive/outcome-report.js'
import type { CheckpointAction } from '../../../packages/contracts/src/proactive/checkpoint.js'
import { parseCheckpointRecord } from '../../../packages/contracts/src/proactive/checkpoint.js'
import { parseIntentContract } from '../../../packages/contracts/src/proactive/intent-contract.js'
import type { ProactiveTrigger } from '../../../packages/contracts/src/proactive/trigger.js'
import { ProactiveStore } from './store.js'
import { ProactiveWorkflowEngine, type ProactiveExecutionBridge } from './workflow-engine.js'
import { triggerDispatcherFor } from '../events/dispatcher.js'
import { OutcomeService } from './outcome-service.js'
import { assertTrustedRollbackAction, rollbackActionRefFromCommand } from './rollback-action.js'
import { sql } from 'drizzle-orm'
import type { AssistantDb } from '../db/client.js'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const stores = new WeakMap<ControlPlane, Map<string, ProactiveStore>>()
const databases = new WeakMap<ControlPlane, AssistantDb>()
const decode = (value: string) => decodeURIComponent(value)

export async function proactiveStoreFor(control: ControlPlane, owner: string): Promise<ProactiveStore> {
  let byOwner = stores.get(control)
  if (!byOwner) {
    byOwner = new Map()
    stores.set(control, byOwner)
  }
  let store = byOwner.get(owner)
  if (!store) {
    store = new ProactiveStore(owner, databases.get(control))
    byOwner.set(owner, store)
  }
  store.control = { killSwitches: control.store.killSwitches, deviceLocked: control.store.deviceLocked }
  await store.load()
  return store
}

export async function attachProactiveDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  databases.set(control, db)
  const byOwner = stores.get(control)
  if (byOwner) await Promise.all([...byOwner.values()].map((store) => store.attach(db)))
  // A proactive-only owner may have no agent-event row to discover after a restart.
  const queued = await db.execute(sql`SELECT owner_ref FROM assistant_state WHERE key = 'proactive:' || owner_ref AND jsonb_array_length(state->'quietQueue') > 0`)
  for (const row of queued) await proactiveStoreFor(control, String(row.owner_ref))
}

export function queuedProactiveStores(control: ControlPlane) {
  return [...(stores.get(control)?.values() ?? [])].filter(store => store.quietQueue.length)
}

export function resetProactiveStores(control: ControlPlane): void {
  stores.delete(control)
}

const bodyObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

const reportBody = (body: Record<string, unknown>): OutcomeReport => {
  const report = body.report ?? body
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Outcome report must be an object.')
  }
  return report as OutcomeReport
}

const testSeedPath = '/v1/proactive/__test/seed'

function seedParseError(field: string, index: number, reason: string, issues?: unknown): ControlPlaneApiError {
  return new ControlPlaneApiError(400, 'invalid_argument', field + '[' + index + ']: ' + reason, false, 'fix_input', undefined, {
    ...(Array.isArray(issues) ? { issues } : {}),
  })
}

function parseSeedArray<T>(body: Record<string, unknown>, field: string, parse: (value: unknown) => { ok: true; value: T } | { ok: false; reason: string; issues?: unknown }): T[] {
  const raw = body[field]
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new ControlPlaneApiError(400, 'invalid_argument', field + ' must be an array.', false, 'fix_input')
  return raw.map((value, index) => {
    const parsed = parse(value)
    if (!parsed.ok) throw seedParseError(field, index, parsed.reason, parsed.issues)
    return parsed.value
  })
}

async function prepareSeedRollback(report: OutcomeReport, reportIndex: number) {
  const snapshotId = report.undoOrContinue.rollbackSnapshotId?.trim() || 'seed_rollback_' + report.reportId + '_' + reportIndex
  const rollbackActionRef = rollbackActionRefFromCommand('git restore')
  assertTrustedRollbackAction(rollbackActionRef)
  const root = await mkdtemp(join(tmpdir(), 'lares-proactive-seed-'))
  const file = 'seed-rollback.txt'
  await writeFile(join(root, file), 'seeded-after\n', 'utf8')
  const suggestedNextActions = report.undoOrContinue.suggestedNextActions.some((action) => action.kind === 'open_diff' || action.kind === 'create_followup_run')
    ? report.undoOrContinue.suggestedNextActions
    : [...report.undoOrContinue.suggestedNextActions, { label: 'Open diff', kind: 'open_diff' as const }]
  return {
    report: {
      ...report,
      undoOrContinue: {
        ...report.undoOrContinue,
        canRollback: true,
        rollbackSnapshotId: snapshotId,
        rollbackPreview: report.undoOrContinue.rollbackPreview?.trim() || 'Restore the seeded test worktree snapshot.',
        rollbackActionRef,
        suggestedNextActions,
      },
    },
    snapshotId,
    rollbackActionRef,
    descriptor: {
      rollbackActionRef,
      kind: 'worktree' as const,
      allowedPaths: [file],
      worktree: { root, files: [{ path: file, content: 'seeded-before\n' }] },
    },
  }
}

async function seedProactiveFixtures(body: Record<string, unknown>, owner: string, control: ControlPlane, store: ProactiveStore, outcomes: OutcomeService): Promise<Response> {
  const contracts = parseSeedArray(body, 'contracts', parseIntentContract)
  const checkpoints = parseSeedArray(body, 'checkpoints', parseCheckpointRecord)
  const rawReports = body.reports
  if (rawReports !== undefined && !Array.isArray(rawReports)) throw new ControlPlaneApiError(400, 'invalid_argument', 'reports must be an array.', false, 'fix_input')
  const parsedReports: Array<{ report: OutcomeReport; rollbackable: boolean }> = []
  const rollbackDescriptors: Array<{ snapshotId: string; descriptor: Parameters<ProactiveStore['registerRollbackDescriptor']>[1] }> = []
  for (const [index, raw] of (rawReports ?? []).entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw seedParseError('reports', index, 'each report entry must be an object.')
    const entry = raw as Record<string, unknown>
    const parsedReport = parseOutcomeReport(entry.report)
    if (!parsedReport.ok) throw seedParseError('reports[].report', index, parsedReport.reason, parsedReport.issues)
    if (entry.rollbackable !== undefined && typeof entry.rollbackable !== 'boolean') throw seedParseError('reports', index, 'rollbackable must be a boolean.')
    parsedReports.push({ report: parsedReport.value, rollbackable: entry.rollbackable === true })
  }
  if (body.deviceLocked !== undefined && typeof body.deviceLocked !== 'boolean') throw new ControlPlaneApiError(400, 'invalid_argument', 'deviceLocked must be a boolean.', false, 'fix_input')

  const requestedDeviceLocked = body.deviceLocked as boolean | undefined
  const wasLocked = control.store.deviceLocked?.get(owner) ?? false
  const unlockForSeed = requestedDeviceLocked === false && wasLocked
  if (unlockForSeed) control.store.deviceLocked?.set(owner, false)
  try {
    store.assertWritable()
    const reports: OutcomeReport[] = []
    for (const [index, entry] of parsedReports.entries()) {
      if (!entry.rollbackable) {
        reports.push(entry.report)
        continue
      }
      const prepared = await prepareSeedRollback(entry.report, index)
      reports.push(prepared.report)
      rollbackDescriptors.push({ snapshotId: prepared.snapshotId, descriptor: prepared.descriptor })
    }
    for (const contract of contracts) {
      store.contracts.set(contract.contractId, contract)
      store.publish('contract.updated', { contract })
    }
    for (const checkpoint of checkpoints) {
      store.checkpoints.set(checkpoint.checkpointId, checkpoint)
      store.publish('checkpoint.opened', { checkpoint })
    }
    for (const report of reports) {
      store.reports.set(report.reportId, report)
      store.publish('report.ready', { reportId: report.reportId, runId: report.runId })
    }
    for (const descriptor of rollbackDescriptors) store.registerRollbackDescriptor(descriptor.snapshotId, descriptor.descriptor)
    await store.save()
    if (requestedDeviceLocked !== undefined) control.store.deviceLocked?.set(owner, requestedDeviceLocked)
    return jsonWithCors({ contracts, checkpoints, reports, deviceLocked: control.store.deviceLocked?.get(owner) ?? false, snapshot: outcomes.snapshot() })
  } catch (error) {
    if (unlockForSeed) control.store.deviceLocked?.set(owner, true)
    throw error
  }
}

export function executionBridge(control: ControlPlane, owner: string): ProactiveExecutionBridge {
  return {
    async resume(input) {
      const run = control.store.runs.get(input.runId)
      if (!run || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint Run not found.')
      if (run.status === 'unknown' || run.status === 'reconcile_required') throw new ControlPlaneApiError(409, 'reconcile_required', 'Checkpoint Run is unknown; reconcile before resuming.')
      if (!['accepted', 'running', 'waiting_approval'].includes(run.status)) throw new ControlPlaneApiError(409, 'run_not_active', 'Checkpoint Run is no longer active.')
      await control.steerRun(owner, input.runId, { message: `Proactive checkpoint ${input.action} approved. Continue with token ${input.continuationToken}${input.scopePatch ? `, scope patch ${JSON.stringify(input.scopePatch)}` : ''}` }, `proactive:${input.continuationToken}:${input.action}`)
    },
    async stop(input) {
      const run = control.store.runs.get(input.runId)
      if (!run || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint Run not found.')
      if (['completed', 'failed', 'cancelled', 'permission_denied'].includes(run.status)) return
      await control.stopRun(owner, input.runId)
    },
  }
}

function sseResponse(request: Request, store: ProactiveStore): Response {
  const raw = request.headers.get('last-event-id') ?? new URL(request.url).searchParams.get('cursor') ?? '0'
  const cursor = Number(raw)
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > store.events.length) {
    throw new ControlPlaneApiError(410, 'cursor_expired', 'Proactive event cursor has expired; fetch a fresh snapshot.')
  }
  const encoder = new TextEncoder()
  const replay = store.eventsSince(cursor)
  let unsubscribe: (() => void) | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return
        closed = true
        unsubscribe?.()
        if (heartbeat) clearInterval(heartbeat)
      }
      const write = (event: typeof store.events[number]) => {
        if (!closed) controller.enqueue(encoder.encode(`id: ${event.eventSeq}\nevent: ${event.event}\ndata: ${JSON.stringify(event.payload)}\n\n`))
      }
      controller.enqueue(encoder.encode('retry: 3000\n: connected\n\n'))
      unsubscribe = store.subscribe(write)
      for (const event of replay) write(event)
      heartbeat = setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(': keepalive\n\n'))
      }, 20_000)
      ;(heartbeat as { unref?: () => void }).unref?.()
      request.signal.addEventListener('abort', () => {
        cleanup()
        try { controller.close() } catch { /* stream already closed */ }
      }, { once: true })
      if (request.signal.aborted) {
        cleanup()
        try { controller.close() } catch { /* stream already closed */ }
      }
    },
    cancel() {
      if (closed) return
      closed = true
      unsubscribe?.()
      if (heartbeat) clearInterval(heartbeat)
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'access-control-allow-origin': '*', 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' },
  })
}

export async function dispatchProactiveRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  if (!url.pathname.startsWith('/v1/proactive')) return undefined
  if (url.pathname === testSeedPath && (request.method !== 'POST' || process.env.NODE_ENV !== 'test' || process.env.LARES_PROACTIVE_TEST_SEED !== '1')) return new Response(null, { status: 404 })
  const store = await proactiveStoreFor(control, owner)
  const bridge = executionBridge(control, owner)
  const workflow = new ProactiveWorkflowEngine(store, bridge)
  const scheduler = triggerDispatcherFor(control).proactive(store)
  const outcomes = new OutcomeService(store)
  const method = request.method
  const body = bodyObject(await request.json().catch(() => ({})))

  if (url.pathname === testSeedPath) return seedProactiveFixtures(body, owner, control, store, outcomes)

  if (method === 'GET' && url.pathname === '/v1/proactive/snapshot') {
    return jsonWithCors(outcomes.snapshot())
  }
  if (method === 'GET' && url.pathname === '/v1/proactive/events') {
    if (request.headers.get('accept')?.includes('text/event-stream')) return sseResponse(request, store)
    const cursor = Number(request.headers.get('last-event-id') ?? url.searchParams.get('cursor') ?? '0')
    if (!Number.isInteger(cursor) || cursor < 0 || cursor > store.events.length) throw new ControlPlaneApiError(410, 'cursor_expired', 'Proactive event cursor has expired; fetch a fresh snapshot.')
    return jsonWithCors({ cursor: String(store.events.length), events: store.eventsSince(cursor) })
  }

  const contractMatch = url.pathname.match(/^\/v1\/proactive\/contracts\/([^/]+)\/resolve$/)
  if (contractMatch && method === 'POST') {
    return jsonWithCors(await workflow.resolveIntentContract({
      contractId: decode(contractMatch[1]!), expectedVersion: Number(body.expectedVersion), decision: body.decision as 'confirm' | 'amend' | 'observe_only' | 'skip' | 'reject', amendedScope: body.amendedScope as never, ...(body.source === 'countdown' ? { source: 'countdown' as const } : {}),
    }))
  }
  const checkpointMatch = url.pathname.match(/^\/v1\/proactive\/checkpoints\/([^/]+)\/resolve$/)
  if (checkpointMatch && method === 'POST') {
    return jsonWithCors(await workflow.resolveCheckpoint({
      checkpointId: decode(checkpointMatch[1]!), resolutionId: String(body.resolutionId ?? request.headers.get('idempotency-key') ?? ''), action: body.action as CheckpointAction, note: typeof body.note === 'string' ? body.note : undefined, scopePatch: body.scopePatch as never,
    }))
  }

  if (method === 'GET' && url.pathname === '/v1/proactive/triggers') return jsonWithCors([...store.triggers.values()])
  if (method === 'POST' && url.pathname === '/v1/proactive/triggers') return jsonWithCors(await scheduler.createOrUpdate(body as never), { status: 201 })
  if (method === 'POST' && url.pathname === '/v1/proactive/signals') {
    const category = body.category as ProactiveTrigger['category']
    if (!['time', 'event', 'state', 'user_behavior'].includes(category)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Unknown proactive signal category.')
    const payload = body.eventPayload && typeof body.eventPayload === 'object' && !Array.isArray(body.eventPayload) ? body.eventPayload as Record<string, unknown> : {}
    return jsonWithCors({ category, results: await scheduler.evaluateSignal(category, payload, typeof body.nowIso === 'string' ? body.nowIso : new Date().toISOString()) })
  }
  const lifecycleMatch = url.pathname.match(/^\/v1\/proactive\/triggers\/([^/]+)\/lifecycle$/)
  if (lifecycleMatch && method === 'PATCH') return jsonWithCors(await scheduler.setLifecycle(decode(lifecycleMatch[1]!), body.lifecycle as 'enabled' | 'paused'))
  const dryRunMatch = url.pathname.match(/^\/v1\/proactive\/triggers\/([^/]+)\/dry-run$/)
  if (dryRunMatch && method === 'POST') return jsonWithCors(await scheduler.dryRun(decode(dryRunMatch[1]!), body.eventPayload as Record<string, unknown> ?? {}, typeof body.nowIso === 'string' ? body.nowIso : new Date().toISOString()))

  if (method === 'POST' && url.pathname === '/v1/proactive/reports') {
    const resolutionId = String(body.resolutionId ?? request.headers.get('idempotency-key') ?? '')
    const result = await outcomes.createReport(reportBody(body), resolutionId)
    return jsonWithCors(result, { status: result.replayed ? 200 : 201 })
  }
  const reportMatch = url.pathname.match(/^\/v1\/proactive\/reports\/([^/]+)$/)
  if (reportMatch && method === 'GET') {
    const report = outcomes.getReport(decode(reportMatch[1]!))
    if (!report) throw new ControlPlaneApiError(404, 'not_found', 'Outcome report not found.')
    return jsonWithCors(report)
  }
  const reportRunMatch = url.pathname.match(/^\/v1\/proactive\/reports\/run\/([^/]+)$/)
  if (reportRunMatch && method === 'GET') {
    const report = outcomes.getReportForRun(decode(reportRunMatch[1]!))
    if (!report) throw new ControlPlaneApiError(404, 'not_found', 'Outcome report not found.')
    return jsonWithCors(report)
  }
  const decisionMatch = url.pathname.match(/^\/v1\/proactive\/reports\/([^/]+)\/decisions$/)
  if (decisionMatch && method === 'POST') {
    const idempotencyKey = String(body.idempotencyKey ?? request.headers.get('idempotency-key') ?? '')
    return jsonWithCors(await outcomes.resolveDecision(decode(decisionMatch[1]!), body, idempotencyKey))
  }
  const rollbackMatch = url.pathname.match(/^\/v1\/proactive\/reports\/([^/]+)\/rollback$/)
  if (rollbackMatch && method === 'POST') {
    return jsonWithCors(await outcomes.rollback(decode(rollbackMatch[1]!), String(body.idempotencyKey ?? request.headers.get('idempotency-key') ?? '')))
  }
  return undefined
}
