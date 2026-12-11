import type { ReactNode } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { appStore, useAppState } from '../app/app-store'

export interface ScreenShareMaskProps {
  children: ReactNode
  placeholder?: string
  className?: string
}

export function ScreenShareMask({
  children,
  placeholder = '••••••••••••',
  className = '',
}: ScreenShareMaskProps) {
  const masked = useAppState((s) => s.screenShareMasked)

  return (
    <span
      data-masked={masked ? 'true' : 'false'}
      className={`inline-flex items-center gap-1.5 ${className}`}
    >
      {masked ? (
        <span className="select-none rounded-sm bg-surface-raised px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
          {placeholder}
        </span>
      ) : (
        children
      )}
    </span>
  )
}

export function ScreenShareMaskToggle({ className = '' }: { className?: string }) {
  const masked = useAppState((s) => s.screenShareMasked)
  return (
    <button
      type="button"
      data-testid="screen-share-mask-toggle"
      onClick={() => appStore.toggleScreenShareMask()}
      aria-pressed={masked}
      title={masked ? '关闭录屏遮罩' : '开启录屏遮罩'}
      className={`inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        masked
          ? 'bg-selected text-brand'
          : 'bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
      } ${className}`}
    >
      {masked ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
      <span>{masked ? '录屏遮罩已开' : '录屏遮罩'}</span>
    </button>
  )
}
