import type { ButtonHTMLAttributes, ReactNode } from 'react'

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  active?: boolean
  size?: 'sm' | 'md' | 'touch'
  children: ReactNode
}

const SIZE_CLASSES: Record<NonNullable<IconButtonProps['size']>, string> = {
  sm: 'h-7 w-7 rounded-md',
  md: 'h-8 w-8 rounded-full',
  touch: 'min-h-11 min-w-11 rounded-lg',
}

export function IconButton({
  label,
  active = false,
  size = 'md',
  className = '',
  children,
  type = 'button',
  ...rest
}: IconButtonProps) {
  const tone = active
    ? 'bg-selected text-brand ring-1 ring-brand/40'
    : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'

  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      className={`inline-flex shrink-0 items-center justify-center transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${SIZE_CLASSES[size]} ${tone} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}
