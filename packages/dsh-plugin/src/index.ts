/**
 * Host half of `@yeisme/dsh-personal-assistant` (dsh 0.2.1-rc.2).
 *
 * Registers exactly one exact Fetch route — `POST /api/pa-bridge/rpc` with a buffered body — and
 * forwards the six allowlisted actions to the Personal Assistant loopback BFF.
 *
 * `ctx.connection.rpc.handle` is intentionally NOT used: for third-party plugins it throws
 * `cannot get property "webServer" without inject` even with `inject: ['webServer']`.
 * Every handler path is wrapped in `try/catch` (spike SP-07): a thrown handler becomes an
 * empty-bodied HTTP 400, so this half always answers a structured JSON envelope instead.
 */
import {
  DEFAULT_TIMEOUT_MS,
  MAX_REQUEST_BYTES,
  PLUGIN_NAME,
  RPC_PATH,
  actionPath,
  bridgeFail,
  bridgeOk,
  normalizeBridgeData,
  parseBridgeRequest,
  readBffUrl,
  unwrapBridgeResponse,
  type BridgeEnvelope,
  type BridgeError,
} from './protocol'

export const name = PLUGIN_NAME

/** Only `connection` is required; its fetch registry is the transport for this plugin. */
export const inject = ['connection']

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface BridgeRequestLike {
  method?: string
  headers?: { get(name: string): string | null }
  text(): Promise<string>
}

export interface DshFetchRoute {
  path: string
  methods: readonly string[]
  requestBody: 'buffered'
  fetch: (request: BridgeRequestLike) => Promise<Response>
}

/** Disposer returned by a host effect; the host calls it on hot reload / disable. */
export type DshEffectDisposer = () => void | Promise<void>

/** Effect body: either nothing, or its own disposer. */
export type DshEffectExecutor = () => void | DshEffectDisposer

export interface DshHostLogger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
}

export interface DshHostContext {
  connection: { fetch: { register(route: DshFetchRoute): DshEffectDisposer } }
  effect(execute: DshEffectExecutor, label?: string): void
  logger?(name: string): DshHostLogger
}

export interface BridgePluginConfig {
  /** BFF origin; defaults to `PA_BFF_URL` or `http://127.0.0.1:28878`. */
  bffUrl?: string
  timeoutMs?: number
  /** Test seam / advanced embedding: never read from user input. */
  fetchImpl?: FetchLike
}

export interface BridgeHandlerDeps {
  bffUrl: string
  timeoutMs?: number
  fetchImpl?: FetchLike
}

function jsonResponse(body: BridgeEnvelope<unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function errorResponse(code: string, message: string, status = 200): Response {
  return jsonResponse(bridgeFail(code, message), status)
}

function isCrossSite(headers: BridgeRequestLike['headers']): boolean {
  const site = headers?.get('sec-fetch-site')
  return site !== null && site !== undefined && site !== 'same-origin' && site !== 'none'
}

async function parseBody(request: BridgeRequestLike): Promise<{ ok: true; body: string } | { ok: false; response: Response }> {
  let raw: string
  try {
    raw = await request.text()
  } catch {
    return { ok: false, response: errorResponse('pa-bridge/unreadable_body', 'request body could not be read') }
  }
  if (raw.length > MAX_REQUEST_BYTES) {
    return { ok: false, response: errorResponse('pa-bridge/body_too_large', 'request body is too large') }
  }
  return { ok: true, body: raw }
}

async function forward(
  deps: Required<Pick<BridgeHandlerDeps, 'bffUrl'>> & BridgeHandlerDeps,
  action: Parameters<typeof actionPath>[0],
  payload: unknown,
): Promise<Response> {
  const fetchImpl: FetchLike | undefined = deps.fetchImpl ?? (globalThis.fetch as FetchLike | undefined)
  if (!fetchImpl) return errorResponse('pa-bridge/transport_unavailable', 'no fetch implementation available')
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined
  let upstream: Response
  try {
    upstream = await fetchImpl(new URL(actionPath(action), deps.bffUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action, payload }),
      ...(signal ? { signal } : {}),
    })
  } catch (cause) {
    return errorResponse('pa-bridge/upstream_unreachable', cause instanceof Error ? cause.message.slice(0, 160) : 'BFF is unreachable')
  }
  if (!upstream.ok) {
    return errorResponse('pa-bridge/upstream_error', `BFF answered HTTP ${upstream.status}`)
  }
  let raw: unknown
  try {
    raw = await upstream.json()
  } catch {
    return errorResponse('pa-bridge/invalid_response', 'BFF response was not JSON')
  }
  const unwrapped = unwrapBridgeResponse(raw)
  if (!unwrapped.ok) return jsonResponse(unwrapped)
  const normalized = normalizeBridgeData(action, unwrapped.data)
  if (!normalized.ok) return jsonResponse(normalized)
  return jsonResponse(bridgeOk(normalized.data))
}

/**
 * The fetch handler: never throws. Method/cross-site problems get an HTTP status with a JSON
 * envelope; every other failure (bad JSON, unknown action, credential, upstream error) is a
 * structured `{ ok: false, error }` answered with HTTP 200 so the client can render it.
 */
export function createBridgeFetchHandler(deps: BridgeHandlerDeps): (request: BridgeRequestLike) => Promise<Response> {
  return async (request) => {
    try {
      const method = (request.method ?? 'POST').toUpperCase()
      if (method !== 'POST') return errorResponse('pa-bridge/method_not_allowed', 'only POST is accepted', 405)
      if (isCrossSite(request.headers)) {
        return errorResponse('pa-bridge/cross_site', 'cross-site requests are not accepted', 403)
      }
      const body = await parseBody(request)
      if (!body.ok) return body.response
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(body.body)
      } catch {
        return errorResponse('pa-bridge/invalid_json', 'request body is not JSON')
      }
      const parsed = parseBridgeRequest(parsedJson)
      if (!parsed.ok) return jsonResponse({ ok: false, error: parsed.error satisfies BridgeError })
      return await forward(deps, parsed.request.action, parsed.request.payload)
    } catch (cause) {
      // SP-07: a thrown handler would become an empty HTTP 400; always answer the envelope.
      const message = cause instanceof Error ? cause.message.slice(0, 160) : 'unexpected failure'
      return errorResponse('pa-bridge/internal', message)
    }
  }
}

/** Plugin entry: one exact buffered fetch route, registered through `ctx.effect` for hot reload. */
export function apply(ctx: DshHostContext, config: BridgePluginConfig = {}): void {
  const envUrl = typeof process !== 'undefined' ? process.env.PA_BFF_URL : undefined
  const bffUrl = readBffUrl(config.bffUrl ?? envUrl)
  const timeoutMs = typeof config.timeoutMs === 'number' && config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_TIMEOUT_MS
  const log = ctx.logger?.('pa-bridge')
  if (config.bffUrl && bffUrl !== config.bffUrl.replace(/\/+$/, '')) {
    log?.warn('pa-bridge: refusing an invalid BFF URL, using %s', bffUrl)
  }
  const handler = createBridgeFetchHandler({ bffUrl, timeoutMs, fetchImpl: config.fetchImpl })
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: RPC_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: handler,
      }),
    'pa-bridge: fetch route',
  )
}
