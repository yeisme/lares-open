import { useEffect, useState } from 'react'
import { Keyboard } from 'lucide-react'

export interface KeyChordEventLike {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

const IGNORED_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock'])

export function formatKeyChord(e: KeyChordEventLike): string | null {
  if (!e.key || IGNORED_KEYS.has(e.key)) return null

  const hasModifier = Boolean(e.metaKey || e.ctrlKey || e.altKey)
  const isSpecial = e.key === 'Escape'

  if (!hasModifier && !isSpecial) return null

  const parts: string[] = []
  if (e.metaKey) parts.push('⌘')
  if (e.ctrlKey) parts.push('⌃')
  if (e.altKey) parts.push('⌥')
  if (e.shiftKey) parts.push('⇧')

  const keyLabel =
    e.key === 'Escape'
      ? 'Esc'
      : e.key.length === 1
        ? e.key.toUpperCase()
        : e.key

  parts.push(keyLabel)
  return parts.join('')
}

interface ChordEntry {
  id: number
  label: string
}

export interface KeyboardChordTrainerProps {
  enabled?: boolean
  onToggle?: (enabled: boolean) => void
  fadeAfterMs?: number
  showToggle?: boolean
  className?: string
}

export function KeyboardChordTrainer({
  enabled: controlledEnabled,
  onToggle,
  fadeAfterMs = 2200,
  showToggle = true,
  className = '',
}: KeyboardChordTrainerProps) {
  const [internalEnabled, setInternalEnabled] = useState(false)
  const isEnabled = controlledEnabled ?? internalEnabled
  const [chords, setChords] = useState<ChordEntry[]>([])

  const setEnabled = (next: boolean) => {
    if (controlledEnabled === undefined) {
      setInternalEnabled(next)
    }
    onToggle?.(next)
  }

  useEffect(() => {
    if (!isEnabled || typeof window === 'undefined') {
      setChords([])
      return
    }

    let seq = 0
    const timers = new Set<ReturnType<typeof setTimeout>>()

    const onKeyDown = (e: KeyboardEvent) => {
      const label = formatKeyChord(e)
      if (!label) return
      const id = ++seq
      setChords((prev) => [...prev.slice(-3), { id, label }])
      const timer = setTimeout(() => {
        setChords((prev) => prev.filter((item) => item.id !== id))
        timers.delete(timer)
      }, fadeAfterMs)
      timers.add(timer)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      for (const t of timers) clearTimeout(t)
    }
  }, [isEnabled, fadeAfterMs])

  return (
    <>
      {showToggle && (
        <button
          type="button"
          onClick={() => setEnabled(!isEnabled)}
          aria-pressed={isEnabled}
          aria-label="按键提示 HUD"
          className={`inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline px-2 text-xs font-medium shadow-hud-control transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            isEnabled
              ? 'bg-selected text-foreground'
              : 'bg-card text-muted-foreground hover:bg-control-hover hover:text-foreground'
          } ${className}`}
        >
          <Keyboard className="h-3.5 w-3.5" />
          <span>按键 HUD</span>
        </button>
      )}

      {isEnabled && chords.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          aria-label="最近快捷键"
          className="pointer-events-none fixed bottom-14 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-hairline bg-card/95 px-3 py-1.5 shadow-hud-lift backdrop-blur-sm"
        >
          {chords.map((chord) => (
            <kbd
              key={chord.id}
              className="rounded border border-key-edge bg-key-face px-2 py-0.5 font-mono text-xs font-semibold text-key-ink shadow-hud-key"
            >
              {chord.label}
            </kbd>
          ))}
        </div>
      )}
    </>
  )
}
