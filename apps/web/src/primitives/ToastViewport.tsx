import { useCallback, useEffect, useState } from 'react'
import { CircleCheck, CircleX, Info, TriangleAlert, X } from 'lucide-react'
import { prefersReducedMotion } from './dom-utils'
import { toastStore, useToasts, type ToastRecord, type ToastTone } from './toast-store'

export type ToastPosition = 'bottom-right' | 'bottom-center' | 'top-right'

export interface ToastViewportProps {
  position?: ToastPosition
  className?: string
}

/** Exit transition length; collapses to an instant removal under prefers-reduced-motion. */
const EXIT_MS = 160

const POSITION_CLASS: Record<ToastPosition, string> = {
  'bottom-right': 'bottom-20 right-3 sm:bottom-4 sm:right-4',
  'bottom-center': 'bottom-20 inset-x-3 sm:bottom-4 sm:inset-x-0 sm:mx-auto',
  'top-right': 'top-14 right-3 sm:top-12 sm:right-4',
}

const TONE_ICON: Record<ToastTone, typeof Info> = {
  done: CircleCheck,
  warning: TriangleAlert,
  failed: CircleX,
  info: Info,
}

const TONE_CLASS: Record<ToastTone, string> = {
  done: 'text-success',
  warning: 'text-warning',
  failed: 'text-destructive',
  info: 'text-info',
}

interface ToastCardProps {
  toast: ToastRecord
  onDismiss: (id: number) => void
}

function ToastCard({ toast, onDismiss }: ToastCardProps) {
  const [leaving, setLeaving] = useState(false)
  const [paused, setPaused] = useState(false)
  const Icon = TONE_ICON[toast.tone]

  // Auto-dismiss; hovering or focusing a toast pauses the countdown.
  useEffect(() => {
    if (leaving || paused || toast.duration <= 0) return
    const id = window.setTimeout(() => setLeaving(true), toast.duration)
    return () => window.clearTimeout(id)
  }, [leaving, paused, toast.duration, toast.id])

  // Leaving → wait for the slide-out transition, then remove from the store.
  useEffect(() => {
    if (!leaving) return
    if (prefersReducedMotion()) {
      onDismiss(toast.id)
      return
    }
    const id = window.setTimeout(() => onDismiss(toast.id), EXIT_MS)
    return () => window.clearTimeout(id)
  }, [leaving, onDismiss, toast.id])

  const beginDismiss = useCallback(() => setLeaving(true), [])

  const runAction = () => {
    toast.action?.onRun()
    setLeaving(true)
  }

  return (
    <div
      data-testid="toast"
      data-tone={toast.tone}
      data-leaving={leaving ? 'true' : 'false'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex animate-shell-toast-in items-start gap-2.5 rounded-lg border border-hairline bg-card p-3 shadow-shell-panel transition-[opacity,transform] duration-150 ease-shell-out motion-reduce:animate-none motion-reduce:transition-none ${
        leaving ? 'translate-x-2 opacity-0' : 'translate-x-0 opacity-100'
      }`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${TONE_CLASS[toast.tone]}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="break-words text-xs font-medium text-foreground">{toast.title}</p>
        {toast.description ? (
          <p className="mt-0.5 break-words text-[11px] text-muted-foreground">{toast.description}</p>
        ) : null}
        {toast.action ? (
          <button
            type="button"
            data-testid="toast-action"
            onClick={runAction}
            className="mt-1.5 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        data-testid="toast-dismiss"
        aria-label="关闭通知"
        onClick={beginDismiss}
        className="-mr-1 -mt-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}

/**
 * Graphite toast stack. Mount once at the shell root and drive it with `toast.*`.
 * The live region stays mounted while empty so screen readers pick up the first insertion.
 */
export function ToastViewport({ position = 'bottom-right', className = '' }: ToastViewportProps) {
  const toasts = useToasts()
  const dismiss = useCallback((id: number) => toastStore.dismiss(id), [])

  return (
    <div
      data-testid="toast-viewport"
      data-position={position}
      role="region"
      aria-label="通知"
      aria-live="polite"
      aria-relevant="additions text"
      className={`pointer-events-none fixed z-[70] flex w-[min(360px,calc(100vw-24px))] flex-col gap-2 ${POSITION_CLASS[position]} ${className}`}
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  )
}
