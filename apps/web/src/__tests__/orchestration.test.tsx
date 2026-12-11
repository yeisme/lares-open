/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AGENT_RUNTIME_IDS } from '@pa/contracts'
import {
  BtwSheet,
  OrchestrationWorkspace,
  SWARM_UNSUPPORTED_COPY,
  subagentStore,
  type OrchestrationSubagent,
} from '../features/orchestration'

let act: typeof import('@testing-library/react').act
let cleanup: typeof import('@testing-library/react').cleanup
let fireEvent: typeof import('@testing-library/react').fireEvent
let render: typeof import('@testing-library/react').render
let waitFor: typeof import('@testing-library/react').waitFor

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/agents',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.InputEvent = dom.window.InputEvent
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.DOMException = dom.window.DOMException
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
}

installDomGlobals()
const rtl = await import('@testing-library/react')
act = rtl.act
cleanup = rtl.cleanup
fireEvent = rtl.fireEvent
render = rtl.render
waitFor = rtl.waitFor

beforeEach(() => {
  subagentStore.resetForTests()
  window.history.replaceState(null, '', '/studio/agents')
})

afterEach(() => {
  cleanup()
  subagentStore.resetForTests()
})

describe('M4 Agent Orchestration', () => {
  it('enforces strict subagent depth 1..2 and rejects depth 3 in both store and UI', async () => {
    const fetchCalls: string[] = []
    subagentStore.setFetchImplForTests(async (url) => {
      fetchCalls.push(String(url))
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    })

    // Store-level rejection of depth=3 before any network request
    const directReject = await subagentStore.spawnSubagent({
      depth: 3,
      role: 'worker',
      runtime: 'codex',
      model: 'gpt-5-codex',
      brief: 'should be rejected',
    })
    expect(directReject.ok).toBe(false)
    expect(fetchCalls.length).toBe(0)

    // Seed a depth=2 node and click its +D3 button in the UI
    const depth2Node: OrchestrationSubagent = {
      id: 'sub-d2-1',
      parent_session_id: 'sess-main',
      depth: 2,
      role: 'worker',
      runtime: 'codex',
      model: 'gpt-5-codex',
      workspace_mode: 'worktree',
      status: 'working',
      brief: 'Depth 2 worker node',
      tools_summary: [],
      elapsed_ms: 1000,
      tokens_used: 500,
    }
    subagentStore.seedForTests({ nodes: [depth2Node], validationError: null })

    const { getByTestId } = render(<OrchestrationWorkspace autoLoad={false} />)
    const spawnDepth3Btn = getByTestId('subagent-spawn-child-sub-d2-1')
    await act(async () => {
      fireEvent.click(spawnDepth3Btn)
    })

    const errBanner = getByTestId('depth-error')
    expect(errBanner.textContent).toContain('1..2')
    expect(errBanner.textContent).toContain('depth=3')
    expect(fetchCalls.length).toBe(0)
  })

  it('enables Native Swarm ONLY for agy & kimi and disables all 5 other runtimes with exact copy and Subagent tree guidance', () => {
    const { getByTestId, queryByTestId } = render(
      <OrchestrationWorkspace autoLoad={false} />,
    )

    // Matrix renders all 7 runtimes in AGENT_RUNTIME_IDS order
    const rows = AGENT_RUNTIME_IDS.map((rt) => getByTestId(`capability-row-${rt}`))
    expect(rows.length).toBe(7)

    // Enabled for agy and kimi
    for (const rt of ['agy', 'kimi'] as const) {
      fireEvent.click(getByTestId(`select-runtime-${rt}`))
      const launchBtn = getByTestId('swarm-launch-button') as HTMLButtonElement
      expect(launchBtn.disabled).toBe(false)
      expect(queryByTestId('swarm-unsupported-banner')).toBeNull()
    }

    // Strictly disabled for claude_code, codex, gemini, pi, ollama with exact copy
    const nonSwarmRuntimes = ['claude_code', 'codex', 'gemini', 'pi', 'ollama'] as const
    for (const rt of nonSwarmRuntimes) {
      fireEvent.click(getByTestId(`select-runtime-${rt}`))
      const launchBtn = getByTestId('swarm-launch-button') as HTMLButtonElement
      expect(launchBtn.disabled).toBe(true)

      const banner = getByTestId('swarm-unsupported-banner')
      expect(banner.textContent).toContain(SWARM_UNSUPPORTED_COPY)
      expect(banner.textContent).toContain('Subagent Tree')
      expect(getByTestId('swarm-fallback-subagent-btn')).toBeTruthy()
    }
  })

  it('opens /btw via Cmd+/ shortcut with zero main-context pollution and explicit insert/promote actions', async () => {
    const initialXRay = {
      total_tokens: 32000,
      max_tokens: 200000,
      segments: [
        { label: '系统上下文', tokens: 12000 },
        { label: '主会话转录', tokens: 20000 },
      ],
    }
    const initialTranscript = [
      {
        id: 'm-1',
        role: 'user' as const,
        text: '主会话消息 1',
        source: 'main' as const,
        created_at: new Date().toISOString(),
      },
    ]

    subagentStore.seedForTests({
      mainTranscript: initialTranscript,
      contextXRay: initialXRay,
    })

    subagentStore.setFetchImplForTests(async (url) => {
      if (String(url).includes('/api/v1/mira/btw')) {
        return new Response(
          JSON.stringify({
            schema: 'lares.btw_ephemeral.v1',
            btw_id: 'btw-101',
            session_id: 'sess-main',
            question: 'MAX_SUBAGENT_DEPTH 是多少？',
            answer: '最大子代理深度严格为 2。',
            model_used: 'gemini-3-flash',
            latency_ms: 92,
            pollutes_main_context: false,
            created_at: new Date().toISOString(),
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    })

    const { getByTestId, queryByTestId } = render(
      <OrchestrationWorkspace autoLoad={false} />,
    )

    expect(queryByTestId('btw-sheet')).toBeNull()

    // Trigger Cmd+/ shortcut
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '/', metaKey: true, bubbles: true }),
      )
    })

    const sheet = getByTestId('btw-sheet')
    expect(sheet.getAttribute('data-pollutes-main-context')).toBe('false')

    const input = getByTestId('btw-question-input') as HTMLInputElement
    await act(async () => {
      fireEvent.input(input, { target: { value: 'MAX_SUBAGENT_DEPTH 是多少？' } })
      fireEvent.change(input, { target: { value: 'MAX_SUBAGENT_DEPTH 是多少？' } })
    })
    expect(input.value).toBe('MAX_SUBAGENT_DEPTH 是多少？')
    expect((getByTestId('btw-submit-button') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => {
      fireEvent.submit(getByTestId('btw-form'))
    })

    expect(subagentStore.getSnapshot().btwError).toBeNull()
    expect(subagentStore.getSnapshot().btwHistory.length).toBe(1)
    await waitFor(() => {
      expect(getByTestId('btw-answer-text').textContent).toContain('最大子代理深度严格为 2')
    })

    expect(getByTestId('btw-model-used').textContent).toBe('gemini-3-flash')
    expect(getByTestId('btw-latency-ms').textContent).toBe('92ms')
    expect(getByTestId('btw-insert-main-btw-101').textContent).toContain('插入主会话')
    expect(getByTestId('btw-promote-subagent-btw-101').textContent).toContain('升级为子代理')

    // Close /btw sheet via Escape
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    expect(queryByTestId('btw-sheet')).toBeNull()

    // Main transcript count and ContextXRay MUST remain completely unchanged
    const snapshot = subagentStore.getSnapshot()
    expect(snapshot.mainTranscript.length).toBe(1)
    expect(snapshot.contextXRay.total_tokens).toBe(32000)
    expect(snapshot.contextXRay.segments).toEqual(initialXRay.segments)
    expect(getByTestId('main-transcript-count').textContent).toContain('1')
  })

  it('renders 50+ agents with content-visibility: auto, role-lane grouping, single primary action per status, and non-destructive model-swap lineage', async () => {
    const roles = ['lead', 'worker', 'reviewer', 'research'] as const
    const statuses: OrchestrationSubagent['status'][] = [
      'working',
      'needs_you',
      'done',
      'failed',
      'unknown',
    ]

    const fiftyNodes: OrchestrationSubagent[] = Array.from({ length: 52 }, (_, i) => ({
      id: `sub-bulk-${i + 1}`,
      parent_session_id: 'sess-main',
      depth: (i % 2 === 0 ? 1 : 2) as 1 | 2,
      role: roles[i % roles.length],
      runtime: AGENT_RUNTIME_IDS[i % AGENT_RUNTIME_IDS.length],
      model: 'gpt-5-codex',
      workspace_mode: i % 2 === 0 ? 'inherit' : 'worktree',
      status: statuses[i % statuses.length],
      brief: `批量编排任务 #${i + 1}`,
      tools_summary: ['read_file'],
      result_summary: i % 5 === 2 ? `任务 #${i + 1} 已完成` : undefined,
      elapsed_ms: 1000 + i * 10,
      tokens_used: 500 + i * 25,
    }))

    subagentStore.seedForTests({ nodes: fiftyNodes })
    const { container, getByTestId, queryByTestId } = render(
      <OrchestrationWorkspace autoLoad={false} />,
    )

    const renderedNodes = container.querySelectorAll('[data-testid="subagent-node"]')
    expect(renderedNodes.length).toBe(52)

    // Every node uses content-visibility: auto for 50+ performance
    for (const el of Array.from(renderedNodes)) {
      expect((el as HTMLElement).style.contentVisibility).toBe('auto')
    }

    // Role lane counts sum to 52 (13 per lane)
    expect(getByTestId('role-lane-count-lead').textContent).toBe('13')
    expect(getByTestId('role-lane-count-worker').textContent).toBe('13')
    expect(getByTestId('role-lane-count-reviewer').textContent).toBe('13')
    expect(getByTestId('role-lane-count-research').textContent).toBe('13')

    // Verify exact single primary action per status
    expect(getByTestId('subagent-primary-action-sub-bulk-1').textContent).toContain('Steer')
    expect(getByTestId('subagent-primary-action-sub-bulk-2').textContent).toContain('处理')
    expect(getByTestId('subagent-primary-action-sub-bulk-3').textContent).toContain('查看结果')
    expect(getByTestId('subagent-primary-action-sub-bulk-4').textContent).toContain('重新运行')
    expect(getByTestId('subagent-primary-action-sub-bulk-5').textContent).toContain('对账')

    // Unknown status MUST NOT expose retry or model-swap
    expect(getByTestId('subagent-primary-action-sub-bulk-5').getAttribute('data-action-kind')).toBe('reconcile')
    expect(queryByTestId('subagent-model-swap-sub-bulk-5')).toBeNull()

    // Non-destructive model-swap preserves prior node and records lineage
    window.history.replaceState(null, '', '/studio/agents?mode=mock')
    await act(async () => {
      const swapped = await subagentStore.modelSwapSubagent('sub-bulk-1', 'claude-opus-4', '需要更强推理')
      expect(swapped).not.toBeNull()
      expect(swapped?.previous_id).toBe('sub-bulk-1')
      expect(swapped?.previous_model).toBe('gpt-5-codex')
    })

    expect(subagentStore.getSnapshot().nodes.length).toBe(53)
  })

  it('requires explicit ConfirmDialog confirmation before destructive checkpoint rewind and stays Fail-Closed on live error', async () => {
    const rewindCalls: unknown[] = []
    subagentStore.setFetchImplForTests(async (url, init) => {
      const u = String(url)
      if (u.includes('/api/v1/mira/rewind')) {
        rewindCalls.push(JSON.parse(String(init?.body ?? '{}')))
        return new Response(
          JSON.stringify({ schema: 'lares.rewind.v1', ok: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ message: 'offline' }), { status: 503 })
    })

    subagentStore.seedForTests({
      checkpoints: [
        {
          checkpoint_ref: 'ckpt-009',
          run_ref: 'run-009',
          label: '关键检查点',
          branch: 'feat/reboot-m4-orch',
          created_at: new Date().toISOString(),
          files_changed: 4,
        },
      ],
    })

    const { getByTestId, queryByTestId } = render(
      <OrchestrationWorkspace autoLoad={false} />,
    )

    fireEvent.click(getByTestId('checkpoint-rewind-ckpt-009'))
    expect(getByTestId('confirm-dialog')).toBeTruthy()
    expect(rewindCalls.length).toBe(0)

    // Confirm destructive rewind
    const dialog = getByTestId('confirm-dialog')
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认 Rewind'),
    )
    expect(confirmBtn).toBeTruthy()
    await act(async () => {
      fireEvent.click(confirmBtn!)
    })

    await waitFor(() => {
      expect(rewindCalls.length).toBe(1)
    })
    expect(queryByTestId('confirm-dialog')).toBeNull()

    // Live error stays Fail-Closed (0 fake nodes)
    await act(async () => {
      await subagentStore.loadSubagents('sess-live')
    })
    expect(subagentStore.getSnapshot().nodes.length).toBe(0)
    expect(getByTestId('empty-live-state')).toBeTruthy()
  })

  it('exports standalone BtwSheet component cleanly', () => {
    const { getByTestId } = render(<BtwSheet open enableShortcut={false} />)
    expect(getByTestId('btw-sheet')).toBeTruthy()
  })
})
