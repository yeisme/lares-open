import { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  FilePenLine,
  MessageSquareText,
  Terminal,
} from 'lucide-react'
import { InlineError } from '../../primitives'
import type { ApiErrorView } from '../../app/api-transport'
import type {
  MiraReplyChoice,
  MiraTranscript,
  ReplyGuardNotice,
  TranscriptStep,
  TranscriptStepKind,
} from './herdr-store'
import { InteractiveCliPrompt } from './InteractiveCliPrompt'

export interface MergedStepGroup {
  id: string
  kind: TranscriptStepKind
  label: string
  detail: string
  elapsed_ms?: number
  count: number
  steps: TranscriptStep[]
}

const MERGEABLE_KINDS = new Set<TranscriptStepKind>(['read_files', 'edited_files'])

export function formatElapsedMs(ms: number | undefined): string | null {
  if (typeof ms !== 'number' || Number.isNaN(ms)) return null
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/**
 * Merges consecutive `read_files` or `edited_files` steps into compact folded disclosures
 * while preserving every step's `label`, `detail`, and summed `elapsed_ms`.
 */
export function buildMergedTranscriptGroups(steps: readonly TranscriptStep[]): MergedStepGroup[] {
  const groups: MergedStepGroup[] = []

  for (const step of steps) {
    const prev = groups.at(-1)
    if (prev && prev.kind === step.kind && MERGEABLE_KINDS.has(step.kind)) {
      prev.steps.push(step)
      prev.count += 1
      const allFiles = Array.from(
        new Set(prev.steps.flatMap((s) => (s.files && s.files.length > 0 ? s.files : []))),
      )
      if (step.kind === 'read_files') {
        const total = allFiles.length > 0 ? allFiles.length : prev.count
        prev.label = `Read ${total} files`
      } else {
        const total = allFiles.length > 0 ? allFiles.length : prev.count
        prev.label = `Edited ${total} files`
      }
      prev.detail = prev.steps
        .map((s) => (s.detail ? `${s.label}: ${s.detail}` : s.label))
        .join('\n')
      if (typeof step.elapsed_ms === 'number') {
        prev.elapsed_ms = (prev.elapsed_ms ?? 0) + step.elapsed_ms
      }
      continue
    }

    groups.push({
      id: step.id,
      kind: step.kind,
      label: step.label,
      detail: step.detail,
      elapsed_ms: step.elapsed_ms,
      count: 1,
      steps: [step],
    })
  }

  return groups
}

function StepIcon({ kind }: { kind: TranscriptStepKind }) {
  if (kind === 'read_files') return <FileCode2 className="h-4 w-4 shrink-0 text-info" aria-hidden="true" />
  if (kind === 'edited_files') return <FilePenLine className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
  if (kind === 'command') return <Terminal className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  return <MessageSquareText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
}

export interface HerdrTranscriptProps {
  transcript: MiraTranscript | null
  loading: boolean
  error: ApiErrorView | null
  replyPending: boolean
  guardNotice: ReplyGuardNotice | null
  onChoice: (choice: MiraReplyChoice) => void
  onRefresh: () => void
}

export function HerdrTranscript({
  transcript,
  loading,
  error,
  replyPending,
  guardNotice,
  onChoice,
  onRefresh,
}: HerdrTranscriptProps) {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())

  const groups = useMemo(
    () => (transcript ? buildMergedTranscriptGroups(transcript.steps) : []),
    [transcript],
  )

  const toggleGroup = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  if (error) {
    return (
      <div data-testid="herdr-transcript" className="flex flex-col gap-3">
        <InlineError error={error} onAction={onRefresh} actionLabel="刷新转录" />
      </div>
    )
  }

  if (loading && !transcript) {
    return (
      <div
        data-testid="herdr-transcript"
        className="rounded-lg border border-hairline bg-card p-5 text-xs text-muted-foreground"
      >
        正在解析结构化转录步骤...
      </div>
    )
  }

  if (!transcript) {
    return (
      <div
        data-testid="herdr-transcript"
        className="rounded-lg border border-hairline bg-card p-5 text-xs text-muted-foreground"
      >
        请从左侧选择一个 Herdr 会话以查看结构化转录。
      </div>
    )
  }

  const activePromptId = transcript.active_prompt?.prompt_id

  return (
    <div data-testid="herdr-transcript" className="flex flex-col gap-3">
      {/* Transcript metadata strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-sidebar px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
        <span>
          {groups.length} 步（原始 {transcript.steps.length} 条） · {transcript.raw_bytes} B
        </span>
        {transcript.raw_truncated ? (
          <span className="text-warning">已按上限截断历史缓冲</span>
        ) : null}
      </div>

      {/* Structured steps */}
      {groups.length === 0 ? (
        <div className="rounded-md border border-hairline bg-surface-raised p-4 text-xs text-muted-foreground">
          该会话暂无可解析的终端输出步骤。
        </div>
      ) : (
        <ol className="flex flex-col gap-2">
          {groups.map((group) => {
            // Active prompt is rendered as full InteractiveCliPrompt below
            if (group.kind === 'cli_prompt') {
              const prompt = group.steps[0]?.prompt
              if (prompt && prompt.prompt_id === activePromptId) {
                return null
              }
            }

            if (group.kind === 'message') {
              return (
                <li
                  key={group.id}
                  data-testid="herdr-message"
                  className="rounded-md border border-hairline bg-card px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-mono font-medium text-foreground">{group.label}</span>
                    {formatElapsedMs(group.elapsed_ms) ? (
                      <span className="font-mono">{formatElapsedMs(group.elapsed_ms)}</span>
                    ) : null}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-foreground">{group.detail}</p>
                </li>
              )
            }

            const isExpanded = expandedIds.has(group.id)
            const elapsedText = formatElapsedMs(group.elapsed_ms)

            return (
              <li
                key={group.id}
                data-testid="herdr-step"
                data-step-kind={group.kind}
                data-expanded={isExpanded ? 'true' : 'false'}
                className="rounded-md border border-hairline bg-surface-raised"
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleGroup(group.id)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    <StepIcon kind={group.kind} />
                    <span className="truncate font-medium text-foreground">{group.label}</span>
                    {group.count > 1 ? (
                      <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        ×{group.count}
                      </span>
                    ) : null}
                  </span>

                  {elapsedText ? (
                    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      <span>{elapsedText}</span>
                    </span>
                  ) : null}
                </button>

                {isExpanded ? (
                  <pre
                    data-testid="herdr-step-detail"
                    className="overflow-x-auto border-t border-hairline bg-surface-sunken px-3.5 py-2.5 font-mono text-xs text-muted-foreground whitespace-pre-wrap"
                  >
                    {group.detail}
                  </pre>
                ) : null}
              </li>
            )
          })}
        </ol>
      )}

      {/* Active Interactive CLI Prompt card */}
      {transcript.active_prompt ? (
        <InteractiveCliPrompt
          prompt={transcript.active_prompt}
          awaitingInput={transcript.awaiting_input}
          pending={replyPending}
          guardNotice={guardNotice}
          onChoice={onChoice}
          onRefresh={onRefresh}
        />
      ) : guardNotice ? (
        <div
          role="alert"
          data-testid="cli-prompt-guard"
          data-guard-code={guardNotice.code}
          className="flex flex-col gap-1.5 rounded-md border border-destructive/40 bg-surface-raised px-3.5 py-2.5 text-xs"
        >
          <span className="font-medium text-destructive">{guardNotice.message}</span>
          <span className="text-muted-foreground">{guardNotice.recovery}</span>
        </div>
      ) : null}
    </div>
  )
}
