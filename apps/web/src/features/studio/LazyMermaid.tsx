import { Component, Suspense, lazy, useCallback, useRef, useState, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react'
import { sanitizeSvg } from './markdown-blocks'

/**
 * The ONLY import site of the Mermaid renderer. `React.lazy` keeps `mermaid-renderer.ts`
 * out of the initial chunk graph: Vite emits it as its own chunk which is fetched and
 * evaluated the first time a Mermaid block is mounted — never for documents without one.
 * Nothing in `features/studio` imports the `mermaid` npm package (banned dependency).
 */
const LazyMermaidCanvas = lazy(() => import('./mermaid-renderer'))

export interface LazyMermaidProps {
  source: string
  /** Stable per-block key used for SVG `aria-labelledby` ids and test ids. */
  blockId: string
  className?: string
}

export interface MermaidReadyResult {
  svg: string
  removed: string[]
  renderer: string
}

type RenderState =
  | { phase: 'idle' }
  | { phase: 'ready'; result: MermaidReadyResult }
  | { phase: 'error'; message: string }

/** Test seam: resolves once the lazy chunk has been evaluated (so tests can `await` it). */
let chunkLoaded: Promise<unknown> | null = null
export function mermaidChunkLoaded(): Promise<unknown> {
  chunkLoaded ??= import('./mermaid-renderer')
  return chunkLoaded
}

class MermaidBoundary extends Component<{ children: ReactNode; onFallback: (message: string) => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {
    this.props.onFallback('Mermaid 渲染器加载失败（可能是网络或宿主限制），已回退为源码展示。')
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

/**
 * Renders a Mermaid block on demand.
 *
 * 1. No `<script>`, `on*=` handler, `javascript:` URL or `<foreignObject>` ever reaches the DOM — the SVG
 *    string is whitelisted through `sanitizeSvg` *inside the lazy chunk* and AGAIN at this injection
 *    boundary; renderer output (host or native) is never trusted.
 * 2. Invalid syntax (or an unsupported diagram kind) degrades to the raw source plus a readable error —
 *    the document never crashes and the author can fix the diagram in place.
 */
export function LazyMermaid({ source, blockId, className = '' }: LazyMermaidProps) {
  const [state, setState] = useState<RenderState>({ phase: 'idle' })
  const [showSource, setShowSource] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // Stable callbacks so the lazy canvas effect does not loop.
  const onReady = useCallback((result: MermaidReadyResult) => setState({ phase: 'ready', result }), [])
  const onError = useCallback((message: string) => setState({ phase: 'error', message }), [])
  const lastSource = useRef(source)
  if (lastSource.current !== source) {
    lastSource.current = source
    // Source changed: re-render on next paint (attempt bump re-mounts the canvas).
  }

  const rerender = useCallback(() => {
    setState({ phase: 'idle' })
    setAttempt((n) => n + 1)
  }, [])

  const isError = state.phase === 'error'
  const removed = state.phase === 'ready' ? state.result.removed : []

  return (
    <div
      data-testid={`mermaid-block-${blockId}`}
      data-mermaid-state={state.phase}
      className={`relative overflow-hidden rounded-lg border border-hairline bg-surface-sunken ${className}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted-foreground">mermaid</span>
        <div className="flex items-center gap-1">
          {state.phase === 'ready' && removed.length > 0 ? (
            <span
              data-testid={`mermaid-sanitized-${blockId}`}
              title={`已剥离：${removed.join(', ')}`}
              className="rounded-sm bg-brand-soft px-1.5 py-0.5 font-mono text-[10px] text-brand"
            >
              已清洗 {removed.length}
            </span>
          ) : null}
          {isError ? (
            <span className="inline-flex items-center gap-1 rounded-sm bg-control px-1.5 py-0.5 text-[10px] text-destructive">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              渲染失败
            </span>
          ) : null}
          <button
            type="button"
            data-testid={`mermaid-toggle-source-${blockId}`}
            onClick={() => setShowSource((v) => !v)}
            aria-pressed={showSource}
            className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {showSource ? <ChevronUp className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}
            源码
          </button>
          {isError ? (
            <button
              type="button"
              data-testid={`mermaid-retry-${blockId}`}
              onClick={rerender}
              className="inline-flex h-6 items-center rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              重试
            </button>
          ) : null}
        </div>
      </div>

      {state.phase === 'idle' ? (
        <div data-testid={`mermaid-loading-${blockId}`} className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
          <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" aria-hidden="true" />
          正在按需加载 Mermaid 渲染器…
        </div>
      ) : null}

      <MermaidBoundary onFallback={onError}>
        <Suspense fallback={null}>
          <LazyMermaidCanvas key={attempt} source={source} id={blockId} onReady={onReady} onError={onError} />
        </Suspense>
      </MermaidBoundary>

      {isError ? (
        <div className="flex flex-col gap-2 px-3 py-2.5">
          <p role="alert" data-testid={`mermaid-error-${blockId}`} className="text-xs text-destructive">
            {state.message}
          </p>
          <p className="text-[11px] text-muted-foreground">已降级为源码展示；请在块编辑模式中修正后重试。</p>
        </div>
      ) : null}

      {state.phase === 'ready' && !showSource ? (
        <div
          data-testid={`mermaid-svg-${blockId}`}
          data-mermaid-renderer={state.result.renderer}
          className="mermaid-canvas px-3 py-3 [&_svg]:max-w-full"
          // Sanitised whitelist output only (no <script>, no on* handlers, no remote hrefs).
          dangerouslySetInnerHTML={{ __html: sanitizeSvg(state.result.svg).svg }}
        />
      ) : null}

      {showSource || isError ? (
        <pre
          data-testid={`mermaid-source-${blockId}`}
          className="overflow-x-auto border-t border-hairline bg-surface-sunken px-3 py-2.5 font-mono text-[12px] leading-5 text-foreground"
        >
          <code>{source}</code>
        </pre>
      ) : null}
    </div>
  )
}

export default LazyMermaid
