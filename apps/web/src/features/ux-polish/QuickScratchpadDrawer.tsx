import { useEffect, useState } from 'react'
import { FilePlus2, NotebookPen, Trash2, X } from 'lucide-react'

export const SCRATCHPAD_STORAGE_KEY = 'lares.ux.scratchpad.v1'

function loadScratchpad(storageKey: string): string {
  if (typeof window === 'undefined' || !window.localStorage) return ''
  try {
    return window.localStorage.getItem(storageKey) ?? ''
  } catch {
    return ''
  }
}

function saveScratchpad(storageKey: string, value: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(storageKey, value)
  } catch {
    // Ignore storage quota errors
  }
}

export function countMarkdownMetrics(text: string): { words: number; chars: number } {
  const chars = text.length
  const trimmed = text.trim()
  if (!trimmed) return { words: 0, chars }
  const cjk = (trimmed.match(/[\u4e00-\u9fa5]/g) ?? []).length
  const nonCjkTokens = trimmed
    .replace(/[\u4e00-\u9fa5]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
  return { words: cjk + nonCjkTokens, chars }
}

export interface QuickScratchpadDrawerProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onPromoteToDoc?: (content: string) => void
  storageKey?: string
  showTrigger?: boolean
  className?: string
}

export function QuickScratchpadDrawer({
  open: controlledOpen,
  onOpenChange,
  onPromoteToDoc,
  storageKey = SCRATCHPAD_STORAGE_KEY,
  showTrigger = true,
  className = '',
}: QuickScratchpadDrawerProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const isOpen = controlledOpen ?? internalOpen
  const [content, setContent] = useState<string>(() => loadScratchpad(storageKey))
  const [confirmClear, setConfirmClear] = useState(false)

  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) {
      setInternalOpen(next)
    }
    onOpenChange?.(next)
  }

  useEffect(() => {
    saveScratchpad(storageKey, content)
  }, [content, storageKey])

  const metrics = countMarkdownMetrics(content)

  const handleConfirmClear = () => {
    setContent('')
    setConfirmClear(false)
  }

  return (
    <div className={`relative inline-flex ${className}`}>
      {showTrigger && (
        <button
          type="button"
          onClick={() => setOpen(!isOpen)}
          aria-expanded={isOpen}
          aria-label="打开随手记抽屉"
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <NotebookPen className="h-3.5 w-3.5 text-muted-foreground" />
          <span>随手记</span>
        </button>
      )}

      {isOpen && (
        <aside
          role="dialog"
          aria-label="Markdown 随手记抽屉"
          className="fixed right-3 bottom-12 z-50 flex h-96 w-96 max-w-[calc(100vw-1.5rem)] flex-col rounded-lg border border-hairline bg-card text-card-foreground shadow-hud-lift"
        >
          <div className="flex items-center justify-between border-b border-hairline px-3 py-2">
            <div>
              <div className="text-xs font-semibold text-foreground">随手记 · Markdown</div>
              <div className="text-[11px] text-muted-foreground">本地自动保存</div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭随手记"
              className="rounded p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <textarea
            value={content}
            onChange={(e) => {
              setContent(e.target.value)
              if (confirmClear) setConfirmClear(false)
            }}
            placeholder="记录临时想法、命令片段或审阅笔记..."
            aria-label="随手记内容"
            className="min-h-0 flex-1 resize-none bg-surface-sunken p-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
          />

          <div className="flex items-center justify-between gap-2 border-t border-hairline bg-card px-3 py-2">
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {metrics.words} 词 · {metrics.chars} 字符
            </span>

            <div className="flex items-center gap-1.5">
              {confirmClear ? (
                <>
                  <button
                    type="button"
                    onClick={handleConfirmClear}
                    className="rounded bg-destructive px-2 py-1 text-[11px] font-medium text-brand-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-control-hover"
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  disabled={!content}
                  aria-label="清空随手记"
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-destructive disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清空</span>
                </button>
              )}

              <button
                type="button"
                disabled={!content.trim()}
                onClick={() => onPromoteToDoc?.(content)}
                className="inline-flex items-center gap-1 rounded-md bg-brand px-2.5 py-1 text-[11px] font-medium text-brand-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <FilePlus2 className="h-3 w-3" />
                <span>转存到文档工作室</span>
              </button>
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
