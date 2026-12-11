import { X } from 'lucide-react'
import { useState, type KeyboardEvent, type ReactNode } from 'react'

export type BadgeVariant = 'neutral' | 'brand' | 'success' | 'warning' | 'destructive' | 'info'

export interface BadgeProps {
  variant?: BadgeVariant
  size?: 'sm' | 'md'
  children: ReactNode
  onRemove?: () => void
  removeLabel?: string
  className?: string
}

const BADGE_VARIANT_CLASS: Record<BadgeVariant, string> = {
  neutral: 'border-hairline bg-control text-foreground',
  brand: 'border-brand/30 bg-brand-soft text-brand',
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  destructive: 'border-destructive/30 bg-destructive/10 text-destructive',
  info: 'border-info/30 bg-info/10 text-info',
}

export function Badge({
  variant = 'neutral',
  size = 'sm',
  children,
  onRemove,
  removeLabel = '移除标签',
  className = '',
}: BadgeProps) {
  const sizeClass = size === 'md' ? 'h-6 px-2.5 text-xs' : 'h-5 px-2 text-[11px]'

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border font-medium leading-none ${BADGE_VARIANT_CLASS[variant]} ${sizeClass} ${className}`}
    >
      <span>{children}</span>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="inline-flex size-3.5 items-center justify-center rounded-full hover:bg-control-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <X className="size-2.5" aria-hidden="true" />
        </button>
      ) : null}
    </span>
  )
}

export interface TagInputProps {
  tags?: string[]
  defaultTags?: string[]
  onChange?: (tags: string[]) => void
  placeholder?: string
  maxTags?: number
  disabled?: boolean
  ariaLabel?: string
  className?: string
}

export function TagInput({
  tags,
  defaultTags = [],
  onChange,
  placeholder = '输入标签后按 Enter...',
  maxTags,
  disabled = false,
  ariaLabel = '标签输入',
  className = '',
}: TagInputProps) {
  const [internalTags, setInternalTags] = useState<string[]>(defaultTags)
  const [draft, setDraft] = useState('')
  const currentTags = tags !== undefined ? tags : internalTags

  const commitTags = (next: string[]) => {
    if (tags === undefined) setInternalTags(next)
    onChange?.(next)
  }

  const addTag = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    if (maxTags !== undefined && currentTags.length >= maxTags) return
    if (currentTags.includes(trimmed)) {
      setDraft('')
      return
    }
    commitTags([...currentTags, trimmed])
    setDraft('')
  }

  const removeTag = (target: string) => {
    commitTags(currentTags.filter((tag) => tag !== target))
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      addTag(draft)
    } else if (event.key === 'Backspace' && draft === '' && currentTags.length > 0) {
      event.preventDefault()
      commitTags(currentTags.slice(0, -1))
    }
  }

  return (
    <div
      data-testid="kit-tag-input"
      className={`flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-hairline bg-card px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-ring ${
        disabled ? 'opacity-50' : ''
      } ${className}`}
    >
      {currentTags.map((tag) => (
        <Badge
          key={tag}
          variant="brand"
          size="md"
          onRemove={disabled ? undefined : () => removeTag(tag)}
          removeLabel={`移除 ${tag}`}
        >
          {tag}
        </Badge>
      ))}
      <input
        type="text"
        value={draft}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={currentTags.length === 0 ? placeholder : ''}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        className="min-w-28 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
    </div>
  )
}
