import * as React from 'react'
import {
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PictureInPicture2Icon,
  PlayIcon,
  RepeatIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SubtitlesIcon,
  Volume2Icon,
  VolumeXIcon,
} from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { Waveform, formatClock } from './media-parts'
import { clampSeek, clampVolume, cycleSpeed, cycleSpeedWrap, playerKeyAction, type PlayerKeyAction } from './media-player-logic'

export interface MediaCaption {
  src: string
  label: string
  srclang?: string
  default?: boolean
}

export interface MediaPlaylistInfo {
  index: number
  count: number
  onPrev?: () => void
  onNext?: () => void
}

/**
 * 视频的封面与字幕是同一资产库里的兄弟成果：内容地址按 ref 换一段即可（同一套鉴权 / 签名路径）。
 * 地址拿不到（锁定）就都不给，不去猜。
 */
export function mediaCompanions(
  artifact: { artifact_ref: string; preview: { poster_ref?: string; captions?: Array<{ artifact_ref: string; label: string; srclang?: string; default?: boolean }> } },
  url: string | null,
): { poster?: string; captions?: MediaCaption[] } {
  if (!url) return {}
  const own = encodeURIComponent(artifact.artifact_ref)
  // 只换作为路径段出现的最后一个 ref（ref 恰好叫 v1 时也不会误换 API 前缀）
  const at = url.lastIndexOf(`/${own}`)
  const swap = (ref: string) => (at < 0 ? url : `${url.slice(0, at)}/${encodeURIComponent(ref)}${url.slice(at + own.length + 1)}`)
  const p = artifact.preview
  return {
    poster: p.poster_ref ? swap(p.poster_ref) : undefined,
    captions: p.captions?.map((c) => ({ src: swap(c.artifact_ref), label: c.label, srclang: c.srclang, default: c.default })),
  }
}

export interface MediaPlayerProps {
  kind: 'audio' | 'video'
  url: string | null
  title: string
  poster?: string
  peaks?: number[]
  durationMs?: number
  captions?: MediaCaption[]
  playlist?: MediaPlaylistInfo
  autoPlay?: boolean
  className?: string
  fps?: number
}

// 小屏把键帽撑到 44（Apple HIG），桌面仍是 32
const btn =
  `inline-flex h-8 w-8 shrink-0 max-[820px]:size-11 cursor-pointer items-center justify-center rounded-md text-foreground ${TRANSITION_FAST} ${HOVER_SURFACE} ${FOCUS_RING} ${DISABLED_STATE}`

function CtrlButton({ label, onClick, disabled, pressed, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} aria-pressed={pressed} onClick={onClick} className={cn(btn, pressed && 'bg-foreground/10')}>
      {children}
    </button>
  )
}

/** 统一的音视频播放器：播放/拖动/倍速/音量/循环/画中画/全屏/字幕/播放列表，键盘可用。 */
export function MediaPlayer({ kind, url, title, poster, peaks, durationMs, captions, playlist, autoPlay, className, fps }: MediaPlayerProps) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const mediaRef = React.useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const [playing, setPlaying] = React.useState(false)
  const [pos, setPos] = React.useState(0)
  const [dur, setDur] = React.useState(durationMs ?? 0)
  const [speed, setSpeed] = React.useState(1)
  const [volume, setVolume] = React.useState(1)
  const [muted, setMuted] = React.useState(false)
  const [loop, setLoop] = React.useState(false)
  const [full, setFull] = React.useState(false)
  const [capsOn, setCapsOn] = React.useState(true)
  const total = dur || durationMs || 0
  const isVideo = kind === 'video'
  const pipOk = isVideo && typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && Boolean(document.pictureInPictureEnabled)

  const seek = React.useCallback(
    (ms: number) => {
      const t = clampSeek(ms, total)
      if (mediaRef.current) mediaRef.current.currentTime = t / 1000
      setPos(t)
    },
    [total],
  )
  const stepFrame = React.useCallback((direction: -1 | 1) => {
    const media = mediaRef.current
    if (!media || !isVideo) return
    media.pause()
    const frameMs = 1000 / (fps && fps > 0 ? fps : 30)
    seek(media.currentTime * 1000 + direction * frameMs)
  }, [fps, isVideo, seek])
  const toggle = React.useCallback(() => {
    const m = mediaRef.current
    if (!m) return
    if (m.paused) void m.play().catch(() => undefined)
    else m.pause()
  }, [])
  const applySpeed = (s: number) => {
    setSpeed(s)
    if (mediaRef.current) mediaRef.current.playbackRate = s
  }
  const applyVolume = (v: number) => {
    const c = clampVolume(v)
    setVolume(c)
    setMuted(c === 0)
    if (mediaRef.current) {
      mediaRef.current.volume = c
      mediaRef.current.muted = c === 0
    }
  }
  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    if (mediaRef.current) mediaRef.current.muted = next
  }
  const toggleFull = () => {
    const el = rootRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
    else void el.requestFullscreen?.().catch(() => undefined)
  }
  const togglePip = () => {
    const v = mediaRef.current
    if (!v || !isVideo) return
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => undefined)
    else void v.requestPictureInPicture?.().catch(() => undefined)
  }
  React.useEffect(() => {
    const on = () => setFull(document.fullscreenElement === rootRef.current)
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])

  const run = (a: PlayerKeyAction) => {
    switch (a.type) {
      case 'toggle': return toggle()
      case 'seek': return seek(pos + a.deltaMs)
      case 'volume': return applyVolume(volume + a.delta)
      case 'mute': return toggleMute()
      case 'loop': return setLoop((v) => !v)
      case 'speed': return applySpeed(cycleSpeed(speed, a.dir))
      case 'fullscreen': return isVideo ? toggleFull() : undefined
      case 'pip': return pipOk ? togglePip() : undefined
      case 'prev': return playlist?.onPrev?.()
      case 'next': return playlist?.onNext?.()
    }
  }
  return (
    <div
      ref={rootRef}
      tabIndex={0}
      role="group"
      aria-label={`${title} 播放器`}
      data-testid={isVideo ? 'video-player' : 'audio-scrubber'}
      data-playing={playing ? 'true' : 'false'}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).tagName === 'INPUT') return
        if (isVideo && (e.key === ',' || e.key === '.')) { e.preventDefault(); e.stopPropagation(); stepFrame(e.key === ',' ? -1 : 1); return }
        const a = playerKeyAction(e)
        if (!a) return
        e.preventDefault()
        e.stopPropagation()
        run(a)
      }}
      className={cn(
        'flex w-full flex-col gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isVideo ? 'h-full items-center justify-center bg-background' : 'max-w-xl rounded-float bg-card p-3 shadow-float',
        full && 'bg-background',
        className,
      )}
    >
      {url ? (
        isVideo ? (
          <video
            ref={mediaRef as React.RefObject<HTMLVideoElement>}
            src={url}
            poster={poster}
            preload="metadata"
            playsInline
            autoPlay={autoPlay}
            loop={loop}
            aria-label={title}
            className="min-h-0 max-w-full flex-1 cursor-pointer rounded-float bg-foreground/10 object-contain"
            onClick={toggle}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); if (!loop) playlist?.onNext?.() }}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime * 1000)}
            onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration * 1000)}
          >
            {capsOn && captions?.map((c) => <track key={c.src} kind="subtitles" src={c.src} label={c.label} srcLang={c.srclang} default={c.default} />)}
          </video>
        ) : (
          <audio
            ref={mediaRef as React.RefObject<HTMLAudioElement>}
            src={url}
            preload="metadata"
            autoPlay={autoPlay}
            loop={loop}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); if (!loop) playlist?.onNext?.() }}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime * 1000)}
            onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration * 1000)}
          />
        )
      ) : null}
      <PlayerControls
        isVideo={isVideo}
        hasUrl={Boolean(url)}
        title={title}
        playing={playing}
        pos={pos}
        total={total}
        peaks={peaks}
        speed={speed}
        volume={volume}
        muted={muted}
        loop={loop}
        full={full}
        pipOk={pipOk}
        hasCaptions={Boolean(captions?.length)}
        capsOn={capsOn}
        playlist={playlist}
        onToggle={toggle}
        onSeek={seek}
        onSpeed={() => applySpeed(cycleSpeedWrap(speed))}
        onVolume={applyVolume}
        onMute={toggleMute}
        onLoop={() => setLoop((v) => !v)}
        onFull={toggleFull}
        onPip={togglePip}
        onCaps={() => setCapsOn((v) => !v)}
        onStep={stepFrame}
      />
      {!url ? <p className="text-xs text-muted-foreground">内容未加载（已锁定或不可用）。</p> : null}
    </div>
  )
}

interface ControlsProps {
  isVideo: boolean
  hasUrl: boolean
  title: string
  playing: boolean
  pos: number
  total: number
  peaks: number[] | undefined
  speed: number
  volume: number
  muted: boolean
  loop: boolean
  full: boolean
  pipOk: boolean
  hasCaptions: boolean
  capsOn: boolean
  playlist: MediaPlaylistInfo | undefined
  onToggle: () => void
  onSeek: (ms: number) => void
  onSpeed: () => void
  onVolume: (v: number) => void
  onMute: () => void
  onLoop: () => void
  onFull: () => void
  onPip: () => void
  onCaps: () => void
  onStep: (direction: -1 | 1) => void
}

function PlayerControls(p: ControlsProps) {
  const progress = p.total ? p.pos / p.total : 0
  const slider = p.isVideo ? (
    <input
      type="range"
      min={0}
      max={Math.max(1, Math.round(p.total))}
      value={Math.round(p.pos)}
      aria-label="视频播放位置"
      data-testid="video-slider"
      onChange={(e) => p.onSeek(Number(e.target.value))}
      className="h-1 min-w-0 flex-1 cursor-pointer accent-foreground max-[820px]:h-11"
    />
  ) : (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${p.title} 播放位置`}
      aria-valuemin={0}
      aria-valuemax={Math.round(p.total / 1000)}
      aria-valuenow={Math.round(p.pos / 1000)}
      aria-valuetext={`${formatClock(p.pos)} / ${formatClock(p.total)}`}
      data-testid="audio-slider"
      className="h-10 min-w-0 flex-1 cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        if (r.width > 0) p.onSeek(((e.clientX - r.left) / r.width) * p.total)
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') p.onSeek(p.pos + 5000)
        else if (e.key === 'ArrowLeft') p.onSeek(p.pos - 5000)
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <Waveform peaks={p.peaks} progress={progress} />
    </div>
  )
  return (
    <div className={cn('flex w-full flex-col gap-1', p.isVideo && 'max-w-2xl rounded-float border border-hairline bg-card px-2 py-1.5 shadow-float')} data-testid="player-controls">
      <div className="flex items-center gap-2">
        {p.playlist ? (
          <CtrlButton label="上一个" onClick={() => p.playlist?.onPrev?.()} disabled={!p.playlist.onPrev}>
            <SkipBackIcon className="h-3.5 w-3.5" />
          </CtrlButton>
        ) : null}
        <button
          type="button"
          disabled={!p.hasUrl}
          aria-label={p.playing ? '暂停' : '播放'}
          onClick={p.onToggle}
          className={cn(
            'inline-flex h-9 w-9 shrink-0 max-[820px]:size-11 cursor-pointer items-center justify-center rounded-md bg-key text-key-ink shadow-key active:scale-95 disabled:active:scale-100 motion-reduce:active:scale-100',
            TRANSITION_FAST,
            FOCUS_RING,
            DISABLED_STATE,
          )}
        >
          {p.playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
        </button>
        {p.playlist ? (
          <CtrlButton label="下一个" onClick={() => p.playlist?.onNext?.()} disabled={!p.playlist.onNext}>
            <SkipForwardIcon className="h-3.5 w-3.5" />
          </CtrlButton>
        ) : null}
        {slider}
        <span className="w-[5.5rem] shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {formatClock(p.pos)} / {formatClock(p.total)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1 pl-1" data-testid="player-secondary">
        {p.isVideo ? <><CtrlButton label="上一帧" onClick={() => p.onStep(-1)}><span data-testid="video-step-prev">上一帧</span></CtrlButton><CtrlButton label="下一帧" onClick={() => p.onStep(1)}><span data-testid="video-step-next">下一帧</span></CtrlButton></> : null}
        <CtrlButton label={p.muted ? '取消静音' : '静音'} onClick={p.onMute}>
          {p.muted || p.volume === 0 ? <VolumeXIcon className="h-3.5 w-3.5" /> : <Volume2Icon className="h-3.5 w-3.5" />}
        </CtrlButton>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={p.muted ? 0 : p.volume}
          aria-label="音量"
          onChange={(e) => p.onVolume(Number(e.target.value))}
          className="h-1 w-20 cursor-pointer accent-foreground max-[820px]:h-11"
        />
        <button type="button" aria-label={`倍速 ${p.speed}x`} title="倍速（, 慢 / . 快）" onClick={p.onSpeed} className={cn(btn, 'w-auto px-2 text-xs tabular-nums max-[820px]:w-auto max-[820px]:min-w-11')} data-testid="player-speed">
          {p.speed}x
        </button>
        <CtrlButton label="循环" pressed={p.loop} onClick={p.onLoop}>
          <RepeatIcon className="h-3.5 w-3.5" />
        </CtrlButton>
        {p.isVideo && p.hasCaptions ? (
          <CtrlButton label="字幕" pressed={p.capsOn} onClick={p.onCaps}>
            <SubtitlesIcon className="h-3.5 w-3.5" />
          </CtrlButton>
        ) : null}
        {p.pipOk ? (
          <CtrlButton label="画中画" onClick={p.onPip}>
            <PictureInPicture2Icon className="h-3.5 w-3.5" />
          </CtrlButton>
        ) : null}
        {p.isVideo ? (
          <CtrlButton label={p.full ? '退出全屏' : '全屏'} onClick={p.onFull}>
            {p.full ? <MinimizeIcon className="h-3.5 w-3.5" /> : <MaximizeIcon className="h-3.5 w-3.5" />}
          </CtrlButton>
        ) : null}
        {p.playlist ? (
          <span className="ml-auto text-xs tabular-nums text-muted-foreground" data-testid="player-playlist-pos">
            {p.playlist.index + 1} / {p.playlist.count}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export function AudioScrubber({ url, peaks, durationMs, title, playlist, autoPlay }: { url: string | null; peaks?: number[]; durationMs?: number; title: string; playlist?: MediaPlaylistInfo; autoPlay?: boolean }) {
  return <MediaPlayer kind="audio" url={url} title={title} peaks={peaks} durationMs={durationMs} playlist={playlist} autoPlay={autoPlay} />
}
