import { useEffect, useState } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'

export interface FocusModeControllerProps {
  active?: boolean
  onChange?: (active: boolean) => void
  showFloatingPill?: boolean
  className?: string
}

export function FocusModeController({
  active: controlledActive,
  onChange,
  showFloatingPill = true,
  className = '',
}: FocusModeControllerProps) {
  const [internalActive, setInternalActive] = useState(false)
  const isActive = controlledActive ?? internalActive

  const setFocus = (next: boolean) => {
    if (controlledActive === undefined) {
      setInternalActive(next)
    }
    onChange?.(next)
  }

  useEffect(() => {
    if (typeof document === 'undefined') return
    if (isActive) {
      document.documentElement.setAttribute('data-focus-mode', 'true')
    } else {
      document.documentElement.removeAttribute('data-focus-mode')
    }
    return () => {
      document.documentElement.removeAttribute('data-focus-mode')
    }
  }, [isActive])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent) => {
      const isChord = (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z'
      if (isChord) {
        e.preventDefault()
        setFocus(!isActive)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActive, controlledActive])

  return (
    <>
      <button
        type="button"
        onClick={() => setFocus(!isActive)}
        aria-pressed={isActive}
        aria-label={isActive ? '退出专注模式' : '进入专注模式'}
        title="专注模式 (⌘⇧Z)"
        className={`inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline px-2 text-xs font-medium shadow-hud-control transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          isActive
            ? 'bg-selected text-foreground'
            : 'bg-card text-muted-foreground hover:bg-control-hover hover:text-foreground'
        } ${className}`}
      >
        {isActive ? <Minimize2 className="h-3.5 w-3.5 text-brand" /> : <Maximize2 className="h-3.5 w-3.5" />}
        <span>专注</span>
      </button>

      {isActive && showFloatingPill && (
        <div
          role="status"
          aria-label="专注模式状态"
          className="fixed top-12 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-hairline bg-card/95 px-3 py-1 text-xs text-foreground shadow-hud-float backdrop-blur-sm"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-brand" />
          <span>专注模式已开启</span>
          <kbd className="rounded border border-key-edge bg-key-face-2 px-1 py-0.5 font-mono text-[10px] text-key-ink">
            ⌘⇧Z
          </kbd>
          <button
            type="button"
            onClick={() => setFocus(false)}
            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-brand hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            退出
          </button>
        </div>
      )}
    </>
  )
}
