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

/** Simulates user typing into a controlled input (jsdom needs both input + change, per repo convention). */
function typeInto(el: HTMLElement, value: string): void {
  fireEvent.input(el, { target: { value } })
  fireEvent.change(el, { target: { value } })
}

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

describe('Lane C Polish: Subagent Tree search / status filter / bulk expand-collapse', () => {
  const treeNodes: OrchestrationSubagent[] = [
    { id: 'sub-w-1', parent_session_id: 'sess-main', depth: 1, role: 'worker', runtime: 'codex', model: 'gpt-5-codex', workspace_mode: 'inherit', status: 'working', brief: '实现配额导出 CSV', tools_summary: ['edit_file', 'bun test'], elapsed_ms: 4200, tokens_used: 900 },
    { id: 'sub-w-2', parent_session_id: 'sess-main', depth: 1, role: 'worker', runtime: 'pi', model: 'auto', workspace_mode: 'worktree', worktree_branch: 'feat/quota-export', status: 'needs_you', brief: '确认导出字段', tools_summary: ['read_file'], elapsed_ms: 1500, tokens_used: 400 },
    { id: 'sub-r-1', parent_session_id: 'sess-main', depth: 1, role: 'reviewer', runtime: 'claude_code', model: 'claude-sonnet-4', workspace_mode: 'inherit', status: 'done', brief: '审阅 hex 门禁', tools_summary: ['read_file'], result_summary: '0 硬编码 hex', diff_stat: '+12 -3', elapsed_ms: 900, tokens_used: 300 },
    { id: 'sub-q-1', parent_session_id: 'sess-main', depth: 1, role: 'research', runtime: 'gemini', model: 'gemini-3-flash', workspace_mode: 'inherit', status: 'unknown', brief: '对账心跳', tools_summary: ['search_files'], elapsed_ms: 100, tokens_used: 50 },
  ]

  function renderTree() {
    subagentStore.seedForTests({ nodes: treeNodes })
    return render(<OrchestrationWorkspace autoLoad={false} />)
  }

  it('filters the tree by live search and by status pills with honest per-pill counts', () => {
    const { container, getByTestId } = renderTree()
    expect(container.querySelectorAll('[data-testid="subagent-node"]').length).toBe(4)

    expect(getByTestId('subagent-tree-status-count-all').textContent).toBe('4')
    expect(getByTestId('subagent-tree-status-count-working').textContent).toBe('1')
    expect(getByTestId('subagent-tree-status-count-needs_you').textContent).toBe('1')
    expect(getByTestId('subagent-tree-status-count-done').textContent).toBe('1')
    expect(getByTestId('subagent-tree-status-count-unknown').textContent).toBe('1')

    // Search by brief / model
    const search = getByTestId('subagent-tree-search') as HTMLInputElement
    typeInto(search, 'hex')
    expect(container.querySelectorAll('[data-testid="subagent-node"]').length).toBe(1)
    expect(getByTestId('subagent-node').getAttribute('data-node-id')).toBe('sub-r-1')

    typeInto(search, 'feat/quota-export')
    expect(container.querySelectorAll('[data-testid="subagent-node"]').length).toBe(1)
    expect(getByTestId('subagent-node').getAttribute('data-node-id')).toBe('sub-w-2')

    typeInto(search, '')

    // Status pill: Needs you
    fireEvent.click(getByTestId('subagent-tree-status-needs_you'))
    expect(container.querySelectorAll('[data-testid="subagent-node"]').length).toBe(1)
    expect(getByTestId('subagent-node').getAttribute('data-status')).toBe('needs_you')

    // Status pill: Unknown (reconcile-only) still exposes ONLY reconcile
    fireEvent.click(getByTestId('subagent-tree-status-unknown'))
    expect(container.querySelectorAll('[data-testid="subagent-node"]').length).toBe(1)
    expect(getByTestId('subagent-primary-action-sub-q-1').getAttribute('data-action-kind')).toBe('reconcile')

    // No match -> honest empty state
    typeInto(getByTestId('subagent-tree-search'), 'zzz-no-match')
    expect(container.querySelectorAll('[data-testid="subagent-node"]').length).toBe(0)
    expect(getByTestId('subagent-tree-filtered-empty')).toBeTruthy()
  })

  it('bulk collapses and expands every lane, and toggles a single lane independently', () => {
    const { getByTestId, queryByTestId } = renderTree()

    // All expanded by default
    for (const lane of ['lead', 'worker', 'reviewer', 'research']) {
      expect(getByTestId(`role-lane-${lane}`).getAttribute('data-collapsed')).toBe('false')
    }

    fireEvent.click(getByTestId('subagent-tree-collapse-all'))
    for (const lane of ['lead', 'worker', 'reviewer', 'research']) {
      expect(getByTestId(`role-lane-${lane}`).getAttribute('data-collapsed')).toBe('true')
    }
    // Collapsed lanes hide their nodes but keep the honest count
    expect(queryByTestId('subagent-node')).toBeNull()
    expect(getByTestId('role-lane-count-worker').textContent).toBe('2')

    // Single-lane toggle is independent of the bulk state
    fireEvent.click(getByTestId('role-lane-toggle-worker'))
    expect(getByTestId('role-lane-worker').getAttribute('data-collapsed')).toBe('false')
    expect(getByTestId('role-lane-reviewer').getAttribute('data-collapsed')).toBe('true')

    fireEvent.click(getByTestId('subagent-tree-expand-all'))
    for (const lane of ['lead', 'worker', 'reviewer', 'research']) {
      expect(getByTestId(`role-lane-${lane}`).getAttribute('data-collapsed')).toBe('false')
    }
  })
})

describe('Lane C Polish: Tool-trace detail with inline Steer', () => {
  it('opens the tool trace for a selected node, derives a deterministic trace, and sends an inline Steer', async () => {
    window.history.replaceState(null, '', '/studio/agents?mode=mock')
    const node: OrchestrationSubagent = {
      id: 'sub-trace-1',
      parent_session_id: 'sess-main',
      depth: 1,
      role: 'worker',
      runtime: 'codex',
      model: 'gpt-5-codex',
      workspace_mode: 'worktree',
      worktree_branch: 'feat/trace',
      status: 'working',
      brief: '实现工具轨迹',
      tools_summary: ['read_file', 'edit_file'],
      diff_stat: '+30 -4',
      elapsed_ms: 5200,
      tokens_used: 1200,
    }
    subagentStore.seedForTests({ nodes: [node] })
    const { getByTestId, queryByTestId } = render(<OrchestrationWorkspace autoLoad={false} />)

    expect(queryByTestId('subagent-tool-trace')).toBeNull()
    fireEvent.click(getByTestId('subagent-tool-trace-sub-trace-1'))

    const panel = getByTestId('subagent-tool-trace')
    expect(panel.getAttribute('data-node-id')).toBe('sub-trace-1')
    expect(subagentStore.getSnapshot().selectedNodeId).toBe('sub-trace-1')

    const entries = Array.from(panel.querySelectorAll('[data-testid="subagent-tool-trace-entry"]'))
    expect(entries.map((e) => e.getAttribute('data-tool'))).toEqual([
      'read_file',
      'edit_file',
      'diff',
      'elapsed',
    ])

    // Inline Steer: submit appends a steer note (mock) and the trace picks it up
    fireEvent.change(getByTestId('subagent-tool-trace-steer-input'), { target: { value: '优先补测试' } })
    fireEvent.click(getByTestId('subagent-tool-trace-steer-submit'))
    await waitFor(() => {
      expect(subagentStore.getSnapshot().nodes[0]?.steer_notes).toEqual(['优先补测试'])
    })
    await waitFor(() => {
      expect(getByTestId('subagent-tool-trace-feedback').textContent).toContain('已发送')
    })
    const after = Array.from(getByTestId('subagent-tool-trace').querySelectorAll('[data-testid="subagent-tool-trace-entry"]'))
    expect(after.map((e) => e.getAttribute('data-tool'))).toContain('steer')

    fireEvent.click(getByTestId('subagent-tool-trace-close'))
    expect(queryByTestId('subagent-tool-trace')).toBeNull()
  })

  it('keeps Steer Fail-Closed (disabled) for unknown/stale/lost nodes', () => {
    window.history.replaceState(null, '', '/studio/agents?mode=mock')
    subagentStore.seedForTests({
      nodes: [
        {
          id: 'sub-unk-1',
          parent_session_id: 'sess-main',
          depth: 1,
          role: 'research',
          runtime: 'gemini',
          model: 'gemini-3-flash',
          workspace_mode: 'inherit',
          status: 'unknown',
          brief: '状态未知',
          tools_summary: [],
          elapsed_ms: 0,
          tokens_used: 0,
        },
      ],
    })
    const { getByTestId } = render(<OrchestrationWorkspace autoLoad={false} />)
    fireEvent.click(getByTestId('subagent-tool-trace-sub-unk-1'))

    expect((getByTestId('subagent-tool-trace-steer-input') as HTMLInputElement).disabled).toBe(true)
    expect((getByTestId('subagent-tool-trace-steer-submit') as HTMLButtonElement).disabled).toBe(true)
    expect(getByTestId('subagent-tool-trace').textContent).toContain('仅对账')
  })
})

describe('Lane C Polish: Swarm message filter & interactive post (AGY/Kimi only)', () => {
  it('filters board messages by @mention / worker and posts a new message onto a live AGY board', async () => {
    window.history.replaceState(null, '', '/studio/agents?mode=mock')
    const { getByTestId, queryByTestId } = render(<OrchestrationWorkspace autoLoad={false} />)

    // Non-swarm runtime: no board, composer not rendered, post refused
    fireEvent.click(getByTestId('select-runtime-codex'))
    expect(queryByTestId('swarm-message-compose')).toBeNull()
    const refused = await subagentStore.postSwarmMessage('hello')
    expect(refused).toEqual({ ok: false, reason: 'unsupported_runtime' })

    // Switch to AGY and launch a mock board
    fireEvent.click(getByTestId('select-runtime-agy'))
    await act(async () => {
      await subagentStore.launchSwarm('agy', 'Polish 群集')
    })
    expect(getByTestId('swarm-active-board')).toBeTruthy()
    expect(getByTestId('swarm-message-list')).toBeTruthy()

    // Seed a couple of extra messages so the filter has material
    await act(async () => {
      await subagentStore.postSwarmMessage('@worker-1 请先跑测试', 'worker-1')
      await subagentStore.postSwarmMessage('全员注意：门禁变更', 'all')
    })
    const allCount = getByTestId('swarm-message-filter-count-all').textContent
    expect(Number(allCount)).toBe(3)

    // @mention filter keeps only messages that mention or target a member
    fireEvent.click(getByTestId('swarm-message-filter-mention'))
    const mentionMsgs = Array.from(document.querySelectorAll('[data-testid="swarm-message"]'))
    expect(mentionMsgs.length).toBe(1)
    expect(mentionMsgs[0]?.getAttribute('data-to')).toBe('worker-1')

    // worker filter: messages not strictly lead->lead
    fireEvent.click(getByTestId('swarm-message-filter-worker'))
    const workerMsgs = Array.from(document.querySelectorAll('[data-testid="swarm-message"]'))
    expect(workerMsgs.length).toBe(3)

    fireEvent.click(getByTestId('swarm-message-filter-all'))
    expect(document.querySelectorAll('[data-testid="swarm-message"]').length).toBe(3)

    // Interactive post through the composer
    fireEvent.change(getByTestId('swarm-message-input'), { target: { value: '请更新文档' } })
    fireEvent.change(getByTestId('swarm-message-to'), { target: { value: 'worker-1' } })
    fireEvent.submit(getByTestId('swarm-message-compose'))
    await waitFor(() => {
      expect(getByTestId('swarm-message-feedback').textContent).toContain('已发布')
    })
    expect(document.querySelectorAll('[data-testid="swarm-message"]').length).toBe(4)
    expect(subagentStore.getSnapshot().swarmBoard?.messages.at(-1)).toMatchObject({
      from: 'owner',
      to: 'worker-1',
      text: '请更新文档',
    })
    // Invariant: posting never pollutes the main transcript
    expect(subagentStore.getSnapshot().mainTranscript.length).toBe(0)

    // Switching to a non-swarm runtime removes the board and the composer
    fireEvent.click(getByTestId('select-runtime-pi'))
    expect(queryByTestId('swarm-message-compose')).toBeNull()
    const noBoard = await subagentStore.postSwarmMessage('hi')
    expect(noBoard).toEqual({ ok: false, reason: 'unsupported_runtime' })
  })
})

describe('Lane C Polish: /btw ring buffer (last 5)', () => {
  it('keeps only the 5 most recent ephemeral Q&As, supports 1-click re-open, and clears without touching main context', async () => {
    window.history.replaceState(null, '', '/studio/agents?mode=mock')
    const { getByTestId, queryByTestId, container } = render(
      <BtwSheet open enableShortcut={false} />,
    )

    for (let i = 1; i <= 7; i += 1) {
      await act(async () => {
        await subagentStore.askBtw(`问题 ${i}`)
      })
    }

    // Ring cap: 7 asked, only 5 retained, newest first
    const history = subagentStore.getSnapshot().btwHistory
    expect(history.length).toBe(5)
    expect(history.map((h) => h.question)).toEqual(['问题 7', '问题 6', '问题 5', '问题 4', '问题 3'])
    expect(getByTestId('btw-ring-occupancy').textContent).toContain('ring 5/5')
    expect(container.querySelectorAll('[data-testid^="btw-item-"]').length).toBe(5)
    // The oldest surviving entry is #3; #1 and #2 have evaporated
    expect(history.every((h) => h.pollutes_main_context === false)).toBe(true)

    // 1-click re-open refills the input with the question text
    const third = history[2]
    fireEvent.click(getByTestId(`btw-reopen-${third.btw_id}`))
    expect((getByTestId('btw-question-input') as HTMLInputElement).value).toBe('问题 5')

    // Clear wipes the ring
    fireEvent.click(getByTestId('btw-clear-history'))
    expect(subagentStore.getSnapshot().btwHistory.length).toBe(0)
    expect(queryByTestId('btw-clear-history')).toBeNull()
    expect(getByTestId('btw-ring-occupancy').textContent).toContain('ring 0/5')

    // Invariant: none of this touched main context
    expect(subagentStore.getSnapshot().mainTranscript.length).toBe(0)
    expect(subagentStore.getSnapshot().contextXRay.total_tokens).toBe(0)
  })
})

describe('Lane C Polish: /compact preview & Prompt Queue priority toggle / reorder', () => {
  it('previews /compact token savings and enqueues it as a high-priority prompt', async () => {
    subagentStore.seedForTests({
      contextXRay: {
        total_tokens: 100000,
        max_tokens: 200000,
        segments: [
          { label: '系统与规范上下文', tokens: 40000 },
          { label: '主会话转录', tokens: 40000 },
          { label: '工具输出摘要', tokens: 20000 },
        ],
      },
    })
    const { getByTestId, queryByTestId } = render(<OrchestrationWorkspace autoLoad={false} />)

    // Compactable = 60k; ~85% reclaimable = 51k; kept 49k => 25% of 200k
    expect(queryByTestId('context-xray-compact-preview')).toBeNull()
    expect(getByTestId('context-xray-compact-toggle').textContent).toContain('51,000')
    fireEvent.click(getByTestId('context-xray-compact-toggle'))

    expect(getByTestId('context-xray-compact-before').textContent).toBe('50%')
    expect(getByTestId('context-xray-compact-reclaim').textContent).toContain('−51,000')
    expect(getByTestId('context-xray-compact-after').textContent).toBe('25%')

    fireEvent.click(getByTestId('context-xray-run-compact'))
    const queue = subagentStore.getSnapshot().promptQueue
    expect(queue.length).toBe(1)
    expect(queue[0]).toMatchObject({ text: '/compact', priority: 'high' })
    expect(queryByTestId('context-xray-compact-preview')).toBeNull()
  })

  it('toggles a queued prompt priority in place and reorders with up/down without losing items', () => {
    subagentStore.enqueuePrompt('第一条', 'normal')
    subagentStore.enqueuePrompt('第二条', 'normal')
    subagentStore.enqueuePrompt('第三条', 'high')
    const { getByTestId, container } = render(<OrchestrationWorkspace autoLoad={false} />)

    const ids = subagentStore.getSnapshot().promptQueue.map((p) => p.id)
    const rowsBefore = Array.from(container.querySelectorAll('[data-testid="prompt-queue-item"]')).map((el) => el.textContent)
    expect(rowsBefore[0]).toContain('第一条')
    expect(rowsBefore[2]).toContain('高优')

    // Priority toggle: order unchanged, flag flips
    fireEvent.click(getByTestId(`prompt-queue-priority-${ids[0]}`))
    expect(subagentStore.getSnapshot().promptQueue.map((p) => [p.text, p.priority])).toEqual([
      ['第一条', 'high'],
      ['第二条', 'normal'],
      ['第三条', 'high'],
    ])
    const rowsAfterToggle = Array.from(container.querySelectorAll('[data-testid="prompt-queue-item"]'))
    expect(rowsAfterToggle[0]?.textContent).toContain('高优')

    // Reorder: move the 3rd item up twice -> it becomes the head
    const upBtns = () => Array.from(container.querySelectorAll('[aria-label="上移"]')) as HTMLButtonElement[]
    fireEvent.click(upBtns()[2])
    fireEvent.click(upBtns()[1])
    expect(subagentStore.getSnapshot().promptQueue.map((p) => p.text)).toEqual(['第三条', '第一条', '第二条'])
    expect(subagentStore.getSnapshot().promptQueue.length).toBe(3)
  })
})

