import { useEffect, useState, useSyncExternalStore } from 'react'
import { Check, Clipboard, Copy, Trash2, X } from 'lucide-react'
import { clipboardRingStore, type ClipboardItemKind, type ClipboardRingItem } from './clipboard-ring-store'

const KIND_LABELS: Record<ClipboardItemKind, string> = {
  sha: 'SHA',
  path: '路径',
  command: '命令',
  text: '文本',
}

export interface ClipboardHistoryRingProps {
  onCopy?: (text: string) => void
  className?: string
}

export function ClipboardHistoryRing({ onCopy, className = '' }: ClipboardHistoryRingProps) {
  const [open, setOpen] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const items = useSyncExternalStore(
    (cb) => clipboardRingStore.subscribe(cb),
    () => clipboardRingStore.getItems(),
    () => clipboardRingStore.getItems(),
  )

  useEffect(() => {
    if (!copiedId) return
    const timer = setTimeout(() => setCopiedId(null), 1500)
    return () => clearTimeout(timer)
  }, [copiedId])

  const handleRecopy = async (item: ClipboardRingItem) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(item.text)
      }
    } catch {
      // Clipboard API may be unavailable in headless/non-HTTPS contexts
    }
    clipboardRingStore.push(item.text, item.kind)
    setCopiedId(item.id)
    onCopy?.(item.text)
  }

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="剪贴板历史环"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Clipboard className="h-3.5 w-3.5 text-muted-foreground" />
        <span>剪贴板</span>
        <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums">
          {items.length}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="内存剪贴板历史"
          className="absolute right-0 bottom-9 z-50 w-80 rounded-lg border border-hairline bg-card p-2.5 text-card-foreground shadow-hud-lift"
        >
          <div className="mb-2 flex items-center justify-between border-b border-hairline pb-2">
            <div>
              <div className="text-xs font-semibold text-foreground">剪贴板历史环</div>
              <div className="text-[11px] text-muted-foreground">仅存内存 · 最多保留 10 条 · 不落盘</div>
            </div>
            <div className="flex items-center gap-1">
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={() => clipboardRingStore.clear()}
                  aria-label="清空剪贴板历史"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清空</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭剪贴板历史"
                className="rounded p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {items.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">
              暂无复制记录（SHA、路径、命令将自动入环）
            </div>
          ) : (
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {items.map((item) => {
                const isCopied = copiedId === item.id
                return (
                  <li
                    key={item.id}
                    className="group flex items-center justify-between gap-2 rounded-md border border-transparent px-2 py-1.5 hover:border-hairline hover:bg-surface-raised"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                          {KIND_LABELS[item.kind]}
                        </span>
                        <span className="truncate font-mono text-xs text-foreground" title={item.text}>
                          {item.text}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRecopy(item)}
                      aria-label={`重新复制 ${item.text}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {isCopied ? (
                        <>
                          <Check className="h-3 w-3 text-success" />
                          <span className="text-success">已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>复制</span>
                        </>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
