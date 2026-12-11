import { assertWritable } from './runtime.js'
import type { DispatchRule } from './trigger-rule.js'
import { triggerDispatcherFor } from './dispatcher.js'
import { readLimitedBytes, FIRE_BODY_LIMIT } from '../routines/routes.js'
import { AgentEventEnvelopeSchema } from '../../../packages/contracts/src/agent-events.js'
import type { ControlPlane } from '../core.js'
import type { AssistantDb } from '../db/client.js'
import { ControlPlaneApiError } from '../errors.js'
import { CORS_HEADERS } from '../http/responses.js'
import { type AgentEventBus, invalid, missing } from './bus.js'
import { approvalDigest } from './router.js'

export const hasAgentEventsDb = (control: ControlPlane) => triggerDispatcherFor(control).durable
export async function attachAgentEventsDb(control: ControlPlane, db: AssistantDb) {
  await triggerDispatcherFor(control).attach(db)
}
export function agentEventsFor(control: ControlPlane) {
  return triggerDispatcherFor(control).events
}

export async function handleTriggerWebhook(request: Request, url: URL, control: ControlPlane) {
  const match = /^[/]v1[/]events[/]webhooks[/]([^/]+)[/]([^/]+)$/.exec(url.pathname)
  if (!match) return
  if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Expected POST.')
  let owner: string, id: string
  try { owner = decodeURIComponent(match[1]); id = decodeURIComponent(match[2]) } catch { throw invalid('Invalid webhook path.') }
  const body = await readLimitedBytes(request, FIRE_BODY_LIMIT)
  if (body === undefined) throw new ControlPlaneApiError(413, 'payload_too_large', 'Webhook payload is too large.')
  const runtime = agentEventsFor(control)
  await runtime.ready
  assertWritable(control, owner)
  const result = await runtime.router.webhook(owner, id, request.headers.get('x-trigger-timestamp') ?? '', request.headers.get('x-trigger-signature') ?? '', body)
  return Response.json(result, { status: result.decision === 'deduped' ? 200 : 202 })
}
const object = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Expected a JSON object.')
  return raw as Record<string, unknown>
}
async function body(request: Request) {
  try { return object(await request.json()) } catch { throw invalid('Expected a JSON object.') }
}
const actions = { bot: 'wake_bot', plan: 'execute_plan', task: 'create_task' } as const
const targets = { wake_bot: 'bot', execute_plan: 'plan', create_task: 'task' } as const
/** Adapt the automation editor's wire fields at the boundary. Keep one validated stored representation. */
function ruleInput(raw: Record<string, unknown>) {
  const { id, target_type, filter_conditions, quiet_hours_policy, quiet_hours_start, quiet_hours_end, ...input } = raw
  if (id !== undefined) input.rule_id ??= id
  if (target_type !== undefined) input.action ??= Object.hasOwn(actions, String(target_type)) ? actions[target_type as keyof typeof actions] : target_type
  if (filter_conditions !== undefined && input.filter_expr === undefined) {
    if (!Array.isArray(filter_conditions)) throw invalid('Expected a filter array.')
    input.filter_expr = filter_conditions.map(raw => {
      const f = object(raw)
      if ((f.op === 'gt' || f.op === 'lt') && typeof f.value === 'string' && f.value.trim()) return { ...f, value: Number(f.value) }
      return f
    })
  }
  if (quiet_hours_policy !== undefined) {
    if (!['queue', 'allow', 'queue_until_end', 'urgent_hard_stop_only', 'drop'].includes(String(quiet_hours_policy))) throw invalid('Invalid quiet hours policy.')
    if (quiet_hours_policy !== 'allow') input.quiet_policy = quiet_hours_policy === 'queue' ? 'queue_until_end' : quiet_hours_policy
    if (input.quiet_hours === undefined) input.quiet_hours = quiet_hours_policy === 'allow' ? null : { start: quiet_hours_start, end: quiet_hours_end }
  }
  return input
}
const ruleView = (r: DispatchRule) => ({ ...r, target_type: targets[r.action], filter_conditions: r.filter_expr,
  quiet_hours_policy: r.quiet_hours ? (r.quiet_policy === 'queue_until_end' ? 'queue' : r.quiet_policy ?? 'queue') : 'allow', quiet_hours_start: r.quiet_hours?.start, quiet_hours_end: r.quiet_hours?.end })

function waitForBusWake(
  bus: AgentEventBus,
  owner: string,
  timeoutMs: number,
  signal: AbortSignal,
  subscribeStore?: (wake: () => void) => () => void,
): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubBus: (() => void) | undefined
    let unsubStore: (() => void) | undefined
    const finish = () => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      unsubBus?.()
      unsubStore?.()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    unsubBus = bus.subscribeOwner(owner, finish)
    unsubStore = subscribeStore?.(finish)
    signal.addEventListener('abort', finish, { once: true })
    timer = setTimeout(finish, Math.max(10, timeoutMs))
  })
}

function stream(
  bus: AgentEventBus,
  owner: string,
  cursor: number,
  locked: () => boolean,
  signal: AbortSignal,
  subscribeStore?: (wake: () => void) => () => void,
) {
  const abort = new AbortController(), encoder = new TextEncoder()
  const cancel = () => abort.abort()
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) cancel()
  const clean = () => { cancel(); signal.removeEventListener('abort', cancel) }
  // Pull from the durable cursor in bounded batches, woken immediately by bus pub/sub instead of 250ms polling.
  let heartbeat = 0
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (!abort.signal.aborted && !locked()) {
          let wokeDuringRead = false
          const unsubProbe = bus.subscribeOwner(owner, () => { wokeDuringRead = true })
          const events = await bus.read(owner, cursor).finally(unsubProbe)
          if (abort.signal.aborted || locked()) break
          if (events.length) {
            cursor = events[events.length - 1].seq
            controller.enqueue(encoder.encode(events.map(e => 'id: ' + e.seq + '\ndata: ' + JSON.stringify(e) + '\n\n').join('')))
            return
          }
          const nowMs = Date.now()
          if (nowMs >= heartbeat) { heartbeat = nowMs + 15000; controller.enqueue(encoder.encode(': connected\n\n')); return }
          if (wokeDuringRead) continue
          await waitForBusWake(bus, owner, Math.max(10, heartbeat - nowMs), abort.signal, subscribeStore)
        }
        controller.close(); clean()
      } catch (e) { if (abort.signal.aborted) controller.close(); else controller.error(e); clean() }
    }, cancel: clean,
  }), { headers: { ...CORS_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
}

export async function dispatchAgentEventRoutes(request: Request, url: URL, owner: string, control: ControlPlane, server?: Bun.Server<unknown>) {
  const path = url.pathname, method = request.method
  if (!(path === '/v1/events' || path.startsWith('/v1/events/') || path.startsWith('/v1/hooks/'))) return
  if (control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Unlock to inspect events.')
  const { bus, router, ready } = agentEventsFor(control)
  await ready
  const send = (data: unknown, status = 200) => Response.json(data, { status, headers: { ...CORS_HEADERS, 'cache-control': 'no-store' } })
  if (path === '/v1/hooks/audits' && method === 'GET') return send({ items: await bus.listAudits(owner) })
  const output = path.match(/^\/v1\/hooks\/outputs\/([^/]+)$/)
  if (output && method === 'GET') {
    const blob = control.runEvents.blob(owner, output[1])
    if (!blob || blob.body.kind !== 'hook_output') throw missing()
    return send(blob.body)
  }
  const trace = path.match(/^\/v1\/events\/trace\/([^/]+)$/)
  if (method === 'GET' && (path === '/v1/events' || path === '/v1/events/stream' || trace)) {
    const raw = request.headers.get('last-event-id') ?? url.searchParams.get('cursor')
    const head = await bus.head(owner)
    const cursor = Number(raw ?? 0)
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw invalid('Invalid event cursor.')
    if (cursor > head) throw new ControlPlaneApiError(410, 'cursor_expired', 'Cursor exceeds the event head.')
    if (path === '/v1/events/stream') {
      server?.timeout(request, 0)
      const subscribeStore = (wake: () => void) => {
        const fn = (evt: { correlation: Record<string, string> }) => { if (evt.correlation.owner_ref === owner) wake() }
        control.store.subscribers.add(fn)
        return () => { control.store.subscribers.delete(fn) }
      }
      return stream(bus, owner, cursor, () => !!control.store.deviceLocked.get(owner), request.signal, subscribeStore)
    }
    const events = !trace && raw === null ? await bus.recent(owner) : await bus.read(owner, cursor, trace ? decodeURIComponent(trace[1]) : undefined)
    return send({ events, next_cursor: events.at(-1)?.seq ?? cursor })
  }
  if (path === '/v1/events/dlq' && method === 'GET') return send({ items: await router.dlq.list(owner) })
  if (path === '/v1/events/approvals' && method === 'GET') return send({ items: (await bus.state(owner)).jobs.filter(j => j.status === 'awaiting_approval').map(j => ({ approval_ref: j.id,
    rule_id: j.rule.rule_id, action: j.rule.action, target_ref: j.rule.target_ref, prompt_template: j.rule.prompt_template, event: j.event, payload_digest: approvalDigest(j) })) })
  const approval = path.match(/^\/v1\/events\/approvals\/([^/]+)$/)
  if (method === 'POST' && approval) {
    assertWritable(control, owner)
    const input = await body(request)
    if (input.decision !== 'approved' && input.decision !== 'denied') throw invalid('Invalid approval decision.')
    await router.decide(owner, approval[1], input.payload_digest, input.decision === 'approved')
    return send({ decision: input.decision }, 202)
  }
  const firings = path.match(/^[/]v1[/]events[/]triggers[/]([^/]+)[/]firings$/)
  if (method === 'GET' && firings) {
    const id = decodeURIComponent(firings[1])
    const state = await bus.state(owner)
    if (!state.rules.some(r => r.rule_id === id)) throw missing()
    return send({ items: Object.entries(state.buckets ?? {}).filter(([, receipt]) => receipt.rule_id === id)
      .map(([idempotency_key, receipt]) => ({ idempotency_key, ...receipt })) })
  }
  const rotate = path.match(/^[/]v1[/]events[/]triggers[/]([^/]+)[/]rotate-key$/)
  if (method === 'POST' && rotate) {
    assertWritable(control, owner)
    return send({ key: await router.rotateWebhookKey(owner, decodeURIComponent(rotate[1])) })
  }
  const replay = path.match(/^\/v1\/events\/dlq\/([^/]+)\/replay$/)
  if (method === 'POST' && replay) { assertWritable(control, owner); return send({ entry: await router.dlq.replay(owner, replay[1]) }, 202) }
  const trigger = path.match(/^\/v1\/events\/triggers(?:\/([^/]+))?(\/dry-run)?$/)
  if (!trigger) return
  const id = trigger[1] && decodeURIComponent(trigger[1])
  if (id && trigger[2] && method === 'POST') {
    const input = await body(request)
    const current = (await bus.state(owner)).rules.find(r => r.rule_id === id)
    if (!current && !(id === 'draft' && input.draft)) throw missing()
    const { next_fire_at: _cursor, ...fields } = current ?? {}
    const rule = input.draft ? router.parseRule({ ...fields, ...ruleInput(object(input.draft)), rule_id: id }) : current!
    const raw = object(input.event ?? input)
    const event = AgentEventEnvelopeSchema.safeParse({ event_id: 'preview', seq: 1, idempotency_key: raw.event_id ?? 'preview', correlation_id: 'preview', occurred_at: new Date().toISOString(), ...raw, owner_ref: owner })
    if (!event.success) throw invalid('Invalid sample event.')
    return send(await router.dryRun(owner, rule, event.data))
  }
  if (trigger[2]) return
  if (method === 'GET') {
    const rules = (await bus.state(owner)).rules
    if (!id) return send({ items: rules.map(ruleView) })
    const rule = rules.find(r => r.rule_id === id)
    if (!rule) throw missing()
    return send(ruleView(rule))
  }
  assertWritable(control, owner)
  if ((method === 'POST' && !id) || (method === 'PATCH' && id)) return send(ruleView(await router.save(owner, ruleInput(await body(request)), id)), id ? 200 : 201)
  if (method === 'DELETE' && id) { await router.remove(owner, id); return new Response(null, { status: 204 }) }
}
