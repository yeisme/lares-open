import { useEffect } from 'react'
import { AlertTriangle, RefreshCw, Terminal } from 'lucide-react'
import type { InteractiveCliPrompt as InteractiveCliPromptContract } from '@pa/contracts'
import { Keycap, StatusPill } from '../../primitives'
import type { MiraReplyChoice, ReplyGuardNotice } from './herdr-store'

export interface InteractiveCliPromptProps {
  prompt: InteractiveCliPromptContract
  awaitingInput: boolean
  pending: boolean
  guardNotice: ReplyGuardNotice | null
  onChoice: (choice: MiraReplyChoice) => void
  onRefresh: () => void
  /** Enables global 1/2/3/Esc keybindings when this prompt is active (defaults to true). */
  enableHotkeys?: boolean
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  )
}

export function InteractiveCliPrompt({
  prompt,
  awaitingInput,
  pending,
  guardNotice,
  onChoice,
  onRefresh,
  enableHotkeys = true,
}: InteractiveCliPromptProps) {
  const maxOptions = Math.min(prompt.options.length, 3)

  useEffect(() => {
    if (!enableHotkeys || pending) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableElement(event.target)) return

      if (event.key === '1' && maxOptions >= 1) {
        event.preventDefault()
        onChoice(1)
        return
      }
      if (event.key === '2' && maxOptions >= 2) {
        event.preventDefault()
        onChoice(2)
        return
      }
      if (event.key === '3' && maxOptions >= 3) {
        event.preventDefault()
        onChoice(3)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        onChoice('esc')
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [enableHotkeys, pending, maxOptions, onChoice])

  return (
    <section
      data-testid="cli-prompt"
      data-prompt-id={prompt.prompt_id}
      data-awaiting-input={awaitingInput ? 'true' : 'false'}
      className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-surface-raised p-4 shadow-hud-control"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Terminal className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-mono text-[11px] uppercase tracking-wide text-muted-foreground">
              {prompt.kind}
            </span>
            <h3 className="text-sm font-semibold text-foreground">{prompt.title}</h3>
          </div>
        </div>
        <StatusPill
          status={awaitingInput ? 'needs_you' : 'unknown'}
          label={awaitingInput ? '等待 1-Tap 回复' : '提示可能已过期'}
        />
      </div>

      {prompt.command ? (
        <pre className="overflow-x-auto rounded-md border border-hairline bg-surface-sunken px-3 py-2 font-mono text-xs text-foreground">
          {prompt.command}
        </pre>
      ) : null}

      {prompt.description ? (
        <p className="text-xs text-muted-foreground">{prompt.description}</p>
      ) : null}

      {/* Live transcript guard banner: prompt_not_open / agent_blocked */}
      {guardNotice ? (
        <div
          role="alert"
          data-testid="cli-prompt-guard"
          data-guard-code={guardNotice.code}
          className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-card px-3 py-2.5 text-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
                aria-hidden="true"
              />
              <div className="flex flex-col gap-0.5">
                <span className="font-medium text-destructive">{guardNotice.message}</span>
                <span className="text-muted-foreground">{guardNotice.recovery}</span>
              </div>
            </div>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {guardNotice.code}
            </span>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              data-testid="cli-prompt-refresh"
              onClick={onRefresh}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <RefreshCw className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              <span>刷新转录</span>
            </button>
          </div>
        </div>
      ) : !awaitingInput ? (
        <div
          data-testid="cli-prompt-stale"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-sidebar px-3 py-2 text-xs text-muted-foreground"
        >
          <span>实时转录显示当前提示未处于打开状态，请先刷新确认后再操作。</span>
          <button
            type="button"
            data-testid="cli-prompt-refresh"
            onClick={onRefresh}
            className="inline-flex h-6 items-center gap-1 rounded-sm bg-control px-2 font-medium text-foreground hover:bg-control-hover"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>刷新转录</span>
          </button>
        </div>
      ) : null}

      {/* 1 / 2 / 3 / Esc actions */}
      <div className="flex flex-wrap items-center gap-2">
        {prompt.options.slice(0, 3).map((optionLabel, index) => {
          const choiceNum = (index + 1) as 1 | 2 | 3
          const isDefault = index === prompt.default_index
          return (
            <button
              key={`${prompt.prompt_id}_${choiceNum}`}
              type="button"
              data-testid={`cli-prompt-choice-${choiceNum}`}
              disabled={pending}
              onClick={() => onChoice(choiceNum)}
              className={`inline-flex min-h-8 items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                isDefault
                  ? 'border-brand/50 bg-brand-soft text-foreground hover:bg-selected'
                  : 'border-hairline bg-control text-foreground hover:bg-control-hover'
              }`}
            >
              <Keycap>{choiceNum}</Keycap>
              <span>{optionLabel}</span>
            </button>
          )
        })}

        <button
          type="button"
          data-testid="cli-prompt-choice-esc"
          disabled={pending}
          onClick={() => onChoice('esc')}
          className="inline-flex min-h-8 items-center gap-2 rounded-md border border-hairline bg-sidebar px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Keycap>Esc</Keycap>
          <span>取消 / 跳过</span>
        </button>
      </div>
    </section>
  )
}
