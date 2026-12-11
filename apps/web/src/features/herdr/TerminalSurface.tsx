import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, TerminalSquare, Unplug } from 'lucide-react'
import { StatusPill } from '../../primitives'

export interface MinimalXtermInstance {
  open: (container: HTMLElement) => void
  write: (data: string) => void
  dispose: () => void
}

export interface XtermModuleLike {
  Terminal: new (options?: Record<string, unknown>) => MinimalXtermInstance
}

export interface TerminalSurfaceProps {
  sessionId: string
  sessionTitle: string
  ptyAvailable: boolean
  rawBuffer?: string
  onClose: () => void
  /** Optional teardown hook invoked when the terminal surface unmounts cleanly. */
  onTeardown?: () => void
  /** Optional lazy loader override for `@xterm/xterm` (never imported eagerly). */
  loadXterm?: () => Promise<XtermModuleLike | null>
}

async function defaultLazyLoadXterm(): Promise<XtermModuleLike | null> {
  try {
    // Dynamic runtime specifier keeps `@xterm/xterm` strictly out of the initial bundle.
    const pkg = ['@xterm', 'xterm'].join('/')
    const mod = (await import(/* @vite-ignore */ pkg)) as unknown as Partial<XtermModuleLike>
    if (typeof mod?.Terminal === 'function') {
      return mod as XtermModuleLike
    }
    return null
  } catch {
    return null
  }
}

export function TerminalSurface({
  sessionId,
  sessionTitle,
  ptyAvailable,
  rawBuffer,
  onClose,
  onTeardown,
  loadXterm = defaultLazyLoadXterm,
}: TerminalSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [rendererMode, setRendererMode] = useState<'initializing' | 'xterm' | 'fallback'>(
    ptyAvailable ? 'initializing' : 'fallback',
  )

  useEffect(() => {
    const abortController = new AbortController()
    let disposed = false
    let termInstance: MinimalXtermInstance | null = null

    if (ptyAvailable) {
      void (async () => {
        const mod = await loadXterm()
        if (disposed || abortController.signal.aborted) return
        if (mod && hostRef.current) {
          try {
            termInstance = new mod.Terminal({
              convertEol: true,
              disableStdin: false,
            })
            termInstance.open(hostRef.current)
            if (rawBuffer) {
              termInstance.write(rawBuffer)
            }
            setRendererMode('xterm')
            return
          } catch {
            // Fall through to clean read-only viewport
          }
        }
        setRendererMode('fallback')
      })()
    }

    return () => {
      disposed = true
      abortController.abort()
      if (termInstance) {
        try {
          termInstance.dispose()
        } catch {
          // Ignore teardown errors from closed terminal
        }
        termInstance = null
      }
      onTeardown?.()
    }
  }, [ptyAvailable, sessionId, rawBuffer, loadXterm, onTeardown])

  return (
    <section
      data-testid="terminal-surface"
      data-session-id={sessionId}
      data-pty-available={ptyAvailable ? 'true' : 'false'}
      className="flex flex-col gap-3 rounded-lg border border-hairline bg-surface-sunken p-4 shadow-hud-float"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <TerminalSquare className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="truncate font-mono text-xs font-semibold text-foreground">
              {sessionTitle}
            </h3>
            <p className="font-mono text-[11px] text-muted-foreground">
              pane: {sessionId} · mode: {ptyAvailable ? rendererMode : 'pty_unavailable'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <StatusPill
            status={ptyAvailable ? 'working' : 'unknown'}
            label={ptyAvailable ? 'PTY 已挂载' : 'pty_available: false'}
          />
          <button
            type="button"
            data-testid="terminal-flip-back"
            onClick={onClose}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>返回结构化转录</span>
          </button>
        </div>
      </header>

      {!ptyAvailable ? (
        <div
          data-testid="terminal-pty-unavailable"
          className="flex flex-col gap-2.5 rounded-md border border-hairline bg-card p-4 text-xs"
        >
          <div className="flex items-center gap-2 font-semibold text-foreground">
            <Unplug className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <span>原始 PTY 透传不可用（pty_available: false）</span>
          </div>
          <p className="text-muted-foreground">
            当前会话仅暴露只读结构化转录与 1-Tap 交互回复，未建立实时 PTY 透传通道。关闭终端卡片将自动清理资源并返回结构化视图。
          </p>
          {rawBuffer ? (
            <pre className="max-h-72 overflow-auto rounded-md border border-hairline bg-surface-sunken p-3 font-mono text-[11px] text-muted-foreground whitespace-pre-wrap">
              {rawBuffer}
            </pre>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div
            ref={hostRef}
            data-testid="terminal-xterm-host"
            className={
              rendererMode === 'xterm'
                ? 'min-h-64 w-full overflow-hidden rounded-md border border-hairline bg-background p-2 font-mono text-xs text-foreground'
                : 'hidden'
            }
          />
          {rendererMode !== 'xterm' ? (
            <pre
              data-testid="terminal-fallback-viewport"
              className="min-h-64 max-h-96 overflow-auto rounded-md border border-hairline bg-background p-3 font-mono text-xs text-foreground whitespace-pre-wrap"
            >
              {rendererMode === 'initializing'
                ? '正在按需初始化终端表面...'
                : (rawBuffer || `[${sessionId}] PTY 已连接（轻量文本栅格回退视图）`)}
            </pre>
          ) : null}
        </div>
      )}
    </section>
  )
}

export default TerminalSurface
