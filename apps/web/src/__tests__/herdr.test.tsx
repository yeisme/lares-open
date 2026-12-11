/// <reference types="bun" />
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { appStore } from '../app/app-store'
import {
  HerdrWorkspace,
  herdrStore,
  type HerdrDiscovery,
  type MiraHerdrSession,
  type MiraTranscript,
} from '../features/herdr'
import type { XtermModuleLike } from '../features/herdr/TerminalSurface'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/herdr',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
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

// DOM globals MUST exist before react-dom is imported, otherwise React's synthetic event system
// (onChange etc.) binds to a missing document and controlled-input updates never reach stores.
// Matches the convention in orchestration.test.tsx / quota-machines.test.tsx.
installDomGlobals()
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')

function makeSession(
  overrides: Partial<MiraHerdrSession> & Pick<MiraHerdrSession, 'id' | 'attention'>,
): MiraHerdrSession {
  return {
    schema: 'lares.mira_session.v1',
    display_agent: 'Claude Code',
    title: overrides.id,
    workspace_label: 'lares',
    cwd_label: 'lares',
    status:
      overrides.attention === 'needs_you'
        ? 'blocked'
        : overrides.attention === 'working'
          ? 'working'
          : 'done',
    focused: false,
    interactive_ready: overrides.attention === 'needs_you',
    revision: 1,
    state_change_seq: 10,
    named: true,
    ...overrides,
  }
}

function makeDiscovery(sessions: MiraHerdrSession[]): HerdrDiscovery {
  return {
    schema: 'lares.herdr_sessions.v1',
    available: true,
    machine_ref: 'local',
    generated_at: '2026-12-11T10:00:00Z',
    counts: {
      needs_you: sessions.filter((s) => s.attention === 'needs_you').length,
      working: sessions.filter((s) => s.attention === 'working').length,
      settled: sessions.filter((s) => s.attention === 'settled').length,
      total: sessions.length,
    },
    sessions,
  }
}

function makeTranscript(overrides: Partial<MiraTranscript> = {}): MiraTranscript {
  const activePrompt = {
    prompt_id: 'prompt_w1_p1_1',
    pane_ref: 'w1:p1',
    title: 'Allow running bun test?',
    kind: 'Bash command',
    command: 'bun test apps/web/src/__tests__/herdr.test.tsx',
    options: ['Yes, run once', 'Always allow', 'No, skip'],
    default_index: 0,
  }
  return {
    schema: 'lares.mira_transcript.v1',
    session_id: 'w1:p1',
    attention: 'needs_you',
    steps: [
      {
        id: 's1',
        kind: 'read_files',
        label: 'Read 1 file',
        detail: 'apps/web/src/app/api-transport.ts',
        elapsed_ms: 15,
        files: ['apps/web/src/app/api-transport.ts'],
      },
      {
        id: 's2',
        kind: 'read_files',
        label: 'Read 1 file',
        detail: 'apps/web/src/primitives/index.ts',
        elapsed_ms: 25,
        files: ['apps/web/src/primitives/index.ts'],
      },
      {
        id: 's3',
        kind: 'edited_files',
        label: 'Edited herdr-store.ts',
        detail: 'Added attention sort',
        elapsed_ms: 60,
        files: ['apps/web/src/features/herdr/herdr-store.ts'],
      },
      {
        id: 's4',
        kind: 'edited_files',
        label: 'Edited HerdrWorkspace.tsx',
        detail: 'Wired lazy terminal flip',
        elapsed_ms: 40,
        files: ['apps/web/src/features/herdr/HerdrWorkspace.tsx'],
      },
      {
        id: 's5',
        kind: 'cli_prompt',
        label: activePrompt.title,
        detail: '1. Yes, run once\n2. Always allow\n3. No, skip',
        prompt: activePrompt,
      },
    ],
    folded: [],
    prompt_cards: [activePrompt],
    active_prompt: activePrompt,
    awaiting_input: true,
    raw_truncated: false,
    raw_bytes: 1024,
    raw: 'raw pty output line 1\nraw pty output line 2',
    pty_available: false,
    ...overrides,
  }
}

/**
 * Simulates user typing into a React controlled input under jsdom and flushes React.
 * NOTE: this file imports RTL before installing DOM globals (in beforeAll), so React's synthetic
 * onChange needs an explicit `act` flush for the store update to be observable synchronously.
 */
async function typeInto(el: HTMLElement, value: string): Promise<void> {
  const proto =
    el.tagName === 'TEXTAREA'
      ? (el.constructor as typeof HTMLTextAreaElement).prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  await act(async () => {
    if (setter) setter.call(el, value)
    else (el as HTMLInputElement).value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

beforeEach(() => {
  appStore.resetForTests()
  herdrStore.resetForTests()
  window.history.replaceState(null, '', '/studio/herdr')
})

afterEach(() => {
  cleanup()
  herdrStore.resetForTests()
})

describe('M3 Alma-Herdr: Attention Sort, Machine Picker & Honest Unavailable States', () => {
  it('sorts sessions strictly Needs you -> Working -> Settled and filters by workspace', async () => {
    const unsorted: MiraHerdrSession[] = [
      makeSession({ id: 'w3:p1', title: 'settled-docs', attention: 'settled', workspace_label: 'docs', cwd_label: 'docs', state_change_seq: 99 }),
      makeSession({ id: 'w2:p1', title: 'working-tests', attention: 'working', workspace_label: 'lares', cwd_label: 'lares', state_change_seq: 50 }),
      makeSession({ id: 'w1:p1', title: 'needs-approval', attention: 'needs_you', workspace_label: 'lares', cwd_label: 'lares', state_change_seq: 10 }),
    ]

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) {
        return jsonResponse(makeDiscovery(unsorted))
      }
      if (url.includes('/transcript')) {
        return jsonResponse(makeTranscript({ session_id: 'w1:p1' }))
      }
      return jsonResponse({ code: 'not_found', message: 'not found' }, 404)
    }) as unknown as typeof fetch

    const { container, getByTestId } = render(
      <HerdrWorkspace
        fetchImpl={mockFetch}
        search=""
        extraMachines={[
          { id: 'gpu-box', label: 'gpu-box', kind: 'ssh', subtitle: 'dev@10.0.0.12' },
          { id: 'mac-studio', label: 'Mac Studio', kind: 'sleeping' },
        ]}
      />,
    )

    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(3)
    })

    const items = Array.from(container.querySelectorAll('[data-testid="herdr-session-item"]'))
    expect(items.map((el) => el.getAttribute('data-attention'))).toEqual([
      'needs_you',
      'working',
      'settled',
    ])
    expect(items.map((el) => el.getAttribute('data-session-id'))).toEqual([
      'w1:p1',
      'w2:p1',
      'w3:p1',
    ])

    // Workspace filter strip
    fireEvent.click(getByTestId('herdr-workspace-docs'))
    const docsItems = Array.from(container.querySelectorAll('[data-testid="herdr-session-item"]'))
    expect(docsItems.map((el) => el.getAttribute('data-session-id'))).toEqual(['w3:p1'])

    // Machine Picker: sleeping & SSH honest states
    expect(getByTestId('herdr-machine-picker')).toBeTruthy()
    fireEvent.click(getByTestId('herdr-machine-mac-studio'))
    expect(getByTestId('herdr-machine-sleeping')).toBeTruthy()

    fireEvent.click(getByTestId('herdr-machine-gpu-box'))
    expect(getByTestId('herdr-machine-remote')).toBeTruthy()
  })

  it('shows honest Herdr not_installed state and stays Fail-Closed on 503 without ?mode=mock', async () => {
    const notInstalledFetch = (async () =>
      jsonResponse({
        schema: 'lares.herdr_sessions.v1',
        available: false,
        reason: 'not_installed',
        machine_ref: 'local',
        generated_at: '2026-12-11T10:00:00Z',
        counts: { needs_you: 0, working: 0, settled: 0, total: 0 },
        sessions: [],
      })) as unknown as typeof fetch

    const first = render(<HerdrWorkspace fetchImpl={notInstalledFetch} search="" />)
    await waitFor(() => {
      expect(first.getByTestId('herdr-unavailable-state')).toBeTruthy()
    })
    expect(first.getByTestId('herdr-unavailable-state').getAttribute('data-reason')).toBe(
      'not_installed',
    )
    expect(first.container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(0)
    first.unmount()

    herdrStore.resetForTests()
    const offlineFetch = (async () =>
      jsonResponse(
        {
          code: 'control_plane_unavailable',
          message: 'Control plane offline',
          recovery: 'Start server and retry.',
          correlation_id: 'corr_herdr_503',
        },
        503,
      )) as unknown as typeof fetch

    const second = render(<HerdrWorkspace fetchImpl={offlineFetch} search="" />)
    await waitFor(() => {
      expect(second.getByTestId('inline-error')).toBeTruthy()
    })
    expect(second.container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(0)
  })
})

describe('M3 Alma-Herdr: Folded Transcript Steps', () => {
  it('merges consecutive reads and edits into default-collapsed herdr-step disclosures with label, detail, and elapsed_ms', async () => {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) {
        return jsonResponse(makeDiscovery([makeSession({ id: 'w1:p1', attention: 'needs_you' })]))
      }
      if (url.includes('/transcript')) {
        return jsonResponse(makeTranscript())
      }
      return jsonResponse({}, 404)
    }) as unknown as typeof fetch

    const { container, getByTestId } = render(<HerdrWorkspace fetchImpl={mockFetch} search="" />)

    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(2)
    })

    expect(getByTestId('herdr-transcript')).toBeTruthy()
    const steps = Array.from(container.querySelectorAll('[data-testid="herdr-step"]'))
    // Two consecutive read_files merged -> 1 disclosure; two consecutive edited_files merged -> 1 disclosure
    expect(steps.length).toBe(2)

    const [readGroup, editGroup] = steps
    expect(readGroup.getAttribute('data-expanded')).toBe('false')
    expect(readGroup.textContent).toContain('Read 2 files')
    expect(readGroup.textContent).toContain('40ms')
    expect(readGroup.querySelector('[data-testid="herdr-step-detail"]')).toBeNull()

    expect(editGroup.getAttribute('data-expanded')).toBe('false')
    expect(editGroup.textContent).toContain('Edited 2 files')
    expect(editGroup.textContent).toContain('100ms')

    // Expanding reveals detail
    fireEvent.click(readGroup.querySelector('button')!)
    expect(readGroup.getAttribute('data-expanded')).toBe('true')
    const detail = readGroup.querySelector('[data-testid="herdr-step-detail"]')
    expect(detail?.textContent).toContain('apps/web/src/app/api-transport.ts')
    expect(detail?.textContent).toContain('apps/web/src/primitives/index.ts')
  })
})

describe('M3 Alma-Herdr: Live-Guarded 1/2/3/Esc Interactive CLI Prompt', () => {
  it('supports click and 1/2/3/Esc keyboard bindings and refuses blind auto-retry on prompt_not_open & agent_blocked', async () => {
    const replyCalls: Array<{ url: string; body: unknown }> = []
    let nextReplyResponse: Response = jsonResponse({
      schema: 'lares.mira_reply.v1',
      session_id: 'w1:p1',
      ok: true,
      mode: 'choice',
      sent: '2',
    })

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) {
        return jsonResponse(makeDiscovery([makeSession({ id: 'w1:p1', attention: 'needs_you' })]))
      }
      if (url.includes('/transcript')) {
        return jsonResponse(makeTranscript())
      }
      if (url.includes('/reply')) {
        replyCalls.push({
          url,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return nextReplyResponse
      }
      return jsonResponse({}, 404)
    }) as unknown as typeof fetch

    const { getByTestId } = render(<HerdrWorkspace fetchImpl={mockFetch} search="" />)

    await waitFor(() => {
      expect(getByTestId('cli-prompt')).toBeTruthy()
    })

    // Keyboard binding: pressing '2' sends { choice: 2 }
    await act(async () => {
      fireEvent.keyDown(window, { key: '2' })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(replyCalls.length).toBe(1)
    })
    expect(replyCalls[0]?.body).toEqual({ choice: 2 })

    // Keyboard binding: pressing 'Escape' sends { choice: 'esc' }
    nextReplyResponse = jsonResponse({
      schema: 'lares.mira_reply.v1',
      session_id: 'w1:p1',
      ok: true,
      mode: 'choice',
      sent: 'esc',
    })
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(replyCalls.length).toBe(2)
    })
    expect(replyCalls[1]?.body).toEqual({ choice: 'esc' })

    // Server returns prompt_not_open -> shows refresh guard, NO blind auto-retry
    nextReplyResponse = jsonResponse(
      {
        code: 'prompt_not_open',
        message: 'this agent is not waiting on a choice',
        correlation_id: 'corr_pno',
      },
      409,
    )
    fireEvent.click(getByTestId('cli-prompt-choice-1'))
    await waitFor(() => {
      expect(getByTestId('cli-prompt-guard').getAttribute('data-guard-code')).toBe('prompt_not_open')
    })
    expect(getByTestId('cli-prompt-guard').textContent).toContain('刷新转录')
    expect(replyCalls.length).toBe(3)

    // Trying to submit free text while blocked -> client live guard triggers agent_blocked with ZERO extra POST
    const textInput = getByTestId('herdr-text-reply-input') as HTMLInputElement
    fireEvent.change(textInput, { target: { value: 'please continue' } })
    fireEvent.submit(getByTestId('herdr-text-reply-form'))
    await waitFor(() => {
      expect(getByTestId('cli-prompt-guard').getAttribute('data-guard-code')).toBe('agent_blocked')
    })
    expect(getByTestId('cli-prompt-guard').textContent).toContain('1 / 2 / 3 / Esc')
    expect(replyCalls.length).toBe(3)
  })
})

describe('M3 Alma-Herdr: Zero Eager xterm Load, Lazy TerminalFlip & Clean Teardown', () => {
  it('never eagerly imports @xterm/xterm in features/herdr/ source files', () => {
    const herdrDir = resolve(import.meta.dir, '../features/herdr')
    const files = readdirSync(herdrDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    for (const file of files) {
      const src = readFileSync(join(herdrDir, file), 'utf8')
      expect(src).not.toMatch(/^\s*import\s+.*['"]@xterm\/xterm['"]/m)
      expect(src).not.toMatch(/require\(['"]@xterm\/xterm['"]\)/)
    }
  })

  it('does not load TerminalSurface or xterm until terminal-flip is clicked, shows honest pty_available: false, and tears down cleanly', async () => {
    let xtermLoadCount = 0
    let xtermDisposeCount = 0
    let teardownCount = 0

    const mockXtermLoader = async (): Promise<XtermModuleLike> => {
      xtermLoadCount += 1
      return {
        Terminal: class MockTerminal {
          open() {}
          write() {}
          dispose() {
            xtermDisposeCount += 1
          }
        },
      }
    }

    const session = makeSession({ id: 'w1:p1', attention: 'working' })
    let transcriptPayload = makeTranscript({
      session_id: 'w1:p1',
      attention: 'working',
      awaiting_input: false,
      active_prompt: undefined,
      pty_available: false,
    })

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) {
        return jsonResponse(makeDiscovery([session]))
      }
      if (url.includes('/transcript')) {
        return jsonResponse(transcriptPayload)
      }
      return jsonResponse({}, 404)
    }) as unknown as typeof fetch

    const view = render(
      <HerdrWorkspace
        fetchImpl={mockFetch}
        search=""
        loadXterm={mockXtermLoader}
        onTerminalTeardown={() => {
          teardownCount += 1
        }}
      />,
    )

    await waitFor(() => {
      expect(view.getByTestId('herdr-transcript')).toBeTruthy()
    })

    // Before clicking terminal-flip: zero terminal surface, zero xterm load
    expect(view.queryByTestId('terminal-surface')).toBeNull()
    expect(xtermLoadCount).toBe(0)

    // Flip with pty_available: false -> honest unavailable state, still zero xterm load
    fireEvent.click(view.getByTestId('terminal-flip'))
    await waitFor(() => {
      expect(view.getByTestId('terminal-pty-unavailable')).toBeTruthy()
    })
    expect(xtermLoadCount).toBe(0)

    // Flip back -> clean teardown invoked
    fireEvent.click(view.getByTestId('terminal-flip-back'))
    await waitFor(() => {
      expect(view.queryByTestId('terminal-surface')).toBeNull()
    })
    expect(teardownCount).toBe(1)

    // Now test pty_available: true -> lazy loads xterm and disposes on unmount
    transcriptPayload = makeTranscript({
      session_id: 'w1:p1',
      attention: 'working',
      awaiting_input: false,
      active_prompt: undefined,
      pty_available: true,
    })
    await act(async () => {
      await herdrStore.loadTranscript('w1:p1', { fetchImpl: mockFetch, search: '' })
    })

    fireEvent.click(view.getByTestId('terminal-flip'))
    await waitFor(() => {
      expect(xtermLoadCount).toBe(1)
    })

    view.unmount()
    expect(xtermDisposeCount).toBe(1)
    expect(teardownCount).toBe(2)
  })
})

describe('Lane C Polish: Herdr search / runtime filter / pin', () => {
  function setupSessions(sessions: MiraHerdrSession[], transcript?: MiraTranscript) {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) return jsonResponse(makeDiscovery(sessions))
      if (url.includes('/transcript')) return jsonResponse(transcript ?? makeTranscript({ session_id: 'w1:p1', awaiting_input: false, active_prompt: undefined }))
      return jsonResponse({}, 404)
    }) as unknown as typeof fetch
    return mockFetch
  }

  const mixed: MiraHerdrSession[] = [
    makeSession({ id: 'w1:p1', title: 'auth-refactor', agent: 'claude_code', display_agent: 'Claude Code', attention: 'needs_you' }),
    makeSession({ id: 'w1:p2', title: 'write-tests', agent: 'codex', display_agent: 'Codex', attention: 'working' }),
    makeSession({ id: 'w2:p1', title: 'docs-sync', agent: 'pi', display_agent: 'Pi', attention: 'working', workspace_label: 'docs', cwd_label: 'docs' }),
    makeSession({ id: 'w2:p2', title: 'quota-polish', agent: 'agy', display_agent: 'Antigravity', attention: 'settled', workspace_label: 'docs', cwd_label: 'docs' }),
    makeSession({ id: 'w2:p3', title: 'translate-notes', agent: 'kimi', display_agent: 'Kimi Code', attention: 'settled', workspace_label: 'docs', cwd_label: 'docs' }),
  ]

  it('filters sessions by free-text search and by runtime pills with honest per-pill counts', async () => {
    const { container, getByTestId } = render(
      <HerdrWorkspace fetchImpl={setupSessions(mixed)} search="" />,
    )
    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(5)
    })

    expect(getByTestId('herdr-runtime-filter')).toBeTruthy()
    expect(getByTestId('herdr-runtime-count-all').textContent).toBe('5')
    expect(getByTestId('herdr-runtime-count-claude').textContent).toBe('1')
    expect(getByTestId('herdr-runtime-count-pi').textContent).toBe('1')

    // Search matches title / workspace / cwd / id / agent: 'docs' hits every docs-workspace session
    const search = getByTestId('herdr-session-search') as HTMLInputElement
    await typeInto(search, 'docs')
    const docsIds = Array.from(container.querySelectorAll('[data-testid="herdr-session-item"]')).map((el) => el.getAttribute('data-session-id'))
    expect(docsIds).toEqual(['w2:p1', 'w2:p2', 'w2:p3'])

    // Search narrows to a unique title substring
    await typeInto(search, 'auth-refactor')
    expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(1)
    expect(getByTestId('herdr-session-item').getAttribute('data-session-id')).toBe('w1:p1')

    // Search is case-insensitive across the runtime label
    await typeInto(search, 'KIMI')
    expect(getByTestId('herdr-session-item').getAttribute('data-session-id')).toBe('w2:p3')

    // A no-match search shows the honest filtered empty state
    await typeInto(search, 'zzz-no-such-session')
    expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(0)
    expect(getByTestId('herdr-empty-sessions').getAttribute('data-filtered')).toBe('true')

    // One-click clear restores everything
    fireEvent.click(getByTestId('herdr-session-search-clear'))
    expect((getByTestId('herdr-session-search') as HTMLInputElement).value).toBe('')
    expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(5)

    // Runtime pill: Codex only
    fireEvent.click(getByTestId('herdr-runtime-codex'))
    const codexItems = Array.from(container.querySelectorAll('[data-testid="herdr-session-item"]'))
    expect(codexItems.map((el) => el.getAttribute('data-session-id'))).toEqual(['w1:p2'])

    // Runtime pill: AGY
    fireEvent.click(getByTestId('herdr-runtime-agy'))
    expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(1)
    expect(getByTestId('herdr-session-item').getAttribute('data-session-id')).toBe('w2:p2')

    // Back to All restores every session
    fireEvent.click(getByTestId('herdr-runtime-all'))
    expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(5)
  })

  it('pins a session to a dedicated top bucket above every attention bucket and unpins on second click', async () => {
    const { container, getByTestId, queryByTestId } = render(
      <HerdrWorkspace fetchImpl={setupSessions(mixed)} search="" />,
    )
    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="herdr-session-item"]').length).toBe(5)
    })

    // No pinned bucket initially; strict attention order first
    expect(queryByTestId('herdr-bucket-pinned')).toBeNull()
    const before = Array.from(container.querySelectorAll('[data-testid="herdr-session-item"]')).map((el) => el.getAttribute('data-session-id'))
    expect(before[0]).toBe('w1:p1')

    // Pin a *settled* session — it must jump above the needs_you session.
    // (Click the pin on the last item explicitly so it is unambiguous which session moves.)
    const lastItem = container.querySelector('[data-testid="herdr-session-item"][data-session-id="w2:p3"]')
    expect(lastItem?.getAttribute('data-attention')).toBe('settled')
    fireEvent.click(getByTestId('herdr-pin-w2:p3'))
    expect(getByTestId('herdr-bucket-pinned')).toBeTruthy()
    const after = Array.from(container.querySelectorAll('[data-testid="herdr-session-item"]')).map((el) => el.getAttribute('data-session-id'))
    expect(after[0]).toBe('w2:p3')
    expect(getByTestId('herdr-pin-w2:p3').getAttribute('aria-pressed')).toBe('true')
    // The pinned item is the FIRST rendered session item and carries data-pinned="true"
    const firstItem = container.querySelector('[data-testid="herdr-session-item"]')
    expect(firstItem?.getAttribute('data-session-id')).toBe('w2:p3')
    expect(firstItem?.getAttribute('data-pinned')).toBe('true')

    // Pin a second one — most recently pinned floats first
    fireEvent.click(getByTestId('herdr-pin-w1:p2'))
    const two = Array.from(container.querySelectorAll('[data-testid="herdr-bucket-pinned"] [data-testid="herdr-session-item"]')).map((el) => el.getAttribute('data-session-id'))
    expect(two).toEqual(['w1:p2', 'w2:p3'])

    // Unpin restores strict attention order for that session
    fireEvent.click(getByTestId('herdr-pin-w1:p2'))
    expect(queryByTestId('herdr-pin-w1:p2')?.getAttribute('aria-pressed')).toBe('false')
    const restored = Array.from(container.querySelectorAll('[data-testid="herdr-bucket-pinned"] [data-testid="herdr-session-item"]')).map((el) => el.getAttribute('data-session-id'))
    expect(restored).toEqual(['w2:p3'])
  })
})

describe('Lane C Polish: Transcript kind filter & Markdown summary copy', () => {
  function setup(transcript: MiraTranscript) {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) {
        return jsonResponse(makeDiscovery([makeSession({ id: 'w1:p1', attention: 'working' })]))
      }
      if (url.includes('/transcript')) return jsonResponse(transcript)
      return jsonResponse({}, 404)
    }) as unknown as typeof fetch
    return mockFetch
  }

  it('filters transcript steps by kind (Read / Edit / Bash / Prompt) with counts and an honest empty state', async () => {
    const transcript = makeTranscript({
      session_id: 'w1:p1',
      attention: 'working',
      awaiting_input: false,
      active_prompt: undefined,
      steps: [
        { id: 's1', kind: 'read_files', label: 'Read 1 file', detail: 'a.ts', files: ['a.ts'] },
        { id: 's2', kind: 'read_files', label: 'Read 1 file', detail: 'b.ts', files: ['b.ts'] },
        { id: 's3', kind: 'edited_files', label: 'Edited c.ts', detail: 'c.ts', files: ['c.ts'] },
        { id: 's4', kind: 'command', label: 'bun test', detail: 'bun test', command: 'bun test', exit_code: 0 },
        { id: 's5', kind: 'message', label: 'assistant', detail: 'done' },
      ],
    })
    const { container, getByTestId, queryByTestId } = render(
      <HerdrWorkspace fetchImpl={setup(transcript)} search="" />,
    )
    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(3)
    })

    expect(getByTestId('herdr-kind-count-read').textContent).toBe('1')
    expect(getByTestId('herdr-kind-count-edit').textContent).toBe('1')
    expect(getByTestId('herdr-kind-count-bash').textContent).toBe('1')
    // The 'message' step (assistant/user text, not a tool call) lives in the Prompt bucket by design
    expect(getByTestId('herdr-kind-count-prompt').textContent).toBe('1')

    fireEvent.click(getByTestId('herdr-kind-read'))
    const reads = Array.from(container.querySelectorAll('[data-testid="herdr-step"]'))
    expect(reads.length).toBe(1)
    expect(reads[0]?.getAttribute('data-step-kind')).toBe('read_files')

    fireEvent.click(getByTestId('herdr-kind-bash'))
    expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(1)
    expect(container.querySelector('[data-testid="herdr-step"]')?.getAttribute('data-step-kind')).toBe('command')

    fireEvent.click(getByTestId('herdr-kind-prompt'))
    // 'message' steps render as dedicated herdr-message cards (existing behavior), not herdr-step rows
    expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(0)
    expect(getByTestId('herdr-message').textContent).toContain('done')

    // Back to All restores every merged step
    fireEvent.click(getByTestId('herdr-kind-all'))
    expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(3)
    expect(queryByTestId('herdr-transcript-filtered-empty')).toBeNull()
  })

  it('shows the honest filtered-empty state when a kind filter matches zero steps', async () => {
    // Default makeTranscript has read/edit/cli_prompt steps but NO command step
    const { container, getByTestId } = render(
      <HerdrWorkspace fetchImpl={setup(makeTranscript({ session_id: 'w1:p1', attention: 'working', awaiting_input: false, active_prompt: undefined }))} search="" />,
    )
    await waitFor(() => {
      // read-group + edit-group + the cli_prompt step (active_prompt cleared) = 3 step rows
      expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(3)
    })
    expect(getByTestId('herdr-kind-count-bash').textContent).toBe('0')

    fireEvent.click(getByTestId('herdr-kind-bash'))
    expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(0)
    expect(getByTestId('herdr-transcript-filtered-empty').textContent).toContain('没有该类型')

    fireEvent.click(getByTestId('herdr-kind-all'))
    expect(container.querySelectorAll('[data-testid="herdr-step"]').length).toBe(3)
  })

  it('copies a Markdown transcript summary to the clipboard and reflects success on the button', async () => {
    let clip = ''
    const writeText = (async (t: string) => {
      clip = t
    }) as unknown as typeof navigator.clipboard.writeText
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const transcript = makeTranscript({
      session_id: 'w1:p1',
      attention: 'working',
      awaiting_input: false,
      active_prompt: undefined,
    })
    const { getByTestId } = render(<HerdrWorkspace fetchImpl={setup(transcript)} search="" />)
    await waitFor(() => {
      expect(getByTestId('herdr-copy-summary')).toBeTruthy()
    })

    fireEvent.click(getByTestId('herdr-copy-summary'))
    await waitFor(() => {
      expect(getByTestId('herdr-copy-summary').getAttribute('data-copied')).toBe('true')
    })
    expect(getByTestId('herdr-copy-summary').textContent).toContain('已复制')

    expect(clip).toContain('# Herdr 转录摘要：w1:p1')
    expect(clip).toContain('| Read |')
    expect(clip).toContain('| Edit |')
    expect(clip).toContain('apps/web/src/app/api-transport.ts')
    expect(clip).toContain('40ms')
  })
})

describe('Lane C Polish: Steer slash-command chips & autocomplete', () => {
  it('inserts a slash command from a chip and autocompletes a partial "/" with keyboard navigation', async () => {
    const replyBodies: unknown[] = []
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/mira/sessions')) {
        return jsonResponse(makeDiscovery([makeSession({ id: 'w1:p1', attention: 'working' })]))
      }
      if (url.includes('/transcript')) {
        return jsonResponse(makeTranscript({ session_id: 'w1:p1', attention: 'working', awaiting_input: false, active_prompt: undefined }))
      }
      if (url.includes('/reply')) {
        replyBodies.push(init?.body ? JSON.parse(String(init.body)) : undefined)
        return jsonResponse({ schema: 'lares.mira_reply.v1', session_id: 'w1:p1', ok: true, mode: 'text', sent: '/compact' })
      }
      return jsonResponse({}, 404)
    }) as unknown as typeof fetch

    const { getByTestId, queryByTestId } = render(<HerdrWorkspace fetchImpl={mockFetch} search="" />)
    await waitFor(() => {
      expect(getByTestId('herdr-slash-chips')).toBeTruthy()
    })

    const input = getByTestId('herdr-text-reply-input') as HTMLInputElement

    // All 5 quick chips present
    for (const id of ['compact', 'handoff', 'btw', 'diff', 'test']) {
      expect(getByTestId(`herdr-slash-chip-${id}`)).toBeTruthy()
    }

    // Chip click inserts the command token
    fireEvent.click(getByTestId('herdr-slash-chip-diff'))
    expect(input.value).toBe('/diff ')

    // Partial typing opens the autocomplete list; no submit happens on partial
    await typeInto(input, '/co')
    expect(getByTestId('herdr-slash-suggestions')).toBeTruthy()
    expect(getByTestId('herdr-slash-suggestion-compact')).toBeTruthy()
    expect(queryByTestId('herdr-slash-suggestion-diff')).toBeNull()

    // Arrow keys + Enter accepts the highlighted completion instead of submitting
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.value).toBe('/compact ')
    expect(replyBodies.length).toBe(0)

    // Submitting the completed command sends exactly that text
    fireEvent.submit(getByTestId('herdr-text-reply-form'))
    await waitFor(() => {
      expect(replyBodies.length).toBe(1)
    })
    expect(replyBodies[0]).toEqual({ text: '/compact' })
  })
})

