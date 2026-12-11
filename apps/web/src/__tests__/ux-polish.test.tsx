/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { JSDOM } from 'jsdom'
import type { RuntimeNotification } from '../features/ux-polish'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/herdr',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.Element = dom.window.Element
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  globalThis.HTMLButtonElement = dom.window.HTMLButtonElement
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
  globalThis.Node = dom.window.Node
  globalThis.EventTarget = dom.window.EventTarget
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

const { cleanup, fireEvent, render, within } = await import('@testing-library/react')
const {
  A11Y_PREFS_STORAGE_KEY,
  AccessibilityAuditBadge,
  ClipboardHistoryRing,
  ContextBudgetMeter,
  FocusModeController,
  KeyboardChordTrainer,
  MarkdownExportMenu,
  NotificationCenterPopover,
  QuickJumpBreadcrumbs,
  QuickScratchpadDrawer,
  ReleaseNotesChangelog,
  SCRATCHPAD_STORAGE_KEY,
  SplitDiffViewer,
  StudioEnhanceBar,
  WORKSPACE_PRESETS_STORAGE_KEY,
  WorkspacePresetSwitcher,
  buildPrSnippet,
  clipboardRingStore,
  computeWordDiff,
  formatKeyChord,
  renderStandaloneHtml,
} = await import('../features/ux-polish')

beforeEach(() => {
  window.localStorage.clear()
  clipboardRingStore.resetForTests()
  document.documentElement.removeAttribute('data-focus-mode')
  document.documentElement.removeAttribute('data-ui-scale')
  document.documentElement.removeAttribute('data-high-contrast-focus')
  document.documentElement.removeAttribute('data-reduced-motion')
})

afterEach(() => {
  cleanup()
})

describe('Feature 1: WorkspacePresetSwitcher', () => {
  it('renders 4 default presets, saves a new preset, applies, and deletes it with localStorage persistence', () => {
    const ui = within(document.body)
    const onApply = mock(() => {})
    render(
      <WorkspacePresetSwitcher
        currentLayout={{ sidebarOpen: false, inspectorOpen: true, density: 'comfortable', activePanel: 'docs' }}
        onApplyPreset={onApply}
      />,
    )

    fireEvent.click(ui.getByRole('button', { name: '工作区布局预设' }))
    expect(ui.getAllByText('代码审阅').length).toBeGreaterThanOrEqual(1)
    expect(ui.getByText('Swarm 编排')).toBeTruthy()
    expect(ui.getByText('媒体剪辑')).toBeTruthy()
    expect(ui.getByText('专注写作')).toBeTruthy()

    const input = ui.getByLabelText('新预设名称')
    fireEvent.change(input, { target: { value: '自定义布局A' } })
    fireEvent.click(ui.getByRole('button', { name: '保存当前布局预设' }))

    expect(onApply).toHaveBeenCalledTimes(1)
    const stored = JSON.parse(window.localStorage.getItem(WORKSPACE_PRESETS_STORAGE_KEY) ?? '[]')
    expect(stored.some((p: { name: string }) => p.name === '自定义布局A')).toBe(true)

    fireEvent.click(ui.getByRole('button', { name: '删除预设 自定义布局A' }))
    const afterDelete = JSON.parse(window.localStorage.getItem(WORKSPACE_PRESETS_STORAGE_KEY) ?? '[]')
    expect(afterDelete.some((p: { name: string }) => p.name === '自定义布局A')).toBe(false)
  })
})

describe('Feature 2: SplitDiffViewer', () => {
  it('toggles between Split and Unified modes, highlights word diffs, expands collapsed hunks, and copies line numbers', () => {
    const ui = within(document.body)
    const oldLines = [
      'line 1',
      'line 2',
      'line 3',
      'line 4',
      'line 5',
      'line 6',
      'line 7',
      'line 8',
      'const status = "pending"',
    ].join('\n')
    const newLines = [
      'line 1',
      'line 2',
      'line 3',
      'line 4',
      'line 5',
      'line 6',
      'line 7',
      'line 8',
      'const status = "done"',
    ].join('\n')

    const wordDiff = computeWordDiff('const status = "pending"', 'const status = "done"')
    expect(wordDiff.left.some((s) => s.type === 'remove' && s.text === 'pending')).toBe(true)
    expect(wordDiff.right.some((s) => s.type === 'add' && s.text === 'done')).toBe(true)

    const onCopyLine = mock(() => {})
    render(
      <SplitDiffViewer
        oldText={oldLines}
        newText={newLines}
        filePath="apps/web/demo.ts"
        collapseContextThreshold={5}
        onCopyLine={onCopyLine}
      />,
    )

    // Collapsed hunk button visible
    const expandBtn = ui.getByRole('button', { name: /展开 \d+ 行未变更上下文/ })
    fireEvent.click(expandBtn)
    expect(ui.getByRole('button', { name: '折叠上下文' })).toBeTruthy()

    // Line number 1-click copy
    fireEvent.click(ui.getByRole('button', { name: '复制行号 R9' }))
    expect(onCopyLine).toHaveBeenCalledWith('apps/web/demo.ts:9')
    expect(clipboardRingStore.getItems()[0]?.text).toBe('apps/web/demo.ts:9')

    // Switch to Unified mode
    fireEvent.click(ui.getByRole('button', { name: '统一' }))
    expect(ui.getByRole('button', { name: '统一' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('Feature 3: MarkdownExportMenu', () => {
  it('exports .md, standalone HTML without hex colors, and PR snippet with frontmatter toggle', () => {
    const ui = within(document.body)
    const onExport = mock(() => {})
    render(
      <MarkdownExportMenu
        title="架构评审纪要"
        content="## 结论\n通过门禁"
        metadata={{ author: 'yeisme' }}
        onExport={onExport}
      />,
    )

    fireEvent.click(ui.getByRole('button', { name: '导出 Markdown 菜单' }))
    fireEvent.click(ui.getByRole('button', { name: /下载 Markdown/ }))
    expect(onExport).toHaveBeenCalledTimes(1)
    const mdCall = onExport.mock.calls[0] as unknown as [string, string]
    expect(mdCall[0]).toBe('md')
    expect(mdCall[1]).toContain('title: "架构评审纪要"')

    // Toggle frontmatter off
    const checkbox = ui.getByRole('checkbox')
    fireEvent.click(checkbox)
    fireEvent.click(ui.getByRole('button', { name: /复制为 PR 摘要片段/ }))
    const prCall = onExport.mock.calls[1] as unknown as [string, string]
    expect(prCall[0]).toBe('pr')
    expect(prCall[1]).not.toContain('exported_at:')

    const html = renderStandaloneHtml('Demo', 'Hello')
    expect(html).toContain('<!doctype html>')
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const snippet = buildPrSnippet('PR Title', 'Body')
    expect(snippet).toContain('<details>')
  })
})

describe('Feature 4: KeyboardChordTrainer', () => {
  it('formats key chords and displays HUD overlay when enabled', () => {
    const ui = within(document.body)
    expect(formatKeyChord({ key: 'k', metaKey: true })).toBe('⌘K')
    expect(formatKeyChord({ key: '/', metaKey: true })).toBe('⌘/')
    expect(formatKeyChord({ key: 'Escape' })).toBe('Esc')
    expect(formatKeyChord({ key: 'a' })).toBeNull()

    render(<KeyboardChordTrainer fadeAfterMs={5000} />)
    fireEvent.click(ui.getByRole('button', { name: '按键提示 HUD' }))

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(ui.getByText('⌘K')).toBeTruthy()
  })
})

describe('Feature 5: FocusModeController', () => {
  it('toggles data-focus-mode on documentElement via button and Cmd+Shift+Z shortcut', () => {
    const ui = within(document.body)
    render(<FocusModeController />)

    const toggleBtn = ui.getByRole('button', { name: '进入专注模式' })
    fireEvent.click(toggleBtn)
    expect(document.documentElement.getAttribute('data-focus-mode')).toBe('true')
    expect(ui.getByText('专注模式已开启')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true })
    expect(document.documentElement.getAttribute('data-focus-mode')).toBeNull()
  })
})

describe('Feature 6: QuickScratchpadDrawer', () => {
  it('auto-saves to localStorage, counts metrics, confirms clear, and promotes to doc studio', () => {
    const ui = within(document.body)
    const onPromote = mock(() => {})
    render(<QuickScratchpadDrawer onPromoteToDoc={onPromote} />)

    fireEvent.click(ui.getByRole('button', { name: '打开随手记抽屉' }))
    const textarea = ui.getByLabelText('随手记内容')
    fireEvent.change(textarea, { target: { value: 'Hello Lares 你好' } })

    expect(window.localStorage.getItem(SCRATCHPAD_STORAGE_KEY)).toBe('Hello Lares 你好')
    expect(ui.getByText(/4 词/)).toBeTruthy()

    fireEvent.click(ui.getByRole('button', { name: '转存到文档工作室' }))
    expect(onPromote).toHaveBeenCalledWith('Hello Lares 你好')

    fireEvent.click(ui.getByRole('button', { name: '清空随手记' }))
    fireEvent.click(ui.getByRole('button', { name: '确认清空' }))
    expect(window.localStorage.getItem(SCRATCHPAD_STORAGE_KEY)).toBe('')
  })
})

describe('Feature 7: NotificationCenterPopover', () => {
  it('shows unread badge, filters by category, mutes categories, and marks all read', () => {
    const ui = within(document.body)
    const initial: RuntimeNotification[] = [
      { id: '1', category: '审批', title: 'PR #42 待审批', timestamp: '10:01', read: false },
      { id: '2', category: '运行完成', title: 'Test Suite Passed', timestamp: '10:02', read: false },
      { id: '3', category: '配额预警', title: 'Token 余额低于 15%', timestamp: '10:03', read: true },
    ]
    render(<NotificationCenterPopover notifications={initial} />)

    expect(ui.getByLabelText('未读通知 2 条')).toBeTruthy()
    fireEvent.click(ui.getByRole('button', { name: '通知中心' }))

    // Mute 审批 category -> unread count drops to 1
    fireEvent.click(ui.getByRole('button', { name: '静音 审批' }))
    expect(ui.getByLabelText('未读通知 1 条')).toBeTruthy()

    // Mark all read
    fireEvent.click(ui.getByRole('button', { name: '全部已读' }))
    expect(ui.queryByLabelText(/未读通知/)).toBeNull()
  })
})

describe('Feature 8: AccessibilityAuditBadge', () => {
  it('applies UI font scale, high-contrast focus, and reduced-motion attributes to documentElement', () => {
    const ui = within(document.body)
    render(<AccessibilityAuditBadge />)

    fireEvent.click(ui.getByRole('button', { name: '无障碍与视觉舒适度' }))
    fireEvent.click(ui.getByRole('button', { name: '125%' }))
    fireEvent.click(ui.getByLabelText('高对比度焦点环'))
    fireEvent.click(ui.getByLabelText('强制减弱动画'))

    expect(document.documentElement.getAttribute('data-ui-scale')).toBe('125')
    expect(document.documentElement.getAttribute('data-high-contrast-focus')).toBe('true')
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true')

    const saved = JSON.parse(window.localStorage.getItem(A11Y_PREFS_STORAGE_KEY) ?? '{}')
    expect(saved.fontScale).toBe('125')
    expect(saved.highContrastFocus).toBe(true)
    expect(saved.reducedMotion).toBe(true)
  })
})

describe('Feature 9: ClipboardHistoryRing & clipboard-ring-store', () => {
  it('keeps at most 10 items strictly in memory (never in localStorage) and supports re-copy & clear', () => {
    const ui = within(document.body)
    for (let i = 1; i <= 12; i++) {
      clipboardRingStore.push(`a1b2c3d${i.toString().padStart(2, '0')}`)
    }
    expect(clipboardRingStore.getItems().length).toBe(10)
    expect(window.localStorage.length).toBe(0)

    const onCopy = mock(() => {})
    render(<ClipboardHistoryRing onCopy={onCopy} />)
    fireEvent.click(ui.getByRole('button', { name: '剪贴板历史环' }))

    expect(ui.getByText('a1b2c3d12')).toBeTruthy()
    fireEvent.click(ui.getByRole('button', { name: '重新复制 a1b2c3d12' }))
    expect(onCopy).toHaveBeenCalledWith('a1b2c3d12')

    fireEvent.click(ui.getByRole('button', { name: '清空剪贴板历史' }))
    expect(clipboardRingStore.getItems().length).toBe(0)
  })
})

describe('Feature 10: ContextBudgetMeter', () => {
  it('supports unknown state without fabricating zero and renders known segmented breakdown + /compact', () => {
    const ui = within(document.body)
    const onCompact = mock(() => {})
    const { rerender } = render(
      <ContextBudgetMeter
        budget={{ status: 'unknown', limitTokens: null, systemTokens: 0, historyTokens: 0, toolOutputTokens: 0 }}
        onCompact={onCompact}
      />,
    )

    expect(ui.getByText('上下文未知')).toBeTruthy()
    fireEvent.click(ui.getByRole('button', { name: '上下文 Token 预算' }))
    expect(ui.getByText('状态未知（未知不归零）')).toBeTruthy()

    rerender(
      <ContextBudgetMeter
        budget={{ status: 'known', limitTokens: 100000, systemTokens: 10000, historyTokens: 30000, toolOutputTokens: 20000 }}
        onCompact={onCompact}
      />,
    )
    expect(ui.getByText('60%')).toBeTruthy()
    expect(ui.getByText('系统指令')).toBeTruthy()
    expect(ui.getByText('剩余可用')).toBeTruthy()

    fireEvent.click(ui.getByRole('button', { name: '执行 /compact 压缩上下文' }))
    expect(onCompact).toHaveBeenCalledTimes(1)
  })
})

describe('Feature 11: QuickJumpBreadcrumbs', () => {
  it('renders breadcrumbs and switches siblings via dropdown', () => {
    const ui = within(document.body)
    const onNavigate = mock(() => {})
    render(
      <QuickJumpBreadcrumbs
        segments={[
          { id: 'ws', label: 'lares-open' },
          {
            id: 'mod',
            label: 'UX Polish',
            siblings: [
              { id: 'mod-1', label: 'UX Polish' },
              { id: 'mod-2', label: 'Fleet Telemetry' },
            ],
          },
        ]}
        onNavigate={onNavigate}
      />,
    )

    fireEvent.click(ui.getByRole('button', { name: 'UX Polish' }))
    fireEvent.click(ui.getByRole('menuitem', { name: 'Fleet Telemetry' }))
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })
})

describe('Feature 12: ReleaseNotesChangelog', () => {
  it('displays ADRs 0005/0009/0010/0011/0012 and filters by search query', () => {
    const ui = within(document.body)
    render(<ReleaseNotesChangelog />)

    fireEvent.click(ui.getByRole('button', { name: '变更日志与架构决策 ADR' }))
    expect(ui.getByText('ADR-0005')).toBeTruthy()
    expect(ui.getByText('ADR-0009')).toBeTruthy()
    expect(ui.getByText('ADR-0010')).toBeTruthy()
    expect(ui.getByText('ADR-0011')).toBeTruthy()
    expect(ui.getByText('ADR-0012')).toBeTruthy()

    const search = ui.getByLabelText('搜索 ADR 与更新日志')
    fireEvent.change(search, { target: { value: '0009' } })
    expect(ui.getByText('ADR-0009')).toBeTruthy()
    expect(ui.queryByText('ADR-0005')).toBeNull()
  })
})

describe('Feature 13: StudioEnhanceBar', () => {
  it('unites all Studio UX polish controls inside a compact toolbar', () => {
    const ui = within(document.body)
    render(<StudioEnhanceBar position="inline" />)
    const toolbar = ui.getByRole('toolbar', { name: 'Studio 增强工具栏' })
    expect(toolbar).toBeTruthy()
    expect(ui.getByRole('button', { name: '工作区布局预设' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '进入专注模式' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '打开随手记抽屉' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '剪贴板历史环' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '通知中心' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '上下文 Token 预算' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '无障碍与视觉舒适度' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '按键提示 HUD' })).toBeTruthy()
    expect(ui.getByRole('button', { name: '变更日志与架构决策 ADR' })).toBeTruthy()
  })
})
