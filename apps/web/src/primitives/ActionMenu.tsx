import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Check } from 'lucide-react'
import { Keycap } from './Keycap'

export interface ActionMenuItem {
  id: string
  label: string
  /** Accessible name when the visible `label` is abbreviated. */
  ariaLabel?: string
  icon?: ReactNode
  /** Hint rendered as a keycap on the trailing edge. */
  shortcut?: string
  /** Section heading; items sharing a label are grouped in first-appearance order. */
  group?: string
  destructive?: boolean
  /** Kept focusable (`aria-disabled`) so screen-reader users can discover the action. */
  disabled?: boolean
  /** When defined the row is a `menuitemcheckbox` with a trailing check mark. */
  checked?: boolean
  onSelect: () => void
  /** Overrides the row's data-testid (default `action-menu-item-{id}`). */
  testId?: string
}

export interface ActionMenuTriggerProps {
  onClick: (event: MouseEvent<HTMLElement>) => void
  'aria-expanded': boolean
  'aria-haspopup': 'menu'
}

export interface ActionMenuProps {
  items: readonly ActionMenuItem[]
  /** Render prop: spread the props it receives onto your trigger button. */
  trigger: (props: ActionMenuTriggerProps) => ReactNode
  align?: 'start' | 'end'
  ariaLabel?: string
  defaultOpen?: boolean
  /** Controlled open state; omit for uncontrolled usage. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  menuTestId?: string
  /** data-testid for the wrapper element (the trigger's positioning context). */
  testId?: string
  className?: string
}

interface MenuGroup {
  label?: string
  items: ActionMenuItem[]
}

function groupItems(items: readonly ActionMenuItem[]): MenuGroup[] {
  const groups: MenuGroup[] = []
  const byLabel = new Map<string, MenuGroup>()
  for (const item of items) {
    const label = item.group
    if (label === undefined) {
      groups.push({ items: [item] })
      continue
    }
    let group = byLabel.get(label)
    if (!group) {
      group = { label, items: [] }
      byLabel.set(label, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

const TYPEAHEAD_RESET_MS = 800

/**
 * Keyboard-navigable popover menu: `↑` `↓` `Home` `End`, type-to-jump, `Esc` dismiss
 * (focus returns to the trigger), outside click and focus-out close.
 */
export function ActionMenu({
  items,
  trigger,
  align = 'end',
  ariaLabel,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  menuTestId = 'action-menu',
  testId,
  className = '',
}: ActionMenuProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const open = controlledOpen ?? internalOpen
  const [activeId, setActiveId] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLDivElement>(null)
  const onOpenChangeRef = useRef(onOpenChange)
  const itemsRef = useRef(items)
  const typeaheadRef = useRef({ chars: '', at: 0 })

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange
    itemsRef.current = items
  }, [onOpenChange, items])

  const changeOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChangeRef.current?.(next)
  }

  const focusItem = (id: string | null) => {
    if (!id || !menuRef.current) return
    const el = Array.from(menuRef.current.querySelectorAll<HTMLElement>('[role^="menuitem"]')).find(
      (node) => node.dataset.menuItem === id,
    )
    el?.focus()
  }

  // On open: focus the first enabled item and arm the outside-click / focus-out dismissals.
  useEffect(() => {
    if (!open) {
      setActiveId(null)
      return
    }
    const first = itemsRef.current.find((item) => !item.disabled) ?? itemsRef.current[0]
    setActiveId(first?.id ?? null)
    focusItem(first?.id ?? null)
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current
      if (root && !root.contains(event.target as globalThis.Node)) changeOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const focusTrigger = () => {
    triggerRef.current?.querySelector<HTMLElement>('button,[href],[tabindex]')?.focus()
  }

  const closeAndFocusTrigger = () => {
    changeOpen(false)
    focusTrigger()
  }

  const activate = (item: ActionMenuItem) => {
    if (item.disabled) return
    changeOpen(false)
    focusTrigger()
    item.onSelect()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const enabled = items.filter((item) => !item.disabled)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeAndFocusTrigger()
      return
    }
    if (event.key === 'Tab') {
      changeOpen(false)
      return
    }
    if (enabled.length === 0) return
    const currentIndex = enabled.findIndex((item) => item.id === activeId)
    let next: ActionMenuItem | undefined
    if (event.key === 'Enter' || event.key === ' ') {
      // Activate explicitly: not every environment synthesizes a click for a focused menu item.
      const current = enabled[currentIndex]
      if (current) {
        event.preventDefault()
        activate(current)
      }
      return
    }
    if (event.key === 'ArrowDown') {
      next = enabled[(currentIndex + 1) % enabled.length]
    } else if (event.key === 'ArrowUp') {
      next = enabled[currentIndex <= 0 ? enabled.length - 1 : currentIndex - 1]
    } else if (event.key === 'Home') {
      next = enabled[0]
    } else if (event.key === 'End') {
      next = enabled[enabled.length - 1]
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const now = Date.now()
      if (now - typeaheadRef.current.at > TYPEAHEAD_RESET_MS) typeaheadRef.current.chars = ''
      typeaheadRef.current.chars += event.key.toLowerCase()
      typeaheadRef.current.at = now
      const chars = typeaheadRef.current.chars
      const from = currentIndex < 0 ? 0 : currentIndex + 1
      const ordered = [...enabled.slice(from), ...enabled.slice(0, from)]
      next = ordered.find((item) => item.label.toLowerCase().startsWith(chars))
    }
    if (!next) return
    event.preventDefault()
    setActiveId(next.id)
    focusItem(next.id)
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!open) return
    const next = event.relatedTarget as globalThis.Node | null
    if (next && rootRef.current?.contains(next)) return
    changeOpen(false)
  }

  return (
    <div
      ref={rootRef}
      data-testid={testId}
      data-state={open ? 'open' : 'closed'}
      onBlur={onBlur}
      className={`relative inline-flex ${className}`}
    >
      <div ref={triggerRef} className="inline-flex">
        {trigger({
          onClick: () => changeOpen(!open),
          'aria-expanded': open,
          'aria-haspopup': 'menu',
        })}
      </div>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={ariaLabel}
          data-testid={menuTestId}
          onKeyDown={onKeyDown}
          className={`absolute top-full z-50 mt-1 min-w-44 animate-shell-overlay-in overflow-hidden rounded-lg border border-hairline bg-card p-1 shadow-shell-panel motion-reduce:animate-none ${
            align === 'end' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'
          }`}
        >
          {groupItems(items).map((group, groupIndex) => {
            const headingId = group.label ? `action-menu-group-${groupIndex}-${group.label}` : undefined
            return (
              <div
                key={group.label ?? groupIndex}
                role={group.label ? 'group' : 'presentation'}
                aria-labelledby={group.label ? headingId : undefined}
              >
                {group.label ? (
                  <div
                    id={headingId}
                    className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    {group.label}
                  </div>
                ) : null}
                {group.items.map((item) => {
                  const isActive = item.id === activeId
                  const tone = item.disabled
                    ? 'cursor-not-allowed text-muted-foreground opacity-50'
                    : item.destructive
                      ? isActive
                        ? 'bg-destructive/10 text-destructive'
                        : 'text-destructive hover:bg-destructive/10'
                      : isActive
                        ? 'bg-selected text-foreground'
                        : 'text-foreground hover:bg-control-hover'
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                      aria-checked={item.checked}
                      aria-label={item.ariaLabel}
                      aria-disabled={item.disabled || undefined}
                      data-menu-item={item.id}
                      data-testid={item.testId ?? `action-menu-item-${item.id}`}
                      tabIndex={-1}
                      onMouseEnter={() => setActiveId(item.id)}
                      onClick={() => activate(item)}
                      className={`flex h-control-h w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors duration-100 focus:outline-none motion-reduce:transition-none ${tone}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5 ${
                          item.destructive ? 'text-destructive' : 'text-muted-foreground'
                        }`}
                      >
                        {item.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.checked !== undefined ? (
                        <Check
                          aria-hidden="true"
                          className={`h-3.5 w-3.5 shrink-0 ${item.checked ? 'text-brand' : 'opacity-0'}`}
                        />
                      ) : null}
                      {item.shortcut ? <Keycap>{item.shortcut}</Keycap> : null}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
