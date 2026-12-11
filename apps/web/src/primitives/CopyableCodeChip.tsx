import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, TriangleAlert } from 'lucide-react'
import { copyTextToClipboard } from './dom-utils'

export type CopyState = 'idle' | 'copied' | 'failed'

/**
 * One-click copy with a transient check state. Resolves to `true` when the clipboard write succeeded.
 */
export function useCopyFeedback(resetMs = 1600): [(text: string) => Promise<boolean>, CopyState] {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  const copy = useCallback(
    async (text: string) => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      const ok = await copyTextToClipboard(text)
      setState(ok ? 'copied' : 'failed')
      timer.current = window.setTimeout(() => setState('idle'), resetMs)
      return ok
    },
    [resetMs],
  )

  return [copy, state]
}

/** Collapses the middle of long identifiers so a SHA or path stays recognisable in a narrow pill. */
export function shortenMiddle(text: string, head = 8, tail = 6, threshold = 20): string {
  if (text.length < threshold) return text
  return `${text.slice(0, head)}…${text.slice(-tail)}`
}

export interface CopyableCodeChipProps {
  value: string
  /** Visible text; defaults to `value` (middle-shortened when `shorten="middle"`). */
  display?: string
  /** Announced as `复制{label}`, e.g. "复制提交 SHA". */
  label?: string
  size?: 'sm' | 'md'
  tone?: 'neutral' | 'brand' | 'muted'
  shorten?: 'middle' | 'none'
  className?: string
  onCopied?: () => void
  testId?: string
}

const SIZE_CLASS = {
  sm: 'h-6 gap-1 px-1.5 text-[11px]',
  md: 'h-7 gap-1.5 px-2 text-xs',
} as const

const TONE_CLASS = {
  neutral: 'border-hairline bg-control text-foreground',
  brand: 'border-brand/30 bg-brand-soft text-brand',
  muted: 'border-hairline bg-card text-muted-foreground',
} as const

/**
 * Monospace pill for SHAs, branches, paths and correlation IDs: one click copies,
 * the trailing icon flips to a check (or a warning when the clipboard is unavailable).
 */
export function CopyableCodeChip({
  value,
  display,
  label,
  size = 'md',
  tone = 'neutral',
  shorten = 'middle',
  className = '',
  onCopied,
  testId = 'copyable-code-chip',
}: CopyableCodeChipProps) {
  const [copy, copyState] = useCopyFeedback()
  const shown = display ?? (shorten === 'middle' ? shortenMiddle(value) : value)

  return (
    <button
      type="button"
      data-testid={testId}
      data-state={copyState}
      title={label ? `${label} ${value}` : value}
      aria-label={label ? `复制${label}` : `复制 ${value}`}
      onClick={() => {
        void copy(value).then((ok) => {
          if (ok) onCopied?.()
        })
      }}
      className={`inline-flex max-w-full items-center rounded-md border font-mono transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-control-active motion-reduce:transition-none ${SIZE_CLASS[size]} ${TONE_CLASS[tone]} ${className}`}
    >
      <span className="select-all truncate">{shown}</span>
      <span className="shrink-0" aria-hidden="true">
        {copyState === 'copied' ? (
          <Check className="h-3 w-3 text-success" />
        ) : copyState === 'failed' ? (
          <TriangleAlert className="h-3 w-3 text-warning" />
        ) : (
          <Copy className="h-3 w-3 opacity-70" />
        )}
      </span>
      {copyState === 'copied' ? (
        <span className="shrink-0 font-sans text-[11px] text-success">已复制</span>
      ) : copyState === 'failed' ? (
        <span className="shrink-0 font-sans text-[11px] text-warning">请手动复制</span>
      ) : null}
      <span className="sr-only" role="status">
        {copyState === 'copied' ? '已复制到剪贴板' : copyState === 'failed' ? '复制失败，文本仍可手动选择' : ''}
      </span>
    </button>
  )
}
