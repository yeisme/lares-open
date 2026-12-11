import { useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'

export interface BreadcrumbSibling {
  id: string
  label: string
  href?: string
}

export interface BreadcrumbSegment {
  id: string
  label: string
  siblings?: BreadcrumbSibling[]
}

export interface QuickJumpBreadcrumbsProps {
  segments: BreadcrumbSegment[]
  onNavigate?: (segment: BreadcrumbSegment, sibling: BreadcrumbSibling) => void
  className?: string
}

export function QuickJumpBreadcrumbs({
  segments,
  onNavigate,
  className = '',
}: QuickJumpBreadcrumbsProps) {
  const [openSegmentId, setOpenSegmentId] = useState<string | null>(null)

  return (
    <nav aria-label="工作区快速跳转面包屑" className={`inline-flex items-center gap-1 text-xs ${className}`}>
      <ol className="flex items-center gap-1">
        {segments.map((seg, idx) => {
          const hasSiblings = Boolean(seg.siblings && seg.siblings.length > 0)
          const isOpen = openSegmentId === seg.id
          const isLast = idx === segments.length - 1

          return (
            <li key={seg.id} className="relative flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />}

              <button
                type="button"
                onClick={() => {
                  if (!hasSiblings) return
                  setOpenSegmentId((prev) => (prev === seg.id ? null : seg.id))
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setOpenSegmentId(null)
                }}
                aria-expanded={hasSiblings ? isOpen : undefined}
                aria-haspopup={hasSiblings ? 'menu' : undefined}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isLast ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'
                } ${hasSiblings ? 'hover:bg-control-hover hover:text-foreground' : 'cursor-default'}`}
              >
                <span className="max-w-36 truncate">{seg.label}</span>
                {hasSiblings && <ChevronDown className="h-3 w-3 opacity-70" />}
              </button>

              {isOpen && seg.siblings && (
                <div
                  role="menu"
                  aria-label={`${seg.label} 同级切换`}
                  className="absolute left-0 top-7 z-50 min-w-44 rounded-lg border border-hairline bg-card p-1 text-card-foreground shadow-hud-lift"
                >
                  {seg.siblings.map((sib) => {
                    const isCurrent = sib.label === seg.label || sib.id === seg.id
                    return (
                      <button
                        key={sib.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpenSegmentId(null)
                          onNavigate?.(seg, sib)
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                          isCurrent
                            ? 'bg-selected font-medium text-foreground'
                            : 'text-foreground hover:bg-control-hover'
                        }`}
                      >
                        <span className="truncate">{sib.label}</span>
                        {isCurrent && <Check className="h-3 w-3 shrink-0 text-brand" />}
                      </button>
                    )
                  })}
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
