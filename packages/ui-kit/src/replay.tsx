import * as React from 'react'
import type { ArtifactItem, RunStepKind, RunStepStatus } from '@pa/contracts'
import {
  BrainIcon,
  CircleHelpIcon,
  FilePenLineIcon,
  GitBranchIcon,
  HandshakeIcon,
  ListChecksIcon,
  PackageCheckIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldQuestionIcon,
  BookOpenIcon,
  WrenchIcon,
} from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { ArtifactCard } from './media'
import { clockLabel, timeTicks } from './timeline'

/** 与 client-core 的 ReplayBlock / ReplayTrack 结构兼容；ui-kit 不依赖 client-core。 */
export interface TrackBlock {
  stepRef: string
  runRef: string
  seq: number
  kind: RunStepKind
  title: string
  status: RunStepStatus
  toolName?: string
  artifactRefs: string[]
  source: string
  start: number
  end: number
  live: boolean
}
export interface TrackRow {
  runRef: string
  label: string
  depth: number
  blocks: TrackBlock[]
}

export function StepIcon({ kind, className }: { kind: RunStepKind; className?: string }) {
  const cls = cn('h-3.5 w-3.5', className)
  const p = { className: cls, 'aria-hidden': true as const }
  switch (kind) {
    case 'plan':
      return <ListChecksIcon {...p} />
    case 'think':
      return <BrainIcon {...p} />
    case 'search':
      return <SearchIcon {...p} />
    case 'read':
      return <BookOpenIcon {...p} />
    case 'tool_call':
      return <WrenchIcon {...p} />
    case 'write':
      return <FilePenLineIcon {...p} />
    case 'approval_wait':
      return <ShieldQuestionIcon {...p} />
    case 'handoff':
      return <HandshakeIcon {...p} />
    case 'subagent':
      return <GitBranchIcon {...p} />
    case 'output':
      return <PackageCheckIcon {...p} />
    default:
      return <CircleHelpIcon {...p} />
  }
}

export const blockTone: Record<RunStepStatus, string> = {
  running: 'bg-info/20 text-info',
  done: 'bg-muted text-foreground',
  failed: 'bg-destructive/15 text-destructive',
  skipped: 'bg-muted/50 text-muted-foreground',
  unknown: 'bg-muted text-foreground outline-dashed outline-1 -outline-offset-1 outline-foreground/50',
  unsupported: 'bg-muted text-muted-foreground outline-dashed outline-1 -outline-offset-1 outline-foreground/30',
}

function useTick(active: boolean, ms = 1000): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(id)
  }, [active, ms])
  return now
}

const fmtSpan = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

/**
 * 横向时间轨：块宽 = 持续时间；进行中的块右沿由 1 秒节拍推进（没有 CSS 无限动画）。
 * 播放头可拖；「跟随最新」打开时播放头钉在右端。步骤全部走完不代表 Run 成功。
 */
export function StepTrack({
  tracks,
  start,
  end,
  live,
  playhead,
  onPlayheadChange,
  follow,
  onFollowChange,
  selectedStepRef,
  onSelectStep,
  compact,
  className,
}: {
  tracks: TrackRow[]
  start: number
  end: number
  live: boolean
  playhead?: number | null
  onPlayheadChange?: (t: number) => void
  follow?: boolean
  onFollowChange?: (on: boolean) => void
  selectedStepRef?: string | null
  onSelectStep?: (stepRef: string, runRef: string) => void
  compact?: boolean
  className?: string
}) {
  const now = useTick(live)
  // 进行中的块右沿跟着 now 走；但长时间无上报时不能把已走完的块挤没，显示边缘最多比已完成部分多出一截
  const doneEnd = Math.max(start + 1000, ...tracks.flatMap((t) => t.blocks.filter((b) => !b.live).map((b) => b.end)))
  const liveEdge = Math.min(now, doneEnd + Math.max(60_000, (doneEnd - start) * 0.5))
  const rangeEnd = Math.max(live ? Math.max(liveEdge, ...tracks.flatMap((t) => t.blocks.map((b) => (b.live ? b.start + 1000 : b.end)))) : end, start + 1000)
  const span = rangeEnd - start
  const elapsed = Math.max(end, live ? now : 0, start + 1000) - start
  const pct = (t: number) => `${Math.min(100, Math.max(0, ((t - start) / span) * 100))}%`
  const ticks = timeTicks(start, rangeEnd, 5)
  const tickSeconds = ticks.length > 1 && ticks[1]! - ticks[0]! < 60_000
  const playT = follow || playhead == null ? rangeEnd : Math.min(rangeEnd, Math.max(start, playhead))
  const areaRef = React.useRef<HTMLDivElement>(null)
  const dragging = React.useRef(false)
  const scrub = (clientX: number) => {
    const el = areaRef.current
    if (!el || !onPlayheadChange) return
    const r = el.getBoundingClientRect()
    if (r.width <= 0) return
    onFollowChange?.(false)
    onPlayheadChange(start + Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * span)
  }
  return (
    <div className={cn('flex flex-col gap-2', className)} data-testid="step-track">
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <div className="relative h-4 flex-1" data-testid="step-axis" aria-hidden="true">
          {ticks.map((t) => {
            // 两端的刻度往里对齐：居中会让最后一个刻度伸出轴外，压住右边的总时长
            const at = (t - start) / span
            return (
              <span key={t} className={cn('absolute top-0 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground', at > 0.9 ? '-translate-x-full' : at < 0.1 ? '' : '-translate-x-1/2')} style={{ left: pct(t) }}>
                {clockLabel(t, tickSeconds)}
              </span>
            )
          })}
        </div>
        <span className="tabular-nums">{fmtSpan(elapsed)}</span>
        {onFollowChange && live ? (
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(follow)}
            data-testid="replay-follow-toggle"
            onClick={() => onFollowChange(!follow)}
            className={cn(
              'ml-2 inline-flex h-6 cursor-pointer items-center rounded-sm px-2 text-[11px] font-medium',
              TRANSITION_FAST,
              FOCUS_RING,
              follow ? 'bg-key text-key-ink shadow-key' : 'bg-muted text-muted-foreground hover:text-foreground',
            )}
          >
            跟随最新
          </button>
        ) : null}
      </div>
      <div
        ref={areaRef}
        className="relative touch-none select-none"
        onPointerDown={(e) => {
          if (!onPlayheadChange || (e.target as HTMLElement).closest('button')) return
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          scrub(e.clientX)
        }}
        onPointerMove={(e) => dragging.current && scrub(e.clientX)}
        onPointerUp={() => {
          dragging.current = false
        }}
      >
        <div className="flex flex-col gap-1.5">
          {tracks.map((t) => (
            <div key={t.runRef} className="flex flex-col gap-0.5" data-testid={`track-${t.runRef}`}>
              {compact && t.depth === 0 ? null : (
                <span className="truncate text-[10px] text-muted-foreground" style={{ paddingLeft: `${t.depth * 12}px` }}>
                  {t.label}
                </span>
              )}
              <div className={cn('relative rounded-lg bg-muted/40', compact ? 'h-6' : 'h-8')}>
                {ticks.map((t) => (
                  <span key={t} className="absolute inset-y-0 w-px bg-grid-line" style={{ left: pct(t) }} aria-hidden="true" />
                ))}
                {t.blocks.map((b) => {
                  const bEnd = b.live ? Math.max(liveEdge, b.start + 1000) : b.end
                  const left = Math.min(100, Math.max(0, ((b.start - start) / span) * 100))
                  const width = Math.max(0.5, ((bEnd - b.start) / span) * 100)
                  const sel = selectedStepRef === b.stepRef
                  return (
                    <button
                      key={b.stepRef}
                      type="button"
                      data-testid={t.depth === 0 ? `step-block-${b.seq}` : `step-block-${b.runRef}-${b.seq}`}
                      data-status={b.status}
                      data-run={b.runRef}
                      title={`${b.seq}. ${b.title}`}
                      aria-label={`第 ${b.seq} 步：${b.title}`}
                      aria-pressed={sel}
                      onClick={() => onSelectStep?.(b.stepRef, b.runRef)}
                      className={cn(
                        'absolute inset-y-0.5 flex min-w-[18px] cursor-pointer items-center justify-center overflow-hidden rounded-lg px-1',
                        TRANSITION_FAST,
                        HOVER_SURFACE,
                        FOCUS_RING,
                        blockTone[b.status],
                        sel && 'ring-2 ring-ring',
                      )}
                      style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
                    >
                      <StepIcon kind={b.kind} />
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <div
          role="slider"
          tabIndex={0}
          aria-label="播放头"
          aria-valuemin={0}
          aria-valuemax={Math.round(span / 1000)}
          aria-valuenow={Math.round((playT - start) / 1000)}
          data-testid="replay-playhead"
          onKeyDown={(e) => {
            if (!onPlayheadChange) return
            const d = e.key === 'ArrowLeft' ? -1000 : e.key === 'ArrowRight' ? 1000 : 0
            if (!d) return
            e.preventDefault()
            onFollowChange?.(false)
            onPlayheadChange(Math.min(rangeEnd, Math.max(start, playT + d)))
          }}
          className={cn('absolute inset-y-0 -ml-2 w-4 cursor-ew-resize', FOCUS_RING)}
          style={{ left: pct(playT) }}
        >
          <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-foreground" aria-hidden="true" />
          <span className="absolute -top-0.5 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full bg-foreground" aria-hidden="true" />
        </div>
      </div>
    </div>
  )
}

/** 步骤卡：未知状态只给「对账」，没有普通重试。 */
export function StepCard({
  block,
  nested,
  kindLabel,
  statusLabel,
  durationLabel,
  artifacts,
  urlFor,
  onOpenArtifact,
  onReconcile,
  reconcileDisabled,
  selected,
  onSelect,
}: {
  block: TrackBlock
  /** 子 Run 的步骤：testid 带上 runRef，避免与主轨 seq 撞 */
  nested?: boolean
  kindLabel: string
  statusLabel: string
  durationLabel: string
  artifacts: ArtifactItem[]
  urlFor: (a: ArtifactItem) => string | null
  onOpenArtifact?: (a: ArtifactItem, trigger: HTMLElement) => void
  onReconcile?: () => void
  reconcileDisabled?: boolean
  selected?: boolean
  onSelect?: () => void
}) {
  const unknown = block.status === 'unknown' || block.status === 'unsupported'
  const id = nested ? `${block.runRef}-${block.seq}` : String(block.seq)
  return (
    <li
      data-testid={`step-card-${id}`}
      data-status={block.status}
      aria-current={selected ? 'step' : undefined}
      className={cn('flex flex-col gap-2 rounded-float bg-card p-4 text-xs shadow-float transition-shadow duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none', selected && 'shadow-lift ring-2 ring-ring')}
    >
      <div className="flex items-start gap-2">
        <span className={cn('mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md', blockTone[block.status])}>
          <StepIcon kind={block.kind} />
        </span>
        <button
          type="button"
          onClick={onSelect}
          className={cn('min-w-0 flex-1 cursor-pointer rounded-sm text-left', FOCUS_RING)}
        >
          <span className="block truncate text-sm font-medium text-foreground">{block.title}</span>
          <span className="block text-muted-foreground">
            {block.seq}. {kindLabel}
            {block.toolName ? ` · ${block.toolName}` : ''} · {durationLabel}
          </span>
        </button>
        <span className="shrink-0 rounded-sm bg-muted px-2 py-0.5 text-[11px] text-foreground" data-testid={`step-status-${id}`}>
          {statusLabel}
        </span>
      </div>
      {unknown ? (
        <div className="flex items-center gap-2">
          <p className="flex-1 text-muted-foreground">结果还没确认，需要先对账；这里不提供重试。</p>
          <button
            type="button"
            disabled={reconcileDisabled || !onReconcile}
            onClick={onReconcile}
            data-testid={`step-reconcile-${id}`}
            className={cn('inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-muted px-3 text-xs font-medium text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING, DISABLED_STATE)}
          >
            <RefreshCwIcon className="h-3.5 w-3.5" aria-hidden="true" />
            对账
          </button>
        </div>
      ) : null}
      {artifacts.length ? (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {artifacts.map((a) => (
            <ArtifactCard key={a.artifact_ref} artifact={a} url={urlFor(a)} size="sm" testId={`step-${id}-artifact-${a.artifact_ref}`} onOpen={onOpenArtifact} />
          ))}
        </div>
      ) : null}
    </li>
  )
}
