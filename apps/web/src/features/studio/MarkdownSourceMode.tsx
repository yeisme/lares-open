import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { studioHeadingsClient } from './markdown-blocks'
import { Keycap } from '../../primitives'

export interface MarkdownSourceModeProps {
  value: string
  onChange: (next: string) => void
  onSave: () => void
  saving?: boolean
  dirty?: boolean
  /** Read-only mtime (ms) displayed as the optimistic-lock token so the author understands conflicts. */
  mtimeMs?: number | null
  path?: string | null
  className?: string
}

/**
 * Native `<textarea>` raw Markdown mode (no CodeMirror / Monaco).
 * `⌘S` / `Ctrl+S` triggers the write-back; `Tab` inserts two spaces; a right gutter shows line numbers.
 */
export function MarkdownSourceMode({
  value,
  onChange,
  onSave,
  saving = false,
  dirty = false,
  mtimeMs = null,
  path = null,
  className = '',
}: MarkdownSourceModeProps) {
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [lineCount, setLineCount] = useState(1)
  const [cursorLine, setCursorLine] = useState(1)

  useEffect(() => {
    setLineCount(Math.max(1, value.split('\n').length))
  }, [value])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!saving) onSave()
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        const el = e.currentTarget
        const { selectionStart: s, selectionEnd: en } = el
        const next = `${value.slice(0, s)}  ${value.slice(en)}`
        onChange(next)
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = s + 2
        })
      }
    },
    [onChange, onSave, saving, value],
  )

  const syncCursor = useCallback(() => {
    const el = taRef.current
    if (!el) return
    const upto = el.value.slice(0, el.selectionStart)
    setCursorLine(upto.split('\n').length)
  }, [])

  const headings = studioHeadingsClient(value)

  return (
    <div data-testid="markdown-source-mode" className={`flex h-full min-h-0 flex-col ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <span className="rounded-sm bg-control px-1.5 py-0.5 uppercase tracking-wide">markdown</span>
          {path ? (
            <span data-testid="source-path" className="truncate text-foreground/80" title={path}>
              {path}
            </span>
          ) : null}
          <span className="tabular-nums">
            行 {cursorLine}/{lineCount}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {dirty ? (
            <span data-testid="source-dirty" className="rounded-sm bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
              未保存
            </span>
          ) : (
            <span data-testid="source-clean" className="rounded-sm bg-control px-1.5 py-0.5 text-[10px] text-muted-foreground">
              已同步
            </span>
          )}
          {mtimeMs !== null ? (
            <span className="hidden font-mono text-[10px] text-muted-foreground sm:inline" title="乐观锁令牌 expected_mtime_ms">
              mtime {mtimeMs}
            </span>
          ) : null}
          <button
            type="button"
            data-testid="source-save"
            onClick={onSave}
            disabled={saving || !dirty}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? '写回中…' : '写回磁盘'}
            <Keycap className="bg-brand-foreground/20 text-brand-foreground shadow-none">⌘S</Keycap>
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_192px]">
        <div className="relative min-h-0">
          <div className="absolute left-0 top-0 bottom-0 flex w-10 select-none flex-col items-end overflow-hidden border-r border-hairline bg-sidebar pt-2 font-mono text-[11px] leading-5 text-muted-foreground" aria-hidden="true">
            {Array.from({ length: lineCount }, (_, i) => (
              <span key={i} className={`pr-2 ${i + 1 === cursorLine ? 'text-foreground' : ''}`}>
                {i + 1}
              </span>
            ))}
          </div>
          <textarea
            ref={taRef}
            data-testid="markdown-textarea"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onSelect={syncCursor}
            onClick={syncCursor}
            onKeyUp={syncCursor}
            placeholder="# 标题&#10;&#10;在这里直接编辑 Markdown 源码…"
            className="absolute inset-0 h-full w-full resize-none overflow-auto border-0 bg-transparent py-2 pl-12 pr-3 font-mono text-[12.5px] leading-5 text-foreground outline-none placeholder:text-muted-foreground focus-visible:outline-none"
          />
        </div>

        <aside data-testid="source-outline" className="hidden min-h-0 overflow-y-auto border-l border-hairline bg-sidebar py-2 lg:block">
          <div className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">大纲</div>
          {headings.length === 0 ? (
            <p className="px-2.5 text-[11px] text-muted-foreground">暂无 ATX 标题</p>
          ) : (
            <ul className="space-y-0.5">
              {headings.map((h, i) => (
                <li key={`${h.line}-${i}`}>
                  <button
                    type="button"
                    data-testid={`source-outline-${i}`}
                    onClick={() => {
                      const el = taRef.current
                      if (!el) return
                      const lines = el.value.split('\n')
                      const offset = lines.slice(0, h.line - 1).reduce((a, l) => a + l.length + 1, 0)
                      el.focus()
                      el.setSelectionRange(offset, offset)
                      syncCursor()
                    }}
                    style={{ paddingLeft: 8 + Math.max(0, h.level - 1) * 10 }}
                    className="flex w-full items-center gap-1.5 rounded-sm py-0.5 pr-2 text-left text-[11px] text-foreground hover:bg-control-hover"
                  >
                    <span className="font-mono text-[10px] text-brand">{'#'.repeat(h.level)}</span>
                    <span className="truncate">{h.text}</span>
                    <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{h.line}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  )
}

export default MarkdownSourceMode
