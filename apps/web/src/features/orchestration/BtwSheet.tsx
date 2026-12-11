import { useEffect, useState } from 'react'
import { ArrowUpRight, Eraser, GitFork, History, Send, ShieldCheck, Sparkles, X } from 'lucide-react'
import { InlineError, Keycap } from '../../primitives'
import {
  BTW_RING_SIZE,
  subagentStore,
  useOrchestrationState,
} from './subagent-store'

export interface BtwSheetProps {
  /** Optional controlled open state; defaults to store `btwOpen`. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Enable global Cmd+/ / Ctrl+/ shortcut listener (default: true). */
  enableShortcut?: boolean
}

export function BtwSheet({
  open: controlledOpen,
  onOpenChange,
  enableShortcut = true,
}: BtwSheetProps) {
  const storeOpen = useOrchestrationState((s) => s.btwOpen)
  const btwLoading = useOrchestrationState((s) => s.btwLoading)
  const btwHistory = useOrchestrationState((s) => s.btwHistory)
  const btwError = useOrchestrationState((s) => s.btwError)

  const isOpen = controlledOpen ?? storeOpen
  const [question, setQuestion] = useState('')
  const [fastModel, setFastModel] = useState('auto_fast')
  const [feedback, setFeedback] = useState<string | null>(null)

  const setOpen = (next: boolean) => {
    if (onOpenChange) {
      onOpenChange(next)
    } else {
      subagentStore.setBtwOpen(next)
    }
  }

  useEffect(() => {
    if (!enableShortcut) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault()
        if (onOpenChange) {
          onOpenChange(!isOpen)
        } else {
          subagentStore.toggleBtwOpen()
        }
        return
      }
      if (e.key === 'Escape' && isOpen) {
        e.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enableShortcut, isOpen, onOpenChange])

  if (!isOpen) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!question.trim() || btwLoading) return
    setFeedback(null)
    const res = await subagentStore.askBtw(question, fastModel)
    if (res) {
      setQuestion('')
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lares-btw-title"
      data-testid="btw-sheet"
      data-pollutes-main-context="false"
      className="fixed inset-0 z-50 flex items-start justify-center bg-overlay p-4 pt-16"
    >
      <div className="flex w-full max-w-2xl flex-col gap-3 rounded-lg border border-hairline bg-card p-5 shadow-hud-lift">
        <header className="flex items-start justify-between gap-3 border-b border-hairline pb-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-brand-soft text-brand">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="lares-btw-title"
                  className="text-sm font-semibold text-foreground"
                >
                  /btw 旁路速问
                </h2>
                <span
                  data-testid="btw-zero-pollution-badge"
                  className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface-raised px-2 py-0.5 font-mono text-[11px] text-success"
                >
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  pollutes_main_context: false
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                所有运行时可用。不写入主转录、不计入 ContextXRay，关闭即消散。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              data-testid="btw-ring-occupancy"
              title={`/btw 环形缓冲：仅保留最近 ${BTW_RING_SIZE} 条，更早的自动消散`}
              className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface-raised px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
            >
              <History className="h-3 w-3" aria-hidden="true" />
              ring {btwHistory.length}/{BTW_RING_SIZE}
            </span>
            {btwHistory.length > 0 ? (
              <button
                type="button"
                data-testid="btw-clear-history"
                aria-label="清空 /btw 历史"
                title="清空全部旁路速问记录"
                onClick={() => {
                  subagentStore.clearBtwHistory()
                  setFeedback('已清空 /btw 环形历史。')
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Eraser className="h-3 w-3" aria-hidden="true" />
                <span>清空</span>
              </button>
            ) : null}
            <Keycap>⌘/</Keycap>
            <button
              type="button"
              data-testid="btw-close-button"
              aria-label="关闭 /btw 浮层"
              onClick={() => setOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        <form
          data-testid="btw-form"
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-col gap-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid="btw-question-input"
              aria-label="/btw 问题"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="快速核对细节、语法或上下文，不污染主会话..."
              className="h-9 min-w-52 flex-1 rounded-md border border-hairline bg-surface-raised px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <select
              aria-label="快速模型"
              value={fastModel}
              onChange={(e) => setFastModel(e.target.value)}
              className="h-9 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="auto_fast">auto_fast</option>
              <option value="gemini-3-flash">gemini-3-flash</option>
              <option value="claude-haiku">claude-haiku</option>
              <option value="gpt-5-mini">gpt-5-mini</option>
            </select>
            <button
              type="submit"
              data-testid="btw-submit-button"
              disabled={btwLoading || !question.trim()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-brand px-3.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{btwLoading ? '速答中...' : '发送'}</span>
            </button>
          </div>
        </form>

        {btwError ? <InlineError error={btwError} /> : null}

        {feedback ? (
          <p
            data-testid="btw-action-feedback"
            className="rounded-md border border-hairline bg-surface-raised px-3 py-1.5 text-xs text-success"
          >
            {feedback}
          </p>
        ) : null}

        <div className="flex max-h-80 flex-col gap-2.5 overflow-y-auto">
          {btwHistory.length === 0 ? (
            <p className="rounded-md bg-surface-sunken px-3.5 py-4 text-center text-xs text-muted-foreground">
              {subagentStore.getSnapshot().btwRingCleared
                ? `环形历史已清空。仅保留最近 ${BTW_RING_SIZE} 条速答，更早的已自动消散。`
                : '暂无旁路问答。按 ⌘/ 随时唤起或关闭。'}
            </p>
          ) : (
            btwHistory.map((item, idx) => (
              <article
                key={item.btw_id}
                data-ring-index={idx}
                data-testid={`btw-item-${item.btw_id}`}
                data-pollutes-main-context={String(item.pollutes_main_context)}
                className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    Q: {item.question}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    <span data-testid="btw-model-used">{item.model_used}</span>
                    <span>·</span>
                    <span data-testid="btw-latency-ms">{item.latency_ms}ms</span>
                  </div>
                </div>

                <p
                  data-testid="btw-answer-text"
                  className="whitespace-pre-wrap text-xs text-foreground"
                >
                  {item.answer}
                </p>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline pt-2">
                  <button
                    type="button"
                    data-testid={`btw-reopen-${item.btw_id}`}
                      onClick={() => {
                      setQuestion(item.question)
                      setFeedback(`已回填第 ${idx + 1} 条提问，可编辑后重问。`)
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <History className="h-3 w-3" aria-hidden="true" />
                    <span>重新打开</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`btw-insert-main-${item.btw_id}`}
                    onClick={() => {
                      subagentStore.insertBtwIntoMainSession(item.btw_id)
                      setFeedback('已显式插入主会话转录。')
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    <span>插入主会话</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`btw-promote-subagent-${item.btw_id}`}
                    onClick={async () => {
                      const ok = await subagentStore.promoteBtwToSubagent(item.btw_id)
                      if (ok) {
                        setFeedback('已升级为 depth=1 Research 子代理。')
                      }
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <GitFork className="h-3 w-3" aria-hidden="true" />
                    <span>升级为子代理</span>
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
