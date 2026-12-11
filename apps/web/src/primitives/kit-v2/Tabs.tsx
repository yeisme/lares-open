import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface TabItem {
  id: string
  label: string
  badge?: number | string
  disabled?: boolean
  icon?: ReactNode
  content?: ReactNode
}

export interface TabsProps {
  items: TabItem[]
  value?: string
  defaultValue?: string
  onValueChange?: (id: string) => void
  variant?: 'underline' | 'pill'
  ariaLabel?: string
  className?: string
  panelClassName?: string
}

export function Tabs({
  items,
  value,
  defaultValue,
  onValueChange,
  variant = 'underline',
  ariaLabel = '标签页导航',
  className = '',
  panelClassName = '',
}: TabsProps) {
  const baseId = useId()
  const firstEnabled = items.find((item) => !item.disabled)?.id ?? items[0]?.id ?? ''
  const [internalValue, setInternalValue] = useState(defaultValue ?? firstEnabled)
  const activeId = value !== undefined ? value : internalValue
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const selectTab = (id: string) => {
    if (value === undefined) setInternalValue(id)
    onValueChange?.(id)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const enabledItems = items.filter((item) => !item.disabled)
    if (enabledItems.length === 0) return

    const currentIndex = enabledItems.findIndex((item) => item.id === activeId)
    let nextIndex = -1

    switch (event.key) {
      case 'ArrowRight':
        nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % enabledItems.length
        break
      case 'ArrowLeft':
        nextIndex =
          currentIndex === -1
            ? enabledItems.length - 1
            : (currentIndex - 1 + enabledItems.length) % enabledItems.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = enabledItems.length - 1
        break
      default:
        return
    }

    event.preventDefault()
    const nextItem = enabledItems[nextIndex]
    if (!nextItem) return
    selectTab(nextItem.id)
    tabRefs.current[nextItem.id]?.focus()
  }

  const activeItem = items.find((item) => item.id === activeId) ?? items[0]

  const listClasses =
    variant === 'pill'
      ? 'inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface-sunken p-1'
      : 'flex items-center gap-1 border-b border-hairline'

  return (
    <div className={className} data-testid="kit-tabs" data-variant={variant}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        className={listClasses}
      >
        {items.map((item) => {
          const isSelected = item.id === activeId
          const tabId = `${baseId}-tab-${item.id}`
          const panelId = `${baseId}-panel-${item.id}`

          const itemClasses =
            variant === 'pill'
              ? isSelected
                ? 'rounded-md bg-card text-foreground shadow-hud-control'
                : 'rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground'
              : isSelected
                ? 'border-b-2 border-brand text-foreground'
                : 'border-b-2 border-transparent text-muted-foreground hover:text-foreground'

          return (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[item.id] = el
              }}
              id={tabId}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={panelId}
              disabled={item.disabled}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => {
                if (!item.disabled) selectTab(item.id)
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none ${itemClasses}`}
            >
              {item.icon ? <span className="shrink-0">{item.icon}</span> : null}
              <span>{item.label}</span>
              {item.badge !== undefined ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    isSelected
                      ? 'bg-brand-soft text-brand'
                      : 'bg-control text-muted-foreground'
                  }`}
                >
                  {item.badge}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      {activeItem && activeItem.content !== undefined ? (
        <div
          id={`${baseId}-panel-${activeItem.id}`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${activeItem.id}`}
          tabIndex={0}
          className={`pt-3 focus:outline-none ${panelClassName}`}
        >
          {activeItem.content}
        </div>
      ) : null}
    </div>
  )
}
