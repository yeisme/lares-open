import { ChevronRight } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'

export interface CollapsibleSectionProps {
  title: string
  subtitle?: string
  badge?: string | number
  headerAction?: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  storageKey?: string
  children: ReactNode
  className?: string
}

function readStoredOpen(storageKey: string | undefined, fallback: boolean): boolean {
  if (!storageKey || typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === 'true') return true
    if (raw === 'false') return false
  } catch {
    // Ignore storage quota / security restrictions
  }
  return fallback
}

export function CollapsibleSection({
  title,
  subtitle,
  badge,
  headerAction,
  defaultOpen = true,
  open,
  onOpenChange,
  storageKey,
  children,
  className = '',
}: CollapsibleSectionProps) {
  const panelId = useId()
  const [internalOpen, setInternalOpen] = useState<boolean>(() =>
    readStoredOpen(storageKey, defaultOpen),
  )

  const isOpen = open !== undefined ? open : internalOpen

  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return
    try {
      window.localStorage.setItem(storageKey, String(isOpen))
    } catch {
      // Ignore storage errors
    }
  }, [storageKey, isOpen])

  const toggle = () => {
    const next = !isOpen
    if (open === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  return (
    <section
      data-testid="kit-collapsible-section"
      data-open={isOpen ? 'true' : 'false'}
      className={`overflow-hidden rounded-lg border border-hairline bg-card ${className}`}
    >
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={toggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            className={`size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-reduce:transition-none ${
              isOpen ? 'rotate-90' : ''
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-semibold text-foreground">{title}</span>
              {badge !== undefined ? (
                <span className="rounded-full bg-control px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                  {badge}
                </span>
              ) : null}
            </div>
            {subtitle ? (
              <p className="truncate text-[11px] text-muted-foreground">{subtitle}</p>
            ) : null}
          </div>
        </button>
        {headerAction ? (
          <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
            {headerAction}
          </div>
        ) : null}
      </div>

      {isOpen ? (
        <div id={panelId} className="border-t border-hairline px-3.5 py-3 text-xs text-foreground">
          {children}
        </div>
      ) : null}
    </section>
  )
}
