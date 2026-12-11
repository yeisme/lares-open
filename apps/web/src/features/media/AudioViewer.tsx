import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import type { AudioTranscriptCue } from '@pa/contracts'
import { activeCueIndex, formatTimestamp, synthWaveform } from './media-utils'

export interface AudioViewerProps {
  src: string
  name: string
  cues?: AudioTranscriptCue[]
  /** Fallback when metadata is unavailable (jsdom / not yet loaded). */
  fallbackDurationSec?: number
  bars?: number
  className?: string
}

const BTN = 'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Distinct speaker colours drawn from the semantic agent palette (no hex). */
const SPEAKER_COLORS = ['var(--bg-agent-2)', 'var(--bg-agent-4)', 'var(--bg-agent-7)', 'var(--bg-agent-8)', 'var(--bg-agent-3)']

/**
 * Audio viewer: native SVG waveform (deterministic pseudo-envelope so it is stable without decoding)
 * with a scrubbable playhead, plus a clickable `AudioTranscriptCue` list that stays in sync.
 */
export function AudioViewer({ src, name, cues = [], fallbackDurationSec = 0, bars = 96, className = '' }: AudioViewerProps) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(fallbackDurationSec)
  const [followCue, setFollowCue] = useState(true)
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null)
  const scrubbing = useRef(false)

  const effDuration = duration > 0 ? duration : Math.max(fallbackDurationSec, cues.reduce((m, c) => Math.max(m, c.end_sec), 0), 1)
  const wave = synthWaveform(`${name}:${effDuration.toFixed(2)}`, bars, 64)
  const activeIdx = activeCueIndex(cues, time)

  const speakers = Array.from(new Set(cues.map((c) => c.speaker ?? '说话人')))
  const colorOf = (speaker?: string) => SPEAKER_COLORS[speakers.indexOf(speaker ?? '说话人') % SPEAKER_COLORS.length] ?? SPEAKER_COLORS[0]
  const visibleCues = speakerFilter ? cues.filter((c) => (c.speaker ?? '说话人') === speakerFilter) : cues
  const speakerCount = (sp: string) => cues.filter((c) => (c.speaker ?? '说话人') === sp).length

  useEffect(() => {
    const a = audioRef.current
    if (!a) return
    const onTime = () => setTime(a.currentTime)
    const onMeta = () => {
      if (Number.isFinite(a.duration) && a.duration > 0) setDuration(a.duration)
    }
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    a.addEventListener('timeupdate', onTime)
    a.addEventListener('loadedmetadata', onMeta)
    a.addEventListener('durationchange', onMeta)
    a.addEventListener('play', onPlay)
    a.addEventListener('pause', onPause)
    return () => {
      a.removeEventListener('timeupdate', onTime)
      a.removeEventListener('loadedmetadata', onMeta)
      a.removeEventListener('durationchange', onMeta)
      a.removeEventListener('play', onPlay)
      a.removeEventListener('pause', onPause)
    }
  }, [])

  const seekTo = useCallback(
    (t: number) => {
      const clamped = Math.min(effDuration, Math.max(0, t))
      const a = audioRef.current
      if (a) {
        try {
          a.currentTime = clamped
        } catch {
          /* jsdom */
        }
      }
      setTime(clamped)
    },
    [effDuration],
  )

  const togglePlay = useCallback(() => {
    const a = audioRef.current
    if (!a) return
    if (a.paused) void a.play().catch(() => setPlaying(false))
    else a.pause()
  }, [])

  // Scroll the active cue into view while following
  useEffect(() => {
    if (!followCue || activeIdx < 0) return
    document.getElementById(`cue-${cues[activeIdx]?.id}`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [activeIdx, followCue, cues])

  const W = 1000
  const H = 96
  const PAD = 6
  const n = wave.length
  const slot = (W - PAD * 2) / Math.max(1, n)
  const bw = Math.max(1, slot * 0.62)
  const playedX = PAD + (Math.min(time, effDuration) / effDuration) * (W - PAD * 2)

  const xToSec = (clientX: number) => {
    const r = svgRef.current?.getBoundingClientRect()
    if (!r) return 0
    const rel = (clientX - r.left) / r.width
    return Math.max(0, Math.min(effDuration, ((rel * W - PAD) / (W - PAD * 2)) * effDuration))
  }

  return (
    <div data-testid="audio-viewer" className={`grid h-full min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_minmax(0,1fr)] ${className}`}>
      {/* Transport */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5 lg:col-span-2">
        <div className="flex min-w-0 items-center gap-2">
          <Mic className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate font-mono text-xs text-foreground" title={name}>{name}</span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            <span data-testid="audio-time" className="text-foreground">{formatTimestamp(time)}</span> / {formatTimestamp(effDuration)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" data-testid="audio-back-5" aria-label="后退 5 秒" onClick={() => seekTo(time - 5)} className={BTN}>
            <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" data-testid="audio-play" aria-label={playing ? '暂停' : '播放'} onClick={togglePlay} className={`${BTN} bg-brand text-brand-foreground hover:opacity-90`}>
            {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <button type="button" data-testid="audio-forward-5" aria-label="前进 5 秒" onClick={() => seekTo(time + 5)} className={BTN}>
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <label className="ml-2 flex items-center gap-1 text-[11px] text-muted-foreground">
            <input type="checkbox" data-testid="audio-follow-cue" checked={followCue} onChange={(e) => setFollowCue(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--bg-brand)]" />
            跟随字幕
          </label>
          <audio ref={audioRef} data-testid="audio-element" src={src} preload="metadata" className="hidden" />
        </div>
      </div>

      {/* Speaker filter chips */}
      {speakers.length > 1 ? (
        <div data-testid="audio-speaker-filter" role="group" aria-label="按说话人筛选" className="flex flex-wrap items-center gap-1 border-b border-hairline bg-card px-2.5 py-1 lg:col-span-2">
          <span className="mr-1 text-[11px] text-muted-foreground">说话人</span>
          <button
            type="button"
            data-testid="audio-speaker-all"
            aria-pressed={speakerFilter === null}
            onClick={() => setSpeakerFilter(null)}
            className={`h-6 rounded-md border px-2 text-[11px] ${speakerFilter === null ? 'border-brand bg-brand-soft text-brand' : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'}`}
          >
            全部 <span className="font-mono tabular-nums">{cues.length}</span>
          </button>
          {speakers.map((sp) => {
            const active = speakerFilter === sp
            return (
              <button
                key={sp}
                type="button"
                data-testid={`audio-speaker-${sp}`}
                aria-pressed={active}
                onClick={() => setSpeakerFilter((cur) => (cur === sp ? null : sp))}
                className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] ${active ? 'border-brand bg-brand-soft text-brand' : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'}`}
              >
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: colorOf(sp) }} aria-hidden="true" />
                {sp}
                <span className="font-mono tabular-nums">{speakerCount(sp)}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* Waveform */}
      <div className="relative min-h-0 overflow-hidden bg-surface-sunken">
        <svg
          ref={svgRef}
          data-testid="audio-waveform-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-full max-h-48 w-full cursor-crosshair select-none touch-none"
          role="slider"
          aria-label="音频波形"
          aria-valuemin={0}
          aria-valuemax={effDuration}
          aria-valuenow={time}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId)
            scrubbing.current = true
            seekTo(xToSec(e.clientX))
          }}
          onPointerMove={(e) => {
            if (scrubbing.current) seekTo(xToSec(e.clientX))
          }}
          onPointerUp={() => {
            scrubbing.current = false
          }}
          onPointerCancel={() => {
            scrubbing.current = false
          }}
        >
          {/* centre line */}
          <line x1={PAD} y1={H / 2} x2={W - PAD} y2={H / 2} stroke="var(--bg-hairline)" />
          {/* cue spans (dimmed when filtered out by speaker) */}
          {cues.map((c, i) => {
            const x = PAD + (c.start_sec / effDuration) * (W - PAD * 2)
            const w = ((c.end_sec - c.start_sec) / effDuration) * (W - PAD * 2)
            const active = i === activeIdx
            const filtered = speakerFilter !== null && (c.speaker ?? '说话人') !== speakerFilter
            return <rect key={c.id} x={x} y={H / 2 - 3} width={Math.max(1, w)} height={6} rx={1.5} fill={colorOf(c.speaker)} fillOpacity={filtered ? 0.08 : active ? 0.95 : 0.35} data-testid={`audio-cue-span-${c.id}`} data-filtered={filtered || undefined} />
          })}
          {/* bars */}
          {wave.map((amp, i) => {
            const x = PAD + i * slot + (slot - bw) / 2
            const h = Math.max(2, amp * (H - 24))
            const played = x + bw / 2 <= playedX
            return <rect key={i} x={x} y={(H - h) / 2} width={bw} height={h} rx={bw / 2} fill={played ? 'var(--bg-brand)' : 'var(--bg-muted-foreground)'} fillOpacity={played ? 0.95 : 0.45} data-testid={`audio-bar-${i}`} />
          })}
          {/* played clip highlight overlay edge */}
          <line x1={playedX} y1={6} x2={playedX} y2={H - 6} stroke="var(--bg-foreground)" strokeWidth={1.5} data-testid="audio-playhead" />
        </svg>
        <span className="pointer-events-none absolute right-2 top-1.5 rounded-sm bg-overlay px-1.5 py-0.5 font-mono text-[10px] text-foreground/90">
          {n} bars · {cues.length} cues
        </span>
      </div>

      {/* Transcript */}
      <div data-testid="audio-transcript" className="min-h-0 overflow-y-auto border-t border-hairline bg-card lg:border-l lg:border-t-0">
        <div className="sticky top-0 flex items-center justify-between border-b border-hairline bg-sidebar px-2.5 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">转录字幕</span>
          <span className="font-mono text-[10px] text-muted-foreground">{speakers.length} 位说话人</span>
        </div>
        {cues.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">暂无转录字幕（AudioTranscriptCue）</p>
        ) : visibleCues.length === 0 ? (
          <p data-testid="audio-transcript-filtered-empty" className="px-3 py-6 text-center text-xs text-muted-foreground">该说话人无字幕</p>
        ) : (
          <ul className="flex flex-col gap-0.5 p-1.5" data-testid="audio-cue-list" data-speaker-filter={speakerFilter ?? undefined}>
            {visibleCues.map((c) => {
              const active = c.id === cues[activeIdx]?.id
              return (
                <li key={c.id} id={`cue-${c.id}`}>
                  <button
                    type="button"
                    data-testid={`audio-cue-${c.id}`}
                    data-active={active || undefined}
                    onClick={() => seekTo(c.start_sec)}
                    className={`flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      active ? 'bg-selected ring-1 ring-brand/30' : 'hover:bg-control-hover'
                    }`}
                  >
                    <span className="mt-0.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colorOf(c.speaker) }} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 text-[10px] text-muted-foreground">
                        <span className="font-medium text-foreground">{c.speaker ?? '说话人'}</span>
                        <span className="font-mono tabular-nums">{formatTimestamp(c.start_sec)} → {formatTimestamp(c.end_sec)}</span>
                      </span>
                      <span className="block text-[12.5px] leading-5 text-foreground">{c.text}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

export default AudioViewer
