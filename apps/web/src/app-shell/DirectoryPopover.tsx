import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { FolderTree, Pin, Search, X } from 'lucide-react'
import { NAV_IDS, appStore, useAppState, type NavId } from '../app/app-store'
import { navigateTo } from '../app/router'
import { toast } from '../primitives'
import { useDirectoryPins } from './shell-preferences'

interface DirectoryEntry {
  id: string
  label: string
  meta: string
}

type FlatEntry = DirectoryEntry & { nav: NavId }

const NAV_DIRECTORY_ITEMS: Record<NavId, readonly DirectoryEntry[]> = {
  inbox: [
    { id: 'tree-inbox-attention', label: '待你处理', meta: 'Attention' },
    { id: 'tree-inbox-approvals', label: '审批与确认', meta: 'Approvals' },
    { id: 'tree-inbox-settled', label: '已处理归档', meta: 'Settled' },
  ],
  bots: [
    { id: 'tree-bots-active', label: '运行中 Bot', meta: 'Active' },
    { id: 'tree-bots-routines', label: '定时任务与例程', meta: 'Routines' },
    { id: 'tree-bots-memory', label: '长期记忆与规则', meta: 'Memory' },
  ],
  agents: [
    { id: 'tree-agents-herdr', label: 'Herdr 会话列表', meta: 'Sessions' },
    { id: 'tree-agents-subagents', label: '子代理执行树', meta: 'Depth ≤ 2' },
    { id: 'tree-agents-swarm', label: 'Native Swarm', meta: 'agy / kimi' },
  ],
  connectors: [
    { id: 'tree-connectors-mcp', label: 'MCP 服务接入', meta: 'MCP' },
    { id: 'tree-connectors-channels', label: '外部通道与 Webhook', meta: 'Channels' },
  ],
  assets: [
    { id: 'tree-assets-docs', label: '文档与规范', meta: 'Docs' },
    { id: 'tree-assets-media', label: '媒体与标注', meta: 'Media' },
    { id: 'tree-assets-exports', label: '证据包导出', meta: 'Evidence' },
  ],
  system: [
    { id: 'tree-system-runtime', label: '控制面与 SSE 状态', meta: 'Control Plane' },
    { id: 'tree-system-security', label: '隐私遮罩与权限', meta: 'Owner Scope' },
    { id: 'tree-system-nodes', label: '多机节点 Fleet', meta: 'Nodes' },
  ],
}

/** Every directory entry annotated with its section, so pins can jump across sections. */
const ALL_ENTRIES: readonly FlatEntry[] = NAV_IDS.flatMap((nav) =>
  NAV_DIRECTORY_ITEMS[nav].map((entry) => ({ ...entry, nav })),
)

function matchesQuery(entry: FlatEntry, needle: string): boolean {
  if (!needle) return true
  return `${entry.label} ${entry.meta} ${entry.id}`.toLowerCase().includes(needle)
}

export function DirectoryPopover() {
  const nav = useAppState((s) => s.directoryPopoverNav)

  useEffect(() => {
    if (!nav) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') appStore.closeDirectoryPopover()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [nav])

  if (!nav) return null

  return <DirectoryPanel key={nav} nav={nav} />
}

function DirectoryPanel({ nav }: { nav: NavId }) {
  const [query, setQuery] = useState('')
  const [pins, togglePin] = useDirectoryPins()
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  // The popover is an explicit navigation step: start in the filter so typing narrows immediately.
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const needle = query.trim().toLowerCase()

  const pinned = useMemo(
    () => ALL_ENTRIES.filter((entry) => pins.has(entry.id) && matchesQuery(entry, needle)),
    [pins, needle],
  )
  const sectionEntries = useMemo(
    () =>
      NAV_DIRECTORY_ITEMS[nav]
        .map((entry) => ({ ...entry, nav }))
        .filter((entry) => !pins.has(entry.id) && matchesQuery(entry, needle)),
    [nav, pins, needle],
  )
  const visible = [...pinned, ...sectionEntries]

  useEffect(() => {
    if (highlight >= visible.length) setHighlight(0)
  }, [highlight, visible.length])

  const activate = (entry: FlatEntry) => {
    navigateTo(entry.id === 'tree-system-nodes' ? { kind: 'fleet' } : { kind: 'nav', nav: entry.nav })
    appStore.closeDirectoryPopover()
  }

  const onPin = (entry: FlatEntry) => {
    const willPin = !pins.has(entry.id)
    togglePin(entry.id)
    if (willPin) {
      toast.done(`已固定「${entry.label}」`, {
        description: '已固定条目会置顶显示在所有目录中。',
        action: { label: '撤销', onRun: () => togglePin(entry.id) },
      })
    } else {
      toast.info(`已取消固定「${entry.label}」`, {
        action: { label: '撤销', onRun: () => togglePin(entry.id) },
      })
    }
  }

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (visible.length === 0) return
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((current) => (current + delta + visible.length) % visible.length)
    } else if (event.key === 'Enter') {
      const entry = visible[highlight]
      if (entry) {
        event.preventDefault()
        activate(entry)
      }
    } else if (event.key === 'Escape') {
      if (query) {
        // First Esc clears the filter; the window-level handler closes the popover on the next one.
        event.preventDefault()
        event.stopPropagation()
        setQuery('')
      }
    }
  }

  const renderEntry = (entry: FlatEntry, index: number, showSection: boolean) => {
    const pinnedEntry = pins.has(entry.id)
    const isHighlighted = index === highlight
    return (
      <div
        key={entry.id}
        onMouseEnter={() => setHighlight(index)}
        data-highlight={isHighlighted ? 'true' : undefined}
        className={`group flex items-center gap-1 rounded-md transition-colors duration-100 motion-reduce:transition-none ${
          isHighlighted ? 'bg-control-hover' : ''
        }`}
      >
        <button
          type="button"
          data-testid={entry.id}
          onClick={() => activate(entry)}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md py-row-py pl-2.5 pr-1 text-left text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {showSection ? (
              <span className="shrink-0 rounded-sm bg-control px-1 font-mono text-[10px] text-muted-foreground">
                {entry.nav}
              </span>
            ) : null}
            <span className="truncate">{entry.label}</span>
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{entry.meta}</span>
        </button>
        <button
          type="button"
          data-testid={`pin-${entry.id}`}
          aria-pressed={pinnedEntry}
          aria-label={pinnedEntry ? `取消固定 ${entry.label}` : `固定 ${entry.label}`}
          title={pinnedEntry ? '取消固定' : '固定到所有目录顶部'}
          onClick={() => onPin(entry)}
          className={`mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            pinnedEntry
              ? 'text-brand'
              : 'text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          }`}
        >
          <Pin className={`h-3.5 w-3.5 ${pinnedEntry ? 'fill-current' : ''}`} aria-hidden="true" />
        </button>
      </div>
    )
  }

  return (
    <div
      data-testid="directory-popover"
      role="dialog"
      aria-label="目录导航"
      className="fixed top-12 left-4 z-50 w-72 animate-shell-overlay-in rounded-lg border border-hairline bg-card p-2 shadow-shell-panel motion-reduce:animate-none"
    >
      <div className="flex items-center justify-between px-1 py-1">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <FolderTree className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="uppercase tracking-wider">{nav}</span>
        </span>
        <button
          type="button"
          aria-label="关闭目录弹出层"
          onClick={() => appStore.closeDirectoryPopover()}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <label className="relative mt-1 flex items-center">
        <Search
          className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          data-testid="directory-filter"
          aria-label="过滤目录条目"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setHighlight(0)
          }}
          onKeyDown={onInputKeyDown}
          placeholder="过滤条目…"
          autoComplete="off"
          className="h-control-h w-full rounded-md border border-hairline bg-control pl-7 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none focus:ring-1 focus:ring-ring"
        />
        {query ? (
          <button
            type="button"
            data-testid="directory-filter-clear"
            aria-label="清除过滤"
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
            className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
      </label>

      <div className="mt-2 flex max-h-[min(60vh,420px)] flex-col gap-0.5 overflow-y-auto">
        {pinned.length > 0 ? (
          <>
            <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              已固定
            </div>
            {pinned.map((entry, index) => renderEntry(entry, index, true))}
            <span className="mx-2 my-1.5 h-px bg-hairline" aria-hidden="true" />
          </>
        ) : null}

        {sectionEntries.length > 0 ? (
          sectionEntries.map((entry, index) => renderEntry(entry, pinned.length + index, false))
        ) : pinned.length > 0 ? null : (
          <div
            data-testid="directory-empty"
            className="rounded-md border border-dashed border-hairline px-3 py-5 text-center text-xs text-muted-foreground"
          >
            没有匹配的目录条目。
          </div>
        )}
      </div>
    </div>
  )
}
