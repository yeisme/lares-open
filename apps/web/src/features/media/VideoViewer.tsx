import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Camera,
  Flag,
  Gauge,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
} from 'lucide-react'
import type { VideoCutSegment } from '@pa/contracts'
import {
  CUT_DECISION_META,
  FPS_PRESETS,
  PLAYBACK_RATES,
  currentFrameIndex,
  decisionFromConfidence,
  formatTimestamp,
  nearestFrameTime,
  stepOneFrame,
  type CutDecision,
} from './media-utils'

export interface VideoViewerProps {
  src: string
  name: string
  /** Fallback when the element metadata reports no duration (e.g. jsdom). */
  fallbackDurationSec?: number
  initialSegments?: VideoCutSegment[]
  onSegmentsChange?: (segments: VideoCutSegment[]) => void
  /** Called with a PNG data URL after "抓帧". */
  onFrameGrab?: (payload: { dataUrl: string | null; timeSec: number; frameIndex: number }) => void
  className?: string
}

export interface GrabbedFrame {
  dataUrl: string | null
  timeSec: number
  frameIndex: number
}

const BTN = 'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const BTN_ACTIVE = 'inline-flex h-7 items-center justify-center rounded-md bg-selected text-brand ring-1 ring-brand/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * Video viewer: `±1f` frame stepping, playback speed, A-B loop, frame grab (canvas → PNG), and a native SVG
 * 3-zone Gemini Decision cut timeline (`keep` / `review` / `cut` + confidence bar). No video library.
 */
export function VideoViewer({
  src,
  name,
  fallbackDurationSec = 0,
  initialSegments = [],
  onSegmentsChange,
  onFrameGrab,
  className = '',
}: VideoViewerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(1)
  const [fps, setFps] = useState<number>(30)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(fallbackDurationSec)
  const [loopA, setLoopA] = useState<number | null>(null)
  const [loopB, setLoopB] = useState<number | null>(null)
  const [loopOn, setLoopOn] = useState(false)
  const [grabbed, setGrabbed] = useState<GrabbedFrame | null>(null)
  const [segments, setSegments] = useState<VideoCutSegment[]>(initialSegments)
  const [activeSegId, setActiveSegId] = useState<string | null>(null)
  const [decisionFilter, setDecisionFilter] = useState<CutDecision | null>(null)

  const controlled = onSegmentsChange !== undefined
  const commitSegments = useCallback(
    (next: VideoCutSegment[]) => {
      if (!controlled) setSegments(next)
      onSegmentsChange?.(next)
    },
    [controlled, onSegmentsChange],
  )

  const effDuration = duration > 0 ? duration : Math.max(fallbackDurationSec, segments.reduce((m, s) => Math.max(m, s.end_sec), 0), 1)

  // Bind media element events
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onTime = () => {
      setTime(v.currentTime)
      if (loopOn && loopA !== null && loopB !== null && v.currentTime >= loopB) {
        v.currentTime = loopA
      }
    }
    const onMeta = () => {
      if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration)
    }
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    v.addEventListener('timeupdate', onTime)
    v.addEventListener('loadedmetadata', onMeta)
    v.addEventListener('play', onPlay)
    v.addEventListener('pause', onPause)
    v.addEventListener('durationchange', onMeta)
    return () => {
      v.removeEventListener('timeupdate', onTime)
      v.removeEventListener('loadedmetadata', onMeta)
      v.removeEventListener('play', onPlay)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('durationchange', onMeta)
    }
  }, [loopOn, loopA, loopB])

  useEffect(() => {
    const v = videoRef.current
    if (v) v.playbackRate = rate
  }, [rate])

  const seekTo = useCallback((t: number) => {
    const v = videoRef.current
    const clamped = Math.min(effDuration, Math.max(0, t))
    if (v) {
      try {
        v.currentTime = clamped
      } catch {
        /* jsdom: media not implemented */
      }
    }
    setTime(clamped)
  }, [effDuration])

  const togglePlay = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      void v.play().catch(() => setPlaying(false))
    } else {
      v.pause()
    }
  }, [])

  const stepFrame = useCallback(
    (dir: -1 | 1) => {
      const v = videoRef.current
      if (v && !v.paused) v.pause()
      seekTo(stepOneFrame(time, fps, dir))
    },
    [time, fps, seekTo],
  )

  const markA = useCallback(() => {
    setLoopA(nearestFrameTime(time, fps))
    setLoopOn(true)
  }, [time, fps])

  const markB = useCallback(() => {
    const t = nearestFrameTime(time, fps)
    setLoopB((b) => {
      const nextB = t
      if (loopA !== null && nextB <= loopA) {
        // swap so A < B
        setLoopA(nextB)
        return loopA
      }
      void b
      return nextB
    })
    setLoopOn(true)
  }, [time, fps, loopA])

  const clearLoop = useCallback(() => {
    setLoopA(null)
    setLoopB(null)
    setLoopOn(false)
  }, [])

  const grabFrame = useCallback(() => {
    const v = videoRef.current
    const t = v && v.currentTime > 0 ? v.currentTime : time
    let dataUrl: string | null = null
    try {
      const canvas = document.createElement('canvas')
      const w = v?.videoWidth || 320
      const h = v?.videoHeight || 180
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (ctx && v && w > 0 && h > 0) {
        ctx.drawImage(v, 0, 0, w, h)
        dataUrl = canvas.toDataURL('image/png')
      }
    } catch {
      dataUrl = null // cross-origin or media not decodable: still report the timestamp
    }
    const frame: GrabbedFrame = { dataUrl, timeSec: t, frameIndex: currentFrameIndex(t, fps) }
    setGrabbed(frame)
    onFrameGrab?.(frame)
  }, [time, fps, onFrameGrab])

  // Timeline interactions
  const W = 1000
  const PAD = 8
  const inner = W - PAD * 2
  const toX = (sec: number) => PAD + (Math.min(sec, effDuration) / effDuration) * inner
  const toSec = (x: number) => Math.max(0, Math.min(effDuration, ((x - PAD) / inner) * effDuration))
  const timelineRef = useRef<SVGSVGElement>(null)
  const scrubbing = useRef(false)

  const xFromEvent = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = timelineRef.current?.getBoundingClientRect()
    if (!r) return PAD
    return ((e.clientX - r.left) / r.width) * W
  }

  const onTimelineDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      e.currentTarget.setPointerCapture?.(e.pointerId)
      scrubbing.current = true
      seekTo(toSec(xFromEvent(e)))
    },
    [seekTo],
  )
  const onTimelineMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!scrubbing.current) return
      seekTo(toSec(xFromEvent(e)))
    },
    [seekTo],
  )
  const onTimelineUp = useCallback(() => {
    scrubbing.current = false
  }, [])

  const splitAtPlayhead = useCallback(() => {
    const t = nearestFrameTime(time, fps)
    const idx = segments.findIndex((s) => t > s.start_sec && t < s.end_sec)
    if (idx < 0) return
    const s = segments[idx]
    const left: VideoCutSegment = { ...s, id: `${s.id}-a`, end_sec: t, label: `${s.label} · 前段` }
    const right: VideoCutSegment = { ...s, id: `${s.id}-b`, start_sec: t, label: `${s.label} · 后段` }
    const next = [...segments.slice(0, idx), left, right, ...segments.slice(idx + 1)]
    commitSegments(next)
    setActiveSegId(right.id)
  }, [time, fps, segments, commitSegments])

  const setDecision = useCallback(
    (id: string, decision: VideoCutSegment['decision']) => {
      commitSegments(segments.map((s) => (s.id === id ? { ...s, decision } : s)))
    },
    [segments, commitSegments],
  )

  const addSegment = useCallback(() => {
    const start = nearestFrameTime(time, fps)
    const end = Math.min(effDuration, start + 2)
    if (end - start < 0.04) return
    const seg: VideoCutSegment = {
      id: `seg-${Date.now().toString(36)}`,
      label: `片段 ${segments.length + 1}`,
      start_sec: start,
      end_sec: end,
      decision: 'review',
      confidence: 0.5,
    }
    commitSegments([...segments, seg].sort((a, b) => a.start_sec - b.start_sec))
    setActiveSegId(seg.id)
  }, [time, fps, effDuration, segments, commitSegments])

  const removeSegment = useCallback(
    (id: string) => {
      commitSegments(segments.filter((s) => s.id !== id))
      setActiveSegId((cur) => (cur === id ? null : cur))
    },
    [segments, commitSegments],
  )

  const active = segments.find((s) => s.id === activeSegId) ?? null

  const frameLabel = `${currentFrameIndex(time, fps)}f`

  const countByDecision = (d: CutDecision) => segments.filter((s) => s.decision === d).length
  const visibleSegments = decisionFilter ? segments.filter((s) => s.decision === decisionFilter) : segments

  // Clickable legend: filters the timeline + inspector to one Gemini Decision zone.
  const zoneLegend: ReactNode = (
    <div data-testid="video-decision-filter" role="group" aria-label="按剪辑决策筛选" className="flex items-center gap-1">
      {(Object.keys(CUT_DECISION_META) as Array<keyof typeof CUT_DECISION_META>).map((k) => {
        const active = decisionFilter === k
        const n = countByDecision(k)
        return (
          <button
            key={k}
            type="button"
            data-testid={`video-filter-${k}`}
            aria-pressed={active}
            onClick={() => setDecisionFilter((cur) => (cur === k ? null : k))}
            className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors ${
              active ? 'border-brand bg-brand-soft text-brand' : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
            }`}
          >
            <span className="inline-block h-2 w-4 rounded-sm" style={{ background: CUT_DECISION_META[k].bar }} aria-hidden="true" />
            <span className={`font-medium ${active ? '' : CUT_DECISION_META[k].tone}`}>{CUT_DECISION_META[k].label}</span>
            <span className="font-mono tabular-nums" data-testid={`video-filter-count-${k}`}>{n}</span>
          </button>
        )
      })}
      {decisionFilter ? (
        <button type="button" data-testid="video-filter-clear" onClick={() => setDecisionFilter(null)} className="ml-1 text-[11px] text-muted-foreground hover:text-foreground">
          清除筛选
        </button>
      ) : null}
    </div>
  )

  return (
    <div data-testid="video-viewer" className={`flex h-full min-h-0 flex-col ${className}`}>
      {/* Video */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-surface-sunken">
        <video
          ref={videoRef}
          data-testid="video-element"
          src={src}
          preload="metadata"
          playsInline
          onDoubleClick={togglePlay}
          onClick={togglePlay}
          className="max-h-full max-w-full"
          aria-label={name}
        />
        {grabbed ? (
          <div data-testid="frame-grab-preview" className="absolute right-3 top-3 w-40 overflow-hidden rounded-md border border-hairline bg-card shadow-hud-lift">
            {grabbed.dataUrl ? (
              <img src={grabbed.dataUrl} alt={`抓帧 @ ${formatTimestamp(grabbed.timeSec)}`} className="block w-full" />
            ) : (
              <div className="flex h-20 items-center justify-center text-[10px] text-muted-foreground">无法解码（跨域）</div>
            )}
            <div className="px-2 py-1 font-mono text-[10px] text-muted-foreground">
              抓帧 {formatTimestamp(grabbed.timeSec, { fps })} · #{grabbed.frameIndex}
            </div>
          </div>
        ) : null}
      </div>

      {/* Transport */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-sidebar px-2.5 py-1.5">
        <div className="flex items-center gap-1">
          <button type="button" data-testid="video-step-back" aria-label="上一帧 (-1f)" title="上一帧 −1f（←）" onClick={() => stepFrame(-1)} className={BTN}>
            <StepBack className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="video-play" aria-label={playing ? '暂停' : '播放'} onClick={togglePlay} className={`${BTN} bg-brand text-brand-foreground hover:opacity-90`}>
            {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <button type="button" data-testid="video-step-forward" aria-label="下一帧 (+1f)" title="下一帧 +1f（→）" onClick={() => stepFrame(1)} className={BTN}>
            <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="video-to-start" aria-label="回到开头" onClick={() => seekTo(0)} className={BTN}>
            <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="video-to-end" aria-label="跳到结尾" onClick={() => seekTo(effDuration)} className={BTN}>
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="ml-2 font-mono text-[11px] tabular-nums text-foreground">
            <span data-testid="video-time">{formatTimestamp(time, { fps })}</span>
            <span className="text-muted-foreground"> / {formatTimestamp(effDuration, { fps })}</span>
            <span className="ml-1.5 rounded-sm bg-control px-1 py-0.5 text-[10px] text-muted-foreground" data-testid="video-frame-label">{frameLabel}</span>
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Gauge className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <select
            aria-label="倍速"
            data-testid="video-rate"
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
            className="h-7 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground"
          >
            {PLAYBACK_RATES.map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
          <select
            aria-label="帧率"
            data-testid="video-fps"
            value={fps}
            onChange={(e) => setFps(Number(e.target.value))}
            className="h-7 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground"
          >
            {FPS_PRESETS.map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
          <span className="mx-1 h-4 w-px bg-hairline" aria-hidden="true" />
          <button type="button" data-testid="video-mark-a" aria-pressed={loopA !== null} title="标记 A 点" onClick={markA} className={loopA !== null ? BTN_ACTIVE : BTN}>
            <Flag className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="ml-1 text-[10px] font-mono">A</span>
          </button>
          <button type="button" data-testid="video-mark-b" aria-pressed={loopB !== null} title="标记 B 点" onClick={markB} className={loopB !== null ? BTN_ACTIVE : BTN}>
            <span className="mr-1 text-[10px] font-mono">B</span>
            <Flag className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="video-loop-toggle" aria-pressed={loopOn} disabled={loopA === null || loopB === null} title="A-B 循环" onClick={() => setLoopOn((v) => !v)} className={loopOn ? BTN_ACTIVE : BTN}>
            <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="video-loop-clear" aria-label="清除 A-B" title="清除 A-B" onClick={clearLoop} disabled={loopA === null && loopB === null} className={BTN}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="video-grab-frame" title="抓取当前帧为 PNG" onClick={grabFrame} className={BTN}>
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 3-zone cut timeline */}
      <div data-testid="video-cut-timeline" className="border-t border-hairline bg-card px-2.5 pb-2 pt-1.5">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Scissors className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="text-[11px] font-medium text-foreground">Gemini Decision 三段剪辑时间轴</span>
            {zoneLegend}
          </div>
          <div className="flex items-center gap-1">
            <button type="button" data-testid="video-add-segment" onClick={addSegment} className="inline-flex h-6 items-center gap-1 rounded-sm border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
              + 片段
            </button>
            <button type="button" data-testid="video-split-at-playhead" onClick={splitAtPlayhead} className="inline-flex h-6 items-center gap-1 rounded-sm border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
              在播放头处切分
            </button>
          </div>
        </div>

        <svg
          ref={timelineRef}
          data-testid="video-timeline-svg"
          viewBox={`0 0 ${W} 72`}
          className="h-[72px] w-full cursor-crosshair select-none touch-none"
          onPointerDown={onTimelineDown}
          onPointerMove={onTimelineMove}
          onPointerUp={onTimelineUp}
          onPointerCancel={onTimelineUp}
          role="slider"
          aria-label="视频时间轴"
          aria-valuemin={0}
          aria-valuemax={effDuration}
          aria-valuenow={time}
        >
          {/* track */}
          <rect x={PAD} y={22} width={inner} height={28} rx={4} fill="var(--bg-surface-raised)" stroke="var(--bg-hairline)" />
          {/* ticks every 10% */}
          {Array.from({ length: 11 }, (_, i) => {
            const x = PAD + (inner * i) / 10
            const sec = (effDuration * i) / 10
            return (
              <g key={i}>
                <line x1={x} y1={50} x2={x} y2={i % 5 === 0 ? 58 : 54} stroke="var(--bg-muted-foreground)" strokeWidth={1} />
                {i % 5 === 0 ? (
                  <text x={x} y={68} textAnchor={i === 0 ? 'start' : i === 10 ? 'end' : 'middle'} fontSize={9} fontFamily="ui-monospace, Menlo, monospace" fill="var(--bg-muted-foreground)">
                    {formatTimestamp(sec).slice(0, 5)}
                  </text>
                ) : null}
              </g>
            )
          })}
          {/* segments (filtered-out decisions are dimmed but still visible for context) */}
          {segments.map((s) => {
            const x = toX(s.start_sec)
            const w = Math.max(2, toX(s.end_sec) - x)
            const meta = CUT_DECISION_META[s.decision]
            const isActive = s.id === activeSegId
            const dimmed = decisionFilter !== null && s.decision !== decisionFilter
            return (
              <g
                key={s.id}
                data-testid={`video-segment-${s.id}`}
                data-decision={s.decision}
                data-confidence={s.confidence}
                data-filtered={dimmed || undefined}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  if (dimmed) return
                  setActiveSegId(s.id)
                  seekTo(s.start_sec)
                }}
                style={{ cursor: dimmed ? 'not-allowed' : 'pointer' }}
              >
                <rect x={x} y={24} width={w} height={24} rx={3} fill={meta.bar} fillOpacity={dimmed ? 0.12 : isActive ? 0.9 : 0.55} stroke={isActive ? 'var(--bg-foreground)' : 'transparent'} strokeWidth={isActive ? 1.5 : 0} />
                {w > 42 ? (
                  <text x={x + 4} y={33} fontSize={9} fontFamily="ui-monospace, Menlo, monospace" fill="var(--bg-primary-foreground)" fillOpacity={0.95}>
                    {s.label}
                  </text>
                ) : null}
                {/* confidence bar */}
                <rect x={x} y={40} width={Math.max(0, (w - 8) * Math.min(1, s.confidence))} height={3} rx={1.5} fill="var(--bg-primary-foreground)" fillOpacity={0.55} />
                {w > 42 ? (
                  <text x={x + 4} y={47.5} fontSize={8} fontFamily="ui-monospace, Menlo, monospace" fill="var(--bg-primary-foreground)" fillOpacity={0.8}>
                    {Math.round(s.confidence * 100)}%
                  </text>
                ) : null}
              </g>
            )
          })}
          {/* A-B loop bracket */}
          {loopA !== null && loopB !== null ? (
            <g data-testid="video-loop-bracket">
              <rect x={toX(Math.min(loopA, loopB))} y={18} width={Math.max(2, Math.abs(toX(loopB) - toX(loopA)))} height={2} fill="var(--bg-brand)" />
              <line x1={toX(loopA)} y1={14} x2={toX(loopA)} y2={22} stroke="var(--bg-brand)" strokeWidth={2} />
              <line x1={toX(loopB)} y1={14} x2={toX(loopB)} y2={22} stroke="var(--bg-brand)" strokeWidth={2} />
            </g>
          ) : null}
          {/* playhead */}
          <g data-testid="video-playhead">
            <line x1={toX(time)} y1={8} x2={toX(time)} y2={58} stroke="var(--bg-foreground)" strokeWidth={1.5} />
            <polygon points={`${toX(time)},6 ${toX(time) - 5},0 ${toX(time) + 5},0`} fill="var(--bg-foreground)" />
          </g>
        </svg>

        {active ? (
          <div data-testid="video-segment-inspector" className="mt-1 flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface-sunken px-2 py-1 text-[11px]">
            <span className="font-medium text-foreground">{active.label}</span>
            <span className="font-mono text-muted-foreground">
              {formatTimestamp(active.start_sec, { fps })} → {formatTimestamp(active.end_sec, { fps })}
            </span>
            <span className={`rounded-sm px-1.5 py-0.5 font-medium ${CUT_DECISION_META[active.decision].tone}`} style={{ background: 'color-mix(in srgb, var(--bg-control) 70%, transparent)' }}>
              {CUT_DECISION_META[active.decision].label}
            </span>
            <div className="flex items-center gap-1" role="radiogroup" aria-label="剪辑决策">
              {(['keep', 'review', 'cut'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={active.decision === d}
                  data-testid={`video-decision-${d}`}
                  onClick={() => setDecision(active.id, d)}
                  className={`h-6 rounded-sm px-2 text-[11px] font-medium ${active.decision === d ? CUT_DECISION_META[d].tone + ' ring-1 ring-current' : 'text-muted-foreground hover:bg-control-hover'}`}
                >
                  {CUT_DECISION_META[d].label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1 text-muted-foreground">
              置信
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                data-testid="video-confidence"
                value={active.confidence}
                onChange={(e) => {
                  const c = Number(e.target.value)
                  commitSegments(segments.map((s) => (s.id === active.id ? { ...s, confidence: c } : s)))
                }}
                className="h-1.5 w-24 accent-[var(--bg-brand)]"
              />
              <span className="w-8 font-mono tabular-nums text-foreground">{Math.round(active.confidence * 100)}%</span>
            </label>
            <button type="button" data-testid="video-auto-decision" title="按置信度阈值自动决策：≥75% 保留 / ≥40% 待审 / 否则剪掉" onClick={() => setDecision(active.id, decisionFromConfidence(active.confidence))} className="h-6 rounded-sm border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
              自动决策
            </button>
            <button type="button" data-testid="video-remove-segment" aria-label="删除片段" onClick={() => removeSegment(active.id)} className="ml-auto h-6 rounded-sm px-2 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-destructive">
              删除
            </button>
          </div>
        ) : null}

        {/* Filtered segment chips (one per visible segment; click to seek + inspect) */}
        {segments.length > 0 ? (
          <div data-testid="video-segment-list" data-filter={decisionFilter ?? undefined} className="mt-1 flex flex-wrap items-center gap-1">
            <span className="mr-1 text-[11px] text-muted-foreground">
              片段 <span className="font-mono">{visibleSegments.length}/{segments.length}</span>
            </span>
            {visibleSegments.map((s) => {
              const meta = CUT_DECISION_META[s.decision]
              const isActive = s.id === activeSegId
              return (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`video-segment-chip-${s.id}`}
                  aria-pressed={isActive}
                  onClick={() => {
                    setActiveSegId(s.id)
                    seekTo(s.start_sec)
                  }}
                  className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] ${isActive ? 'border-brand bg-selected text-brand' : 'border-hairline bg-control text-foreground hover:bg-control-hover'}`}
                >
                  <span className="inline-block h-2 w-3 rounded-sm" style={{ background: meta.bar }} aria-hidden="true" />
                  <span>{s.label}</span>
                  <span className={`font-mono tabular-nums ${isActive ? '' : meta.tone}`}>{Math.round(s.confidence * 100)}%</span>
                </button>
              )
            })}
            {visibleSegments.length === 0 ? <span className="text-[11px] text-muted-foreground">该决策下无片段</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default VideoViewer
