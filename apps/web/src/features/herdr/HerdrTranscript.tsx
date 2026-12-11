import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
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

/** Transcript step-kind filter pills: `all` or one of the user-facing buckets. */
export const TRANSCRIPT_KIND_FILTERS = ['all', 'read', 'edit', 'bash', 'prompt'] as const
export type TranscriptKindFilter = (typeof TRANSCRIPT_KIND_FILTERS)[number]

const KIND_FILTER_LABELS: Record<TranscriptKindFilter, string> = {
  all: 'All',
  read: 'Read',
  edit: 'Edit',
  bash: 'Bash',
  prompt: 'Prompt',
}

export function transcriptKindFilterLabel(filter: TranscriptKindFilter): string {
  return KIND_FILTER_LABELS[filter]
}

/** Maps a raw transcript step kind onto a user-facing filter bucket. */
export function transcriptStepFilterBucket(kind: TranscriptStepKind): Exclude<TranscriptKindFilter, 'all'> {
  switch (kind) {
    case 'read_files':
      return 'read'
    case 'edited_files':
      return 'edit'
    case 'command':
      return 'bash'
    default:
      return 'prompt'
  }
}

export function filterTranscriptGroups(
  groups: readonly MergedStepGroup[],
  filter: TranscriptKindFilter,
): MergedStepGroup[] {
  if (filter === 'all') return [...groups]
  return groups.filter((group) => transcriptStepFilterBucket(group.kind) === filter)
}

const SUMMARY_KIND_LABELS: Record<TranscriptStepKind, string> = {
  read_files: 'Read',
  edited_files: 'Edit',
  command: 'Bash',
  cli_prompt: 'Prompt',
  message: 'Message',
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
}

/**
 * Builds a portable Markdown summary of a session transcript (header, attention, per-step
 * table, and the active prompt if any). Pure: safe to unit-test and to copy to the clipboard.
 */
export function buildTranscriptSummaryMarkdown(
  session: { title: string; display_agent: string; id: string; cwd_label?: string },
  transcript: MiraTranscript,
): string {
  const lines: string[] = []
  const att = transcript.attention
  lines.push(`# Herdr 转录摘要：${session.title}`, '')
  lines.push(
    `- 会话：\`${session.id}\``,
    `- 运行时：${session.display_agent}${session.cwd_label ? ` · ${session.cwd_label}` : ''}`,
    `- 关注状态：${att === 'needs_you' ? 'Needs you' : att === 'working' ? 'Working' : 'Settled'}`,
    `- 步骤数：${transcript.steps.length}（原始 ${transcript.raw_bytes} B${transcript.raw_truncated ? '，已截断' : ''}）`,
    '',
  )

  lines.push('| kind | label | detail | elapsed |', '| --- | --- | --- | --- |')
  for (const step of transcript.steps) {
    const detail = step.detail ? escapeMarkdownCell(step.detail) : ''
    const elapsed = typeof step.elapsed_ms === 'number' ? formatElapsedMs(step.elapsed_ms) ?? '' : ''
    lines.push(
      `| ${SUMMARY_KIND_LABELS[step.kind]} | ${escapeMarkdownCell(step.label)} | ${detail} | ${elapsed} |`,
    )
  }
  lines.push('')

  if (transcript.active_prompt) {
    const p = transcript.active_prompt
    lines.push('## 当前交互提示', '', `**${p.title}**（${p.kind}）`)
    if (p.command) lines.push('', '```', p.command, '```')
    lines.push('', ...p.options.map((opt, i) => `${i + 1}. ${opt}`), '')
  }

  return lines.join('\n')
}

/** Copies text via the Async Clipboard API with a legacy `execCommand` fallback. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to legacy path
  }
  try {
    if (typeof document === 'undefined') return false
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand?.('copy') ?? false
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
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
  /** Optional session metadata used for the Markdown summary copy. */
  session?: { title: string; display_agent: string; id: string; cwd_label?: string } | null
  /** Called when the user clicks 「复制转录摘要」; return true when the copy succeeded. */
  onCopySummary?: () => Promise<boolean> | boolean | void
}

const KIND_PILL_BASE =
  'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const KIND_PILL_ACTIVE = 'border-brand/50 bg-brand-soft font-medium text-brand'
const KIND_PILL_IDLE =
  'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'

export function HerdrTranscript({
  transcript,
  loading,
  error,
  replyPending,
  guardNotice,
  onChoice,
  onRefresh,
  session,
  onCopySummary,
}: HerdrTranscriptProps) {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [kindFilter, setKindFilter] = useState<TranscriptKindFilter>('all')
  const [copied, setCopied] = useState(false)

  const groups = useMemo(
    () => (transcript ? buildMergedTranscriptGroups(transcript.steps) : []),
    [transcript],
  )

  const kindCounts = useMemo(() => {
    const counts: Record<TranscriptKindFilter, number> = { all: 0, read: 0, edit: 0, bash: 0, prompt: 0 }
    for (const group of groups) {
      counts.all += 1
      counts[transcriptStepFilterBucket(group.kind)] += 1
    }
    return counts
  }, [groups])

  // Reset the filter when the transcript changes so a stale "Bash" pill never hides a new session's steps.
  useEffect(() => {
    setKindFilter('all')
    setExpandedIds(new Set())
  }, [transcript?.session_id])

  const visibleGroups = useMemo(
    () => filterTranscriptGroups(groups, kindFilter),
    [groups, kindFilter],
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

  const handleCopyClick = async () => {
    const result = onCopySummary ? await onCopySummary() : false
    if (result) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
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
      {/* Toolbar: metadata + step-kind filter pills + copy Markdown summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-sidebar px-3 py-1.5">
        <span className="font-mono text-[11px] text-muted-foreground">
          {groups.length} 步（原始 {transcript.steps.length} 条） · {transcript.raw_bytes} B
          {kindFilter !== 'all' ? ` · 显示 ${visibleGroups.length}` : ''}
        </span>
        {transcript.raw_truncated ? (
          <span className="text-xs text-warning">已按上限截断历史缓冲</span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          data-testid="herdr-transcript-kind-filter"
          role="tablist"
          aria-label="按步骤类型筛选"
          className="flex flex-wrap items-center gap-1"
        >
          {TRANSCRIPT_KIND_FILTERS.map((filter) => {
            const active = kindFilter === filter
            return (
              <button
                key={filter}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`herdr-kind-${filter}`}
                onClick={() => setKindFilter(filter)}
                className={`${KIND_PILL_BASE} ${active ? KIND_PILL_ACTIVE : KIND_PILL_IDLE}`}
              >
                <span>{transcriptKindFilterLabel(filter)}</span>
                <span
                  data-testid={`herdr-kind-count-${filter}`}
                  className="font-mono text-[10px] tabular-nums opacity-80"
                >
                  {kindCounts[filter]}
                </span>
              </button>
            )
          })}
        </div>

        {onCopySummary && session ? (
          <button
            type="button"
            data-testid="herdr-copy-summary"
            data-copied={copied ? 'true' : 'false'}
            onClick={() => void handleCopyClick()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            )}
            <span>{copied ? '已复制' : '复制转录摘要'}</span>
          </button>
        ) : null}
      </div>

      {/* Structured steps */}
      {groups.length === 0 ? (
        <div className="rounded-md border border-hairline bg-surface-raised p-4 text-xs text-muted-foreground">
          该会话暂无可解析的终端输出步骤。
        </div>
      ) : visibleGroups.length === 0 ? (
        <div
          data-testid="herdr-transcript-filtered-empty"
          className="rounded-md border border-hairline bg-surface-raised p-4 text-xs text-muted-foreground"
        >
          当前筛选下没有该类型的步骤。
        </div>
      ) : (
        <ol className="flex flex-col gap-2">
          {visibleGroups.map((group) => {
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
