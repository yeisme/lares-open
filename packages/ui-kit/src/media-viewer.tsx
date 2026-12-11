import * as React from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import type { ArtifactItem } from '@pa/contracts'
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, ExternalLinkIcon, LockIcon, XIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { ImageZoom } from './media-parts'
import { AudioScrubber, MediaPlayer, mediaCompanions, type MediaPlaylistInfo } from './media-player'
import { CodeView, CsvTable, SafeMarkdown } from './media-text'
import { ARTIFACT_KIND_LABEL_ZH, isArtifactLocked } from './media'
import { KindBadge } from './icons/kind'

type TextState = { status: 'idle' | 'loading' | 'error'; text: string } | { status: 'ready'; text: string }

/** 只在 url 非空时才请求；url 变空（锁屏）立刻丢弃已读内容。 */
export function useTextContent(url: string | null): TextState {
  const [st, setSt] = React.useState<TextState>({ status: 'idle', text: '' })
  React.useEffect(() => {
    if (!url) {
      setSt({ status: 'idle', text: '' })
      return
    }
    const ac = new AbortController()
    setSt({ status: 'loading', text: '' })
    fetch(url, { signal: ac.signal })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => setSt({ status: 'ready', text }))
      .catch((e: unknown) => {
        if ((e as { name?: string })?.name !== 'AbortError') setSt({ status: 'error', text: '' })
      })
    return () => ac.abort()
  }, [url])
  return st
}

function Notice({ children, icon }: { children: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex max-w-sm flex-col items-center gap-2 rounded-float bg-card p-6 text-center text-sm text-muted-foreground shadow-float">
      {icon}
      <p>{children}</p>
    </div>
  )
}

function TextBody({ artifact, url }: { artifact: ArtifactItem; url: string }) {
  const st = useTextContent(url)
  if (st.status === 'loading' || st.status === 'idle') return <Notice>正在读取内容…</Notice>
  if (st.status === 'error') return <Notice>内容读取失败，可稍后重试。</Notice>
  const k = artifact.kind
  const isCsv = k === 'table' || artifact.mime.includes('csv')
  return (
    <div className="max-h-full w-full max-w-3xl overflow-auto rounded-float bg-card p-4 shadow-float" data-testid="viewer-text">
      {isCsv ? (
        <CsvTable source={st.text} />
      ) : k === 'markdown' || artifact.mime.includes('markdown') ? (
        <SafeMarkdown source={st.text} />
      ) : (
        <CodeView text={st.text} language={artifact.preview.language} />
      )}
    </div>
  )
}

export type ModelRenderer = (artifact: ArtifactItem, url: string) => React.ReactNode

export type PreviewSlotRenderer = (
  artifact: ArtifactItem,
  url: string | null,
  opts: { locked: boolean; playlist?: MediaPlaylistInfo; autoPlay?: boolean },
) => React.ReactNode | undefined

function ViewerBody({
  artifact,
  url,
  renderModel,
  renderPreviewSlot,
  playlist,
  autoPlay,
}: {
  artifact: ArtifactItem
  url: string | null
  renderModel?: ModelRenderer
  renderPreviewSlot?: PreviewSlotRenderer
  playlist?: MediaPlaylistInfo
  autoPlay?: boolean
}) {
  const p = artifact.preview
  const locked = artifact.kind !== 'web_link' && (isArtifactLocked(artifact, url) || !url)
  if (renderPreviewSlot) {
    const slotNode = renderPreviewSlot(artifact, url, { locked, playlist, autoPlay })
    if (slotNode !== undefined) return <>{slotNode}</>
  }
  if (artifact.kind === 'web_link') {
    return (
      <div className="flex max-w-md flex-col gap-3 rounded-float bg-card p-6 shadow-float" data-testid="viewer-link">
        <p className="text-sm font-semibold text-foreground">{artifact.title}</p>
        <p className="break-all text-xs text-muted-foreground">{p.site ?? p.url ?? ''}</p>
        <p className="text-xs text-muted-foreground">这是外部网站，打开后将离开本站。</p>
        {p.url ? (
          <a
            href={p.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 w-fit items-center gap-1.5 rounded-md bg-key px-4 text-xs font-medium text-key-ink shadow-key focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ExternalLinkIcon className="h-3.5 w-3.5" aria-hidden="true" />
            在新标签页打开
          </a>
        ) : null}
      </div>
    )
  }
  if (isArtifactLocked(artifact, url) || !url) {
    return (
      <Notice icon={<LockIcon className="h-6 w-6" aria-hidden="true" />}>
        已锁定：解锁后才能查看「{artifact.title}」。锁定期间不会请求内容。
      </Notice>
    )
  }
  if ((artifact.kind as string) === 'model') {
    return renderModel ? (
      <div className="h-[min(70vh,40rem)] w-full max-w-3xl overflow-hidden rounded-float bg-card shadow-float" data-testid="viewer-model">
        {renderModel(artifact, url)}
      </div>
    ) : (
      <FileBody artifact={artifact} url={url} note="这个环境没有 3D 查看器，可以下载后用本地软件打开。" />
    )
  }
  if (artifact.kind === 'document') {
    if (artifact.mime === 'application/pdf') {
      return (
        <object data={url} type="application/pdf" aria-label={artifact.title} className="h-full w-full max-w-4xl rounded-float bg-card shadow-float" data-testid="viewer-document">
          <FileBody artifact={artifact} url={url} />
        </object>
      )
    }
    if (artifact.mime.startsWith('text/')) return <TextBody artifact={artifact} url={url} />
    return <FileBody artifact={artifact} url={url} testId="viewer-document" />
  }
  switch (artifact.kind) {
    case 'image':
      return <ImageZoom url={url} alt={artifact.title} />
    case 'audio':
      return <AudioScrubber url={url} peaks={p.peaks} durationMs={p.duration_ms} title={artifact.title} playlist={playlist} autoPlay={autoPlay} />
    case 'video':
      return <MediaPlayer kind="video" url={url} title={artifact.title} durationMs={p.duration_ms} {...mediaCompanions(artifact, url)} playlist={playlist} autoPlay={autoPlay} />
    case 'markdown':
    case 'code':
    case 'table':
      return <TextBody artifact={artifact} url={url} />
    default:
      return <FileBody artifact={artifact} url={url} />
  }
}

function FileBody({ artifact, url, note, testId = 'viewer-file' }: { artifact: ArtifactItem; url: string; note?: string; testId?: string }) {
  const p = artifact.preview
  return (
    <div className="flex max-w-md flex-col gap-3 rounded-float bg-card p-6 shadow-float" data-testid={testId}>
      <div className="flex items-center gap-3">
        <KindBadge kind={artifact.kind} size="lg" />
        <p className="min-w-0 break-words text-sm font-semibold text-foreground">{artifact.title}</p>
      </div>
      {p.excerpt ? <p className="line-clamp-6 text-xs leading-relaxed text-muted-foreground">{p.excerpt}</p> : null}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      <p className="text-xs text-muted-foreground">
        {artifact.mime} · {Math.max(1, Math.round(artifact.size_bytes / 1024))} KB
      </p>
      <a
        href={url}
        download
        className={cn('inline-flex h-8 w-fit items-center gap-1.5 rounded-md bg-key px-4 text-xs font-medium text-key-ink shadow-key', TRANSITION_FAST, FOCUS_RING)}
      >
        <DownloadIcon className="h-3.5 w-3.5" aria-hidden="true" />
        下载
      </a>
    </div>
  )
}

const navBtn =
  `inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-md border border-hairline bg-card text-foreground shadow-float ${TRANSITION_FAST} ${HOVER_SURFACE} ${FOCUS_RING} ${DISABLED_STATE}`

/** 全屏查看器：覆盖一组成果。Esc 关闭并把焦点还给触发元素（Radix FocusScope）。 */
export function MediaViewer({
  items,
  index,
  onIndexChange,
  onClose,
  urlFor,
  renderModel,
  renderPreviewSlot,
  headerActions,
  suppressBackdropMotion = false,
  stageRef,
  showFilmstrip = false,
  onRate,
  inspector,
  compareItems,
}: {
  items: ArtifactItem[]
  index: number | null
  onIndexChange: (i: number) => void
  onClose: () => void
  urlFor: (artifact: ArtifactItem) => string | null
  /** 3D 模型查看器由应用注入（three 只在应用包里） */
  renderModel?: ModelRenderer
  /** 按需懒加载与插件预览槽位（返回 undefined 时回退内置视图） */
  renderPreviewSlot?: PreviewSlotRenderer
  /** 页头扩展操作（例如复制 Agent 链接） */
  headerActions?: (artifact: ArtifactItem) => React.ReactNode
  /** Hero Zoom 过渡期间抑制背景独立入场动效，避免双层重影 */
  suppressBackdropMotion?: boolean
  /** 暴露全屏舞台容器引用供 Hero Zoom 计算目标矩形 */
  stageRef?: React.Ref<HTMLDivElement>
  showFilmstrip?: boolean
  onRate?: (artifact: ArtifactItem, rating: 0 | 1 | 2 | 3 | 4 | 5) => void
  inspector?: React.ReactNode
  compareItems?: [ArtifactItem, ArtifactItem]
}) {
  const open = index !== null && items[index] !== undefined
  const artifact = open ? items[index as number] : null
  // Radix 没有 Trigger 时不会还焦点：打开前的焦点元素在这里（渲染期、子 effect 抢焦点之前）记下，关闭时还回去
  const returnTo = React.useRef<HTMLElement | null>(null)
  const wasOpen = React.useRef(false)
  const [inspectorOpen, setInspectorOpen] = React.useState(false)
  const [compareOpen, setCompareOpen] = React.useState(Boolean(compareItems))
  const [compareZoom, setCompareZoom] = React.useState(1)
  const [filmStart, setFilmStart] = React.useState(0)
  if (open && !wasOpen.current && typeof document !== 'undefined') returnTo.current = document.activeElement as HTMLElement | null
  wasOpen.current = open
  React.useEffect(() => { setCompareOpen(Boolean(compareItems)) }, [compareItems])
  React.useEffect(() => {
    if (!open || !artifact || typeof Image === 'undefined') return
    for (const candidate of [index! - 2, index! - 1, index! + 1, index! + 2]) {
      const item = items[candidate]
      if (!item || item.sensitivity !== 'public' || item.kind !== 'image') continue
      const url = urlFor(item)
      if (!url) continue
      const image = new Image(); image.src = url; void image.decode?.().catch(() => undefined)
    }
  }, [artifact, index, items, open, urlFor])
  const mediaIdx = items.flatMap((it, i) => (it.kind === 'audio' || it.kind === 'video' ? [i] : []))
  const mediaPos = index === null ? -1 : mediaIdx.indexOf(index)
  const autoplay = React.useRef(false)
  const playlist: MediaPlaylistInfo | undefined =
    mediaPos >= 0 && mediaIdx.length > 1
      ? {
          index: mediaPos,
          count: mediaIdx.length,
          ...(mediaPos > 0 ? { onPrev: () => { autoplay.current = true; onIndexChange(mediaIdx[mediaPos - 1]!) } } : {}),
          ...(mediaPos < mediaIdx.length - 1 ? { onNext: () => { autoplay.current = true; onIndexChange(mediaIdx[mediaPos + 1]!) } } : {}),
        }
      : undefined
  const go = (d: number) => {
    autoplay.current = false
    if (index === null) return
    const n = index + d
    if (n >= 0 && n < items.length) onIndexChange(n)
  }
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-suppress-motion={suppressBackdropMotion ? 'true' : 'false'}
          className={cn(
            'fixed inset-0 z-50 bg-backdrop',
            !suppressBackdropMotion && 'transition-opacity duration-(--motion-base) ease-(--ease-spring) motion-reduce:transition-none',
          )}
        />
        <DialogPrimitive.Content
          data-testid="media-viewer"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            const el = returnTo.current
            if (el && el.isConnected) el.focus()
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') go(-1)
            else if (e.key === 'ArrowRight') go(1)
            else if (onRate && /^[0-5]$/.test(e.key) && artifact) onRate(artifact, Number(e.key) as 0 | 1 | 2 | 3 | 4 | 5)
            else if (e.key.toLowerCase() === 'i' && inspector) setInspectorOpen((value) => !value)
          }}
          className="fixed inset-0 z-50 flex flex-col focus:outline-none"
        >
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-key text-key-ink shadow-key">
              {artifact ? <KindBadge kind={artifact.kind} size="sm" /> : null}
            </span>
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="truncate text-sm font-semibold text-foreground">{artifact?.title ?? '成果'}</DialogPrimitive.Title>
              <p className="truncate text-xs text-muted-foreground">
                {artifact ? ARTIFACT_KIND_LABEL_ZH[artifact.kind] : ''} · {(index ?? 0) + 1} / {items.length}
              </p>
            </div>
            {artifact && headerActions ? (
              <div className="flex shrink-0 items-center gap-1.5" data-testid="media-viewer-header-actions">
                {headerActions(artifact)}
              </div>
            ) : null}
            {compareItems ? <button type="button" className={navBtn} data-testid="media-viewer-compare-toggle" aria-pressed={compareOpen} onClick={() => setCompareOpen((value) => !value)}>对比</button> : null}
            {inspector ? <button type="button" className={navBtn} aria-label="检查器" onClick={() => setInspectorOpen((value) => !value)}>I</button> : null}
            <DialogPrimitive.Close
              aria-label="关闭"
              data-testid="media-viewer-close"
              className={navBtn}
            >
              <XIcon className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <div ref={stageRef} className="relative flex min-h-0 flex-1 items-center justify-center px-16 pb-6" data-testid="media-viewer-stage">
            <button type="button" aria-label="上一个" data-testid="media-viewer-prev" disabled={index === 0} onClick={() => go(-1)} className={cn(navBtn, 'absolute left-3 top-1/2 -translate-y-1/2')}>
              <ChevronLeftIcon className="h-5 w-5" />
            </button>
            {compareOpen && compareItems ? (
              <div className="grid min-h-0 w-full max-w-5xl grid-cols-2 gap-3" style={{ transform: `scale(${compareZoom})` }} data-testid="media-viewer-compare" onWheel={(event) => { if (event.ctrlKey) { event.preventDefault(); setCompareZoom((value) => Math.max(0.5, Math.min(2, value - event.deltaY * 0.001))) } }}>
                {compareItems.map((item) => <div key={item.artifact_ref} className="flex min-h-0 flex-col gap-2 rounded-float bg-card p-2"><ViewerBody artifact={item} url={urlFor(item)} renderModel={renderModel} renderPreviewSlot={renderPreviewSlot} /><p className="truncate text-xs text-muted-foreground">{item.title} · {item.preview.width ?? '—'}×{item.preview.height ?? '—'}</p></div>)}
              </div>
            ) : artifact ? (
              <ViewerBody
                key={artifact.artifact_ref}
                artifact={artifact}
                url={urlFor(artifact)}
                renderModel={renderModel}
                renderPreviewSlot={renderPreviewSlot}
                playlist={playlist}
                autoPlay={autoplay.current}
              />
            ) : null}
            <button
              type="button"
              aria-label="下一个"
              data-testid="media-viewer-next"
              disabled={index === null || index >= items.length - 1}
              onClick={() => go(1)}
              className={cn(navBtn, 'absolute right-3 top-1/2 -translate-y-1/2')}
            >
              <ChevronRightIcon className="h-5 w-5" />
            </button>
          </div>
          {showFilmstrip && items.length > 1 ? <div className="flex shrink-0 items-center gap-1 overflow-hidden border-t border-hairline px-3 py-2" data-testid="media-viewer-filmstrip">{items.slice(Math.max(0, Math.min(filmStart, items.length - 1)), Math.min(items.length, Math.max(0, Math.min(filmStart, items.length - 1)) + 9)).map((item, offset) => { const itemIndex = Math.max(0, Math.min(filmStart, items.length - 1)) + offset; return <button type="button" key={item.artifact_ref} aria-label={item.title} aria-pressed={itemIndex === index} onClick={() => onIndexChange(itemIndex)} onFocus={() => setFilmStart(Math.max(0, itemIndex - 4))} className={cn('h-12 w-16 shrink-0 overflow-hidden rounded-md border border-hairline bg-card text-[10px]', itemIndex === index && 'ring-2 ring-ring')}><span className="line-clamp-2 px-1">{item.title}</span></button> })}</div> : null}
          {inspectorOpen && inspector ? <aside className="absolute inset-y-0 right-0 z-10 w-[min(22rem,90vw)] overflow-auto border-l border-hairline bg-card shadow-lift" data-testid="media-viewer-inspector-drawer">{inspector}</aside> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
