import { describe, expect, test } from 'bun:test'
import {
  ApiError,
  ApiHttpClient,
  createLaresApiClient,
  ManagedWebSocket,
  ResumableEventStream,
  type StreamConnectionState,
  type StreamEnvironment,
  type StreamEvent,
  type WebSocketLike,
} from '../src/index'

function makeSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
}

describe('ApiHttpClient', () => {
  test('supports arbitrary baseUrl, Bearer token, credentials include, and Idempotency-Key', async () => {
    let capturedUrl = ''
    let capturedInit: RequestInit | undefined
    let token = 'tok_initial'

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedInit = init
      return Response.json({ ok: true })
    }) as typeof globalThis.fetch

    const client = new ApiHttpClient({
      baseUrl: 'https://api.lares.example/',
      bearerToken: () => token,
      fetch: mockFetch,
    })

    const res = await client.post<{ ok: boolean }>(
      '/v1/goals',
      { title: 'Ship SDK' },
      { idempotencyKey: 'custom-idem-123' },
    )

    expect(res.ok).toBe(true)
    expect(capturedUrl).toBe('https://api.lares.example/v1/goals')
    expect(capturedInit?.credentials).toBe('include')
    const headers = new Headers(capturedInit?.headers)
    expect(headers.get('authorization')).toBe('Bearer tok_initial')
    expect(headers.get('idempotency-key')).toBe('custom-idem-123')
    expect(headers.get('content-type')).toBe('application/json')

    token = 'tok_rotated'
    await client.post('/v1/goals', { title: 'Auto idem' }, { idempotencyKey: true })
    const headers2 = new Headers(capturedInit?.headers)
    expect(headers2.get('authorization')).toBe('Bearer tok_rotated')
    expect(headers2.get('idempotency-key')).toMatch(/^idem-/)
  })

  test('defaults to same-origin empty baseUrl', async () => {
    let capturedUrl = ''
    const client = new ApiHttpClient({
      fetch: (async (input: RequestInfo | URL) => {
        capturedUrl = String(input)
        return Response.json({ status: 'ok', service: 'personal-assistant' })
      }) as typeof globalThis.fetch,
    })

    await client.get('/healthz', { query: { verbose: true, empty: undefined } })
    expect(capturedUrl).toBe('/healthz?verbose=true')
  })

  test('handles ETag If-None-Match local cache and 304 Not Modified passthrough', async () => {
    const seenIfNoneMatch: Array<string | null> = []
    let callCount = 0

    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount += 1
      const headers = new Headers(init?.headers)
      seenIfNoneMatch.push(headers.get('if-none-match'))
      if (callCount === 1) {
        return Response.json({ version: 1, items: ['a'] }, { status: 200, headers: { ETag: '"etag-v1"' } })
      }
      return new Response(null, { status: 304, headers: { ETag: '"etag-v1"' } })
    }) as typeof globalThis.fetch

    const client = new ApiHttpClient({ baseUrl: 'https://api.lares.example', fetch: mockFetch })

    const first = await client.requestWithMeta<{ version: number; items: string[] }>('/v1/capabilities')
    expect(first.status).toBe(200)
    expect(first.notModified).toBe(false)
    expect(first.etag).toBe('"etag-v1"')
    expect(first.data).toEqual({ version: 1, items: ['a'] })

    const second = await client.requestWithMeta<{ version: number; items: string[] }>('/v1/capabilities')
    expect(second.status).toBe(304)
    expect(second.notModified).toBe(true)
    expect(second.etag).toBe('"etag-v1"')
    expect(second.data).toEqual({ version: 1, items: ['a'] })
    expect(seenIfNoneMatch).toEqual([null, '"etag-v1"'])

    // Explicit If-None-Match without local cache entry passes 304 through cleanly
    client.clearEtagCache()
    const third = await client.requestWithMeta<undefined>('/v1/capabilities', { ifNoneMatch: '"etag-v1"' })
    expect(third.status).toBe(304)
    expect(third.notModified).toBe(true)
    expect(third.etag).toBe('"etag-v1"')
    expect(third.data).toBeUndefined()
  })

  test('normalizes 401, 402, 423, and 429 responses into structured ApiError with code and hint', async () => {
    const cases = [
      {
        status: 401,
        body: { error: { code: 'authentication_required', message: 'Sign in required', hint: 'reauthenticate' } },
        expectedCode: 'authentication_required',
        expectedHint: 'reauthenticate',
        flag: 'isUnauthorized' as const,
        retryable: false,
      },
      {
        status: 402,
        body: { error: { code: 'quota_exceeded', message: 'Plan quota exceeded', hint: 'upgrade_or_byok' } },
        expectedCode: 'quota_exceeded',
        expectedHint: 'upgrade_or_byok',
        flag: 'isPaymentRequired' as const,
        retryable: false,
      },
      {
        status: 423,
        body: { error: { code: 'device_locked', message: 'Device is locked', recovery: 'unlock_device' } },
        expectedCode: 'device_locked',
        expectedHint: 'unlock_device',
        flag: 'isLocked' as const,
        retryable: false,
      },
      {
        status: 429,
        headers: { 'Retry-After': '12', 'X-Correlation-Id': 'corr_rate_1' },
        body: { error: { code: 'rate_limited', message: 'Too many requests', hint: 'backoff_and_retry' } },
        expectedCode: 'rate_limited',
        expectedHint: 'backoff_and_retry',
        flag: 'isRateLimited' as const,
        retryable: true,
      },
    ]

    for (const item of cases) {
      const client = new ApiHttpClient({
        fetch: (async () =>
          Response.json(item.body, { status: item.status, headers: item.headers })) as typeof globalThis.fetch,
      })

      let caught: unknown
      try {
        await client.get('/v1/protected')
      } catch (err) {
        caught = err
      }

      expect(caught).toBeInstanceOf(ApiError)
      const apiErr = caught as ApiError
      expect(apiErr.status).toBe(item.status)
      expect(apiErr.code).toBe(item.expectedCode)
      expect(apiErr.hint).toBe(item.expectedHint)
      expect(apiErr.retryable).toBe(item.retryable)
      expect(apiErr[item.flag]).toBe(true)
      if (item.status === 429) {
        expect(apiErr.retryAfterMs).toBe(12_000)
        expect(apiErr.correlationId).toBe('corr_rate_1')
      }
    }
  })

  test('maps network failures to retryable ApiError(0, network_unavailable)', async () => {
    const client = new ApiHttpClient({
      fetch: (async () => {
        throw new TypeError('Failed to fetch')
      }) as typeof globalThis.fetch,
    })

    let caught: unknown
    try {
      await client.get('/healthz')
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(ApiError)
    const apiErr = caught as ApiError
    expect(apiErr.status).toBe(0)
    expect(apiErr.code).toBe('network_unavailable')
    expect(apiErr.retryable).toBe(true)
  })
})

describe('ResumableEventStream', () => {
  test('resumes with ?since_seq=<n>, deduplicates overlapping events, and reconnects with backoff', async () => {
    const requestedUrls: string[] = []
    const lastEventIds: Array<string | null> = []
    const received: Array<StreamEvent<{ seq: number; msg: string }>> = []
    const scheduledDelays: number[] = []
    const pendingTimers: Array<() => void> = []

    let attempt = 0
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      attempt += 1
      requestedUrls.push(String(input))
      lastEventIds.push(new Headers(init?.headers).get('last-event-id'))

      if (attempt === 1) {
        // Chunked SSE frames with a comment heartbeat
        return makeSseResponse([
          ': heartbeat\n\n',
          'id: 1\nevent: update\ndata: {"seq":1,"msg":"first"}\n\n',
          'id: 2\nevent: update\ndata: {"seq":2,',
          '"msg":"second"}\n\n',
        ])
      }
      if (attempt === 2) {
        // Simulate transient network drop
        throw new TypeError('connection reset')
      }
      // Attempt 3 replays seq 2 (must be deduplicated) and delivers seq 3
      return makeSseResponse([
        'id: 2\nevent: update\ndata: {"seq":2,"msg":"dup"}\n\n',
        'id: 3\nevent: update\ndata: {"seq":3,"msg":"third"}\n\n',
      ])
    }) as typeof globalThis.fetch

    const env: StreamEnvironment = {
      addOnlineListener: () => () => {},
      addVisibilityListener: () => () => {},
      setTimeout: (cb, ms) => {
        scheduledDelays.push(ms)
        pendingTimers.push(cb)
        return pendingTimers.length as unknown as ReturnType<typeof setTimeout>
      },
      clearTimeout: () => {},
    }

    const stream = new ResumableEventStream<{ seq: number; msg: string }>({
      baseUrl: 'https://api.lares.example',
      url: '/v1/ui/events',
      sinceSeq: 0,
      fetch: mockFetch,
      env,
      reconnect: { initialDelayMs: 100, multiplier: 2, maxDelayMs: 1000, jitterRatio: 0 },
      onEvent: (evt) => received.push(evt),
    })

    stream.start()
    await Bun.sleep(10)

    expect(requestedUrls[0]).toBe('https://api.lares.example/v1/ui/events?since_seq=0')
    expect(lastEventIds[0]).toBeNull()
    expect(stream.getLastSeq()).toBe(2)
    expect(received.map((e) => e.data)).toEqual([
      { seq: 1, msg: 'first' },
      { seq: 2, msg: 'second' },
    ])
    expect(scheduledDelays).toEqual([100])

    // Trigger 1st reconnect (attempt 2 fails)
    pendingTimers.shift()!()
    await Bun.sleep(10)
    expect(requestedUrls[1]).toBe('https://api.lares.example/v1/ui/events?since_seq=2')
    expect(lastEventIds[1]).toBe('2')
    expect(scheduledDelays).toEqual([100, 200])

    // Trigger 2nd reconnect (attempt 3 succeeds and resumes from since_seq=2)
    pendingTimers.shift()!()
    await Bun.sleep(10)
    expect(requestedUrls[2]).toBe('https://api.lares.example/v1/ui/events?since_seq=2')
    expect(stream.getLastSeq()).toBe(3)
    expect(received.map((e) => e.data)).toEqual([
      { seq: 1, msg: 'first' },
      { seq: 2, msg: 'second' },
      { seq: 3, msg: 'third' },
    ])

    stream.close()
    expect(stream.getState()).toBe('closed')
  })

  test('reconnects immediately on online and visibility recovery while backing off', async () => {
    let onlineHandler: (() => void) | null = null
    let visibilityHandler: ((visible: boolean) => void) | null = null
    let clearedTimers = 0
    let fetchCalls = 0
    const states: StreamConnectionState[] = []

    const env: StreamEnvironment = {
      addOnlineListener: (cb) => {
        onlineHandler = cb
        return () => {
          onlineHandler = null
        }
      },
      addVisibilityListener: (cb) => {
        visibilityHandler = cb
        return () => {
          visibilityHandler = null
        }
      },
      setTimeout: () => 99 as unknown as ReturnType<typeof setTimeout>,
      clearTimeout: () => {
        clearedTimers += 1
      },
    }

    const mockFetch = (async () => {
      fetchCalls += 1
      throw new TypeError('offline')
    }) as typeof globalThis.fetch

    const stream = new ResumableEventStream({
      url: '/v1/ui/events',
      fetch: mockFetch,
      env,
      reconnect: { initialDelayMs: 10_000 },
      onStateChange: (s) => states.push(s),
    })

    stream.start()
    await Bun.sleep(10)
    expect(fetchCalls).toBe(1)
    expect(stream.getState()).toBe('reconnecting')

    // Network online triggers immediate reconnect
    onlineHandler?.()
    await Bun.sleep(10)
    expect(fetchCalls).toBe(2)
    expect(clearedTimers).toBeGreaterThanOrEqual(1)

    // Visibility hidden does not reconnect, visible does
    visibilityHandler?.(false)
    await Bun.sleep(10)
    expect(fetchCalls).toBe(2)

    visibilityHandler?.(true)
    await Bun.sleep(10)
    expect(fetchCalls).toBe(3)

    stream.close()
    expect(states).toContain('reconnecting')
    expect(states[states.length - 1]).toBe('closed')
  })
})

describe('ManagedWebSocket', () => {
  test('sends heartbeat pings, recycles timed-out sockets, and reconnects automatically', () => {
    class FakeWebSocket implements WebSocketLike {
      readyState = 0
      sent: unknown[] = []
      closedWith: { code?: number; reason?: string } | null = null
      onopen: ((event: unknown) => void) | null = null
      onmessage: ((event: { data: unknown }) => void) | null = null
      onerror: ((event: unknown) => void) | null = null
      onclose: ((event: { code?: number; reason?: string; wasClean?: boolean }) => void) | null = null

      constructor(readonly url: string) {}

      open() {
        this.readyState = 1
        this.onopen?.({})
      }

      emitMessage(data: unknown) {
        this.onmessage?.({ data })
      }

      send(data: string | ArrayBuffer | ArrayBufferView | Blob) {
        this.sent.push(data)
      }

      close(code?: number, reason?: string) {
        this.readyState = 3
        this.closedWith = { code, reason }
        this.onclose?.({ code: code ?? 1000, reason: reason ?? '', wasClean: code === 1000 })
      }
    }

    const sockets: FakeWebSocket[] = []
    let intervalCb: (() => void) | null = null
    const timeouts: Array<() => void> = []
    const receivedMessages: unknown[] = []

    const env: StreamEnvironment = {
      addOnlineListener: () => () => {},
      addVisibilityListener: () => () => {},
      setInterval: (cb) => {
        intervalCb = cb
        return 1 as unknown as ReturnType<typeof setInterval>
      },
      clearInterval: () => {
        intervalCb = null
      },
      setTimeout: (cb) => {
        timeouts.push(cb)
        return timeouts.length as unknown as ReturnType<typeof setTimeout>
      },
      clearTimeout: () => {},
    }

    const ws = new ManagedWebSocket({
      baseUrl: 'https://api.lares.example',
      url: '/v1/fleet/ws',
      webSocketFactory: (url) => {
        const fake = new FakeWebSocket(url)
        sockets.push(fake)
        return fake
      },
      heartbeatIntervalMs: 5000,
      heartbeatTimeoutMs: 2000,
      reconnect: { initialDelayMs: 250, jitterRatio: 0 },
      onMessage: (data) => receivedMessages.push(data),
      env,
    })

    expect(ws.getUrl()).toBe('wss://api.lares.example/v1/fleet/ws')
    ws.connect()
    expect(sockets.length).toBe(1)

    sockets[0]!.open()
    expect(ws.getState()).toBe('open')

    // Heartbeat fires and pong is absorbed
    intervalCb?.()
    expect(sockets[0]!.sent).toEqual(['{"type":"ping"}'])
    sockets[0]!.emitMessage('{"type":"pong"}')
    expect(receivedMessages).toEqual([])

    // Normal message is delivered
    sockets[0]!.emitMessage('{"type":"event","seq":1}')
    expect(receivedMessages).toEqual(['{"type":"event","seq":1}'])

    // Second heartbeat times out -> recycles socket -> schedules reconnect
    timeouts.length = 0
    intervalCb?.()
    expect(timeouts.length).toBe(1)
    timeouts.shift()!() // heartbeat timeout fires
    expect(sockets[0]!.closedWith?.code).toBe(4000)
    expect(ws.getState()).toBe('reconnecting')

    // Reconnect timer fires -> opens second socket
    expect(timeouts.length).toBe(1)
    timeouts.shift()!()
    expect(sockets.length).toBe(2)

    ws.close()
    expect(ws.getState()).toBe('closed')
  })
})

describe('Domain thin wrappers', () => {
  test('routes health, plans, aigora, mobile, agents, and workbench directly to lares-api', async () => {
    const calls: Array<{ method: string; url: string; ifMatch: string | null }> = []

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)
      calls.push({ method, url, ifMatch: headers.get('if-match') })

      if (url.endsWith('/v1/aigora/auth/oauth/start')) {
        return Response.json(
          { code: 'oauth_not_configured', message: 'Not configured', fallback: 'api_key' },
          { status: 501 },
        )
      }
      if (url.endsWith('/healthz')) {
        return Response.json({ status: 'ok', service: 'personal-assistant' })
      }
      if (url.includes('/v1/plans')) {
        return Response.json({ plans: [] })
      }
      if (url.includes('/v1/pairing/companions')) {
        return Response.json({ companions: [] })
      }
      if (url.includes('/v1/goals')) {
        return Response.json([])
      }
      if (url.includes('/api/v1/workbench/events')) {
        return Response.json({ events: [], next_seq: 1 })
      }
      return Response.json({})
    }) as typeof globalThis.fetch

    const sdk = createLaresApiClient({
      baseUrl: 'https://api.lares.example',
      fetch: mockFetch,
    })

    const health = await sdk.health.healthz()
    expect(health.status).toBe('ok')

    await sdk.plans.list({ thread_key: 'bot:main' })
    await sdk.plans.approve('plan_1', { execution_policy: 'full_auto' }, { ifMatch: 'plan-plan_1-r1' })

    const oauth = await sdk.aigora.startOAuth()
    expect(oauth.configured).toBe(false)
    if (!oauth.configured) {
      expect(oauth.fallback).toBe('api_key')
    }

    await sdk.mobile.listCompanions()
    await sdk.agents.listGoals()
    await sdk.workbench.listEvents({ since: 5, limit: 20 })

    expect(calls).toEqual([
      { method: 'GET', url: 'https://api.lares.example/healthz', ifMatch: null },
      { method: 'GET', url: 'https://api.lares.example/v1/plans?thread_key=bot%3Amain', ifMatch: null },
      { method: 'POST', url: 'https://api.lares.example/v1/plans/plan_1/approve', ifMatch: 'plan-plan_1-r1' },
      { method: 'POST', url: 'https://api.lares.example/v1/aigora/auth/oauth/start', ifMatch: null },
      { method: 'GET', url: 'https://api.lares.example/v1/pairing/companions', ifMatch: null },
      { method: 'GET', url: 'https://api.lares.example/v1/goals', ifMatch: null },
      { method: 'GET', url: 'https://api.lares.example/api/v1/workbench/events?since=5&limit=20', ifMatch: null },
    ])
  })
})
