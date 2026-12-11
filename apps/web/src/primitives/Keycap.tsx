import type { ReactNode } from 'react'

export interface KeycapProps {
  children: ReactNode
  className?: string
}

export function Keycap({ children, className = '' }: KeycapProps) {
  return (
    <kbd
      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-key-face px-1.5 font-mono text-[11px] font-medium text-key-ink shadow-hud-key ${className}`}
    >
      {children}
    </kbd>
  )
}
