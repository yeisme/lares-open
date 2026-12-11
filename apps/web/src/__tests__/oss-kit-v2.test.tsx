/// <reference types="bun" />
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { JSDOM } from 'jsdom'
import { useState } from 'react'
import { ComponentGalleryWorkspace } from '../features/storybook'
import {
  Badge,
  CollapsibleSection,
  DiffStatBar,
  DrawerSheet,
  EmptyStateCard,
  FilterBar,
  HotkeyHint,
  JsonTreeViewer,
  KbdShortcut,
  Popover,
  ProgressRing,
  SkeletonBlock,
  Tabs,
  TagInput,
  TreeView,
  type TreeNode,
} from '../primitives/kit-v2'

installDomGlobals()
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react')

function installDomGlobals() {
  if (typeof globalThis.document === 'undefined' || typeof globalThis.window === 'undefined') {
    const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
      url: 'http://127.0.0.1:5173/studio/kit-v2',
    })
    const win = dom.window as unknown as Window & typeof globalThis
    globalThis.window = win
    globalThis.document = dom.window.document
  }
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
  if (!('PointerEvent' in globalThis)) {
    Object.defineProperty(globalThis, 'PointerEvent', {
      value: win.MouseEvent,
      configurable: true,
      writable: true,
    })
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true })

  const elementProto = (win as unknown as { Element: { prototype: object } }).Element.prototype
  for (const legacy of ['attachEvent', 'detachEvent'] as const) {
    if (!(legacy in elementProto)) {
      Object.defineProperty(elementProto, legacy, { value: () => false, configurable: true, writable: true })
    }
  }
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('OSS Graphite Component Kit v2 (13 Features)', () => {
  it('1. DrawerSheet supports right/bottom sides, Escape, backdrop close, and focus restoration', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      const [side, setSide] = useState<'right' | 'bottom'>('right')
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              setSide('right')
              setOpen(true)
            }}
          >
            打开右侧
          </button>
          <button
            type="button"
            onClick={() => {
              setSide('bottom')
              setOpen(true)
            }}
          >
            打开底部
          </button>
          <DrawerSheet open={open} onClose={() => setOpen(false)} side={side} title="抽屉标题">
            <div>抽屉内容</div>
          </DrawerSheet>
        </div>
      )
    }

    render(<Harness />)
    const triggerRight = screen.getByText('打开右侧')
    triggerRight.focus()
    fireEvent.click(triggerRight)

    const panel = screen.getByTestId('drawer-sheet-panel')
    expect(panel.getAttribute('data-side')).toBe('right')
    expect(screen.getByText('抽屉内容')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('drawer-sheet-panel')).toBeNull()
    expect(document.activeElement).toBe(triggerRight)

    fireEvent.click(screen.getByText('打开底部'))
    expect(screen.getByTestId('drawer-sheet-panel').getAttribute('data-side')).toBe('bottom')
    fireEvent.click(screen.getByTestId('drawer-sheet-backdrop'))
    expect(screen.queryByTestId('drawer-sheet-panel')).toBeNull()
  })

  it('2. Tabs implements ARIA tablist/tab/tabpanel, variants, and Arrow/Home/End roving tabindex', () => {
    render(
      <Tabs
        variant="pill"
        items={[
          { id: 'a', label: '概览', badge: 2, content: <div>面板 A</div> },
          { id: 'b', label: '日志', badge: 9, content: <div>面板 B</div> },
          { id: 'c', label: '禁用', disabled: true, content: <div>面板 C</div> },
          { id: 'd', label: '设置', content: <div>面板 D</div> },
        ]}
      />,
    )

    const tablist = screen.getByRole('tablist')
    const tabA = screen.getByRole('tab', { name: /概览/ })
    const tabB = screen.getByRole('tab', { name: /日志/ })
    const tabD = screen.getByRole('tab', { name: /设置/ })

    expect(tabA.getAttribute('aria-selected')).toBe('true')
    expect(tabA.getAttribute('tabindex')).toBe('0')
    expect(tabB.getAttribute('tabindex')).toBe('-1')
    expect(screen.getByRole('tabpanel').textContent).toContain('面板 A')

    fireEvent.keyDown(tablist, { key: 'ArrowRight' })
    expect(tabB.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').textContent).toContain('面板 B')

    fireEvent.keyDown(tablist, { key: 'End' })
    expect(tabD.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').textContent).toContain('面板 D')

    fireEvent.keyDown(tablist, { key: 'Home' })
    expect(tabA.getAttribute('aria-selected')).toBe('true')
  })

  it('3. Badge & TagInput add on Enter, deduplicate, remove on Backspace, and remove via chip', () => {
    const onChange = mock(() => {})
    render(<TagInput defaultTags={['alpha']} onChange={onChange} />)

    const input = screen.getByLabelText('标签输入') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'beta' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('beta')).toBeTruthy()
    expect(onChange).toHaveBeenLastCalledWith(['alpha', 'beta'])

    // Duplicate ignored
    fireEvent.change(input, { target: { value: 'alpha' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledTimes(1)

    // Backspace removes last
    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(screen.queryByText('beta')).toBeNull()
    expect(onChange).toHaveBeenLastCalledWith(['alpha'])

    // Chip remove button
    fireEvent.click(screen.getByLabelText('移除 alpha'))
    expect(screen.queryByText('alpha')).toBeNull()
    expect(onChange).toHaveBeenLastCalledWith([])

    render(<Badge variant="success">OK</Badge>)
    expect(screen.getByText('OK')).toBeTruthy()
  })

  it('4. TreeView supports role="tree"/"treeitem", keyboard navigation, expand/collapse, and search highlight', () => {
    const nodes: TreeNode[] = [
      {
        id: 'root',
        label: 'Workspace',
        children: [
          { id: 'child-1', label: 'DrawerSheet.tsx' },
          { id: 'child-2', label: 'Tabs.tsx' },
        ],
      },
    ]
    const onSelect = mock(() => {})
    render(<TreeView nodes={nodes} onSelect={onSelect} searchQuery="Drawer" />)

    const tree = screen.getByRole('tree')
    expect(tree).toBeTruthy()

    // Search auto-expands ancestors and highlights match
    const markEl = tree.querySelector('mark')
    expect(markEl?.textContent).toBe('Drawer')

    const rootItem = screen.getByRole('treeitem', { name: /Workspace/ })
    const child1 = screen.getByRole('treeitem', { name: /DrawerSheet\.tsx/ })
    rootItem.focus()
    fireEvent.keyDown(rootItem, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(child1)

    fireEvent.keyDown(child1, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'child-1' }))
  })

  it('5. FilterBar tracks active filter count, toggles facets, changes sort, and resets', () => {
    function Harness() {
      const [search, setSearch] = useState('')
      const [facets, setFacets] = useState<string[]>([])
      const [sort, setSort] = useState('recent')
      return (
        <FilterBar
          search={search}
          onSearchChange={setSearch}
          facets={[
            { id: 'ready', label: '就绪', count: 4 },
            { id: 'failed', label: '失败', count: 1 },
          ]}
          selectedFacets={facets}
          onToggleFacet={(id) =>
            setFacets((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
          }
          sortOptions={[
            { id: 'recent', label: '最近' },
            { id: 'name', label: '名称' },
          ]}
          sortBy={sort}
          onSortChange={setSort}
          onReset={() => {
            setSearch('')
            setFacets([])
          }}
        />
      )
    }

    render(<Harness />)
    expect(screen.queryByTestId('filter-active-count')).toBeNull()

    fireEvent.change(screen.getByLabelText('筛选搜索'), { target: { value: 'node' } })
    fireEvent.click(screen.getByRole('button', { name: /就绪/ }))
    expect(screen.getByTestId('filter-active-count').textContent).toContain('2')

    fireEvent.change(screen.getByLabelText('排序方式'), { target: { value: 'name' } })
    expect((screen.getByLabelText('排序方式') as HTMLSelectElement).value).toBe('name')

    fireEvent.click(screen.getByRole('button', { name: /清除筛选/ }))
    expect(screen.queryByTestId('filter-active-count')).toBeNull()
  })

  it('6. DiffStatBar renders proportional +insertions / -deletions and handles null as unknown', () => {
    const { rerender } = render(<DiffStatBar insertions={30} deletions={10} />)
    const bar = screen.getByTestId('kit-diff-stat-bar')
    expect(bar.getAttribute('aria-label')).toBe('+30 行新增, -10 行删除')
    expect(bar.textContent).toContain('+30')
    expect(bar.textContent).toContain('-10')

    rerender(<DiffStatBar insertions={null} deletions={null} />)
    const unknownBar = screen.getByTestId('kit-diff-stat-bar')
    expect(unknownBar.getAttribute('aria-label')).toBe('变更统计未知')
    expect(unknownBar.textContent).toContain('--')
  })

  it('7. KbdShortcut & HotkeyHint render multi-key chords', () => {
    render(<HotkeyHint label="全局搜索" keys={['⌘', '⇧', 'F']} />)
    expect(screen.getByText('全局搜索')).toBeTruthy()
    expect(screen.getByText('⌘').tagName).toBe('KBD')
    expect(screen.getByText('⇧').tagName).toBe('KBD')
    expect(screen.getByText('F').tagName).toBe('KBD')

    render(<KbdShortcut keys={['Ctrl', 'K']} separator="+" />)
    expect(screen.getByText('+')).toBeTruthy()
  })

  it('8. ProgressRing enforces unknown-not-zero invariant when value is null', () => {
    const { rerender } = render(<ProgressRing value={null} label="同步进度" />)
    const unknownRing = screen.getByRole('progressbar', { name: '同步进度' })
    expect(unknownRing.getAttribute('data-unknown')).toBe('true')
    expect(unknownRing.getAttribute('aria-valuetext')).toBe('未知')
    expect(unknownRing.textContent).not.toContain('0%')
    expect(unknownRing.textContent).toContain('--')

    rerender(<ProgressRing value={64} label="同步进度" />)
    const activeRing = screen.getByRole('progressbar', { name: '同步进度' })
    expect(activeRing.getAttribute('data-unknown')).toBe('false')
    expect(activeRing.getAttribute('aria-valuenow')).toBe('64')
    expect(activeRing.textContent).toContain('64%')
  })

  it('9. CollapsibleSection toggles content and persists state to localStorage', () => {
    const storageKey = 'test.kit-v2.collapsible'
    const { unmount } = render(
      <CollapsibleSection title="高级配置" badge={3} storageKey={storageKey} defaultOpen={true}>
        <div>内部配置项</div>
      </CollapsibleSection>,
    )

    expect(screen.getByText('内部配置项')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /高级配置/ }))
    expect(screen.queryByText('内部配置项')).toBeNull()
    expect(window.localStorage.getItem(storageKey)).toBe('false')

    unmount()
    render(
      <CollapsibleSection title="高级配置" badge={3} storageKey={storageKey} defaultOpen={true}>
        <div>内部配置项</div>
      </CollapsibleSection>,
    )
    expect(screen.queryByText('内部配置项')).toBeNull()
  })

  it('10. Popover opens on trigger, supports placement, and dismisses on outside pointerdown & Escape', () => {
    render(
      <div>
        <button type="button">外部按钮</button>
        <Popover placement="bottom-end" trigger={<span>触发器</span>}>
          <div>浮层内容</div>
        </Popover>
      </div>,
    )

    fireEvent.click(screen.getByText('触发器'))
    const dialog = screen.getByTestId('kit-popover-content')
    expect(dialog.getAttribute('data-placement')).toBe('bottom-end')
    expect(screen.getByText('浮层内容')).toBeTruthy()

    fireEvent.pointerDown(screen.getByText('外部按钮'))
    expect(screen.queryByTestId('kit-popover-content')).toBeNull()

    fireEvent.click(screen.getByText('触发器'))
    expect(screen.getByTestId('kit-popover-content')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('kit-popover-content')).toBeNull()
  })

  it('11. JsonTreeViewer filters nodes and copies JSONPath on click', () => {
    const writeText = mock(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const onCopyPath = mock(() => {})

    render(
      <JsonTreeViewer
        data={{ service: 'lares', meta: { port: 4173 } }}
        defaultExpandDepth={2}
        onCopyPath={onCopyPath}
      />,
    )

    fireEvent.click(screen.getByLabelText('复制路径 $.meta.port'))
    expect(onCopyPath).toHaveBeenCalledWith('$.meta.port')
    expect(writeText).toHaveBeenCalledWith('$.meta.port')

    fireEvent.change(screen.getByLabelText('过滤 JSON 树'), { target: { value: 'service' } })
    expect(screen.getByText('"lares"')).toBeTruthy()
    expect(screen.queryByText('4173')).toBeNull()
  })

  it('12. EmptyStateCard and SkeletonBlock render clean Graphite states', () => {
    const onAction = mock(() => {})
    render(
      <div>
        <EmptyStateCard
          title="暂无数据"
          description="请创建新项目"
          actionLabel="立即创建"
          onAction={onAction}
        />
        <SkeletonBlock variant="line" lines={3} />
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: '立即创建' }))
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('kit-skeleton-block').children.length).toBe(3)
  })

  it('13. ComponentGalleryWorkspace renders all 12 primitives, density/surface switchers, and TSX snippets', () => {
    render(<ComponentGalleryWorkspace />)
    const workspace = screen.getByTestId('component-gallery-workspace')
    expect(workspace.getAttribute('data-density')).toBe('compact')

    fireEvent.click(screen.getByRole('button', { name: '舒适' }))
    expect(workspace.getAttribute('data-density')).toBe('comfortable')

    fireEvent.click(screen.getByRole('button', { name: 'card' }))
    expect(workspace.className).toContain('bg-card')

    // All 12 showcase cards present
    const cardIds = [
      'drawer',
      'tabs',
      'tags',
      'tree',
      'filter',
      'diff',
      'kbd',
      'ring',
      'collapsible',
      'popover',
      'json',
      'empty',
    ]
    for (const id of cardIds) {
      expect(screen.getByTestId(`gallery-card-${id}`)).toBeTruthy()
    }

    // Toggle TSX snippet preview
    const tsxButtons = screen.getAllByRole('button', { name: 'TSX 代码' })
    fireEvent.click(tsxButtons[0]!)
    expect(screen.getByText(/Graphite slide-over content/)).toBeTruthy()
  })
})
