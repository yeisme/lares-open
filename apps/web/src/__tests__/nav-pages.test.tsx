/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AGENT_RUNTIME_IDS } from '@pa/contracts'
import { appStore } from '../app/app-store'
import {
  AgentsWorkspace,
  AssetsWorkspace,
  BotsWorkspace,
  ConnectorsWorkspace,
  DLP_SAMPLE_TEXT,
  InboxWorkspace,
  SystemWorkspace,
  buildSystemDiagnostic,
  countRedactions,
  exportDiagnosticJson,
  formatCountdown,
  redactOutbound,
  snoozeDeadline,
} from '../features/nav-pages'
import * as navPages from '../features/nav-pages'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/inbox',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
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
const { act, cleanup, fireEvent, render, waitFor, within } = await import('@testing-library/react')

const NOW = Date.parse('2026-12-11T10:00:00.000Z')

function useUrl(path: string) {
  window.history.replaceState(null, '', path)
}

beforeEach(() => {
  appStore.resetForTests()
  useUrl('/studio/inbox')
})

afterEach(() => {
  cleanup()
  appStore.resetForTests()
})

const ids = (container: HTMLElement, prefix: string): string[] =>
  Array.from(container.querySelectorAll(`[data-testid^="${prefix}-"]`)).map((el) =>
    (el.getAttribute('data-testid') as string).slice(prefix.length + 1),
  )

describe('nav-pages index', () => {
  it('exports all six workspaces and shared helpers', () => {
    for (const name of ['InboxWorkspace', 'BotsWorkspace', 'AgentsWorkspace', 'ConnectorsWorkspace', 'AssetsWorkspace', 'SystemWorkspace']) {
      expect(typeof (navPages as Record<string, unknown>)[name]).toBe('function')
    }
    expect(typeof navPages.redactOutbound).toBe('function')
    expect(typeof navPages.useMockMode).toBe('function')
    expect(navPages.DLP_SAMPLE_TEXT).toBe(DLP_SAMPLE_TEXT)
  })
})

describe('InboxWorkspace — attention triage', () => {
  it('renders tab counts and inline evidence preview for the selected item in mock mode', () => {
    useUrl('/studio/inbox?mode=mock')
    const { getByTestId, container } = render(<InboxWorkspace nowMs={NOW} />)

    expect(getByTestId('inbox-tab-all').textContent).toContain('7')
    expect(getByTestId('inbox-tab-approval').textContent).toContain('3')
    expect(getByTestId('inbox-tab-reconcile').textContent).toContain('2')
    expect(getByTestId('inbox-tab-notice').textContent).toContain('2')
    expect(container.querySelectorAll('[data-testid^="inbox-item-"]').length).toBe(7)

    expect(getByTestId('inbox-item-att-001').getAttribute('aria-selected')).toBe('true')
    expect(getByTestId('inbox-selected-title').textContent).toContain('部署 MyGo v0.6.3')
    const evidence = getByTestId('inbox-evidence-preview')
    expect(evidence.textContent).toContain('temp/integration-test-runs/run-20261211-07/summary.json')
    expect(evidence.querySelectorAll('[data-testid="inbox-evidence-line"]').length).toBe(3)
  })

  it('filters by tab and only exposes kind-appropriate 1-click actions', () => {
    useUrl('/studio/inbox?mode=mock')
    const { getByTestId, queryByTestId, container } = render(<InboxWorkspace nowMs={NOW} />)

    fireEvent.click(getByTestId('inbox-tab-approval'))
    expect(getByTestId('inbox-tab-approval').getAttribute('aria-selected')).toBe('true')
    expect(container.querySelectorAll('[data-testid^="inbox-item-"]').length).toBe(3)
    expect(queryByTestId('inbox-item-att-003')).toBeNull()
    expect(queryByTestId('inbox-reconcile-att-001')).toBeNull()
    expect(getByTestId('inbox-approve-att-001').textContent).toContain('批准')
    expect(getByTestId('inbox-reject-att-001').textContent).toContain('拒绝')

    fireEvent.click(getByTestId('inbox-tab-reconcile'))
    expect(getByTestId('inbox-reconcile-att-003').textContent).toContain('对账')
    expect(getByTestId('inbox-reconcile-att-003').textContent).not.toContain('重试')
    expect(queryByTestId('inbox-approve-att-003')).toBeNull()
  })

  it('approves, rejects and reconciles in one click, logging each action honestly', () => {
    useUrl('/studio/inbox?mode=mock')
    const { getByTestId, queryByTestId } = render(<InboxWorkspace nowMs={NOW} />)

    fireEvent.click(getByTestId('inbox-approve-att-001'))
    expect(queryByTestId('inbox-item-att-001')).toBeNull()
    expect(getByTestId('inbox-action-log').textContent).toContain('已批准：部署 MyGo v0.6.3')
    expect(getByTestId('inbox-tab-all').textContent).toContain('6')
    // Selection falls forward to the next visible item.
    expect(getByTestId('inbox-selected-title').textContent).toContain('删除工作区租约')

    fireEvent.click(getByTestId('inbox-reject-att-002'))
    expect(queryByTestId('inbox-item-att-002')).toBeNull()
    expect(getByTestId('inbox-action-log').textContent).toContain('已拒绝：删除工作区租约')

    fireEvent.click(getByTestId('inbox-reconcile-att-003'))
    expect(queryByTestId('inbox-item-att-003')).toBeNull()
    expect(getByTestId('inbox-action-log').textContent).toContain('已对账：子代理 sub-build-7')
    expect(getByTestId('inbox-tab-reconcile').textContent).toContain('1')
  })

  it('snoozes with presets (15m / 1h / 明日), hides the item, and can restore it', () => {
    useUrl('/studio/inbox?mode=mock')
    const { getByTestId, queryByTestId } = render(<InboxWorkspace nowMs={NOW} />)

    fireEvent.click(getByTestId('inbox-item-att-005'))
    expect(getByTestId('inbox-selected-title').textContent).toContain('Codex 5h 窗口')

    fireEvent.click(getByTestId('inbox-snooze-1h'))
    expect(queryByTestId('inbox-item-att-005')).toBeNull()
    expect(getByTestId('inbox-snoozed-count').textContent).toContain('已暂缓 1 条')
    expect(getByTestId('inbox-action-log').textContent).toMatch(/已暂缓至 \d{2}:\d{2}/)

    fireEvent.click(getByTestId('inbox-unsnooze-att-005'))
    expect(getByTestId('inbox-item-att-005')).toBeTruthy()
    expect(queryByTestId('inbox-snoozed-count')).toBeNull()

    fireEvent.click(getByTestId('inbox-item-att-006'))
    fireEvent.click(getByTestId('inbox-snooze-tomorrow'))
    expect(getByTestId('inbox-action-log').textContent).toContain('已暂缓至 09:00')
    expect(queryByTestId('inbox-item-att-006')).toBeNull()

    fireEvent.click(getByTestId('inbox-item-att-007'))
    fireEvent.click(getByTestId('inbox-snooze-15m'))
    expect(getByTestId('inbox-snoozed-count').textContent).toContain('已暂缓 2 条')
  })

  it('supports J / K keyboard navigation and ignores it while typing', () => {
    useUrl('/studio/inbox?mode=mock')
    const { getByTestId } = render(<InboxWorkspace nowMs={NOW} />)

    expect(getByTestId('inbox-item-att-001').getAttribute('aria-selected')).toBe('true')

    fireEvent.keyDown(window, { key: 'j' })
    expect(getByTestId('inbox-item-att-002').getAttribute('aria-selected')).toBe('true')
    expect(getByTestId('inbox-item-att-001').getAttribute('aria-selected')).toBe('false')
    expect(getByTestId('inbox-selected-title').textContent).toContain('删除工作区租约')

    fireEvent.keyDown(window, { key: 'J' })
    expect(getByTestId('inbox-item-att-003').getAttribute('aria-selected')).toBe('true')

    fireEvent.keyDown(window, { key: 'k' })
    fireEvent.keyDown(window, { key: 'k' })
    fireEvent.keyDown(window, { key: 'k' })
    // Clamped at the top.
    expect(getByTestId('inbox-item-att-001').getAttribute('aria-selected')).toBe('true')

    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'j' })
    expect(getByTestId('inbox-item-att-001').getAttribute('aria-selected')).toBe('true')
    input.remove()
  })

  it('is strictly Fail-Closed in live mode (no ?mode=mock): no fake items, no actions', () => {
    useUrl('/studio/inbox')
    const { getByTestId, queryByTestId, container } = render(<InboxWorkspace nowMs={NOW} />)

    expect(getByTestId('inbox-workspace').querySelector('[data-testid="empty-live-state"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid^="inbox-item-"]').length).toBe(0)
    expect(queryByTestId('inbox-tab-approval')).toBeNull()
    expect(queryByTestId('inbox-approve-att-001')).toBeNull()
    expect(getByTestId('inbox-workspace').textContent).toContain('Fail-Closed')
    expect(getByTestId('inbox-workspace').textContent).not.toContain('部署 MyGo')
  })
})

describe('BotsWorkspace — capability deck, recruitment, routines, memory', () => {
  it('renders 30+ bots with content-visibility: auto and role counts', () => {
    useUrl('/studio/bots?mode=mock')
    const { getByTestId, container } = render(<BotsWorkspace nowMs={NOW} />)

    const cards = container.querySelectorAll('[data-testid="bot-card"]')
    expect(cards.length).toBeGreaterThanOrEqual(30)
    expect(cards.length).toBe(34)
    for (const card of Array.from(cards)) {
      expect(card.getAttribute('data-content-visibility')).toBe('auto')
    }
    expect(navPages.contentVisibilityAuto).toEqual({ contentVisibility: 'auto', containIntrinsicSize: 'auto 112px' })
    expect(getByTestId('bot-role-all').textContent).toContain('34')
    expect(getByTestId('bot-role-reviewer').textContent).toContain('6')
  })

  it('searches by name / role / runtime and filters by role chips', () => {
    useUrl('/studio/bots?mode=mock')
    const { getByTestId, container, queryByTestId } = render(<BotsWorkspace nowMs={NOW} />)

    fireEvent.change(getByTestId('bot-search'), { target: { value: 'Atlas' } })
    let cards = container.querySelectorAll('[data-testid="bot-card"]')
    expect(cards.length).toBe(1)
    expect(cards[0]?.getAttribute('data-bot-id')).toBe('bot-01')

    fireEvent.change(getByTestId('bot-search'), { target: { value: '审阅把关' } })
    expect(container.querySelectorAll('[data-testid="bot-card"]').length).toBe(6)

    fireEvent.change(getByTestId('bot-search'), { target: { value: '' } })
    fireEvent.click(getByTestId('bot-role-reviewer'))
    expect(getByTestId('bot-role-reviewer').getAttribute('aria-pressed')).toBe('true')
    cards = container.querySelectorAll('[data-testid="bot-card"]')
    expect(cards.length).toBe(6)
    for (const card of Array.from(cards)) expect(card.getAttribute('data-bot-role')).toBe('reviewer')

    fireEvent.change(getByTestId('bot-search'), { target: { value: 'zzz-no-such-bot' } })
    expect(queryByTestId('bot-deck-empty')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="bot-card"]').length).toBe(0)
  })

  it('recruits via the modal form with validation (name, role, runtime, workspace mode)', () => {
    useUrl('/studio/bots?mode=mock')
    const { getByTestId, queryByTestId, container } = render(<BotsWorkspace nowMs={NOW} />)

    expect(queryByTestId('recruit-dialog')).toBeNull()
    fireEvent.click(getByTestId('recruit-open-btn'))
    const dialog = getByTestId('recruit-dialog')
    expect(dialog.getAttribute('role')).toBe('dialog')

    // Empty name is rejected; nothing is created.
    fireEvent.click(getByTestId('recruit-submit'))
    expect(getByTestId('recruit-name-error')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="bot-card"]').length).toBe(34)
    expect(queryByTestId('recruit-dialog')).toBeTruthy()

    fireEvent.change(getByTestId('recruit-name'), { target: { value: 'Polaris' } })
    expect(queryByTestId('recruit-name-error')).toBeNull()
    fireEvent.change(getByTestId('recruit-role'), { target: { value: 'researcher' } })
    fireEvent.change(getByTestId('recruit-runtime'), { target: { value: 'kimi' } })
    fireEvent.click(getByTestId('recruit-mode-sandbox'))
    fireEvent.click(getByTestId('recruit-submit'))

    expect(queryByTestId('recruit-dialog')).toBeNull()
    const cards = container.querySelectorAll('[data-testid="bot-card"]')
    expect(cards.length).toBe(35)
    const first = cards[0] as HTMLElement
    expect(first.getAttribute('data-bot-id')).toBe('bot-35')
    expect(first.textContent).toContain('Polaris')
    expect(first.textContent).toContain('资料研究')
    expect(first.textContent).toContain('kimi')
    expect(first.textContent).toContain('沙箱')
    expect(first.textContent).toContain('待命')
    expect(getByTestId('bots-action-log').textContent).toContain('已招募 Bot「Polaris」')
  })

  it('quick-launches a recruited Bot directly into the working state', () => {
    useUrl('/studio/bots?mode=mock')
    const { getByTestId, container } = render(<BotsWorkspace nowMs={NOW} />)

    fireEvent.click(getByTestId('recruit-open-btn'))
    fireEvent.change(getByTestId('recruit-name'), { target: { value: 'Quasar' } })
    fireEvent.click(getByTestId('recruit-submit-launch'))

    const first = container.querySelector('[data-testid="bot-card"]') as HTMLElement
    expect(first.textContent).toContain('Quasar')
    expect(first.textContent).toContain('工作中')
    expect(first.textContent).toContain('正在启动首个任务')
    expect(getByTestId('bots-action-log').textContent).toContain('已招募并启动')
  })

  it('toggles routines and shows a live next-run countdown (paused when disabled)', () => {
    useUrl('/studio/bots?mode=mock')
    const { getByTestId } = render(<BotsWorkspace nowMs={NOW} />)

    expect(getByTestId('routine-countdown-rt-01').textContent).toBe('30m')
    expect(getByTestId('routine-countdown-rt-03').textContent).toBe('17h 0m')
    expect(getByTestId('routine-countdown-rt-04').textContent).toBe('8h 0m')
    expect(getByTestId('routine-countdown-rt-05').textContent).toBe('已暂停')
    expect(getByTestId('routine-toggle-rt-05').getAttribute('aria-checked')).toBe('false')

    fireEvent.click(getByTestId('routine-toggle-rt-05'))
    expect(getByTestId('routine-toggle-rt-05').getAttribute('aria-checked')).toBe('true')
    expect(getByTestId('routine-card-rt-05').getAttribute('data-enabled')).toBe('true')
    expect(getByTestId('routine-countdown-rt-05').textContent).not.toBe('已暂停')
    expect(getByTestId('bots-action-log').textContent).toContain('已启用例程「资产库去重')

    fireEvent.click(getByTestId('routine-toggle-rt-01'))
    expect(getByTestId('routine-toggle-rt-01').getAttribute('aria-checked')).toBe('false')
    expect(getByTestId('routine-countdown-rt-01').textContent).toBe('已暂停')
    expect(getByTestId('bots-action-log').textContent).toContain('已暂停例程「工作区卫生巡检」')
  })

  it('shows memory source traces and requires destructive confirmation before delete', () => {
    useUrl('/studio/bots?mode=mock')
    const { getByTestId, queryByTestId } = render(<BotsWorkspace nowMs={NOW} />)

    expect(getByTestId('memory-source-mem-02').textContent).toContain('会话转录')
    expect(getByTestId('memory-source-mem-02').textContent).toContain('sess-main')
    expect(getByTestId('memory-source-mem-01').textContent).toContain('工作区文件')
    expect(queryByTestId('memory-entry-mem-05')).toBeNull()

    fireEvent.change(getByTestId('memory-bot-select'), { target: { value: 'bot-08' } })
    expect(getByTestId('memory-entry-mem-05')).toBeTruthy()
    expect(queryByTestId('memory-entry-mem-01')).toBeNull()

    fireEvent.click(getByTestId('memory-delete-mem-06'))
    const dialog = getByTestId('confirm-dialog')
    expect(dialog).toBeTruthy()
    expect(getByTestId('memory-entry-mem-06')).toBeTruthy()
    expect(dialog.textContent).toContain('docs/legacy/preview-origin.md')

    fireEvent.click(within(dialog).getByText('取消'))
    expect(queryByTestId('confirm-dialog')).toBeNull()
    expect(getByTestId('memory-entry-mem-06')).toBeTruthy()

    fireEvent.click(getByTestId('memory-delete-mem-06'))
    fireEvent.click(within(getByTestId('confirm-dialog')).getByText('删除'))
    expect(queryByTestId('confirm-dialog')).toBeNull()
    expect(queryByTestId('memory-entry-mem-06')).toBeNull()
    expect(getByTestId('bots-action-log').textContent).toContain('已删除记忆')
  })

  it('is strictly Fail-Closed in live mode', () => {
    useUrl('/studio/bots')
    const { getByTestId, queryByTestId, container } = render(<BotsWorkspace nowMs={NOW} />)

    expect(getByTestId('bots-workspace').querySelector('[data-testid="empty-live-state"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="bot-card"]').length).toBe(0)
    expect(queryByTestId('recruit-open-btn')).toBeNull()
    expect(queryByTestId('routine-card-rt-01')).toBeNull()
    expect(queryByTestId('memory-entry-mem-01')).toBeNull()
  })
})

describe('AgentsWorkspace — unified multi-agent overview', () => {
  it('summarizes Herdr sessions, the subagent tree (depth ≤ 2) and honest Swarm capability', () => {
    useUrl('/studio/agents?mode=mock')
    const { getByTestId, container } = render(<AgentsWorkspace />)

    for (const id of ['sess-main', 'sess-quota', 'sess-docs', 'sess-gpu', 'sess-media']) {
      expect(getByTestId(`herdr-session-${id}`)).toBeTruthy()
    }
    expect(getByTestId('herdr-sessions-card').textContent).toContain('5 个会话')
    expect(getByTestId('herdr-sessions-card').textContent).toContain('2 运行中')

    expect(getByTestId('subagent-count-total').textContent).toBe('12')
    expect(getByTestId('subagent-count-working').textContent).toBe('5')
    expect(getByTestId('subagent-count-needs_you').textContent).toBe('2')
    expect(getByTestId('subagent-count-done').textContent).toBe('4')
    expect(getByTestId('subagent-count-unknown').textContent).toBe('1')
    expect(getByTestId('subagent-summary-card').textContent).toContain('depth ≤ 2')

    expect(ids(container, 'swarm-runtime')).toEqual([...AGENT_RUNTIME_IDS])
    expect(getByTestId('swarm-runtime-agy').getAttribute('data-swarm-capable')).toBe('true')
    expect(getByTestId('swarm-runtime-kimi').getAttribute('data-swarm-capable')).toBe('true')
    for (const rt of ['claude_code', 'codex', 'pi', 'gemini', 'ollama']) {
      expect(getByTestId(`swarm-runtime-${rt}`).getAttribute('data-swarm-capable')).toBe('false')
      expect(getByTestId(`swarm-runtime-${rt}`).textContent).toContain('子代理树')
    }
  })

  it('quick-navigates to tool-herdr / tool-swarm / tool-quota', () => {
    useUrl('/studio/agents?mode=mock')
    const { getByTestId } = render(<AgentsWorkspace />)

    fireEvent.click(getByTestId('agents-quicknav-herdr'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'herdr' })
    fireEvent.click(getByTestId('agents-quicknav-swarm'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'swarm' })
    fireEvent.click(getByTestId('agents-quicknav-quota'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'quota' })
  })

  it('is Fail-Closed in live mode but keeps real navigation and shows unknown instead of fake counts', () => {
    useUrl('/studio/agents')
    const { getByTestId, queryByTestId } = render(<AgentsWorkspace />)

    expect(getByTestId('agents-workspace').querySelector('[data-testid="empty-live-state"]')).toBeTruthy()
    expect(queryByTestId('herdr-sessions-card')).toBeNull()
    expect(queryByTestId('swarm-card')).toBeNull()
    expect(queryByTestId('subagent-count-total')).toBeNull()
    expect(queryByTestId('unknown-state')).toBeTruthy()
    expect(getByTestId('agents-quicknav-herdr')).toBeTruthy()
  })
})

describe('ConnectorsWorkspace — MCP hub + BYOK runtime profiles', () => {
  it('lists the 6 MCP servers and completes a 1-click test ping with latency', async () => {
    useUrl('/studio/connectors?mode=mock')
    const { getByTestId, container } = render(<ConnectorsWorkspace pingDelayMs={50} />)

    expect(ids(container, 'mcp-server').sort()).toEqual(['cloudflare', 'editroom', 'eikona', 'gitea', 'scaena', 'sonora'])
    expect(getByTestId('mcp-server-cloudflare').getAttribute('data-health')).toBe('unknown')
    expect(getByTestId('mcp-latency-cloudflare').textContent).toBe('—')
    expect(getByTestId('mcp-server-scaena').getAttribute('data-health')).toBe('degraded')

    fireEvent.click(getByTestId('mcp-ping-cloudflare'))
    expect(getByTestId('mcp-ping-cloudflare').hasAttribute('disabled')).toBe(true)
    expect(getByTestId('mcp-ping-cloudflare').textContent).toContain('Ping 中')

    await waitFor(() => {
      expect(getByTestId('mcp-server-cloudflare').getAttribute('data-health')).toBe('ok')
    })
    expect(getByTestId('mcp-latency-cloudflare').textContent).toMatch(/^\d+ ms$/)
    expect(getByTestId('mcp-ping-cloudflare').hasAttribute('disabled')).toBe(false)
  })

  it('inspects the 7 BYOK Local ACP / CLI runtime profiles in AGENT_RUNTIME_IDS order with ScreenShareMask', () => {
    useUrl('/studio/connectors?mode=mock')
    const { getByTestId, container } = render(<ConnectorsWorkspace />)

    expect(ids(container, 'acp-profile')).toEqual([...AGENT_RUNTIME_IDS])
    expect(getByTestId('acp-detail').textContent).toContain('agy')
    expect(getByTestId('acp-credential-preview').textContent).toContain('owner@yeisme')
    expect(getByTestId('acp-credential-preview').querySelector('[data-masked]')?.getAttribute('data-masked')).toBe('false')

    fireEvent.click(getByTestId('acp-profile-ollama'))
    expect(getByTestId('acp-profile-ollama').getAttribute('aria-pressed')).toBe('true')
    expect(getByTestId('acp-detail').textContent).toContain('ollama')
    expect(getByTestId('acp-detail').textContent).toContain('未知')

    fireEvent.click(getByTestId('acp-profile-gemini'))
    expect(getByTestId('acp-detail').textContent).toContain('待配置')

    fireEvent.click(getByTestId('acp-profile-agy'))
    act(() => {
      appStore.toggleScreenShareMask()
    })
    expect(getByTestId('acp-credential-preview').querySelector('[data-masked]')?.getAttribute('data-masked')).toBe('true')
    expect(getByTestId('acp-credential-preview').textContent).toContain('••••••••••••')
    expect(getByTestId('acp-credential-preview').textContent).not.toContain('owner@yeisme')
  })

  it('is strictly Fail-Closed in live mode', () => {
    useUrl('/studio/connectors')
    const { getByTestId, queryByTestId } = render(<ConnectorsWorkspace />)

    expect(getByTestId('connectors-workspace').querySelector('[data-testid="empty-live-state"]')).toBeTruthy()
    expect(queryByTestId('mcp-hub-card')).toBeNull()
    expect(queryByTestId('mcp-ping-eikona')).toBeNull()
    expect(queryByTestId('acp-inspector-card')).toBeNull()
  })
})

describe('AssetsWorkspace — read-only asset & evidence vault', () => {
  it('filters by category and tags, searches, and reports counts', () => {
    useUrl('/studio/assets?mode=mock')
    const { getByTestId, container } = render(<AssetsWorkspace />)

    expect(container.querySelectorAll('[data-testid^="asset-entry-"]').length).toBe(18)
    expect(getByTestId('asset-count').textContent).toBe('18 / 18')

    fireEvent.click(getByTestId('asset-category-evidence'))
    expect(getByTestId('asset-count').textContent).toBe('4 / 18')
    expect(getByTestId('asset-entry-a-01').textContent).toContain('passed')
    expect(getByTestId('asset-entry-a-03').textContent).toContain('failed')

    fireEvent.click(getByTestId('asset-category-all'))
    fireEvent.click(getByTestId('asset-tag-fleet'))
    expect(getByTestId('asset-tag-fleet').getAttribute('aria-pressed')).toBe('true')
    expect(getByTestId('asset-count').textContent).toBe('4 / 18')

    fireEvent.change(getByTestId('asset-search'), { target: { value: 'summary.json' } })
    expect(getByTestId('asset-count').textContent).toBe('1 / 18')

    fireEvent.click(getByTestId('asset-tag-fleet'))
    fireEvent.change(getByTestId('asset-search'), { target: { value: 'summary.json' } })
    expect(getByTestId('asset-count').textContent).toBe('3 / 18')

    fireEvent.click(getByTestId('asset-category-doc'))
    fireEvent.change(getByTestId('asset-search'), { target: { value: 'prd' } })
    expect(getByTestId('asset-count').textContent).toBe('2 / 18')
    expect(getByTestId('asset-entry-a-11')).toBeTruthy()
    expect(getByTestId('asset-entry-a-18')).toBeTruthy()

    fireEvent.change(getByTestId('asset-search'), { target: { value: 'no-such-asset' } })
    expect(getByTestId('asset-empty')).toBeTruthy()
  })

  it('quick-opens tool-studio / tool-media from the header and per-entry buttons', () => {
    useUrl('/studio/assets?mode=mock')
    const { getByTestId } = render(<AssetsWorkspace />)

    fireEvent.click(getByTestId('asset-quicknav-studio'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'studio' })
    fireEvent.click(getByTestId('asset-quicknav-media'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'media' })
    fireEvent.click(getByTestId('asset-open-a-10'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'studio' })
    fireEvent.click(getByTestId('asset-open-a-16'))
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'media' })
  })

  it('is Fail-Closed in live mode but keeps real quick-open navigation', () => {
    useUrl('/studio/assets')
    const { getByTestId, container } = render(<AssetsWorkspace />)

    expect(getByTestId('assets-workspace').querySelector('[data-testid="empty-live-state"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid^="asset-entry-"]').length).toBe(0)
    expect(getByTestId('asset-quicknav-studio')).toBeTruthy()
    expect(getByTestId('asset-quicknav-media')).toBeTruthy()
  })
})

describe('SystemWorkspace — diagnostics, redacted export, DLP tester', () => {
  it('shows mock diagnostics and a verified zero-port checklist only in mock mode', () => {
    useUrl('/studio/system?mode=mock')
    const { getByTestId, queryByTestId } = render(<SystemWorkspace nowMs={NOW} connectCount={3} />)

    expect(getByTestId('db-diag').textContent).toContain('PGlite')
    expect(getByTestId('db-diag').textContent).toContain('12')
    expect(getByTestId('sse-last-seq').textContent).toBe('0')
    expect(getByTestId('sse-reconnects').textContent).toBe('2')
    for (const id of ['zero-port', 'loopback-only', 'origin-isolation', 'dlp-on-export']) {
      expect(getByTestId(`security-item-${id}`).getAttribute('data-verified')).toBe('true')
    }
    expect(getByTestId('security-item-zero-port').textContent).toContain('0 listeners')
    expect(queryByTestId('system-fail-closed')).toBeNull()
  })

  it('exports a diagnostic JSON that is redacted before leaving the page', () => {
    useUrl('/studio/system?mode=mock')
    const downloads: Array<{ filename: string; contents: string }> = []
    const { getByTestId, queryByTestId } = render(
      <SystemWorkspace nowMs={NOW} connectCount={3} onDownload={(filename, contents) => downloads.push({ filename, contents })} />,
    )

    expect(queryByTestId('diagnostic-export-preview')).toBeNull()
    fireEvent.click(getByTestId('diag-export-btn'))

    const preview = getByTestId('diagnostic-export-preview').textContent ?? ''
    expect(preview).toContain('"mode": "mock"')
    expect(preview).toContain('"verified": true')
    expect(preview).toContain('[REDACTED_PATH]')
    expect(preview).not.toContain('/Users/example')
    expect(preview).toContain('"reconnects": 2')
    expect(getByTestId('diag-export-summary').textContent).toContain('已脱敏')
    // The downloaded artifact is the same redacted text — never the raw snapshot.
    expect(downloads.length).toBe(1)
    expect(downloads[0]?.filename).toMatch(/^lares-system-diag-\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.json$/)
    expect(downloads[0]?.contents).toBe(preview)
    expect(downloads[0]?.contents).not.toContain('/Users/example')
  })

  it('runs the interactive Outbound DLP Redaction Tester even in live mode (pure local transform)', () => {
    useUrl('/studio/system')
    const downloads: string[] = []
    const { getByTestId, queryByTestId } = render(
      <SystemWorkspace nowMs={NOW} connectCount={1} onDownload={(_filename, contents) => downloads.push(contents)} />,
    )

    // Live mode: honest unknowns, no fabricated DB status, checklist is a policy baseline.
    expect(getByTestId('system-fail-closed')).toBeTruthy()
    expect(queryByTestId('db-diag')).toBeNull()
    expect(getByTestId('unknown-state')).toBeTruthy()
    expect(getByTestId('security-item-zero-port').getAttribute('data-verified')).toBe('unknown')
    expect(getByTestId('security-item-zero-port').textContent).toContain('未实测')
    expect(getByTestId('sse-reconnects').textContent).toBe('0')

    // The tester itself is not fake data — it is a real client-side redaction pass.
    expect(getByTestId('dlp-output').textContent).toBe('—')
    expect(getByTestId('dlp-hit-count').textContent).toContain('0 处替换')

    fireEvent.change(getByTestId('dlp-input'), {
      target: { value: 'api_key=REPLACE_ME_EXAMPLE_KEY\n这段普通文本应当原样保留：quota 未知不归零。' },
    })
    const out = getByTestId('dlp-output').textContent ?? ''
    expect(out).toContain('api_key=[REDACTED]')
    expect(out).not.toContain('REPLACE_ME_EXAMPLE_KEY')
    expect(out).toContain('quota 未知不归零')
    expect(getByTestId('dlp-hit-count').textContent).toContain('1 处替换')

    fireEvent.click(getByTestId('dlp-sample-btn'))
    expect((getByTestId('dlp-input') as HTMLTextAreaElement).value).toBe(DLP_SAMPLE_TEXT)
    const sampleOut = getByTestId('dlp-output').textContent ?? ''
    expect(sampleOut).toContain('Bearer [REDACTED]')
    expect(sampleOut).toContain('[REDACTED_PATH]')
    expect(sampleOut).toContain('quota 未知不归零')
    expect(getByTestId('dlp-hit-count').textContent).toContain('4 处替换')

    fireEvent.click(getByTestId('dlp-clear-btn'))
    expect(getByTestId('dlp-output').textContent).toBe('—')

    fireEvent.click(getByTestId('diag-export-btn'))
    const live = getByTestId('diagnostic-export-preview').textContent ?? ''
    expect(live).toContain('"mode": "live"')
    expect(live).toContain('"verified": null')
    expect(live).toContain('"status": "unknown"')
    expect(live).not.toContain('PGlite')
    expect(downloads.length).toBe(1)
    expect(downloads[0]).toBe(live)
  })

  it('redacts host paths and tokens through the shared contracts sanitizer (pure functions)', () => {
    expect(redactOutbound('hello world')).toBe('hello world')
    expect(redactOutbound('Bearer REPLACE_ME_EXAMPLE_TOKEN_1234567890')).toBe('Bearer [REDACTED]')
    expect(redactOutbound('path /Users/example/lares/x')).toContain('[REDACTED_PATH]')
    expect(countRedactions('a', '[REDACTED] b [REDACTED_PATH]')).toBe(2)

    const diag = buildSystemDiagnostic({
      mock: false,
      nowMs: NOW,
      lastSeq: 4821,
      connectionState: 'synced',
      connectCount: 4,
      bootstrap: {
        schema: 'lares.mira_bootstrap.v1',
        generated_at: new Date(NOW).toISOString(),
        workspace_root: '/Users/example/lares',
        is_repository: true,
        git_summary: {},
        quota: { schema: 'lares.agent_quota.v1', generated_at: new Date(NOW).toISOString(), items: [] },
        ssh_hosts: [],
        subagents: { total_sessions: 3, working: 1, tree: [] },
        swarm_supported_runtimes: ['agy', 'kimi'],
        worktree_leases: 1,
      },
    })
    expect(diag.sse.reconnects).toBe(3)
    expect(diag.workspace_root).toBe('/Users/example/lares')
    const json = exportDiagnosticJson(diag)
    expect(json).not.toContain('/Users/example')
    expect(json).toContain('[REDACTED_PATH]')
    expect(json).toContain('"last_seq": 4821')
  })

  it('formats countdowns and snooze deadlines deterministically', () => {
    expect(formatCountdown(null, NOW)).toBe('—')
    expect(formatCountdown('2026-12-11T10:00:00.000Z', NOW)).toBe('待触发')
    expect(formatCountdown('2026-12-11T10:30:00.000Z', NOW)).toBe('30m')
    expect(formatCountdown('2026-12-11T13:05:00.000Z', NOW)).toBe('3h 5m')
    expect(formatCountdown('2026-12-13T10:00:00.000Z', NOW)).toBe('2d 0h')

    expect(Date.parse(snoozeDeadline('15m', NOW)) - NOW).toBe(15 * 60_000)
    expect(Date.parse(snoozeDeadline('1h', NOW)) - NOW).toBe(60 * 60_000)
    const tomorrow = new Date(snoozeDeadline('tomorrow', NOW))
    expect(tomorrow.getHours()).toBe(9)
    expect(tomorrow.getMinutes()).toBe(0)
    expect(tomorrow.getTime()).toBeGreaterThan(NOW)
  })
})
