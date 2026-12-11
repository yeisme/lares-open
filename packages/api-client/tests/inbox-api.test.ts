import { expect, test } from 'bun:test'
import type { OmnichannelInboxItem } from '@pa/contracts'
import { HttpInboxTransport, createInboxTransport } from '../src'

const sampleItem: OmnichannelInboxItem = {
  id: 'inbox_101',
  channel: 'feishu',
  sender: '林工',
  subject: '发布窗口确认',
  preview: '今晚 22:00 发布',
  status: 'unread',
  created_at: '2026-12-01T10:00:00Z',
}

test('fetchOmnichannelInbox and postInboxAction preserve paths, headers, idempotency keys, and payloads', async () => {
  const calls: Array<{ url: string; method?: string; body?: unknown; idempotencyKey: string | null }> = []
  const replies = [
    { items: [sampleItem], total: 1 },
    [sampleItem],
    { item: { ...sampleItem, status: 'settled' } },
    { item: { ...sampleItem, status: 'snoozed', snooze_until: '2026-12-01T12:00:00Z' } },
    { item: { ...sampleItem, status: 'settled' } },
    { item: { ...sampleItem, linked_task_ref: 'todo_inbox_101' } },
    { item: { ...sampleItem, linked_bot_ref: 'bot-triage' } },
  ]
  const http = new HttpInboxTransport('https://lares.example', (async (input, init) => {
    const headers = new Headers(init?.headers)
    expect(init?.credentials).toBe('include')
    expect(headers.has('X-User-Ref')).toBe(true)
    calls.push({
      url: String(input).replace('https://lares.example', ''),
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      idempotencyKey: headers.get('Idempotency-Key'),
    })
    return Response.json(replies.shift())
  }) as typeof fetch)

  expect(await http.fetchOmnichannelInbox()).toEqual({ ok: true, data: [sampleItem] })
  expect(await http.fetchOmnichannelInbox({ channel: 'feishu', status: 'unread', limit: 20 })).toEqual({
    ok: true,
    data: [sampleItem],
  })

  const encodedId = 'inbox/special 1'
  const prefix = '/v1/inbox/inbox%2Fspecial%201'
  expect(await http.postInboxAction(encodedId, 'settle', {})).toEqual({
    ok: true,
    data: { item: { ...sampleItem, status: 'settled' } },
  })
  expect(await http.postInboxAction(encodedId, 'snooze', { snooze_until: '2026-12-01T12:00:00Z' })).toEqual({
    ok: true,
    data: { item: { ...sampleItem, status: 'snoozed', snooze_until: '2026-12-01T12:00:00Z' } },
  })
  expect(await http.postInboxAction(encodedId, 'reply', { text: '确认发布' })).toEqual({
    ok: true,
    data: { item: { ...sampleItem, status: 'settled' } },
  })
  expect(await http.postInboxAction(encodedId, 'convert-to-task', {})).toEqual({
    ok: true,
    data: { item: { ...sampleItem, linked_task_ref: 'todo_inbox_101' } },
  })
  expect(await http.postInboxAction(encodedId, 'dispatch-agent', { bot_ref: 'bot-triage' })).toEqual({
    ok: true,
    data: { item: { ...sampleItem, linked_bot_ref: 'bot-triage' } },
  })

  expect(calls.map((c) => [c.url, c.method, c.body])).toEqual([
    ['/v1/inbox', 'GET', undefined],
    ['/v1/inbox?channel=feishu&status=unread&limit=20', 'GET', undefined],
    [`${prefix}/settle`, 'POST', {}],
    [`${prefix}/snooze`, 'POST', { snooze_until: '2026-12-01T12:00:00Z' }],
    [`${prefix}/reply`, 'POST', { text: '确认发布' }],
    [`${prefix}/convert-to-task`, 'POST', {}],
    [`${prefix}/dispatch-agent`, 'POST', { bot_ref: 'bot-triage' }],
  ])

  expect(calls[0]!.idempotencyKey).toBeNull()
  expect(calls[1]!.idempotencyKey).toBeNull()
  const writeKeys = calls.slice(2).map((c) => c.idempotencyKey)
  for (const key of writeKeys) expect(key).toBeTruthy()
  expect(new Set(writeKeys).size).toBe(writeKeys.length)
})

test('fetchOmnichannelInbox and postInboxAction fail closed with structured errors and zero retries', async () => {
  const cases = [
    [
      Response.json({ error: { code: 'rate_limited', message: 'Too many requests' } }, { status: 429, headers: { 'retry-after': '3' } }),
      { tone: 'error', code: 'rate_limited', message: 'Too many requests', http_status: 429, retry_after_ms: 3000 },
    ],
    [
      Response.json({ error: { code: 'reconcile_required', message: 'Reply outcome uncertain' } }, { status: 409 }),
      { tone: 'unknown', code: 'reconcile_required', message: 'Reply outcome uncertain', http_status: 409 },
    ],
    [
      Response.json({ error: { message: '控制面不可达' } }, { status: 503 }),
      { tone: 'error', code: 'internal_error', message: '控制面不可达', http_status: 503 },
    ],
    [
      new Response('gateway timeout', { status: 504 }),
      { tone: 'unknown', code: 'internal_error', message: 'gateway timeout', http_status: 504 },
    ],
    [
      new Response('not-json', { status: 200 }),
      { tone: 'error', code: 'invalid_response', http_status: 200 },
    ],
    [
      Response.json({ ok: true }),
      { tone: 'error', code: 'invalid_response', http_status: 200 },
    ],
    [
      Response.json({ items: [null] }),
      { tone: 'error', code: 'invalid_response', http_status: 200 },
    ],
    [
      null,
      { tone: 'unknown', code: 'network_unavailable', message: 'Failed to fetch' },
    ],
  ] as const

  for (const [reply, expected] of cases) {
    let attempts = 0
    const http = createInboxTransport({
      baseUrl: '',
      fetch: (async () => {
        attempts += 1
        if (!reply) throw new TypeError('Failed to fetch')
        return reply.clone()
      }) as typeof fetch,
    })
    const res = await http.fetchOmnichannelInbox()
    expect(res).toMatchObject({ ok: false, ...expected, error: expected })
    expect(attempts).toBe(1)
  }

  let writeAttempts = 0
  const httpWrite = createInboxTransport({
    baseUrl: '',
    fetch: (async () => {
      writeAttempts += 1
      return Response.json({ error: { code: 'reconcile_required', message: '请先对账' } }, { status: 409 })
    }) as typeof fetch,
  })
  const writeRes = await httpWrite.postInboxAction('inbox_101', 'reply', { text: 'hello' })
  expect(writeRes).toMatchObject({
    ok: false,
    tone: 'unknown',
    code: 'reconcile_required',
    message: '请先对账',
    http_status: 409,
  })
  expect(writeAttempts).toBe(1)
})
