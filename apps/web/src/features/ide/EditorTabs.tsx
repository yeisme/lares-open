import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, CircleX, X } from 'lucide-react'
import { Keycap } from '../../primitives'
import { isSensitiveOwnerConfigPath } from './SensitiveFileMask'

export interface EditorTab {
  path: string
  language: string
  dirty: boolean
}

export interface EditorTabsProps {
  tabs: EditorTab[]
  activePath: string | null
  onSelect: (path: string) => void
  onClose: (path: string) => void
  onCloseOthers: (keepPath: string) => void
  /** Total number of lines in the active file (bounds the Go-to-Line input). */
  activeLineCount: number
  activeLine: number
  onGoToLine: (line: number) => void
  /** Ref-controlled: the host calls `open()` on ⌘G. */
  goToLineRef?: { current: (() => void) | null }
}

/** Breadcrumb segments for a path; `~/.ssh/config` keeps the `~` root segment. */
export function breadcrumbSegments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0)
}

/**
 * Multi-tab bar (dirty dot · close · close-others) + breadcrumb path bar + ⌘G Go-to-Line modal.
 * Native DOM only — no editor shell.
 */
export function EditorTabs({
  tabs,
  activePath,
  onSelect,
  onClose,
  onCloseOthers,
  activeLineCount,
  activeLine,
  onGoToLine,
  goToLineRef,
}: EditorTabsProps) {
  const [goOpen, setGoOpen] = useState(false)
  const [goValue, setGoValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const openGoToLine = useCallback(() => {
    setGoValue(activeLine > 0 ? String(activeLine) : '')
    setGoOpen(true)
  }, [activeLine])

  useEffect(() => {
    if (goToLineRef) goToLineRef.current = openGoToLine
    return () => {
      if (goToLineRef) goToLineRef.current = null
    }
  }, [goToLineRef, openGoToLine])

  useEffect(() => {
    if (!goOpen) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [goOpen])

  const maxLine = Math.max(1, activeLineCount)
  const parsed = Number.parseInt(goValue.trim(), 10)
  const goValid = Number.isFinite(parsed) && parsed >= 1 && parsed <= maxLine

  const submitGo = () => {
    if (!goValid) return
    onGoToLine(parsed)
    setGoOpen(false)
  }

  const crumbs = useMemo(() => (activePath ? breadcrumbSegments(activePath) : []), [activePath])

  return (
    <div data-testid="ide-editor-tabs" className="border-b border-hairline bg-sidebar">
      <div className="flex items-center gap-1 px-1.5 pt-1">
        <div role="tablist" aria-label="打开的文件" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {tabs.map((t) => {
            const isActive = t.path === activePath
            const sensitive = isSensitiveOwnerConfigPath(t.path)
            const name = crumbs.length && t.path === activePath ? crumbs[crumbs.length - 1] : t.path.split('/').pop() ?? t.path
            return (
              <div
                key={t.path}
                role="tab"
                aria-selected={isActive}
                data-testid={`ide-tab-${t.path}`}
                data-active={isActive || undefined}
                className={`group flex shrink-0 items-center gap-1.5 rounded-t-md border border-b-0 px-2 py-1 text-xs transition-colors ${
                  isActive ? 'border-hairline bg-card text-foreground' : 'border-transparent text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                <button
                  type="button"
                  data-testid={`ide-tab-select-${t.path}`}
                  onClick={() => onSelect(t.path)}
                  className="flex min-w-0 items-center gap-1.5 focus-visible:outline-none"
                  title={t.path}
                >
                  {t.dirty ? (
                    <span
                      data-testid={`ide-tab-dirty-${t.path}`}
                      aria-label="未保存"
                      className="h-2 w-2 shrink-0 rounded-full bg-brand"
                    />
                  ) : (
                    <span className="h-2 w-2 shrink-0" aria-hidden="true" />
                  )}
                  <span className={`max-w-[160px] truncate font-mono ${sensitive ? 'text-warning' : ''}`}>{name}</span>
                  <span className="hidden font-mono text-[10px] text-muted-foreground sm:inline">{t.language}</span>
                </button>
                <button
                  type="button"
                  data-testid={`ide-tab-close-${t.path}`}
                  aria-label={`关闭 ${t.path}`}
                  disabled={tabs.length <= 1}
                  onClick={() => onClose(t.path)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-control-active hover:text-foreground focus-visible:opacity-100 disabled:opacity-0 group-hover:opacity-100"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid={`ide-tab-close-others-${t.path}`}
                  aria-label={`关闭其他标签页（保留 ${t.path}）`}
                  title="关闭其他"
                  disabled={tabs.length <= 1}
                  onClick={() => onCloseOthers(t.path)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-control-active hover:text-foreground focus-visible:opacity-100 disabled:opacity-0 group-hover:opacity-100"
                >
                  <CircleX className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* Breadcrumb path bar + Go-to-Line trigger */}
      <div className="flex items-center justify-between gap-2 px-2.5 pb-1">
        <nav aria-label="面包屑" data-testid="ide-breadcrumb" className="flex min-w-0 items-center gap-0.5 overflow-x-auto text-[11px]">
          {crumbs.length === 0 ? (
            <span className="text-muted-foreground">未打开文件</span>
          ) : (
            crumbs.map((seg, i) => {
              const isLast = i === crumbs.length - 1
              const crumbPath = crumbs.slice(0, i + 1).join('/')
              return (
                <span key={crumbPath} className="flex shrink-0 items-center gap-0.5">
                  {i > 0 ? <ChevronRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" /> : null}
                  <span
                    data-testid={`ide-breadcrumb-${crumbPath}`}
                    className={`font-mono ${isLast ? 'text-foreground' : 'text-muted-foreground'}`}
                  >
                    {seg}
                  </span>
                </span>
              )
            })
          )}
        </nav>
        <button
          type="button"
          data-testid="ide-goto-line-trigger"
          onClick={openGoToLine}
          disabled={!activePath}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground hover:bg-control-hover disabled:opacity-50"
        >
          <span className="font-mono tabular-nums">L{activeLine}</span>
          <Keycap>⌘G</Keycap>
        </button>
      </div>

      {goOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="跳转到行"
          data-testid="ide-goto-line-modal"
          className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-4 pt-20"
          onClick={() => setGoOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              submitGo()
            }}
            className="w-full max-w-sm overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-lift"
          >
            <div className="flex items-center gap-2 border-b border-hairline px-3 py-2.5">
              <span className="text-xs font-medium text-foreground">跳转到行</span>
              <span className="ml-auto text-[11px] text-muted-foreground">
                1–{maxLine}
              </span>
              <Keycap>Esc</Keycap>
            </div>
            <div className="p-3">
              <input
                ref={inputRef}
                type="number"
                inputMode="numeric"
                min={1}
                max={maxLine}
                data-testid="ide-goto-line-input"
                value={goValue}
                onChange={(e) => setGoValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setGoOpen(false)
                  }
                }}
                placeholder={`输入行号（1–${maxLine}）`}
                aria-invalid={!goValid}
                className="w-full rounded-md border border-hairline bg-surface-sunken px-2.5 py-1.5 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[invalid=true]:border-destructive"
              />
              {goValue.trim() && !goValid ? (
                <p data-testid="ide-goto-line-invalid" className="mt-1.5 text-[11px] text-destructive">
                  行号必须介于 1 与 {maxLine} 之间
                </p>
              ) : null}
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">{activePath}</span>
                <button
                  type="submit"
                  data-testid="ide-goto-line-submit"
                  disabled={!goValid}
                  className="inline-flex h-7 items-center rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
                >
                  跳转
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  )
}

export default EditorTabs
