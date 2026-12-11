/// <reference types="bun" />
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { dark, light } from '@pa/tokens'
import { appStore } from '../app/app-store'
import {
  CANONICAL_SSE_ENDPOINT,
  ControlPlaneStream,
  getControlPlaneStream,
  resetControlPlaneStreamForTests,
} from '../app/control-plane-stream'
import { resetRuntimeWiringForTests, runLiveBootstrap, startControlPlaneRuntime } from '../app/live-bootstrap'
import { navigateTo } from '../app/router'
import { CapsuleShell } from '../app-shell'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/herdr',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.DOMException = dom.window.DOMException
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    value: width,
    writable: true,
    configurable: true,
  })
  window.dispatchEvent(new Event('resize'))
}

beforeAll(() => {
  installDomGlobals()
})

beforeEach(() => {
  appStore.resetForTests()
  resetControlPlaneStreamForTests()
  resetRuntimeWiringForTests()
  setViewportWidth(1440)
  window.history.replaceState(null, '', '/studio/herdr')
})

afterEach(() => {
  cleanup()
  resetControlPlaneStreamForTests()
  resetRuntimeWiringForTests()
})

describe('M2 Graphite Floating-Capsule Shell', () => {
  it('renders empty 32px drag bar, exact 5+1 nav order in capsule-left, and exact 8 unique tools in capsule-right at 1440px', () => {
    const { container, getByTestId } = render(<CapsuleShell autoStartRuntime={false} />)

    const dragBar = getByTestId('capsule-drag-bar')
    expect(dragBar.textContent).toBe('')
    expect(dragBar.children.length).toBe(0)
    expect(dragBar.className).toContain('h-8')

    const leftCapsule = getByTestId('capsule-left')
    expect(leftCapsule.className).toContain('h-10')
    const navButtons = Array.from(leftCapsule.querySelectorAll('[data-testid^="nav-"]'))
    expect(navButtons.map((el) => el.getAttribute('data-testid'))).toEqual([
      'nav-inbox',
      'nav-bots',
      'nav-agents',
      'nav-connectors',
      'nav-assets',
      'nav-system',
    ])
    expect(getByTestId('shell-mode-switch')).toBeTruthy()
    expect(getByTestId('shell-mode-bots')).toBeTruthy()
    expect(getByTestId('shell-mode-herdr')).toBeTruthy()
    expect(getByTestId('sync-status-dot')).toBeTruthy()
    expect(getByTestId('theme-toggle')).toBeTruthy()

    const rightCapsule = getByTestId('capsule-right')
    expect(rightCapsule.className).toContain('h-10')
    const allToolEls = Array.from(container.querySelectorAll('[data-testid^="tool-"]'))
    const toolIds = allToolEls.map((el) => el.getAttribute('data-testid'))
    expect(toolIds).toEqual([
      'tool-herdr',
      'tool-swarm',
      'tool-quota',
      'tool-machines',
      'tool-ide',
      'tool-git',
      'tool-studio',
      'tool-media',
    ])
    expect(new Set(toolIds).size).toBe(8)
    for (const el of allToolEls) {
      expect(rightCapsule.contains(el)).toBe(true)
    }
  })

  it('folds capsule-right into a single Tools trigger popover below 1100px (1024px)', () => {
    setViewportWidth(1024)
    const { container, getByTestId, queryByTestId } = render(<CapsuleShell autoStartRuntime={false} />)

    expect(getByTestId('capsule-right-tools-trigger')).toBeTruthy()
    expect(queryByTestId('tools-popover')).toBeNull()
    expect(container.querySelectorAll('[data-testid^="tool-"]').length).toBe(0)

    fireEvent.click(getByTestId('capsule-right-tools-trigger'))
    expect(getByTestId('tools-popover')).toBeTruthy()
    const popoverTools = Array.from(container.querySelectorAll('[data-testid^="tool-"]'))
    expect(popoverTools.length).toBe(8)
  })

  it('hides drag bar & desktop capsules and renders 4+1 mobile dock at 390px', () => {
    setViewportWidth(390)
    const { getByTestId, queryByTestId } = render(<CapsuleShell autoStartRuntime={false} />)

    expect(queryByTestId('capsule-drag-bar')).toBeNull()
    expect(queryByTestId('capsule-left')).toBeNull()
    expect(queryByTestId('capsule-right')).toBeNull()

    expect(getByTestId('mobile-top-bar')).toBeTruthy()
    const dock = getByTestId('mobile-dock')
    const dockButtons = Array.from(dock.querySelectorAll('[data-testid^="mobile-nav-"]'))
    expect(dockButtons.map((el) => el.getAttribute('data-testid'))).toEqual([
      'mobile-nav-inbox',
      'mobile-nav-bots',
      'mobile-nav-agents',
      'mobile-nav-assets',
      'mobile-nav-nodes',
    ])
    for (const btn of dockButtons) {
      expect(btn.className).toContain('min-h-11')
      expect(btn.className).toContain('min-w-11')
    }
  })

  it('supports instant dark/light theme toggle defaulting to Dark Graphite', () => {
    const { getByTestId } = render(<CapsuleShell autoStartRuntime={false} />)
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    fireEvent.click(getByTestId('theme-toggle'))
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(appStore.getSnapshot().theme).toBe('light')

    fireEvent.click(getByTestId('theme-toggle'))
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(appStore.getSnapshot().theme).toBe('dark')
  })
})

describe('M0 Single SSE ControlPlaneStream & Fail-Closed Bootstrap', () => {
  it('uses a single persistent ControlPlaneStream on /v1/ui/events across route switches', async () => {
    const requestedUrls: string[] = []
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      if (url.includes('/v1/ui/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(': connected\n\n'))
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      return new Response(JSON.stringify({ code: 'unavailable', message: 'offline' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    let stream!: ReturnType<typeof startControlPlaneRuntime>
    await act(async () => {
      stream = startControlPlaneRuntime({ fetchImpl: mockFetch })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(stream.endpoint).toBe(CANONICAL_SSE_ENDPOINT)
    expect(getControlPlaneStream()).toBe(stream)

    render(<CapsuleShell autoStartRuntime={false} />)

    await act(async () => {
      navigateTo({ kind: 'nav', nav: 'bots' })
      navigateTo({ kind: 'tool', tool: 'git' })
      navigateTo({ kind: 'nav', nav: 'agents' })
      navigateTo({ kind: 'tool', tool: 'quota' })
      await Promise.resolve()
    })

    expect(stream.getConnectCount()).toBe(1)
    expect(requestedUrls.filter((u) => u.includes('/v1/ui/events')).length).toBe(1)
  })

  it('deduplicates by seq, groups by correlation_id, and transitions to reconcile_required on cursor_expired/device_locked/events_lost', () => {
    let flushedBatches = 0
    let lastBatchSize = 0
    let lastCorrCount = 0
    const states: string[] = []
    const queuedFrames: Array<() => void> = []

    const stream = new ControlPlaneStream({
      scheduleFrame: (cb) => {
        queuedFrames.push(cb)
        return queuedFrames.length
      },
      cancelFrame: () => {},
    })

    stream.subscribe({
      onBatch: (batch) => {
        flushedBatches += 1
        lastBatchSize = batch.events.length
        lastCorrCount = batch.byCorrelation.get('corr_1')?.length ?? 0
      },
      onStateChange: (state) => {
        states.push(state)
      },
    })

    stream.ingestRawEvent(JSON.stringify({ cursor: 10, type: 'run.updated', correlation_id: 'corr_1' }), '10')
    stream.ingestRawEvent(JSON.stringify({ cursor: 10, type: 'run.updated', correlation_id: 'corr_1' }), '10')
    stream.ingestRawEvent(JSON.stringify({ cursor: 11, type: 'run.completed', correlation_id: 'corr_1' }), '11')

    expect(flushedBatches).toBe(0)
    for (const cb of queuedFrames) cb()

    expect(flushedBatches).toBe(1)
    expect(lastBatchSize).toBe(2)
    expect(lastCorrCount).toBe(2)
    expect(stream.getLastSeq()).toBe(11)

    stream.ingestRawEvent(JSON.stringify({ cursor: 12, type: 'device_locked', correlation_id: 'corr_2' }), '12')
    expect(stream.getConnectionState()).toBe('reconcile_required')
    expect(states[states.length - 1]).toBe('reconcile_required')

    stream.dispose()
  })

  it('stays strictly Fail-Closed when bootstrap returns 503 without ?mode=mock', async () => {
    const offlineFetch = (async () =>
      new Response(
        JSON.stringify({
          code: 'control_plane_unavailable',
          message: 'Control plane is starting up',
          recovery: 'Run bun run dev and click reconnect.',
          correlation_id: 'corr_503_test',
        }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch

    const res = await runLiveBootstrap({ fetchImpl: offlineFetch, search: '' })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error.status).toBe(503)
      expect(res.error.code).toBe('control_plane_unavailable')
      expect(res.error.correlation_id).toBe('corr_503_test')
      expect(res.error.recovery).toContain('bun run dev')
    }

    expect(appStore.getSnapshot().bootstrap).toBeNull()
    expect(appStore.getSnapshot().connectionState).toBe('unavailable')

    const { getByTestId, queryByTestId } = render(<CapsuleShell autoStartRuntime={false} />)
    expect(getByTestId('empty-live-state')).toBeTruthy()
    expect(getByTestId('inline-error')).toBeTruthy()
    expect(queryByTestId('bootstrap-quota-preview')).toBeNull()
  })
})

describe('Static Guardrails: Zero Banned Packages & Token Parity', () => {
  const webRoot = resolve(import.meta.dir, '../..')

  it('contains zero banned heavy-shell packages in apps/web/package.json', () => {
    const pkg = JSON.parse(readFileSync(join(webRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]
    const banned = [
      'monaco-editor',
      '@monaco-editor/react',
      'codemirror',
      '@codemirror/state',
      '@tiptap/core',
      '@tiptap/react',
      'prosemirror-state',
      'yjs',
      '@copilotkit/react-core',
      '@tanstack/react-router',
      '@tanstack/react-query',
      'redux',
      '@reduxjs/toolkit',
      '@dnd-kit/core',
      '@xterm/xterm',
      'mermaid',
    ]
    for (const pkgName of banned) {
      expect(allDeps).not.toContain(pkgName)
    }
  })

  it('mirrors every @pa/tokens light and dark token inside apps/web/src/styles/tailwind.css', () => {
    const css = readFileSync(join(webRoot, 'src/styles/tailwind.css'), 'utf8')
    const toCssVar = (key: string) =>
      `--${key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase()}`

    for (const key of Object.keys(light)) {
      expect(css).toContain(`${toCssVar(key)}:`)
    }
    for (const key of Object.keys(dark)) {
      expect(css).toContain(`${toCssVar(key)}:`)
    }
  })
})
