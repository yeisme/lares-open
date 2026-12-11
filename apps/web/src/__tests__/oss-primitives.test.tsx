/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { useState } from 'react'
import { appStore } from '../app/app-store'
import type { ControlPlaneEvent } from '../app/control-plane-stream'
import { navigateTo } from '../app/router'
import { CapsuleShell } from '../app-shell'
import { resetDirectoryPinsForTests } from '../app-shell/shell-preferences'
import {
  ActionMenu,
  CommandPalette,
  CopyableCodeChip,
  DEFAULT_SHELL_SHORTCUTS,
  DataTable,
  MetricSparkline,
  ShortcutGuideModal,
  ShortcutList,
  SplitPane,
  TimelineRail,
  ToastViewport,
  toast,
  toastStore,
  fuzzyScore,
  rankCommands,
  shortenMiddle,
  type CommandItem,
} from '../primitives'
import * as primitives from '../primitives'

/*
 * Install the DOM before @testing-library/react (and therefore react-dom) is evaluated in this file,
 * so React DOM boots with a real document when this file runs alone or first.
 * Bun shares one module registry across the files of a `bun test` run: if another file imported
 * react-dom before its DOM existed, React stays on its legacy input-event polyfill for the whole run.
 * That polyfill calls the IE-only attachEvent / detachEvent, which jsdom lacks; the no-op shim below
 * keeps it functional (and is never touched when React is in native mode).
 */
installDomGlobals()
const { act, cleanup, fireEvent, render, waitFor, within } = await import('@testing-library/react')

function installDomGlobals() {
  if (typeof globalThis.document === 'undefined' || typeof globalThis.window === 'undefined') {
    const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
      url: 'http://127.0.0.1:5173/studio/herdr',
    })
    const win = dom.window as unknown as Window & typeof globalThis
    globalThis.window = win
    globalThis.document = dom.window.document
  }
  // Additive on purpose: another test file may have installed a smaller set in this same process.
  const win = globalThis.window as unknown as Window & typeof globalThis
  const required = [
    'HTMLElement',
    'Element',
    'SVGElement',
    'Node',
    'Event',
    'CustomEvent',
    'KeyboardEvent',
    'MouseEvent',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'DOMException',
  ]
  for (const key of required) {
    if (!(key in globalThis)) {
      Object.defineProperty(globalThis, key, {
        value: (win as unknown as Record<string, unknown>)[key],
        configurable: true,
        writable: true,
      })
    }
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true })

  const elementProto = (win as unknown as { Element: { prototype: object } }).Element.prototype
  for (const legacy of ['attachEvent', 'detachEvent'] as const) {
    if (!(legacy in elementProto)) {
      Object.defineProperty(elementProto, legacy, { value: () => false, configurable: true, writable: true })
    }
  }
}

const STORAGE_KEYS = ['lares.web.theme', 'lares.web.density', 'lares.web.directory-pins', 'test.split']

function clearStorage() {
  for (const key of STORAGE_KEYS) window.localStorage.removeItem(key)
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, writable: true, configurable: true })
  window.dispatchEvent(new window.Event('resize'))
}

/** Dispatches a real bubbling KeyboardEvent so both React handlers and window-level listeners see it. */
function pressKey(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

/**
 * Types into a controlled input regardless of how React DOM booted in this process.
 * With a DOM present at module init it listens to `input` / `change`; when `react-dom` was loaded before
 * the jsdom globals (e.g. another test file imported @testing-library/react first) it falls back to its
 * `focusin` + `keyup` value-change polyfill. Firing both paths is idempotent: the value tracker dedupes.
 */
function typeInto(input: HTMLElement, value: string) {
  fireEvent.focusIn(input)
  fireEvent.change(input, { target: { value } })
  fireEvent.input(input, { target: { value } })
  fireEvent.keyUp(input, { target: { value } })
}

function makeEvent(seq: number, type: string, payload: Record<string, unknown> = { ok: true }): ControlPlaneEvent {
  return {
    seq,
    event_id: `evt_${seq}`,
    type,
    correlation_id: `corr_${seq}`,
    timestamp: '2025-01-02T03:04:05Z',
    payload,
  }
}

function optionIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-testid^="command-palette-option-"]')).map((el) =>
    (el.getAttribute('data-testid') ?? '').replace('command-palette-option-', ''),
  )
}

const originalFetch = globalThis.fetch

beforeEach(() => {
  installDomGlobals()
  appStore.resetForTests()
  toastStore.resetForTests()
  resetDirectoryPinsForTests()
  clearStorage()
  setViewportWidth(1440)
  window.history.replaceState(null, '', '/studio/herdr')
  // Lazy workspaces may fetch on mount: keep the suite offline and deterministic.
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: 'control_plane_unavailable', message: 'offline' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  appStore.resetForTests()
  toastStore.resetForTests()
  resetDirectoryPinsForTests()
  globalThis.fetch = originalFetch
})

describe('CommandPalette (⌘K): fuzzy search, groups, keyboard navigation', () => {
  function PaletteHarness({ items }: { items: CommandItem[] }) {
    const [open, setOpen] = useState(false)
    return (
      <div>
        <button type="button" data-testid="opener" onClick={() => setOpen(true)}>
          opener
        </button>
        <CommandPalette open={open} onOpenChange={setOpen} items={items} />
      </div>
    )
  }

  const items = [
    { id: 'a', label: 'Git 变更与分支', group: '工具', onSelect: () => {} },
    { id: 'b', label: '切换 g-it x', group: '工具', onSelect: () => {} },
    { id: 'c', label: '媒体审阅台', group: '工具', onSelect: () => {} },
    { id: 'd', label: '前往 收件箱', group: '导航', onSelect: () => {} },
  ]

  it('ranks prefix > substring > subsequence and drops non-matches', () => {
    expect(fuzzyScore('git', 'Git 变更与分支')).toBeGreaterThan(fuzzyScore('git', '切换 gtinx') ?? 0)
    expect(fuzzyScore('zzz', 'Git 变更与分支')).toBeNull()
    expect(fuzzyScore('', 'anything')).toBe(0)
    expect(rankCommands(items, 'git').map((item) => item.id)).toEqual(['a', 'b'])
    // Empty query keeps the original order.
    expect(rankCommands(items, '   ').map((item) => item.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('focuses the input on open, filters as you type, and returns focus to the opener on Esc', () => {
    const onSelect = mock()
    const { getByTestId, queryByTestId } = render(
      <PaletteHarness items={items.map((item) => ({ ...item, onSelect }))} />,
    )
    const opener = getByTestId('opener')
    opener.focus()
    fireEvent.click(opener)
    expect(document.activeElement).toBe(getByTestId('command-palette-input'))

    // All items grouped, in first-appearance order.
    expect(optionIds(document.body)).toEqual(['a', 'b', 'c', 'd'])
    expect(getByTestId('command-palette-group-工具')).toBeTruthy()
    expect(getByTestId('command-palette-group-导航')).toBeTruthy()
    expect(getByTestId('command-palette-input').getAttribute('role')).toBe('combobox')
    expect(getByTestId('command-palette-input').getAttribute('aria-expanded')).toBe('true')

    typeInto(getByTestId('command-palette-input'), 'g-it')
    expect(optionIds(document.body)).toEqual(['b'])

    typeInto(getByTestId('command-palette-input'), 'nothing-here')
    expect(getByTestId('command-palette-empty')).toBeTruthy()
    expect(optionIds(document.body)).toEqual([])

    fireEvent.keyDown(getByTestId('command-palette-input'), { key: 'Escape' })
    expect(onSelect).not.toHaveBeenCalled()
    expect(queryByTestId('command-palette')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('skips disabled items with ↑/↓ and runs the active item on Enter, closing first', () => {
    const order: string[] = []
    let open = true
    const Harness = () => (
      <CommandPalette
        open={open}
        onOpenChange={(next) => {
          order.push(`close:${next}`)
          open = next
        }}
        items={[
          { id: 'x', label: 'First', group: 'g', disabled: true, onSelect: () => order.push('x') },
          { id: 'y', label: 'Second', group: 'g', onSelect: () => order.push('y') },
          { id: 'z', label: 'Third', group: 'g', onSelect: () => order.push('z') },
        ]}
      />
    )
    const { getByTestId } = render(<Harness />)
    const input = getByTestId('command-palette-input') as HTMLInputElement

    // The first enabled item is active even though a disabled item precedes it.
    expect(input.getAttribute('aria-activedescendant')).toContain('-option-1')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toContain('-option-2')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    // Wraps around, skipping the disabled first item.
    expect(input.getAttribute('aria-activedescendant')).toContain('-option-1')
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(order[0]).toBe('close:false')
    expect(order).toContain('y')
    expect(order).not.toContain('x')
  })
})

describe('ToastViewport + toast-store', () => {
  it('renders tone-coded toasts in a polite live region, runs undo actions, and dismisses', async () => {
    const undo = mock()
    const { getAllByTestId, getByTestId, queryByTestId } = render(<ToastViewport />)
    const region = getByTestId('toast-viewport')
    expect(region.getAttribute('aria-live')).toBe('polite')

    act(() => {
      toast.done('已归档 3 条', {
        description: '可在撤销前恢复。',
        action: { label: '撤销', onRun: undo },
        duration: 0,
      })
      toast.failed('对账失败', { duration: 0 })
    })

    const firstToast = getAllByTestId('toast')[0]
    expect(firstToast.getAttribute('data-tone')).toBe('done')
    expect(firstToast.textContent).toContain('已归档 3 条')
    expect(document.body.querySelectorAll('[data-testid="toast"]').length).toBe(2)

    fireEvent.click(getByTestId('toast-action'))
    expect(undo).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(queryByTestId('toast-action')).toBeNull())
  })

  it('auto-dismisses after the configured duration and caps the stack at four', async () => {
    const { getAllByTestId, queryAllByTestId } = render(<ToastViewport />)
    act(() => {
      for (let i = 1; i <= 6; i++) toast.info(`通知 ${i}`, { duration: 40 })
    })
    expect(getAllByTestId('toast').length).toBe(4)
    expect(getAllByTestId('toast')[0].textContent).toContain('通知 3')
    await waitFor(() => expect(queryAllByTestId('toast').length).toBe(0), { timeout: 2000 })
  })
})

describe('ShortcutGuideModal (?)', () => {
  it('lists every shell shortcut in a two-column sheet and traps focus while open', () => {
    const onOpenChange = mock()
    const { getByTestId } = render(<ShortcutGuideModal open onOpenChange={onOpenChange} />)

    const keycapText = Array.from(getByTestId('shortcut-guide').querySelectorAll('kbd')).map(
      (el) => el.textContent ?? '',
    )
    for (const key of ['⌘K', '⌘/', '⌘P', '⌘⇧F', '⌘1..⌘8', '1', '2', '3', 'Esc', 'I', '?', 'T']) {
      expect(keycapText).toContain(key)
    }
    expect(getByTestId('shortcut-guide').className).toContain('bg-overlay')
    const list = getByTestId('shortcut-guide').querySelector('.sm\\:grid-cols-2')
    expect(list).toBeTruthy()
    expect(DEFAULT_SHELL_SHORTCUTS.map((group) => group.title)).toEqual(['全局', '工作台'])

    // Only the close button is focusable: Tab stays inside the dialog.
    const close = getByTestId('shortcut-guide-close')
    expect(document.activeElement).toBe(close)
    const tab = pressKey(close, { key: 'Tab' })
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(close)
  })

  it('closes on Esc and on backdrop mousedown, and restores focus to the opener', () => {
    const onOpenChange = mock()
    const { getByTestId } = render(
      <div>
        <button type="button" data-testid="opener">
          opener
        </button>
        <ShortcutGuideModal open onOpenChange={onOpenChange} />
      </div>,
    )
    const opener = getByTestId('opener')
    opener.focus()
    act(() => {
      getByTestId('shortcut-guide-close').focus()
    })
    pressKey(window, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    act(() => {
      getByTestId('shortcut-guide-close').blur()
    })

    fireEvent.mouseDown(getByTestId('shortcut-guide'))
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('ShortcutList renders a stacked single-column variant for the drawer', () => {
    const { container } = render(<ShortcutList groups={DEFAULT_SHELL_SHORTCUTS} columns={1} />)
    expect(container.querySelector('.grid-cols-1')).toBeTruthy()
    expect(container.textContent).toContain('快速打开文件')
  })
})

describe('SplitPane: drag, keyboard, reset, persistence', () => {
  it('resizes with arrow keys, clamps to bounds, resets on Enter and persists', () => {
    const onSizeChange = mock()
    const { getByTestId } = render(
      <SplitPane
        left={<div>left</div>}
        right={<div>right</div>}
        storageKey="test.split"
        defaultSize={40}
        minSize={25}
        maxSize={70}
        onSizeChange={onSizeChange}
      />,
    )
    const divider = getByTestId('split-pane-divider')
    expect(divider.getAttribute('role')).toBe('separator')
    expect(divider.getAttribute('aria-orientation')).toBe('vertical')
    expect(divider.getAttribute('aria-valuenow')).toBe('40')

    fireEvent.keyDown(divider, { key: 'ArrowRight' })
    expect(divider.getAttribute('aria-valuenow')).toBe('42')
    fireEvent.keyDown(divider, { key: 'ArrowLeft' })
    fireEvent.keyDown(divider, { key: 'ArrowLeft' })
    expect(divider.getAttribute('aria-valuenow')).toBe('38')
    fireEvent.keyDown(divider, { key: 'Home' })
    expect(divider.getAttribute('aria-valuenow')).toBe('25')
    fireEvent.keyDown(divider, { key: 'End' })
    expect(divider.getAttribute('aria-valuenow')).toBe('70')
    expect(window.localStorage.getItem('test.split')).toBe('70')

    fireEvent.doubleClick(divider)
    expect(divider.getAttribute('aria-valuenow')).toBe('40')
    expect(window.localStorage.getItem('test.split')).toBe('40')
    fireEvent.keyDown(divider, { key: 'Enter' })
    expect(onSizeChange).toHaveBeenLastCalledWith(40)
  })

  it('resizes by pointer drag relative to the container and restores a stored size', () => {
    window.localStorage.setItem('test.split', '64')
    const { getByTestId } = render(
      <SplitPane left={<div>left</div>} right={<div>right</div>} storageKey="test.split" />,
    )
    const container = getByTestId('split-pane') as HTMLElement
    const divider = getByTestId('split-pane-divider')
    expect(divider.getAttribute('aria-valuenow')).toBe('64')
    container.getBoundingClientRect = () =>
      ({ width: 1000, height: 400, top: 0, left: 0, right: 1000, bottom: 400, x: 0, y: 0 }) as DOMRect

    fireEvent.pointerDown(divider, { pointerId: 7, pointerType: 'mouse', button: 0, clientX: 640 })
    expect(container.getAttribute('data-resizing')).toBe('true')
    fireEvent.pointerMove(divider, { pointerId: 7, clientX: 790 })
    expect(divider.getAttribute('aria-valuenow')).toBe('79')
    // Clamp to the default 80% max.
    fireEvent.pointerMove(divider, { pointerId: 7, clientX: 1200 })
    expect(divider.getAttribute('aria-valuenow')).toBe('80')
    fireEvent.pointerUp(divider, { pointerId: 7, clientX: 1200 })
    expect(container.getAttribute('data-resizing')).toBeNull()
    expect(window.localStorage.getItem('test.split')).toBe('80')
  })
})

interface RunRow {
  id: string
  name: string
  status: 'done' | 'failed' | 'working'
  duration: number | null
}

const RUN_ROWS: RunRow[] = [
  { id: 'r1', name: 'build', status: 'done', duration: 120 },
  { id: 'r2', name: 'audit', status: 'failed', duration: 45 },
  { id: 'r3', name: '凭据检查', status: 'working', duration: null },
]
const RUN_COLUMNS = [
  { id: 'name', header: '名称' },
  { id: 'status', header: '状态' },
  { id: 'duration', header: '耗时', align: 'end' as const },
]
const runTable = (props: Partial<Parameters<typeof DataTable<RunRow>>[0]> = {}) => (
  <DataTable
    ariaLabel="运行记录"
    columns={RUN_COLUMNS}
    rows={RUN_ROWS}
    rowKey={(row) => row.id}
    {...props}
  />
)

describe('DataTable: sort, filter, density, sticky header', () => {
  it('cycles asc → desc → unsorted with aria-sort and keeps null cells last', () => {
    const onSortChange = mock()
    const { getByTestId, getAllByTestId } = render(runTable({ onSortChange }))
    const durationHeader = getByTestId('data-table-th-duration')
    const order = () => getAllByTestId(/^data-table-row-/).map((el) => el.getAttribute('data-testid'))

    fireEvent.click(within(durationHeader).getByRole('button'))
    expect(durationHeader.getAttribute('aria-sort')).toBe('ascending')
    expect(order()).toEqual(['data-table-row-r2', 'data-table-row-r1', 'data-table-row-r3'])
    expect(onSortChange).toHaveBeenLastCalledWith({ columnId: 'duration', direction: 'asc' })

    fireEvent.click(within(durationHeader).getByRole('button'))
    expect(durationHeader.getAttribute('aria-sort')).toBe('descending')
    expect(order()).toEqual(['data-table-row-r1', 'data-table-row-r2', 'data-table-row-r3'])

    fireEvent.click(within(durationHeader).getByRole('button'))
    expect(durationHeader.getAttribute('aria-sort')).toBe('none')
    expect(order()).toEqual(['data-table-row-r1', 'data-table-row-r2', 'data-table-row-r3'])
    expect(getByTestId('data-table').querySelector('table')?.getAttribute('aria-label')).toBe('运行记录')
  })

  it('filters case-insensitively across columns and distinguishes "no match" from "empty"', () => {
    const { getByTestId, getAllByTestId, rerender } = render(runTable())
    expect(getByTestId('data-table-count').textContent).toBe('3 / 3')

    typeInto(getByTestId('data-table-filter'), 'AUDIT')
    expect(getAllByTestId(/^data-table-row-/).length).toBe(1)
    expect(getByTestId('data-table-count').textContent).toBe('1 / 3')

    typeInto(getByTestId('data-table-filter'), 'zzz')
    expect(getByTestId('data-table-empty').textContent).toBe('没有匹配的行')

    fireEvent.click(getByTestId('data-table-filter-clear'))
    expect(getAllByTestId(/^data-table-row-/).length).toBe(3)

    rerender(
      <DataTable<RunRow> ariaLabel="空" columns={RUN_COLUMNS} rows={[]} rowKey={(row) => row.id} filterable={false} />,
    )
    expect(getByTestId('data-table-empty').textContent).toBe('暂无数据')
  })

  it('applies a local density scope and density-aware, sticky header rows', () => {
    const { getByTestId, rerender } = render(runTable({ density: 'comfortable', maxHeight: '240px' }))
    expect(getByTestId('data-table').getAttribute('data-density')).toBe('comfortable')
    const head = getByTestId('data-table-head')
    expect(head.className).toContain('sticky')
    expect(head.className).toContain('top-0')
    expect(getByTestId('data-table-th-name').className).toContain('h-row-h')
    expect(getByTestId('data-table-filter').className).toContain('h-control-h')
    expect(getByTestId('data-table-row-r1').className).toContain('h-row-h')

    rerender(runTable())
    expect(getByTestId('data-table').getAttribute('data-density')).toBeNull()
  })
})

describe('ActionMenu: keyboard-navigable popover menu', () => {
  const menuItems = [
    { id: 'open', label: '打开', onSelect: () => {} },
    { id: 'blocked', label: '不可用', disabled: true, onSelect: () => {} },
    { id: 'delete', label: '删除分支', destructive: true, onSelect: () => {} },
  ]

  function Harness({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
    return (
      <ActionMenu
        ariaLabel="分支操作"
        items={menuItems.map((item) => ({ ...item }))}
        onOpenChange={onOpenChange}
        trigger={(triggerProps) => (
          <button type="button" data-testid="menu-trigger" {...triggerProps}>
            more
          </button>
        )}
      />
    )
  }

  it('opens with the first item focused, skips disabled rows, and closes back to the trigger on Esc', () => {
    const onOpenChange = mock()
    const { getByTestId, queryByTestId } = render(<Harness onOpenChange={onOpenChange} />)
    const trigger = getByTestId('menu-trigger')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(queryByTestId('action-menu')).toBeNull()

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(getByTestId('action-menu-item-open'))

    fireEvent.keyDown(getByTestId('action-menu-item-open'), { key: 'ArrowDown' })
    // The disabled row is skipped.
    expect(document.activeElement).toBe(getByTestId('action-menu-item-delete'))
    expect(getByTestId('action-menu-item-delete').className).toContain('text-destructive')
    fireEvent.keyDown(getByTestId('action-menu-item-delete'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(getByTestId('action-menu-item-open'))
    fireEvent.keyDown(getByTestId('action-menu-item-open'), { key: 'End' })
    expect(document.activeElement).toBe(getByTestId('action-menu-item-delete'))
    fireEvent.keyDown(getByTestId('action-menu-item-delete'), { key: 'Home' })
    expect(document.activeElement).toBe(getByTestId('action-menu-item-open'))

    fireEvent.keyDown(getByTestId('action-menu-item-open'), { key: 'Escape' })
    expect(queryByTestId('action-menu')).toBeNull()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('activates on Enter, ignores disabled rows, and closes on an outside pointerdown', () => {
    const ran: string[] = []
    const { getByTestId, queryByTestId } = render(
      <ActionMenu
        ariaLabel="操作"
        items={[
          { id: 'copy', label: '复制', onSelect: () => ran.push('copy') },
          { id: 'blocked', label: '不可用', disabled: true, onSelect: () => ran.push('blocked') },
        ]}
        trigger={(triggerProps) => (
          <button type="button" data-testid="menu-trigger" {...triggerProps}>
            more
          </button>
        )}
      />,
    )
    fireEvent.click(getByTestId('menu-trigger'))
    fireEvent.click(getByTestId('action-menu-item-blocked'))
    expect(ran).toEqual([])
    fireEvent.keyDown(getByTestId('action-menu-item-copy'), { key: 'Enter' })
    expect(ran).toEqual(['copy'])
    expect(queryByTestId('action-menu')).toBeNull()

    fireEvent.click(getByTestId('menu-trigger'))
    expect(getByTestId('action-menu')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(queryByTestId('action-menu')).toBeNull()
  })
})

describe('CopyableCodeChip', () => {
  function installClipboard(fail: boolean): string[] {
    const writes: string[] = []
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (fail) throw new Error('denied')
          writes.push(text)
        },
      },
    })
    return writes
  }

  it('copies the full value on click and flips to a check state before resetting', async () => {
    const writes = installClipboard(false)
    const onCopied = mock()
    const sha = '9f2c4e71a0b3d8c615e2f7a4b9d0c3e8f1a6b2d4'
    const { getByTestId } = render(<CopyableCodeChip value={sha} label="提交 SHA" />)
    const chip = getByTestId('copyable-code-chip')
    expect(chip.textContent).toContain(shortenMiddle(sha))
    expect(chip.textContent).not.toContain(sha)
    expect(chip.getAttribute('aria-label')).toBe('复制提交 SHA')

    fireEvent.click(chip)
    await waitFor(() => expect(chip.getAttribute('data-state')).toBe('copied'))
    expect(writes).toEqual([sha])
    expect(onCopied).not.toHaveBeenCalled()
    expect(chip.textContent).toContain('已复制')
    await waitFor(() => expect(chip.getAttribute('data-state')).toBe('idle'), { timeout: 2500 })
  })

  it('reports a failed copy instead of pretending and never truncates with shorten="none"', async () => {
    installClipboard(true)
    const { getByTestId } = render(
      <CopyableCodeChip value="feature/polish-oss-kit" shorten="none" tone="brand" size="sm" />,
    )
    const chip = getByTestId('copyable-code-chip')
    expect(chip.textContent).toContain('feature/polish-oss-kit')
    fireEvent.click(chip)
    await waitFor(() => expect(chip.getAttribute('data-state')).toBe('failed'))
    expect(chip.textContent).toContain('请手动复制')
  })

  it('shortens only the middle of long identifiers', () => {
    expect(shortenMiddle('short')).toBe('short')
    expect(shortenMiddle('abcdefghijklmnopqrst', 4, 3)).toBe('abcd…rst')
  })
})

describe('MetricSparkline', () => {
  it('draws gaps for unknown samples, labels the series, and fills the segmented bar', () => {
    const { getByTestId } = render(
      <MetricSparkline
        values={[10, 12, null, 30, 28]}
        value="28ms"
        delta={-12.5}
        label="近 5 次 p95 延迟"
        segments={10}
        progress={0.73}
        progressLabel="今日配额"
      />,
    )
    const svg = getByTestId('metric-sparkline-svg')
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.getAttribute('aria-label')).toBe('近 5 次 p95 延迟')
    expect(svg.getAttribute('data-samples')).toBe('4')
    // Two contiguous runs plus the highlighted last point.
    expect(svg.querySelectorAll('polyline').length).toBe(3)

    const delta = getByTestId('metric-sparkline-delta')
    expect(delta.getAttribute('data-direction')).toBe('good')
    expect(delta.textContent).toContain('12.5%')

    const bar = getByTestId('metric-sparkline-bar')
    expect(bar.getAttribute('role')).toBe('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('73')
    expect(bar.querySelectorAll('.bg-warning').length).toBe(7)
    expect(bar.querySelectorAll('.bg-control').length).toBe(3)
    expect(bar.textContent).toContain('73%')
  })

  it('labels unknown progress instead of zeroing it', () => {
    const { getByTestId, queryByTestId } = render(
      <MetricSparkline values={[null, null]} label="未采样" segments={5} progress={null} delta={null} />,
    )
    const bar = getByTestId('metric-sparkline-bar')
    expect(bar.getAttribute('role')).toBe('img')
    expect(bar.getAttribute('aria-label')).toBe('未采样进度：未知')
    expect(bar.getAttribute('data-state')).toBe('unknown')
    expect(bar.textContent).toContain('未知')
    expect(bar.querySelectorAll('.bg-control').length).toBe(5)
    expect(queryByTestId('metric-sparkline-delta')).toBeNull()
  })
})

describe('TimelineRail', () => {
  it('renders tone-coded nodes with timestamps and collapsible evidence panels', () => {
    const onNodeToggle = mock()
    const { getByTestId, queryByTestId } = render(
      <TimelineRail
        ariaLabel="证据时间线"
        activeId="step-2"
        onNodeToggle={onNodeToggle}
        nodes={[
          { id: 'step-1', title: '派发任务', timestamp: '2025-01-02T03:04:05Z', tone: 'info' },
          {
            id: 'step-2',
            title: '执行完成',
            description: '退出码 0',
            timestamp: '03:05:00',
            tone: 'success',
            detail: <span>stdout 日志</span>,
            defaultExpanded: true,
          },
          { id: 'step-3', title: '证据归档', tone: 'neutral', detail: <pre>{'{"ok":true}'}</pre> },
        ]}
      />,
    )
    const rail = getByTestId('timeline-rail')
    expect(rail.getAttribute('aria-label')).toBe('证据时间线')
    expect(rail.querySelectorAll('li').length).toBe(3)
    const time = rail.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe('2025-01-02T03:04:05.000Z')
    expect(getByTestId('timeline-rail-node-step-2').getAttribute('data-active')).toBe('true')

    // defaultExpanded renders the panel open.
    expect(getByTestId('timeline-rail-toggle-step-2').getAttribute('aria-expanded')).toBe('true')
    expect(getByTestId('timeline-rail-panel-step-2').textContent).toContain('stdout 日志')

    const toggle = getByTestId('timeline-rail-toggle-step-3')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(getByTestId('timeline-rail-panel-step-3').textContent).toContain('ok')
    expect(onNodeToggle).toHaveBeenCalledWith('step-3', true)
    expect(queryByTestId('timeline-rail-toggle-step-1')).toBeNull()
  })
})

describe('Shell integration: global hotkeys, persistence, overlays', () => {
  function renderShell() {
    return render(<CapsuleShell autoStartRuntime={false} />)
  }

  it('opens the command palette with ⌘K / Ctrl+K across 6 nav destinations, 8 tools, toggles, /btw and quick actions', async () => {
    const { getByTestId, queryByTestId } = renderShell()
    expect(queryByTestId('command-palette')).toBeNull()

    const paletteTrigger = getByTestId('command-palette-trigger')
    paletteTrigger.focus()
    fireEvent.click(paletteTrigger)
    const input = getByTestId('command-palette-input') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    const ids = optionIds(document.body)
    expect(ids.filter((id) => id.startsWith('nav-'))).toEqual([
      'nav-inbox',
      'nav-bots',
      'nav-agents',
      'nav-connectors',
      'nav-assets',
      'nav-system',
    ])
    expect(ids.filter((id) => id.startsWith('tool-')).length).toBe(8)
    for (const id of ['toggle-theme', 'toggle-density', 'toggle-screen-mask', 'open-btw', 'open-shortcut-guide', 'toggle-inspector', 'reconnect-control-plane']) {
      expect(ids).toContain(id)
    }
    expect(getByTestId('command-palette-group-偏好')).toBeTruthy()
    expect(getByTestId('command-palette-group-快捷操作')).toBeTruthy()
    expect(getByTestId('command-palette-option-tool-git').textContent).toContain('⌘6')

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(queryByTestId('command-palette')).toBeNull()
    expect(document.activeElement).toBe(getByTestId('command-palette-trigger'))

    const ctrlEvent = pressKey(window, { key: 'k', ctrlKey: true })
    expect(ctrlEvent.defaultPrevented).toBe(true)
    expect(getByTestId('command-palette')).toBeTruthy()

    typeInto(getByTestId('command-palette-input'), 'btw')
    expect(optionIds(document.body)[0]).toBe('open-btw')
    fireEvent.keyDown(getByTestId('command-palette-input'), { key: 'Enter' })
    expect(queryByTestId('command-palette')).toBeNull()
    await waitFor(() => expect(getByTestId('btw-sheet')).toBeTruthy())
  })

  it('toggles the shortcut guide with ? and Esc', () => {
    const { getByTestId, queryByTestId } = renderShell()
    pressKey(window, { key: '?', shiftKey: true })
    expect(getByTestId('shortcut-guide')).toBeTruthy()

    pressKey(window, { key: '?', shiftKey: true })
    expect(queryByTestId('shortcut-guide')).toBeNull()

    pressKey(window, { key: '?' })
    expect(getByTestId('shortcut-guide')).toBeTruthy()
    pressKey(window, { key: 'Escape' })
    expect(queryByTestId('shortcut-guide')).toBeNull()
  })

  it('maps T, I and ⌘1..⌘8 globally but yields workbench-owned keys and typing targets', () => {
    const { getByTestId, queryByTestId } = renderShell()

    const themeEvent = pressKey(window, { key: 't' })
    expect(themeEvent.defaultPrevented).toBe(true)
    expect(appStore.getSnapshot().theme).toBe('light')
    pressKey(window, { key: 'T', shiftKey: true })
    expect(appStore.getSnapshot().theme).toBe('light')
    pressKey(window, { key: 't', metaKey: true })
    expect(appStore.getSnapshot().theme).toBe('light')
    pressKey(window, { key: 't' })
    expect(appStore.getSnapshot().theme).toBe('dark')

    pressKey(window, { key: 'i' })
    expect(getByTestId('context-drawer').getAttribute('aria-label')).toBe('控制面检查器')
    pressKey(window, { key: 'i' })
    expect(queryByTestId('context-drawer')).toBeNull()

    pressKey(window, { key: '6', metaKey: true })
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'git' })
    pressKey(window, { key: '8', metaKey: true })
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'media' })
    pressKey(window, { key: '9', metaKey: true })
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'media' })

    // The document studio owns ⌘1/⌘2/⌘3 for its mode switch; ⌘4..⌘8 still switch tools.
    act(() => {
      navigateTo({ kind: 'tool', tool: 'studio' })
    })
    pressKey(window, { key: '1', metaKey: true })
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'studio' })
    pressKey(window, { key: '5', metaKey: true })
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'ide' })

    // Typing targets are ignored, including contenteditable.
    const textarea = document.createElement('textarea')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    document.body.append(textarea, editable)
    for (const target of [textarea, editable]) {
      const event = pressKey(target, { key: 't' })
      expect(event.defaultPrevented).toBe(false)
      pressKey(target, { key: '6', metaKey: true })
      expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'ide' })
      expect(queryByTestId('shortcut-guide')).toBeNull()
    }
    textarea.remove()
    editable.remove()
  })

  it('persists the Compact / Comfortable density and re-applies it on the next mount', () => {
    const first = renderShell()
    expect(document.documentElement.getAttribute('data-density')).toBe('compact')
    const toggle = first.getByTestId('density-toggle')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(toggle)
    expect(appStore.getSnapshot().density).toBe('comfortable')
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable')
    expect(first.getByTestId('density-toggle').getAttribute('aria-pressed')).toBe('true')
    expect(window.localStorage.getItem('lares.web.density')).toBe('comfortable')

    first.unmount()
    appStore.resetForTests()
    expect(appStore.getSnapshot().density).toBe('compact')

    renderShell()
    expect(appStore.getSnapshot().density).toBe('comfortable')
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable')

    // The palette exposes the same toggle with a state pill.
    fireEvent.click(getByTestIdFrom(document, 'command-palette-trigger'))
    typeInto(getByTestIdFrom(document, 'command-palette-input'), '密度')
    const option = document.querySelector('[data-testid="command-palette-option-toggle-density"]') as HTMLElement
    expect(option.textContent).toContain('舒适')
    fireEvent.click(option)
    expect(appStore.getSnapshot().density).toBe('compact')
    expect(window.localStorage.getItem('lares.web.density')).toBe('compact')
  })

  it('keeps the tablet tools popover as a keyboard menu over the same 8 tools', () => {
    setViewportWidth(1024)
    const { getByTestId, queryByTestId } = renderShell()
    expect(queryByTestId('tools-popover')).toBeNull()

    fireEvent.click(getByTestId('capsule-right-tools-trigger'))
    const popover = getByTestId('tools-popover')
    expect(popover.getAttribute('role')).toBe('menu')
    expect(popover.querySelectorAll('[role="menuitem"]').length).toBe(8)
    expect(document.activeElement).toBe(getByTestId('tool-herdr'))
    fireEvent.keyDown(getByTestId('tool-herdr'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(getByTestId('tool-swarm'))
    fireEvent.keyDown(getByTestId('tool-swarm'), { key: 'Enter' })
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'tool', tool: 'swarm' })
    expect(queryByTestId('tools-popover')).toBeNull()
  })
})

function getByTestIdFrom(root: Document, testId: string): HTMLElement {
  const el = root.querySelector(`[data-testid="${testId}"]`)
  if (!el) throw new Error(`missing ${testId}`)
  return el as HTMLElement
}

describe('ContextDrawer: live tabs, event filter, copyable JSON', () => {
  function openDrawer() {
    const view = render(<CapsuleShell autoStartRuntime={false} />)
    act(() => {
      appStore.appendStreamEvents(
        [
          makeEvent(3, 'run.completed', { exit_code: 0 }),
          makeEvent(2, 'run.started', { goal: 'polish' }),
          makeEvent(1, 'approval.requested', { risk: 'high' }),
        ],
        3,
      )
      appStore.openDrawer({ id: 'stage-inspector', title: '控制面检查器', subtitle: 'GET /v1/ui/events', kind: 'inspector' })
    })
    return view
  }

  it('defaults to SSE events, filters them, and exposes expandable JSON payloads', async () => {
    const { getByTestId, queryByTestId, getAllByTestId } = openDrawer()
    expect(getByTestId('drawer-tab-events').getAttribute('aria-selected')).toBe('true')
    expect(getByTestId('drawer-panel-events').getAttribute('role')).toBe('tabpanel')
    expect(getAllByTestId(/^drawer-event-\d+$/).length).toBe(3)
    expect(getByTestId('drawer-tab-events').textContent).toContain('3')

    typeInto(getByTestId('drawer-event-filter'), 'run.')
    expect(getAllByTestId(/^drawer-event-\d+$/).length).toBe(2)
    typeInto(getByTestId('drawer-event-filter'), 'corr_1')
    expect(getAllByTestId(/^drawer-event-\d+$/).length).toBe(1)
    typeInto(getByTestId('drawer-event-filter'), 'nope')
    expect(getByTestId('drawer-event-empty')).toBeTruthy()

    typeInto(getByTestId('drawer-event-filter'), '')
    const toggle = getByTestId('drawer-event-toggle-3')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(getByTestId('drawer-event-payload-3').textContent).toContain('"exit_code": 0')

    const writes: string[] = []
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => writes.push(text) },
    })
    fireEvent.click(getByTestId('drawer-event-copy-3'))
    await waitFor(() => expect(getByTestId('drawer-event-copy-3').textContent).toContain('已复制 JSON'))
    expect(writes[0]).toBe(JSON.stringify({ exit_code: 0 }, null, 2))
    expect(within(getByTestId('drawer-event-3')).getByTestId('copyable-code-chip').textContent).toContain('corr_3')

    // Arrow keys move between tabs (roving tabindex).
    fireEvent.keyDown(getByTestId('drawer-tab-events'), { key: 'ArrowRight' })
    expect(getByTestId('drawer-tab-diagnostics').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(getByTestId('drawer-tab-diagnostics'))
    expect(getByTestId('drawer-panel-diagnostics')).toBeTruthy()
    expect(queryByTestId('drawer-panel-events')).toBeNull()
  })

  it('offers diagnostics with reconcile, a toggle menu, and the shortcut sheet', () => {
    const { getByTestId, queryByTestId } = openDrawer()
    fireEvent.click(getByTestId('drawer-tab-diagnostics'))
    expect(getByTestId('drawer-reconcile-button')).toBeTruthy()
    expect(getByTestId('drawer-panel-diagnostics').textContent).toContain('/v1/ui/events')

    fireEvent.click(getByTestId('drawer-more-trigger'))
    const menu = getByTestId('drawer-more-menu')
    const toggles = menu.querySelectorAll('[role="menuitemcheckbox"]')
    expect(toggles.length).toBe(3)
    fireEvent.click(getByTestId('action-menu-item-view-density'))
    expect(appStore.getSnapshot().density).toBe('comfortable')
    expect(queryByTestId('drawer-more-menu')).toBeNull()

    fireEvent.click(getByTestId('drawer-more-trigger'))
    expect(getByTestId('action-menu-item-view-density').getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(getByTestId('action-menu-item-view-theme'), { key: 'Escape' })

    fireEvent.click(getByTestId('drawer-tab-shortcuts'))
    expect(getByTestId('drawer-panel-shortcuts').textContent).toContain('⌘K')
  })

  it('opens on 连接诊断 for reconcile drawers and confirms a reconnect with a toast', async () => {
    render(<CapsuleShell autoStartRuntime={false} />)
    act(() => {
      appStore.toggleDrawer({
        id: 'connection-inspector',
        title: '控制面连接与事件流',
        subtitle: 'GET /v1/ui/events',
        kind: 'reconcile',
      })
    })
    expect(getByTestIdFrom(document, 'drawer-tab-diagnostics').getAttribute('aria-selected')).toBe('true')
    fireEvent.click(getByTestIdFrom(document, 'drawer-reconcile-button'))
    await waitFor(() => expect(document.querySelector('[data-testid="toast"]')?.textContent).toContain('重新对账'))
    fireEvent.click(getByTestIdFrom(document, 'close-context-drawer'))
    expect(document.querySelector('[data-testid="context-drawer"]')).toBeNull()
  })
})

describe('DirectoryPopover: inline filter + quick pins', () => {
  it('focuses the filter, narrows entries, and activates the highlighted one with Enter', () => {
    const { getByTestId, queryByTestId } = render(<CapsuleShell autoStartRuntime={false} />)
    fireEvent.click(getByTestId('nav-bots'))
    const popover = getByTestId('directory-popover')
    const filter = getByTestId('directory-filter') as HTMLInputElement
    expect(document.activeElement).toBe(filter)
    expect(popover.querySelectorAll('[data-testid^="tree-"]').length).toBe(3)

    typeInto(filter, 'MEM')
    expect(popover.querySelectorAll('[data-testid^="tree-"]').length).toBe(1)
    expect(getByTestId('tree-bots-memory').getAttribute('data-highlight')).toBeNull()
    typeInto(filter, 'zzz')
    expect(getByTestId('directory-empty')).toBeTruthy()

    // First Esc clears the filter and keeps the popover open; the next Esc closes it.
    pressKey(filter, { key: 'Escape' })
    expect(filter.value).toBe('')
    expect(queryByTestId('directory-popover')).toBeTruthy()
    typeInto(filter, 'routines')
    pressKey(filter, { key: 'Enter' })
    expect(queryByTestId('directory-popover')).toBeNull()
    expect(appStore.getSnapshot().surface).toEqual({ kind: 'nav', nav: 'bots' })
  })

  it('pins entries across sections, persists them, and offers undo from a toast', () => {
    const { getByTestId, queryByTestId } = render(<CapsuleShell autoStartRuntime={false} />)
    fireEvent.click(getByTestId('nav-bots'))
    const pin = getByTestId('pin-tree-bots-active')
    expect(pin.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(pin)
    expect(window.localStorage.getItem('lares.web.directory-pins')).toBe('["tree-bots-active"]')
    const toastEl = getByTestId('toast')
    expect(toastEl.textContent).toContain('已固定「运行中 Bot」')
    const popover = getByTestId('directory-popover')
    expect(within(popover).getByText('已固定')).toBeTruthy()
    // Pinned entry floats to the top and is not duplicated in its own section.
    expect(popover.querySelectorAll('[data-testid="tree-bots-active"]').length).toBe(1)
    expect(getByTestId('pin-tree-bots-active').getAttribute('aria-pressed')).toBe('true')

    // The pin is reachable from another section, tagged with its home section.
    fireEvent.click(getByTestId('nav-agents'))
    expect(getByTestId('tree-bots-active').textContent).toContain('bots')
    expect(getByTestId('tree-agents-herdr')).toBeTruthy()

    fireEvent.click(getByTestId('toast-action'))
    expect(window.localStorage.getItem('lares.web.directory-pins')).toBe('[]')
    expect(queryByTestId('tree-bots-active')).toBeNull()
  })
})

describe('Static Guardrails: OSS Studio Component Kit', () => {
  const webRoot = resolve(import.meta.dir, '../..')

  it('exports every new primitive and helper from primitives/index.ts', () => {
    for (const name of [
      'CommandPalette',
      'ToastViewport',
      'toast',
      'toastStore',
      'useToasts',
      'ShortcutGuideModal',
      'ShortcutList',
      'SplitPane',
      'DataTable',
      'ActionMenu',
      'CopyableCodeChip',
      'useCopyFeedback',
      'MetricSparkline',
      'TimelineRail',
      'isEditableTarget',
      'keepFocusInside',
    ]) {
      expect(name in primitives).toBe(true)
    }
  })

  it('adds no dependency to apps/web/package.json', () => {
    const source = readFileSync(resolve(import.meta.dir, '../../package.json'), 'utf8')
    expect(source).toBe(readFileSync(resolve(webRoot, 'package.json'), 'utf8'))
    const pkg = JSON.parse(source) as { dependencies?: Record<string, string> }
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(
      ['@pa/api-client', '@pa/contracts', '@pa/tokens', '@pa/ui-kit', 'lucide-react', 'react', 'react-dom', 'zod'].sort(),
    )
  })

  it('ships density-driven sizing, reduced-motion safety and no naked selectors in tailwind.css', () => {
    const css = readFileSync(resolve(webRoot, 'src/styles/tailwind.css'), 'utf8')
    expect(css).toContain('--spacing-control-h: var(--density-control-h)')
    expect(css).toContain('--spacing-row-h: var(--density-row-h)')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('@keyframes shell-overlay-in')
    expect(css).toContain('--shell-shadow-panel: var(--hud-shadow-lift), var(--hud-card-inset)')
    expect(css).not.toMatch(/^\.(?!dark)[a-zA-Z0-9_-]+\s*\{/m)
  })
})
