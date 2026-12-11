import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start'

export interface PopoverProps {
  trigger: ReactNode
  children: ReactNode
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  placement?: PopoverPlacement
  ariaLabel?: string
  className?: string
  contentClassName?: string
}

const PLACEMENT_CLASS: Record<PopoverPlacement, string> = {
  'bottom-start': 'top-full left-0 mt-1.5',
  'bottom-end': 'top-full right-0 mt-1.5',
  'top-start': 'bottom-full left-0 mb-1.5',
}

export function Popover({
  trigger,
  children,
  open,
  defaultOpen = false,
  onOpenChange,
  placement = 'bottom-start',
  ariaLabel = '弹出层',
  className = '',
  contentClassName = '',
}: PopoverProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const containerRef = useRef<HTMLDivElement>(null)
  const contentId = useId()
  const isOpen = open !== undefined ? open : internalOpen

  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  useEffect(() => {
    if (!isOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  return (
    <div ref={containerRef} data-testid="kit-popover" className={`relative inline-block ${className}`}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        aria-controls={contentId}
        onClick={() => setOpen(!isOpen)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setOpen(!isOpen)
          }
        }}
        className="inline-flex cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {trigger}
      </div>

      {isOpen ? (
        <div
          id={contentId}
          role="dialog"
          aria-modal="false"
          aria-label={ariaLabel}
          data-placement={placement}
          data-testid="kit-popover-content"
          className={`absolute z-40 min-w-56 rounded-lg border border-hairline bg-card p-3 text-xs text-card-foreground shadow-hud-float motion-safe:animate-shell-overlay-in motion-reduce:animate-none ${PLACEMENT_CLASS[placement]} ${contentClassName}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}
