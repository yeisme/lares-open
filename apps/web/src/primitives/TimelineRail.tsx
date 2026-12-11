import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

export type TimelineTone = 'neutral' | 'info' | 'success' | 'warning' | 'destructive'

export interface TimelineNode {
  id: string
  title: string
  /** ISO timestamp (rendered as `<time dateTime>`), or an already formatted string. */
  timestamp?: string
  description?: string
  /** Evidence detail; providing it makes the node collapsible. */
  detail?: ReactNode
  tone?: TimelineTone
  defaultExpanded?: boolean
  /** Right-aligned extra, e.g. a `CopyableCodeChip` with a correlation ID. */
  meta?: ReactNode
}

export interface TimelineRailProps {
  nodes: readonly TimelineNode[]
  /** Id of the current / most relevant step; highlighted with a focus ring. */
  activeId?: string | null
  ariaLabel?: string
  onNodeToggle?: (id: string, expanded: boolean) => void
  className?: string
  testId?: string
}

const DOT_CLASS: Record<TimelineTone, string> = {
  neutral: 'bg-muted-foreground',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
}

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

/** Returns `{ text, iso }`; unparseable input is treated as pre-formatted text. */
export function formatTimestamp(input: string | undefined): { text: string; iso: string | null } | null {
  if (!input) return null
  const date = new Date(input)
  if (Number.isNaN(date.getTime())) return { text: input, iso: null }
  return { text: TIMESTAMP_FORMAT.format(date), iso: date.toISOString() }
}

/**
 * Vertical evidence timeline: tone-coded nodes with timestamps and collapsible detail panels.
 */
export function TimelineRail({
  nodes,
  activeId = null,
  ariaLabel = '时间线',
  onNodeToggle,
  className = '',
  testId = 'timeline-rail',
}: TimelineRailProps) {
  const baseId = useId()
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(nodes.filter((node) => node.defaultExpanded).map((node) => [node.id, true])),
  )

  const toggle = (id: string) => {
    const next = !expanded[id]
    setExpanded((prev) => ({ ...prev, [id]: next }))
    onNodeToggle?.(id, next)
  }

  return (
    <ol data-testid={testId} aria-label={ariaLabel} className={`flex flex-col ${className}`}>
      {nodes.map((node, index) => {
        const expandable = node.detail !== undefined
        const isOpen = Boolean(expanded[node.id])
        const isLast = index === nodes.length - 1
        const isActive = node.id === activeId
        const time = formatTimestamp(node.timestamp)
        const panelId = `${baseId}-${node.id}-panel`
        return (
          <li
            key={node.id}
            data-testid={`${testId}-node-${node.id}`}
            data-active={isActive ? 'true' : undefined}
            className="grid grid-cols-[auto_1fr] gap-x-3"
          >
            <div className="relative flex justify-center" aria-hidden="true">
              <span
                className={`relative z-10 mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-card transition-transform duration-150 motion-reduce:transition-none ${
                  DOT_CLASS[node.tone ?? 'neutral']
                } ${isActive ? 'scale-125 ring-ring' : ''}`}
              />
              {isLast ? null : (
                <span className="absolute bottom-0 left-[calc(50%-0.5px)] top-4 w-px bg-hairline" />
              )}
            </div>

            <div className={`min-w-0 ${isLast ? '' : 'pb-4'}`}>
              <div className="flex flex-wrap items-center gap-2">
                {expandable ? (
                  <button
                    type="button"
                    data-testid={`${testId}-toggle-${node.id}`}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(node.id)}
                    className="group inline-flex items-center gap-1 rounded-sm text-left text-xs font-medium text-foreground hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${
                        isOpen ? 'rotate-90' : ''
                      }`}
                    />
                    <span>{node.title}</span>
                  </button>
                ) : (
                  <span className="text-xs font-medium text-foreground">{node.title}</span>
                )}
                {time ? (
                  <time
                    dateTime={time.iso ?? undefined}
                    className="font-mono text-[11px] text-muted-foreground"
                  >
                    {time.text}
                  </time>
                ) : null}
                {node.meta ? <span className="ml-auto">{node.meta}</span> : null}
              </div>
              {node.description ? (
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{node.description}</p>
              ) : null}
              {expandable ? (
                <div
                  id={panelId}
                  hidden={!isOpen}
                  data-testid={`${testId}-panel-${node.id}`}
                  className="mt-2 rounded-md border border-hairline bg-card p-3"
                >
                  {isOpen ? node.detail : null}
                </div>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
