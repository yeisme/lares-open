import { useEffect, useState } from 'react'
import { History, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { StatusPill, type SemanticStatus } from '../../primitives'
import type { SessionReplayEvent } from './telemetry-types'

export interface SessionReplayScrubberProps {
  events: readonly SessionReplayEvent[]
  className?: string
}

const OUTCOME_STATUS: Record<SessionReplayEvent['outcome'], SemanticStatus> = {
  ok: 'done',
  warn: 'needs_you',
  error: 'failed',
  unknown: 'unknown',
}

export function SessionReplayScrubber({
  events,
  className = '',
}: SessionReplayScrubberProps) {
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)

  const clampedIndex = events.length > 0 ? Math.min(index, events.length - 1) : 0
  const current = events[clampedIndex] ?? null

  useEffect(() => {
    if (!playing || events.length <= 1) return
    const timer = setInterval(() => {
      setIndex((prev) => {
        if (prev + 1 >= events.length) {
          setPlaying(false)
          return prev
        }
        return prev + 1
      })
    }, 900)
    return () => clearInterval(timer)
  }, [playing, events.length])

  const stepBack = () => {
    setPlaying(false)
    setIndex((prev) => Math.max(0, prev - 1))
  }

  const stepForward = () => {
    setPlaying(false)
    setIndex((prev) => Math.min(Math.max(events.length - 1, 0), prev + 1))
  }

  return (
    <section
      data-testid="session-replay-scrubber"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">会话回放时间轴（Session Replay Scrubber）</h3>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {events.length > 0 ? `步骤 ${clampedIndex + 1} / ${events.length}` : '0 / 0'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface-raised p-2.5">
        <button
          type="button"
          data-testid="replay-step-back"
          onClick={stepBack}
          disabled={clampedIndex <= 0}
          aria-label="上一步"
          className="inline-flex h-7 w-7 items-center justify-center rounded border border-hairline bg-control text-foreground hover:bg-control-hover disabled:opacity-40"
        >
          <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="replay-play-toggle"
          onClick={() => setPlaying((p) => !p)}
          disabled={events.length <= 1}
          aria-label={playing ? '暂停回放' : '开始回放'}
          className="inline-flex h-7 items-center gap-1 rounded border border-hairline bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-40"
        >
          {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{playing ? '暂停' : '播放'}</span>
        </button>
        <button
          type="button"
          data-testid="replay-step-forward"
          onClick={stepForward}
          disabled={clampedIndex >= events.length - 1}
          aria-label="下一步"
          className="inline-flex h-7 w-7 items-center justify-center rounded border border-hairline bg-control text-foreground hover:bg-control-hover disabled:opacity-40"
        >
          <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <input
          type="range"
          min={0}
          max={Math.max(events.length - 1, 0)}
          value={clampedIndex}
          onChange={(e) => {
            setPlaying(false)
            setIndex(Number(e.target.value))
          }}
          data-testid="replay-slider"
          aria-label="回放时间轴滑块"
          className="mx-2 flex-1 accent-brand"
        />
      </div>

      {current ? (
        <div
          data-testid="replay-inspector"
          className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-sunken p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="rounded bg-control px-1.5 py-0.5 font-mono text-[11px] text-brand">
                #{current.seq} · {current.runtime}
              </span>
              <span className="rounded bg-control px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                {current.kind}
              </span>
              <span className="text-xs font-semibold text-foreground">{current.title}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {current.duration_ms !== null ? `${current.duration_ms}ms` : '耗时未知'}
              </span>
              <StatusPill status={OUTCOME_STATUS[current.outcome]} label={current.outcome} />
            </div>
          </div>
          <div className="font-mono text-[11px] text-muted-foreground">
            目标: <span className="text-foreground">{current.target}</span> · 时间: {current.timestamp}
          </div>
          <pre className="overflow-x-auto rounded border border-hairline bg-card p-2 font-mono text-[11px] text-foreground">
            {JSON.stringify(current.detail, null, 2)}
          </pre>
        </div>
      ) : (
        <div className="rounded-md border border-hairline bg-surface-sunken p-3 text-xs text-muted-foreground">
          暂无可回放的会话事件。
        </div>
      )}
    </section>
  )
}
