import type { ReactNode } from 'react'

export interface EmptyStateCardProps {
  icon?: ReactNode
  title: string
  description: string
  actionLabel?: string
  onAction?: () => void
  className?: string
}

export function EmptyStateCard({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  className = '',
}: EmptyStateCardProps) {
  return (
    <div
      data-testid="kit-empty-state-card"
      className={`flex flex-col items-center justify-center rounded-lg border border-dashed border-hairline bg-surface-sunken px-6 py-10 text-center ${className}`}
    >
      {icon ? (
        <div className="mb-3 flex size-10 items-center justify-center rounded-full border border-hairline bg-card text-muted-foreground">
          {icon}
        </div>
      ) : null}
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-muted-foreground">{description}</p>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 inline-flex h-8 items-center rounded-md bg-brand px-3.5 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  )
}

export interface SkeletonBlockProps {
  variant?: 'line' | 'card' | 'circle' | 'rect'
  lines?: number
  className?: string
}

export function SkeletonBlock({
  variant = 'line',
  lines = 1,
  className = '',
}: SkeletonBlockProps) {
  const pulseClass = 'bg-muted motion-safe:animate-pulse motion-reduce:animate-none'

  if (variant === 'circle') {
    return (
      <div
        data-testid="kit-skeleton-block"
        aria-hidden="true"
        className={`size-10 rounded-full ${pulseClass} ${className}`}
      />
    )
  }

  if (variant === 'card') {
    return (
      <div
        data-testid="kit-skeleton-block"
        aria-hidden="true"
        className={`space-y-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
      >
        <div className={`h-4 w-1/3 rounded-sm ${pulseClass}`} />
        <div className={`h-3 w-full rounded-sm ${pulseClass}`} />
        <div className={`h-3 w-4/5 rounded-sm ${pulseClass}`} />
      </div>
    )
  }

  if (variant === 'rect') {
    return (
      <div
        data-testid="kit-skeleton-block"
        aria-hidden="true"
        className={`h-24 w-full rounded-lg ${pulseClass} ${className}`}
      />
    )
  }

  return (
    <div data-testid="kit-skeleton-block" aria-hidden="true" className={`space-y-2 ${className}`}>
      {Array.from({ length: Math.max(1, lines) }).map((_, index) => (
        <div
          key={index}
          className={`h-3.5 rounded-sm ${pulseClass} ${
            index === lines - 1 && lines > 1 ? 'w-3/4' : 'w-full'
          }`}
        />
      ))}
    </div>
  )
}
