import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { ControlPlane } from '../core.js'
import { createHttpHandler } from '../http/server.js'
import { restoreStore, serializeStore } from '../persistence.js'
import { watchersFor } from './service.js'
import { evaluateWatch, readWatchPath } from './evaluator.js'
import { WatchCheckReceiptSchema, WatchRuleSchema } from '../../../packages/contracts/src/research-watch-venture.js'

const owner = 'watch-test',
  base = { url: 'https://example.org/value', display_name: 'Page', kind: 'url_diff', max_checks_per_hour: 12 }
const options = { env: {}, lookupFn: async () => [{ address: '8.8.8.8', family: 4 }] }
let control: ControlPlane
beforeEach(() => {
  control = new ControlPlane()
})
afterEach(() => control.dispose())

test('pure evaluators handle content normalization, release tags, feeds, and safe scalar comparisons', () => {
  const rule = watchersFor(control).create(owner, base)
  const baseline = evaluateWatch(rule, '<p>Hello   world</p>', '"a"')
  expect(baseline.changed).toBe(false)
  expect(evaluateWatch({ ...rule, last_hash: baseline.observed_hash }, '<p>Hello world</p>', '"b"').changed).toBe(false)
  const rel = { ...rule, kind: 'github_release' as const, last_hash: 'prior' }
  expect(evaluateWatch(rel, '{"tag_name":"v2.0"}')).toMatchObject({ changed: true, observed_value: 'v2.0' })
  const rss = { ...rule, kind: 'rss_feed' as const },
    feed = (ids: string[]) => '<rss>' + ids.map((id) => '<item><guid>' + id + '</guid></item>').join('') + '</rss>'
  const first = evaluateWatch(rss, feed(['a', 'b']))
  const prior = { ...rss, last_hash: first.observed_hash, last_value: first.observed_value }
  expect(evaluateWatch(prior, feed(['b'])).changed).toBe(false)
  expect(evaluateWatch(prior, feed(['b', 'c'])).changed).toBe(true)
  for (
    const [operator, threshold, value] of [
      ['lt', 6, 5],
      ['lte', 5, 5],
      ['gt', 4, 5],
      ['gte', 5, 5],
      ['eq', 'new', 'new'],
      ['contains', 'hit', 'a hit'],
      ['changed', 0, 4],
    ] as const
  ) {
    expect(
      evaluateWatch({
        ...rule,
        kind: 'json_threshold',
        last_hash: 'prior',
        condition: { operator, threshold, json_path: 'quote.value' },
      }, JSON.stringify({ quote: { value } })).changed,
    ).toBe(true)
  }
  for (const path of ['constructor', 'prototype', 'obj.__proto__', 'unknown']) {
    expect(() => readWatchPath({ obj: {} }, path)).toThrow()
  }
})

test('unchanged checks use zero tokens and emit no alerts; changes dispatch once through cooldown and sign the exact webhook bytes', async () => {
  const svc = watchersFor(control), bot = control.createBot(owner, { display_name: 'Scout' }, 'bot').bot
  const rule = svc.create(owner, {
    ...base,
    on_change: { wake_bot_ref: bot.bot_ref, outbound_webhook_url: 'https://hooks.example/notice' },
  })
  let content = 'v1', sends = 0
  const opts = {
    ...options,
    env: { LARES_WATCH_WEBHOOK_SECRET: 'unit-test-signing' },
    fetchImpl: async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('hooks.example')) {
        sends++
        expect(new Headers(init?.headers).get('X-Lares-Signature')).toBe(
          'sha256=' + createHmac('sha256', 'unit-test-signing').update(String(init?.body)).digest('hex'),
        )
        return new Response(null, { status: 204 })
      }
      return new Response(content, { headers: { etag: '"' + content + '"' } })
    },
  }
  const now = Date.now()
  const check = (minutes: number) => svc.checkNow(owner, rule.watch_ref, { ...opts, now: now + minutes * 60000 })
  await check(0)
  expect(await check(1)).toMatchObject({ status: 'unchanged', llm_tokens_used: 0, actions_dispatched: [] })
  expect(control.store.notifications.size).toBe(0)
  content = 'v2'
  const triggered = WatchCheckReceiptSchema.parse(await check(2))
  expect(triggered).toMatchObject({
    status: 'changed_triggered',
    actions_dispatched: expect.arrayContaining(['in_app', 'event:watch.changed', 'bot:' + bot.bot_ref, 'webhook']),
  })
  content = 'v3'
  expect((await check(3)).status).toBe('changed_cooldown')
  expect(rule.trigger_count).toBe(1)
  expect(rule.zero_llm_unchanged_count).toBe(2)
  expect(sends).toBe(1)
  expect(svc.receipts(owner, rule.watch_ref)).toHaveLength(4)
  const restored = new ControlPlane()
  try {
    restoreStore(restored.store, serializeStore(control.store))
    expect(watchersFor(restored).get(owner, rule.watch_ref)).toEqual(rule)
    expect(watchersFor(restored).receipts(owner, rule.watch_ref)).toHaveLength(4)
  } finally {
    restored.dispose()
  }
})

test('semantic decision only runs on changes and filters below the probability threshold', async () => {
  const svc = watchersFor(control),
    rule = svc.create(owner, {
      ...base,
      on_change: { semantic_filter_prompt: 'Meaningful change?', semantic_min_prob: 0.8 },
    })
  let version = 0, passes = 0
  const opts = {
    ...options,
    env: { GEMINI_API_KEY: 'unit-watch-google' },
    fetchImpl: async () => new Response('version ' + version),
    modelFetch: (async (_url: unknown, _init: RequestInit) => {
      passes++
      return Response.json({
        results: { relevant: { noul: version === 1 ? 0.6 : 0.9, confidence: 0.9 } },
        usageMetadata: { promptTokenCount: 55, totalTokenCount: 55 },
      })
    }) as typeof fetch,
  }
  await svc.checkNow(owner, rule.watch_ref, opts)
  await svc.checkNow(owner, rule.watch_ref, opts)
  expect(passes).toBe(0)
  version++
  expect(await svc.checkNow(owner, rule.watch_ref, opts)).toMatchObject({
    status: 'changed_filtered_out',
    semantic_prob: 0.6,
    llm_tokens_used: 55,
    actions_dispatched: [],
  })
  version++
  expect((await svc.checkNow(owner, rule.watch_ref, opts)).status).toBe('changed_triggered')
  expect(passes).toBe(2)
})

test('watch checks fail closed on a challenge/SSRF, hourly cap and device lock including lock during I/O', async () => {
  const svc = watchersFor(control), rule = svc.create(owner, { ...base, max_checks_per_hour: 2 })
  expect(
    (await svc.checkNow(owner, rule.watch_ref, { ...options, fetchImpl: async () => new Response('captcha') })).status,
  ).toBe('auth_or_challenge_required')
  expect(
    (await svc.checkNow(owner, rule.watch_ref, {
      ...options,
      fetchImpl: async () => Response.redirect('http://127.0.0.1/'),
    })).status,
  ).toBe('blocked_ssrf')
  await expect(svc.checkNow(owner, rule.watch_ref, options)).rejects.toMatchObject({ status: 429 })
  const next = svc.create(owner, base)
  await expect(svc.checkNow(owner, next.watch_ref, {
    ...options,
    fetchImpl: async () => {
      control.store.deviceLocked.set(owner, true)
      return new Response('data')
    },
  })).rejects.toMatchObject({ status: 423 })
  expect(next.last_receipt).toBeUndefined()
  expect(() => svc.create(owner, base)).toThrow()
})

test('scheduler checks due active rules only and serializes overlapping polls', async () => {
  const svc = watchersFor(control), rule = svc.create(owner, base), paused = svc.create(owner, base)
  svc.toggle(owner, paused.watch_ref)
  let calls = 0
  const opts = {
    ...options,
    fetchImpl: async () => {
      calls++
      await Bun.sleep(5)
      return new Response('ok')
    },
  }
  await Promise.all([svc.tickDue(owner, Date.now(), opts), svc.tickDue(owner, Date.now(), opts)])
  await svc.tickDue(owner, Date.now() + 1, opts)
  expect(calls).toBe(1)
  expect(rule.zero_llm_unchanged_count).toBe(1)
})

test('mounted watch routes preserve replay, owner isolation, paused state and receipts', async () => {
  const handle = createHttpHandler(control)
  const req = async (method: string, path: string, body?: unknown, key?: string, user = owner) =>
    (await handle(
      new Request('http://localhost/v1/watchers' + path, {
        method,
        headers: { 'x-user-ref': user, ...(key && { 'idempotency-key': key }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    ))!
  const create = await req('POST', '', base, 'k')
  const rule = WatchRuleSchema.parse(await create.json())
  expect(await (await req('POST', '', base, 'k')).json()).toEqual(rule)
  expect((await req('POST', '', { ...base, display_name: 'different' }, 'k')).status).toBe(409)
  const path = '/' + rule.watch_ref
  expect(await (await req('PATCH', path, { display_name: 'Renamed' }, 'edit')).json()).toMatchObject({
    display_name: 'Renamed',
    revision: 2,
  })
  expect((await req('PATCH', path, { owner_ref: 'other' }, 'bad')).status).toBe(400)
  expect((await req('GET', path, undefined, undefined, 'other')).status).toBe(404)
  expect(await (await req('GET', '')).json()).toMatchObject({ total: 1 })
  expect(await (await req('GET', path + '/receipts')).json()).toMatchObject({ total: 0 })
  expect(await (await req('POST', path + '/toggle', {}, 'pause')).json()).toMatchObject({ state: 'paused' })
  expect(await (await req('POST', path + '/toggle', { state: 'paused' }, 'pause-again')).json()).toMatchObject({
    state: 'paused',
  })
  expect((await req('POST', path + '/check', {}, 'check')).status).toBe(409)
  control.store.deviceLocked.set(owner, true)
  expect((await req('DELETE', path, undefined, 'delete')).status).toBe(423)
  control.store.deviceLocked.set(owner, false)
  expect(await (await req('DELETE', path, undefined, 'delete')).json()).toMatchObject({ deleted: true })
  expect((await req('GET', path)).status).toBe(404)
})
