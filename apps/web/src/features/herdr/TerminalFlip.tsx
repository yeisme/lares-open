import { lazy, Suspense } from 'react'
import { FileText, TerminalSquare } from 'lucide-react'
import type { TerminalSurfaceProps } from './TerminalSurface'

// Strictly React.lazy: TerminalSurface (and any optional xterm hook) is NEVER loaded until flipped.
const LazyTerminalSurface = lazy(() => import('./TerminalSurface'))

export interface TerminalFlipButtonProps {
  flipped: boolean
  disabled?: boolean
  onToggle: () => void
}

export function TerminalFlipButton({
  flipped,
  disabled = false,
  onToggle,
}: TerminalFlipButtonProps) {
  return (
    <button
      type="button"
      data-testid="terminal-flip"
      aria-pressed={flipped}
      disabled={disabled}
      onClick={onToggle}
      className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${
        flipped
          ? 'border-brand/50 bg-brand-soft text-brand'
          : 'border-hairline bg-control text-foreground hover:bg-control-hover'
      }`}
    >
      {flipped ? (
        <>
          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          <span>结构化视图</span>
        </>
      ) : (
        <>
          <TerminalSquare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <span>翻转终端</span>
        </>
      )}
    </button>
  )
}

export interface TerminalFlipProps extends TerminalSurfaceProps {
  flipped: boolean
}

export function TerminalFlip({ flipped, ...surfaceProps }: TerminalFlipProps) {
  if (!flipped) return null

  return (
    <Suspense
      fallback={
        <div
          data-testid="terminal-loading"
          className="rounded-lg border border-hairline bg-surface-sunken p-4 font-mono text-xs text-muted-foreground"
        >
          正在按需加载终端视图...
        </div>
      }
    >
      <LazyTerminalSurface {...surfaceProps} />
    </Suspense>
  )
}
