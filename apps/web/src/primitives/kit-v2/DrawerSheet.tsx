import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ReactNode } from 'react'

export interface DrawerSheetProps {
  open: boolean
  onClose: () => void
  side?: 'right' | 'bottom'
  title: string
  description?: string
  headerExtra?: ReactNode
  footer?: ReactNode
  children: ReactNode
  closeOnBackdrop?: boolean
  sizeClassName?: string
  className?: string
}

export function DrawerSheet({
  open,
  onClose,
  side = 'right',
  title,
  description,
  headerExtra,
  footer,
  children,
  closeOnBackdrop = true,
  sizeClassName,
  className = '',
}: DrawerSheetProps) {
  const titleId = useId()
  const descId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    panelRef.current?.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      previousFocusRef.current?.focus?.()
    }
  }, [open, onClose])

  if (!open) return null

  const positionClasses =
    side === 'right'
      ? `inset-y-0 right-0 h-full border-l ${sizeClassName ?? 'w-full max-w-md'}`
      : `inset-x-0 bottom-0 w-full border-t rounded-t-lg ${sizeClassName ?? 'max-h-[80vh]'}`

  return (
    <div
      data-testid="drawer-sheet-backdrop"
      onClick={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) {
          onClose()
        }
      }}
      className="fixed inset-0 z-50 bg-overlay motion-safe:animate-shell-fade-in motion-reduce:animate-none"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        data-testid="drawer-sheet-panel"
        data-side={side}
        tabIndex={-1}
        className={`fixed flex flex-col border-hairline bg-card text-card-foreground shadow-hud-lift focus:outline-none motion-safe:animate-shell-overlay-in motion-reduce:animate-none ${positionClasses} ${className}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-hairline px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-sm font-semibold text-foreground">
              {title}
            </h2>
            {description ? (
              <p id={descId} className="mt-1 text-xs text-muted-foreground">
                {description}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerExtra}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭抽屉"
              className="inline-flex size-7 items-center justify-center rounded-md bg-control text-muted-foreground transition-colors hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {footer ? (
          <div className="flex items-center justify-end gap-2 border-t border-hairline bg-surface-sunken px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  )
}
