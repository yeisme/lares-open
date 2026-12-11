import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'
import { captureRestoreTarget, keepFocusInside, restoreFocus } from './dom-utils'
import { Keycap } from './Keycap'

export interface ShortcutEntry {
  /** One entry per keycap; list several to show alternatives, e.g. `['1', '2', '3', 'Esc']`. */
  keys: readonly string[]
  label: string
  /** Secondary line explaining a condition or exception. */
  note?: string
}

export interface ShortcutGroup {
  title: string
  shortcuts: readonly ShortcutEntry[]
}

/**
 * Canonical shell cheat sheet. Single-key shortcuts are ignored while typing in inputs/textareas;
 * `⌘` maps to Ctrl on Windows / Linux.
 */
export const DEFAULT_SHELL_SHORTCUTS: readonly ShortcutGroup[] = [
  {
    title: '全局',
    shortcuts: [
      { keys: ['⌘K'], label: '打开命令面板' },
      { keys: ['?'], label: '快捷键速查表' },
      { keys: ['I'], label: '打开 / 关闭上下文抽屉' },
      { keys: ['T'], label: '切换深色石墨 / 浅色主题' },
      { keys: ['⌘1..⌘8'], label: '切换工作区工具', note: '文档工作室内 ⌘1 / ⌘2 / ⌘3 优先切换阅读 / 块编辑 / 源码模式' },
    ],
  },
  {
    title: '工作台',
    shortcuts: [
      { keys: ['⌘/'], label: '唤起 / 收起 /btw 旁路速问' },
      { keys: ['⌘P'], label: '快速打开文件（只读代码审阅）' },
      { keys: ['⌘⇧F'], label: '工作区搜索（只读代码审阅）' },
      { keys: ['⌘S'], label: '保存草稿（代码审阅 / 文档工作室）' },
      { keys: ['1', '2', '3', 'Esc'], label: '选择 CLI 交互选项（Herdr 会话）' },
      { keys: ['⌘0'], label: '适应窗口（媒体审阅台）' },
    ],
  },
]

export interface ShortcutListProps {
  groups: readonly ShortcutGroup[]
  /** 2 = side-by-side sheet (modal), 1 = stacked (drawer tab). */
  columns?: 1 | 2
  className?: string
}

/** Grouped shortcut rows rendered as a definition list. Reused by the drawer's 快捷键 tab. */
export function ShortcutList({ groups, columns = 2, className = '' }: ShortcutListProps) {
  return (
    <div
      className={`grid gap-x-8 gap-y-5 ${columns === 2 ? 'sm:grid-cols-2' : 'grid-cols-1'} ${className}`}
    >
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title} className="min-w-0">
          <h3 className="mb-1 px-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {group.title}
          </h3>
          <dl className="flex flex-col">
            {group.shortcuts.map((shortcut) => (
              <div
                key={shortcut.label}
                className="flex items-center justify-between gap-4 rounded-md px-1.5 py-row-py hover:bg-control-hover"
              >
                <dt className="min-w-0">
                  <span className="block text-xs text-foreground">{shortcut.label}</span>
                  {shortcut.note ? (
                    <span className="block text-[11px] leading-snug text-muted-foreground">
                      {shortcut.note}
                    </span>
                  ) : null}
                </dt>
                <dd className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                  {shortcut.keys.map((key, index) => (
                    <span key={`${shortcut.label}-${key}-${index}`} className="flex items-center gap-1">
                      {index > 0 ? (
                        <span className="text-[11px] text-muted-foreground" aria-hidden="true">
                          /
                        </span>
                      ) : null}
                      <Keycap>{key}</Keycap>
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}

export interface ShortcutGuideModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  groups?: readonly ShortcutGroup[]
  title?: string
  testId?: string
}

/**
 * `?` keyboard shortcut cheat sheet: grouped two-column sheet, focus is trapped while open
 * and returns to the invoking element on close.
 */
export function ShortcutGuideModal({
  open,
  onOpenChange,
  groups = DEFAULT_SHELL_SHORTCUTS,
  title = '键盘快捷键',
  testId = 'shortcut-guide',
}: ShortcutGuideModalProps) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const changeRef = useRef(onOpenChange)

  useEffect(() => {
    changeRef.current = onOpenChange
  }, [onOpenChange])

  useEffect(() => {
    if (!open) return
    restoreRef.current = captureRestoreTarget()
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        changeRef.current(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      restoreFocus(restoreRef.current)
    }
  }, [open])

  if (!open) return null

  return (
    <div
      data-testid={testId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false)
      }}
      className="fixed inset-0 z-[60] flex animate-shell-fade-in items-center justify-center bg-overlay p-4 motion-reduce:animate-none"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => keepFocusInside(event, panelRef.current)}
        className="flex max-h-[min(80vh,640px)] w-full max-w-2xl animate-shell-overlay-in flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-shell-panel motion-reduce:animate-none"
      >
        <header className="flex items-start justify-between gap-4 border-b border-hairline px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-foreground">
              {title}
            </h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              macOS 使用 ⌘，Windows / Linux 使用 Ctrl；在输入框中打字时单键快捷键不生效。
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            data-testid={`${testId}-close`}
            aria-label="关闭快捷键速查表"
            onClick={() => onOpenChange(false)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>
        <div className="overflow-y-auto p-4">
          <ShortcutList groups={groups} columns={2} />
        </div>
      </div>
    </div>
  )
}
