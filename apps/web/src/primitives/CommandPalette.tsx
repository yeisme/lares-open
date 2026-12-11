import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import {
  captureRestoreTarget,
  keepFocusInside,
  restoreFocus,
} from './dom-utils'
import { Keycap } from './Keycap'

export interface CommandItem {
  id: string
  label: string
  /** Extra match text (aliases, English names). Never displayed. */
  keywords?: string
  /** Section heading; items are rendered grouped in first-appearance order. */
  group: string
  icon?: ReactNode
  /** Hint rendered as a keycap on the trailing edge, e.g. `⌘1`. */
  shortcut?: string
  /** Renders a trailing state pill (toggles, current destination). */
  checked?: boolean
  /** Pill text used when `checked` is true. Default `开`. */
  checkedLabel?: string
  disabled?: boolean
  onSelect: () => void
}

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  items: readonly CommandItem[]
  placeholder?: string
  ariaLabel?: string
  /** Upper bound on rendered results. Default 40. */
  maxResults?: number
  /** When provided, renders a `?` shortcut-guide affordance in the footer. */
  onOpenShortcutGuide?: () => void
  testId?: string
}

/**
 * Subsequence fuzzy score. Higher is better, `null` means "no match".
 * Prefix > substring > in-order subsequence; word boundaries and runs earn bonuses.
 * An empty query matches everything with the same score (original order is preserved).
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const hay = text.toLowerCase()
  const exact = hay.indexOf(q)
  if (exact === 0) return 1000 - hay.length / 100
  if (exact > 0) return 700 - exact - hay.length / 100

  let score = 0
  let cursor = 0
  let lastHit = -2
  for (const ch of q) {
    const found = hay.indexOf(ch, cursor)
    if (found === -1) return null
    const boundary = found === 0 || /[\s/:\-_[.（(，,、]/.test(hay[found - 1] ?? '')
    if (boundary) score += 8
    else if (found === lastHit + 1) score += 5
    else score += 1
    score -= found * 0.05
    lastHit = found
    cursor = found + 1
  }
  return score + 10
}

/** Ranked, filtered and capped command list for a query. */
export function rankCommands(
  items: readonly CommandItem[],
  query: string,
  maxResults = 40,
): CommandItem[] {
  return items
    .map((item) => ({ item, score: fuzzyScore(query, `${item.label} ${item.keywords ?? ''}`) }))
    .filter((entry): entry is { item: CommandItem; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map((entry) => entry.item)
}

interface CommandGroup {
  name: string
  entries: Array<{ item: CommandItem; index: number }>
}

function groupCommands(results: readonly CommandItem[]): CommandGroup[] {
  const groups: CommandGroup[] = []
  const byName = new Map<string, CommandGroup>()
  results.forEach((item, index) => {
    let group = byName.get(item.group)
    if (!group) {
      group = { name: item.group, entries: [] }
      byName.set(item.group, group)
      groups.push(group)
    }
    group.entries.push({ item, index })
  })
  return groups
}

/**
 * `⌘K` command palette: fuzzy search, grouped results, `↑` `↓` `Enter` `Esc`.
 * Focus lands in the input on open and returns to the invoking element on close.
 */
export function CommandPalette({
  open,
  onOpenChange,
  items,
  placeholder = '输入命令或目的地…',
  ariaLabel = '命令面板',
  maxResults = 40,
  onOpenShortcutGuide,
  testId = 'command-palette',
}: CommandPaletteProps) {
  const baseId = useId()
  const listId = `${baseId}-listbox`
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)

  const results = useMemo(() => rankCommands(items, query, maxResults), [items, query, maxResults])
  const groups = useMemo(() => groupCommands(results), [results])
  const enabledIndexes = useMemo(
    () => results.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0),
    [results],
  )

  const activeIndex = useMemo(() => {
    const idx = results.findIndex((item) => item.id === activeId)
    if (idx >= 0 && !results[idx].disabled) return idx
    return enabledIndexes[0] ?? -1
  }, [results, activeId, enabledIndexes])

  // Focus the input on open; hand focus back to the invoking element on close.
  useEffect(() => {
    if (!open) return
    restoreRef.current = captureRestoreTarget()
    setQuery('')
    setActiveId(null)
    inputRef.current?.focus()
    return () => restoreFocus(restoreRef.current)
  }, [open])

  // Keep the active option inside the scrollable list.
  useEffect(() => {
    if (!open || activeIndex < 0) return
    const el = document.getElementById(`${baseId}-option-${activeIndex}`)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex, baseId])

  if (!open) return null

  const step = (delta: 1 | -1): string | null => {
    const count = enabledIndexes.length
    if (count === 0) return null
    const position = enabledIndexes.indexOf(activeIndex)
    const next =
      position === -1
        ? delta === 1
          ? enabledIndexes[0]
          : enabledIndexes[count - 1]
        : enabledIndexes[(position + delta + count) % count]
    return results[next]?.id ?? null
  }

  const choose = (item: CommandItem) => {
    if (item.disabled) return
    onOpenChange(false)
    item.onSelect()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveId(step(1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveId(step(-1))
    } else if (event.key === 'Enter') {
      const item = results[activeIndex]
      if (item) {
        event.preventDefault()
        choose(item)
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onOpenChange(false)
    } else if (event.key === 'Tab') {
      keepFocusInside(event, panelRef.current)
    }
  }

  const openShortcutGuide = () => {
    onOpenChange(false)
    onOpenShortcutGuide?.()
  }

  const activeDomId = activeIndex >= 0 ? `${baseId}-option-${activeIndex}` : undefined

  return (
    <div
      data-testid={testId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false)
      }}
      className="fixed inset-0 z-[60] flex animate-shell-fade-in items-start justify-center bg-overlay px-3 pt-[12vh] sm:px-6 sm:pt-[14vh] motion-reduce:animate-none"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onKeyDown={(event) => keepFocusInside(event, panelRef.current)}
        className="flex w-full max-w-xl animate-shell-overlay-in flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-shell-panel motion-reduce:animate-none"
      >
        <div className="flex items-center gap-2 border-b border-hairline px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            data-testid={`${testId}-input`}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeDomId}
            aria-label={ariaLabel}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveId(null)
            }}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            className="h-control-h min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          {query ? (
            <button
              type="button"
              data-testid={`${testId}-clear`}
              aria-label="清空搜索"
              onClick={() => {
                setQuery('')
                setActiveId(null)
                inputRef.current?.focus()
              }}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <Keycap>esc</Keycap>
        </div>

        <div
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          className="max-h-[min(52vh,420px)] overflow-y-auto p-2"
        >
          {results.length === 0 ? (
            <div
              data-testid={`${testId}-empty`}
              className="rounded-md border border-dashed border-hairline px-3 py-6 text-center text-xs text-muted-foreground"
            >
              没有匹配的命令
            </div>
          ) : (
            groups.map((group) => {
              const headingId = `${baseId}-group-${group.name}`
              return (
                <div key={group.name} role="group" aria-labelledby={headingId}>
                  <div
                    id={headingId}
                    data-testid={`${testId}-group-${group.name}`}
                    className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    {group.name}
                  </div>
                  {group.entries.map(({ item, index }) => {
                    const isActive = index === activeIndex
                    return (
                      <div
                        key={item.id}
                        id={`${baseId}-option-${index}`}
                        role="option"
                        data-testid={`${testId}-option-${item.id}`}
                        data-active={isActive ? 'true' : 'false'}
                        aria-selected={isActive}
                        aria-disabled={item.disabled || undefined}
                        onMouseMove={() => {
                          if (item.id !== activeId) setActiveId(item.id)
                        }}
                        onClick={() => choose(item)}
                        className={`flex min-h-control-h cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-xs transition-colors duration-100 focus:outline-none motion-reduce:transition-none ${
                          item.disabled ? 'cursor-not-allowed opacity-50' : ''
                        } ${isActive ? 'bg-selected text-foreground' : 'text-foreground'}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5 ${
                            isActive ? 'text-brand' : 'text-muted-foreground'
                          }`}
                        >
                          {item.icon}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {item.checked ? (
                          <span className="shrink-0 rounded-sm bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">
                            {item.checkedLabel ?? '开'}
                          </span>
                        ) : null}
                        {item.shortcut ? <Keycap>{item.shortcut}</Keycap> : null}
                      </div>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-hairline px-3 py-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <Keycap>↑</Keycap>
              <Keycap>↓</Keycap>
              <span className="ml-0.5">选择</span>
            </span>
            <span className="flex items-center gap-1">
              <Keycap>↵</Keycap>
              <span className="ml-0.5">打开</span>
            </span>
            <span className="hidden items-center gap-1 sm:flex">
              <Keycap>esc</Keycap>
              <span className="ml-0.5">关闭</span>
            </span>
          </span>
          {onOpenShortcutGuide ? (
            <button
              type="button"
              data-testid={`${testId}-open-shortcuts`}
              onClick={openShortcutGuide}
              className="flex items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Keycap>?</Keycap>
              <span className="ml-0.5">快捷键</span>
            </button>
          ) : null}
        </footer>
      </div>
    </div>
  )
}
