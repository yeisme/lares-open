// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import {
  apply as applyHost,
  createBridgeFetchHandler,
  type BridgeRequestLike,
  type DshFetchRoute,
  type DshHostContext,
} from '../src/index'
import {
  applyBridgeClient,
  injectBridgeStyles,
  type DshClientContext,
  type DshEffectDisposer,
  type DshSlotInjectResult,
  type DshSlotRegisterOptions,
} from '../src/client'
import {
  COMPANION_ID,
  DEFAULT_BFF_URL,
  LOCALE_NS,
  PANEL_ID,
  RPC_PATH,
  normalizeTriageList,
  parseBridgeRequest,
  readBffUrl,
  type BridgeEnvelope,
} from '../src/protocol'

afterEach(() => {
  cleanup()
  for (const el of document.querySelectorAll('style[data-pa-bridge]')) el.remove()
})

interface RequestOverrides {
  method?: string
  headers?: Record<string, string>
  text?: () => Promise<string>
  headersGet?: (name: string) => string | null
}

function request(body: unknown, overrides: RequestOverrides = {}): BridgeRequestLike {
  const headers = new Headers(overrides.headers)
  return {
    method: overrides.method ?? 'POST',
    headers: overrides.headersGet ? { get: overrides.headersGet } : headers,
    text: overrides.text ?? (async () => (typeof body === 'string' ? body : JSON.stringify(body))),
  }
}

interface HostHarness {
  ctx: DshHostContext
  routes: DshFetchRoute[]
  disposeAll: () => void
}

function createHostHarness(): HostHarness {
  const routes: DshFetchRoute[] = []
  const disposers: DshEffectDisposer[] = []
  const ctx: DshHostContext = {
    connection: {
      fetch: {
        register(route) {
          routes.push(route)
          return () => {
            const index = routes.indexOf(route)
            if (index >= 0) routes.splice(index, 1)
          }
        },
      },
    },
    effect(execute) {
      const disposer = execute()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
  }
  return {
    ctx,
    routes,
    disposeAll() {
      for (const disposer of disposers.splice(0).reverse()) void disposer()
    },
  }
}

interface SlotEntry {
  options: DshSlotRegisterOptions
  component: unknown
  disposed: boolean
}

interface TabEntry {
  id: string
  kind: string
  title: () => string
  disposed: boolean
}

interface ClientHarness {
  ctx: DshClientContext
  slots: SlotEntry[]
  tabs: TabEntry[]
  dicts: Map<string, { zh: Record<string, string>; en: Record<string, string> }>
  selectPanel: ReturnType<typeof vi.fn>
  setLocale: (locale: 'zh' | 'en') => void
  disposeAll: () => void
}

function createClientHarness(): ClientHarness {
  const slots: SlotEntry[] = []
  const tabs: TabEntry[] = []
  const effects: DshEffectDisposer[] = []
  const changeHandlers = new Set<() => void>()
  const dicts = new Map<string, { zh: Record<string, string>; en: Record<string, string> }>()
  let active: 'zh' | 'en' = 'zh'
  const selectPanel = vi.fn(() => {
    throw new Error('selectPanel must never be called at startup')
  })
  const ctx: DshClientContext = {
    effect(execute) {
      const disposer = execute()
      if (typeof disposer === 'function') effects.push(disposer)
    },
    on(event, listener) {
      if (event === 'locale/change') changeHandlers.add(listener as () => void)
      return () => {
        changeHandlers.delete(listener as () => void)
      }
    },
    slots: {
      inject(_key, callback) {
        return callback() as DshSlotInjectResult
      },
      register(options, component) {
        const entry: SlotEntry = { options, component, disposed: false }
        slots.push(entry)
        return () => {
          entry.disposed = true
        }
      },
    },
    locale: {
      register(ns, dictionaries) {
        dicts.set(ns, dictionaries)
        return () => dicts.delete(ns)
      },
      bind(ns) {
        return (key) => dicts.get(ns)?.[active]?.[key] ?? String(key)
      },
      getLocale() {
        return { active }
      },
    },
    sidebarRightTabs: {
      register(definition) {
        const entry: TabEntry = { ...definition, disposed: false }
        tabs.push(entry)
        return () => {
          entry.disposed = true
        }
      },
    },
    layout: { selectPanel: selectPanel as unknown as (panelId: string | null) => void },
  }
  return {
    ctx,
    slots,
    tabs,
    dicts,
    selectPanel,
    setLocale(locale) {
      active = locale
      for (const handler of changeHandlers) handler()
    },
    disposeAll() {
      for (const disposer of effects.splice(0).reverse()) void disposer()
    },
  }
}

const failingCall = async () => ({ ok: false as const, error: { code: 'pa-bridge/unreachable', message: 'offline' } })

function snapshotBody(total = 5): BridgeEnvelope<unknown> {
  return {
    ok: true,
    data: {
      captured_at: '2026-11-11T00:00:00.000Z',
      sessions: { total, running: 1, waiting: 2 },
      triage: { needs_you: 2, unknown: 1 },
    },
  }
}

describe('host fetch route (SP-05/06/07/08)', () => {
  it('registers exactly one buffered POST route at /api/pa-bridge/rpc', () => {
    const host = createHostHarness()
    applyHost(host.ctx, { bffUrl: DEFAULT_BFF_URL, fetchImpl: async () => new Response('{}') })
    expect(host.routes).toHaveLength(1)
    const route = host.routes[0]
    expect(route.path).toBe(RPC_PATH)
    expect(route.path).toBe('/api/pa-bridge/rpc')
    expect(route.methods).toEqual(['POST'])
    expect(route.requestBody).toBe('buffered')
    expect(typeof route.fetch).toBe('function')
    host.disposeAll()
    expect(host.routes).toHaveLength(0)
  })

  it('forwards an allowlisted action to the loopback BFF and normalizes the data', async () => {
    const forwarded: { url: string; body: unknown }[] = []
    const host = createHostHarness()
    applyHost(host.ctx, {
      bffUrl: 'http://127.0.0.1:28878',
      fetchImpl: async (input, init) => {
        forwarded.push({ url: String(input), body: JSON.parse(String(init?.body)) })
        return new Response(JSON.stringify(snapshotBody(4)), { headers: { 'content-type': 'application/json' } })
      },
    })
    const result = await host.routes[0].fetch(request({ action: 'snapshot.get', payload: {} }))
    expect(result.status).toBe(200)
    const body = (await result.json()) as BridgeEnvelope<{ sessions: { total: number } }>
    expect(body.ok).toBe(true)
    if (body.ok) expect(body.data.sessions.total).toBe(4)
    expect(forwarded[0].url).toBe('http://127.0.0.1:28878/v1/bridge/snapshot.get')
    expect(forwarded[0].body).toEqual({ action: 'snapshot.get', payload: {} })
  })

  it('answers a structured { ok:false } JSON envelope when upstream throws (SP-07)', async () => {
    const host = createHostHarness()
    applyHost(host.ctx, {
      bffUrl: DEFAULT_BFF_URL,
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED 127.0.0.1:28878')
      },
    })
    const result = await host.routes[0].fetch(request({ action: 'triage.list', payload: {} }))
    expect(result.status).toBe(200)
    expect(result.headers.get('content-type')).toContain('application/json')
    const body = (await result.json()) as BridgeEnvelope<unknown>
    expect(body.ok).toBe(false)
    if (!body.ok) expect(body.error.code).toBe('pa-bridge/upstream_unreachable')
  })

  it('never throws: an internal handler exception becomes a JSON envelope, not an HTTP 400', async () => {
    const handler = createBridgeFetchHandler({ bffUrl: DEFAULT_BFF_URL, fetchImpl: async () => new Response('{}') })
    const result = await handler(
      request(undefined, {
        headersGet: () => {
          throw new Error('broken headers')
        },
      }),
    )
    expect(result.status).toBe(200)
    const body = (await result.json()) as BridgeEnvelope<unknown>
    expect(body.ok).toBe(false)
    if (!body.ok) expect(body.error.code).toBe('pa-bridge/internal')
  })

  it('fails closed on malformed JSON, unknown actions and plaintext credentials', async () => {
    const host = createHostHarness()
    applyHost(host.ctx, { bffUrl: DEFAULT_BFF_URL, fetchImpl: async () => new Response(JSON.stringify(snapshotBody())) })
    const route = host.routes[0]

    const malformed = (await (await route.fetch(request('{not json'))).json()) as BridgeEnvelope<unknown>
    expect(malformed.ok).toBe(false)
    if (!malformed.ok) expect(malformed.error.code).toBe('pa-bridge/invalid_json')

    const unknown = (await (await route.fetch(request({ action: 'owner.exec', payload: {} }))).json()) as BridgeEnvelope<unknown>
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error.code).toBe('pa-bridge/unknown_action')

    for (const payload of [
      { authorization: 'Bearer abcdefghijklmnop' },
      { note: 'sk-abcdefghijklmnopqrstuvwx' },
      { text: '-----BEGIN OPENSSH PRIVATE KEY-----' },
    ]) {
      const rejected = (await (await route.fetch(request({ action: 'triage.list', payload }))).json()) as BridgeEnvelope<unknown>
      expect(rejected.ok).toBe(false)
      if (!rejected.ok) expect(rejected.error.code).toBe('pa-bridge/plaintext_credential')
    }
  })

  it('refuses non-POST and cross-site requests with JSON error envelopes', async () => {
    const host = createHostHarness()
    applyHost(host.ctx, { bffUrl: DEFAULT_BFF_URL, fetchImpl: async () => new Response('{}') })
    const route = host.routes[0]

    const get = await route.fetch(request(undefined, { method: 'GET' }))
    expect(get.status).toBe(405)
    expect(((await get.json()) as BridgeEnvelope<unknown>).ok).toBe(false)

    const crossSite = await route.fetch(request({ action: 'snapshot.get' }, { headers: { 'sec-fetch-site': 'cross-site' } }))
    expect(crossSite.status).toBe(403)
  })

  it('normalizes invalid upstream responses fail-closed', async () => {
    const host = createHostHarness()
    applyHost(host.ctx, {
      bffUrl: DEFAULT_BFF_URL,
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, data: { nonsense: true } })),
    })
    const body = (await (await host.routes[0].fetch(request({ action: 'triage.list' }))).json()) as BridgeEnvelope<unknown>
    expect(body.ok).toBe(false)
    if (!body.ok) expect(body.error.code).toBe('pa-bridge/invalid_response')
  })
})

describe('protocol normalization', () => {
  it('accepts only allowlisted actions and validates payloads', () => {
    expect(parseBridgeRequest({ action: 'snapshot.get' }).ok).toBe(true)
    expect(parseBridgeRequest({ action: 'snapshot.get', payload: { extra: 1 } }).ok).toBe(false)
    expect(parseBridgeRequest({ action: 'approval.decide', payload: { intent_ref: 'i', revision: 1, payload_digest: 'a'.repeat(64), decision: 'approve' } }).ok).toBe(true)
    expect(parseBridgeRequest({ action: 'approval.decide', payload: { intent_ref: 'i', revision: 1, payload_digest: 'short', decision: 'approve' } }).ok).toBe(false)
    expect(parseBridgeRequest({ action: 'todo.create', payload: { title: '写周报' } }).ok).toBe(true)
    expect(parseBridgeRequest({ action: 'todo.create', payload: { title: '' } }).ok).toBe(false)
    expect(parseBridgeRequest({ action: 'prompt_apps.run', payload: { app_id: 'a1', inputs: { topic: 'x' } } }).ok).toBe(true)
  })

  it('normalizes triage items fail-closed (unknown kind becomes reconcile)', () => {
    const list = normalizeTriageList({
      items: [
        { item_id: 'i1', kind: 'question', title: 'Q', updated_at: '2026-11-11T00:00:00.000Z', status: 'pending', question_id: 'q1' },
        { item_id: 'i2', kind: 'explode', title: 'X', updated_at: 'not-a-date', status: 'unknown' },
        { item_id: '', title: 'dropped' },
      ],
    })
    expect(list?.items).toHaveLength(2)
    expect(list?.items[1].kind).toBe('reconcile_required')
    expect(list?.items[1].updated_at).toBe(new Date(0).toISOString())
  })

  it('never accepts a credential-bearing BFF origin', () => {
    expect(readBffUrl(undefined)).toBe(DEFAULT_BFF_URL)
    expect(readBffUrl('http://user:pass@127.0.0.1:28878')).toBe(DEFAULT_BFF_URL)
    expect(readBffUrl('ftp://127.0.0.1:28878')).toBe(DEFAULT_BFF_URL)
    expect(readBffUrl('http://127.0.0.1:28878/')).toBe('http://127.0.0.1:28878')
  })
})

describe('client surfaces and locales (SP-10/14/15/16/19/22)', () => {
  it('registers zh + en dictionaries with identical keys and switches label reactively', () => {
    const client = createClientHarness()
    applyBridgeClient(client.ctx, { call: failingCall as never })
    const dict = client.dicts.get(LOCALE_NS)
    expect(dict).toBeTruthy()
    expect(Object.keys(dict?.zh ?? {}).sort()).toEqual(Object.keys(dict?.en ?? {}).sort())
    const entry = client.slots.find((slot) => slot.options.name === 'sidebar.panellist')
    const label = entry?.options.label as () => string
    expect(label()).toBe('我的助理')
    client.setLocale('en')
    expect(label()).toBe('Lares')
    expect(dict?.en.panel).toBe('Lares')
    client.setLocale('zh')
    expect(label()).toBe('我的助理')
  })

  it('registers only official surfaces and never calls selectPanel at startup', () => {
    const client = createClientHarness()
    applyBridgeClient(client.ctx, { call: failingCall as never })
    const names = client.slots.filter((slot) => !slot.disposed).map((slot) => slot.options.name).sort()
    expect(names).toEqual(['main', 'sidebar.panellist', 'sidebar.right.pane.tab'])

    const main = client.slots.find((slot) => slot.options.name === 'main')
    expect(main?.options.key).toBe(PANEL_ID)
    expect(main?.options.locale).toBe(LOCALE_NS)

    const panellist = client.slots.find((slot) => slot.options.name === 'sidebar.panellist')
    expect(panellist?.options.id).toBe(PANEL_ID)
    expect(panellist?.options.locale).toBe(LOCALE_NS)
    expect(typeof panellist?.options.label).toBe('function')
    expect(typeof panellist?.options.order).toBe('number')

    const pane = client.slots.find((slot) => slot.options.name === 'sidebar.right.pane.tab')
    expect(pane?.options.key).toBe(COMPANION_ID)
    expect(client.tabs.map((tab) => tab.id)).toEqual([COMPANION_ID])
    expect(client.selectPanel).not.toHaveBeenCalled()
    expect(names).not.toContain('conversation.view')
  })

  it('hot reload disposes styles and registrations, and re-applying leaves no duplicates', () => {
    const client = createClientHarness()
    applyBridgeClient(client.ctx, { call: failingCall as never })
    expect(document.querySelectorAll('style[data-pa-bridge]').length).toBe(1)
    expect(client.slots.filter((slot) => !slot.disposed)).toHaveLength(3)
    expect(client.tabs.filter((tab) => !tab.disposed)).toHaveLength(1)

    client.disposeAll()
    expect(document.querySelectorAll('style[data-pa-bridge]').length).toBe(0)
    expect(client.slots.every((slot) => slot.disposed)).toBe(true)
    expect(client.tabs.every((tab) => tab.disposed)).toBe(true)
    expect(client.dicts.size).toBe(0)

    applyBridgeClient(client.ctx, { call: failingCall as never })
    expect(document.querySelectorAll('style[data-pa-bridge]').length).toBe(1)
    expect(client.slots.filter((slot) => !slot.disposed)).toHaveLength(3)
    expect(client.tabs.filter((tab) => !tab.disposed)).toHaveLength(1)
    expect(client.selectPanel).not.toHaveBeenCalled()
  })

  it('injects the style block idempotently', () => {
    const first = injectBridgeStyles()
    const second = injectBridgeStyles()
    expect(document.querySelectorAll('style[data-pa-bridge]').length).toBe(1)
    second()
    expect(document.querySelectorAll('style[data-pa-bridge]').length).toBe(0)
    first()
    expect(document.querySelectorAll('style[data-pa-bridge]').length).toBe(0)
  })

  it('renders the global page with an ARIA tablist section navigation', async () => {
    const client = createClientHarness()
    applyBridgeClient(client.ctx, {
      call: (async (action: string) =>
        action === 'triage.list'
          ? { ok: true, data: { items: [] } }
          : {
              ok: true,
              data: {
                captured_at: '2026-11-11T00:00:00.000Z',
                sessions: { total: 5, running: 1, waiting: 2 },
                triage: { needs_you: 2, unknown: 1 },
              },
            }) as never,
    })
    const main = client.slots.find((slot) => slot.options.name === 'main')
    // SAFETY: the fake host stores the React component the plugin registered; registration is
    // what this test asserts, and the component contract is checked by the type above.
    const Component = main?.component as unknown as () => ReturnType<typeof createElement>
    render(createElement(Component))
    expect(screen.getByText('调度')).toBeTruthy()
    const tablist = screen.getAllByRole('tablist')
    expect(tablist).toHaveLength(1)
    expect(screen.getAllByRole('tab')).toHaveLength(4)
    expect(screen.getByRole('tab', { name: '调度' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('5')).toBeTruthy()
  })
})
