import { useState } from 'react'
import { ArrowDown, ArrowUp, Flag, ListOrdered, Play, Plus, Trash2 } from 'lucide-react'
import { subagentStore, useOrchestrationState } from './subagent-store'

export interface PromptQueueProps {
  className?: string
}

export function PromptQueue({ className = '' }: PromptQueueProps) {
  const queue = useOrchestrationState((s) => s.promptQueue)
  const [draft, setDraft] = useState('')
  const [priority, setPriority] = useState<'normal' | 'high'>('normal')

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    subagentStore.enqueuePrompt(draft, priority)
    setDraft('')
  }

  return (
    <section
      data-testid="prompt-queue"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ListOrdered className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">提示词队列</h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            {queue.length} 待发送
          </span>
          <button
            type="button"
            data-testid="prompt-queue-dispatch"
            disabled={queue.length === 0}
            onClick={() => subagentStore.dispatchNextPrompt()}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-brand px-2 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play className="h-3 w-3" aria-hidden="true" />
            <span>发送下一条</span>
          </button>
        </div>
      </header>

      <form onSubmit={handleAdd} className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label="排队提示词"
          data-testid="prompt-queue-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="追加后续指令，按序投递..."
          className="h-8 flex-1 rounded-md border border-hairline bg-surface-raised px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <select
          aria-label="优先级"
          value={priority}
          onChange={(e) => setPriority(e.target.value as 'normal' | 'high')}
          className="h-8 rounded-md border border-hairline bg-surface-raised px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="normal">普通</option>
          <option value="high">高优</option>
        </select>
        <button
          type="submit"
          data-testid="prompt-queue-add"
          className="inline-flex h-8 items-center gap-1 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>入队</span>
        </button>
      </form>

      {queue.length === 0 ? (
        <p className="rounded-md bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
          队列为空。长任务执行期间可提前排入后续提示词。
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5" role="list">
          {queue.map((item, idx) => (
            <li
              key={item.id}
              data-testid="prompt-queue-item"
              className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface-raised px-2.5 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-mono text-[11px] text-muted-foreground">
                  #{idx + 1}
                </span>
                {item.priority === 'high' ? (
                  <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 text-[11px] font-medium text-brand">
                    高优
                  </span>
                ) : null}
                <span className="truncate text-foreground">{item.text}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid={`prompt-queue-priority-${item.id}`}
                  aria-pressed={item.priority === 'high'}
                  aria-label={item.priority === 'high' ? '切换为普通优先级' : '切换为高优先级'}
                  title={item.priority === 'high' ? '高优：点击切回普通' : '普通：点击设为高优'}
                  onClick={() => subagentStore.toggleQueuedPromptPriority(item.id)}
                  className={`inline-flex h-6 w-6 items-center justify-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    item.priority === 'high'
                      ? 'bg-brand-soft text-brand hover:bg-selected'
                      : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
                  }`}
                >
                  <Flag className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="上移"
                  disabled={idx === 0}
                  onClick={() => subagentStore.moveQueuedPrompt(item.id, 'up')}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-40"
                >
                  <ArrowUp className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="下移"
                  disabled={idx === queue.length - 1}
                  onClick={() => subagentStore.moveQueuedPrompt(item.id, 'down')}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-40"
                >
                  <ArrowDown className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="移除"
                  onClick={() => subagentStore.removeQueuedPrompt(item.id)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-destructive"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
