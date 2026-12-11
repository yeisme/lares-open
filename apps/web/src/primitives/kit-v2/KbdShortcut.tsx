export interface KbdShortcutProps {
  keys: string[]
  separator?: string
  size?: 'sm' | 'md'
  className?: string
}

export function KbdShortcut({
  keys,
  separator,
  size = 'sm',
  className = '',
}: KbdShortcutProps) {
  const keycapSize =
    size === 'md' ? 'h-6 min-w-6 px-2 text-xs' : 'h-5 min-w-5 px-1.5 text-[11px]'

  return (
    <span
      data-testid="kit-kbd-shortcut"
      className={`inline-flex items-center gap-1 ${className}`}
    >
      {keys.map((key, index) => (
        <span key={`${key}-${index}`} className="inline-flex items-center gap-1">
          {separator && index > 0 ? (
            <span className="text-[10px] text-muted-foreground" aria-hidden="true">
              {separator}
            </span>
          ) : null}
          <kbd
            className={`inline-flex items-center justify-center rounded-sm border border-key-edge/70 bg-key-face font-mono font-medium text-key-ink shadow-hud-key ${keycapSize}`}
          >
            {key}
          </kbd>
        </span>
      ))}
    </span>
  )
}

export interface HotkeyHintProps {
  label: string
  keys: string[]
  separator?: string
  className?: string
}

export function HotkeyHint({ label, keys, separator, className = '' }: HotkeyHintProps) {
  return (
    <span
      data-testid="kit-hotkey-hint"
      className={`inline-flex items-center gap-2 text-xs text-muted-foreground ${className}`}
    >
      <span>{label}</span>
      <KbdShortcut keys={keys} separator={separator} size="sm" />
    </span>
  )
}
