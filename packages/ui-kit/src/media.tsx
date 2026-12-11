import type * as React from 'react'
import { formatLaresAssetUri, type ArtifactItem, type ArtifactKind } from '@pa/contracts'
import { FileIcon, LockIcon, PlayIcon } from 'lucide-react'
import { Model3DGlyph } from './icons'
import { KIND_LABEL_ZH, KindBadge, KindIcon } from './icons/kind'
import { FOCUS_RING, TRANSITION_FAST, cn } from './primitives'
import { setDragGhost } from './motion'
import { Waveform, formatClock } from './media-parts'

export * from './media-parts'
export * from './media-player'
export * from './media-player-logic'
export * from './media-text'
export * from './media-viewer'

export const ARTIFACT_KIND_LABEL_ZH: Record<ArtifactKind, string> = KIND_LABEL_ZH

/** 兼容旧调用：统一走领域图标集 */
export function ArtifactKindIcon({ kind, className }: { kind: ArtifactKind; className?: string }) {
  return <KindIcon kind={kind} className={cn('h-5 w-5', className)} />
}

/** 没有内容地址：被锁定 / 私密，或本来就没有内容（链接除外）。此时绝不发内容请求。 */
export function isArtifactLocked(artifact: ArtifactItem, url: string | null): boolean {
  return url === null && artifact.kind !== 'web_link'
}

const EXT_TONE = ['bg-info/15 text-info', 'bg-success/15 text-success', 'bg-warning/15 text-warning', 'bg-primary/15 text-primary', 'bg-destructive/15 text-destructive'] as const

function hashIdx(s: string): number {
  let h = 0
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h % EXT_TONE.length
}

function fileExt(a: ArtifactItem): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(a.title)
  if (m) return m[1]!.toLowerCase()
  const sub = a.mime.split('/')[1]?.split(/[+;]/)[0]
  return sub && sub !== 'octet-stream' ? sub.slice(0, 4) : ''
}

function linkDomain(url?: string, site?: string): string | null {
  if (url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '')
    } catch {
      /* fall through */
    }
  }
  return site ?? null
}

/** 从 CSV 摘要取前 3 行 × 3 列；没有可解析内容返回 null（调用方画风格化占位） */
function tableGrid(excerpt?: string): string[][] | null {
  if (!excerpt) return null
  const rows = (excerpt.includes('\n') ? excerpt.split('\n') : excerpt.split(/\s+/)).map((r) => r.trim()).filter(Boolean)
  const grid = rows.slice(0, 3).map((r) => r.split(',').slice(0, 3).map((c) => c.trim()))
  return grid.some((r) => r.length > 1) ? grid : null
}

function Thumb({ artifact, url, locked }: { artifact: ArtifactItem; url: string | null; locked: boolean }) {
  const p = artifact.preview
  if (locked) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 text-muted-foreground">
        <svg viewBox="0 0 48 44" className="h-11 w-12" aria-hidden="true" fill="none">
          <rect x="6" y="20" width="36" height="22" rx="6" className="fill-card stroke-border" strokeWidth="1.5" />
          <path d="M15 20v-5a9 9 0 0 1 18 0v5" className="stroke-muted-foreground/60" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="24" cy="30" r="3" className="fill-primary/40" />
          <rect x="22.8" y="31" width="2.4" height="5" rx="1.2" className="fill-primary/40" />
        </svg>
        <span className="inline-flex items-center gap-1 text-[11px]">
          <LockIcon className="h-3 w-3" aria-hidden="true" />
          已锁定
        </span>
      </div>
    )
  }
  if ((artifact.kind as string) === 'model') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 bg-primary/5 text-primary" data-testid="model-thumb">
        <Model3DGlyph size={30} />
        <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">{fileExt(artifact) || 'glb'}</span>
      </div>
    )
  }
  switch (artifact.kind) {
    case 'image':
      return url ? <img draggable={false} src={url} alt="" loading="lazy" className="h-full w-full object-cover" /> : null
    case 'video':
      return (
        <div className="relative h-full w-full bg-muted">
          {url ? <video src={url} preload="metadata" muted playsInline className="h-full w-full object-cover" aria-hidden="true" tabIndex={-1} /> : null}
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-hairline bg-card shadow-float">
              <PlayIcon className="h-4 w-4 text-foreground" aria-hidden="true" />
            </span>
          </span>
          {p.duration_ms ? <span className="absolute bottom-1.5 right-1.5 rounded-sm border border-hairline bg-card px-2 py-0.5 text-[10px] tabular-nums text-foreground">{formatClock(p.duration_ms)}</span> : null}
        </div>
      )
    case 'audio':
      return (
        <div className="flex h-full flex-col justify-center gap-2 px-3">
          <div className="h-10">
            {p.peaks && p.peaks.length ? (
              <Waveform peaks={p.peaks} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1" data-testid="waveform-unknown">
                <span aria-hidden="true" className="w-full border-t-2 border-dashed border-muted-foreground/40" />
                <span className="text-[10px] text-muted-foreground">波形未知</span>
              </div>
            )}
          </div>
          <span className="text-[11px] tabular-nums text-muted-foreground">{p.duration_ms ? formatClock(p.duration_ms) : '音频'}</span>
        </div>
      )
    case 'document':
    case 'markdown':
      return (
        <p className="line-clamp-5 px-3 py-2.5 text-[11px] leading-4 text-muted-foreground" data-testid="card-excerpt">
          {p.excerpt ?? '（没有摘要）'}
        </p>
      )
    case 'code':
      return (
        <div className="flex h-full flex-col gap-1 px-3 py-2.5">
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">{p.language ?? 'code'}</span>
          <p className="line-clamp-4 whitespace-pre-wrap break-all font-mono text-[10px] leading-4 text-muted-foreground">{p.excerpt ?? ''}</p>
        </div>
      )
    case 'table': {
      const grid = tableGrid(p.excerpt)
      return (
        <div className="flex h-full flex-col justify-center gap-1.5 px-3" data-testid="table-thumb">
          <div className="grid grid-cols-3 gap-1">
            {Array.from({ length: 9 }, (_, i) => {
              const cell = grid?.[Math.floor(i / 3)]?.[i % 3]
              const head = i < 3
              return (
                <span
                  key={i}
                  title={cell}
                  className={cn(
                    'flex h-5 items-center overflow-hidden rounded-sm px-1 text-[9px] leading-none',
                    head ? 'bg-primary/15 font-semibold text-foreground' : 'bg-card text-muted-foreground',
                  )}
                >
                  {grid ? <span className="truncate">{cell ?? ''}</span> : <span className={cn('h-1 rounded-sm', head ? 'w-4/5 bg-primary/40' : i % 2 ? 'w-1/2 bg-muted-foreground/25' : 'w-3/4 bg-muted-foreground/25')} />}
                </span>
              )
            })}
          </div>
          <span className="text-[11px] tabular-nums text-muted-foreground">{p.row_count !== undefined ? `${p.row_count} 行` : '表格'}</span>
        </div>
      )
    }
    case 'web_link': {
      const domain = linkDomain(p.url, p.site)
      return (
        <div className="flex h-full flex-col items-center justify-center gap-1.5 px-3">
          <span aria-hidden="true" className="inline-flex size-10 items-center justify-center rounded-full bg-info/15 text-base font-semibold uppercase text-info">
            {(domain ?? '?').charAt(0)}
          </span>
          <span className="max-w-full truncate text-[11px] text-muted-foreground" title={domain ?? undefined}>{domain ?? '网页'}</span>
        </div>
      )
    }
    default: {
      const ext = fileExt(artifact)
      return (
        <div className="flex h-full items-center justify-center">
          <span
            className={cn('inline-flex h-14 w-12 flex-col items-center justify-end rounded-md pb-1.5 font-mono text-[11px] font-semibold uppercase', EXT_TONE[hashIdx(ext)])}
            data-testid="file-tile"
          >
            <FileIcon className="mb-1 h-4 w-4 opacity-70" aria-hidden="true" />
            <span className="max-w-full truncate px-0.5">{ext || 'file'}</span>
          </span>
        </div>
      )
    }
  }
}

export const ARTIFACT_DRAG_MIME = 'application/x-pa-artifact'

export function ArtifactCard({
  artifact,
  url,
  onOpen,
  className,
  mediaClassName,
  hideFooter = false,
  showKind = true,
  showTitle = true,
  meta,
  style,
  size = 'md',
  testId,
  draggable = true,
}: {
  artifact: ArtifactItem
  url: string | null
  onOpen?: (artifact: ArtifactItem, trigger: HTMLElement) => void
  className?: string
  mediaClassName?: string
  hideFooter?: boolean
  showKind?: boolean
  showTitle?: boolean
  meta?: React.ReactNode
  style?: React.CSSProperties
  size?: 'sm' | 'md'
  testId?: string
  /** 可拖进会话输入框（只带 artifact_ref，不带内容） */
  draggable?: boolean
}) {
  const locked = isArtifactLocked(artifact, url)
  return (
    <button
      type="button"
      data-testid={testId ?? `artifact-card-${artifact.artifact_ref}`}
      data-kind={artifact.kind}
      data-locked={locked ? 'true' : 'false'}
      draggable={draggable}
      style={style}
      onDragStart={(e) => {
        e.dataTransfer.setData(ARTIFACT_DRAG_MIME, artifact.artifact_ref)
        e.dataTransfer.setData('text/plain', artifact.artifact_ref)
        try {
          e.dataTransfer.setData('text/uri-list', formatLaresAssetUri(artifact.artifact_ref))
        } catch {
          // Non-opaque synthetic ref in isolated tests: omit URI fail-closed
        }
        e.dataTransfer.effectAllowed = 'copyMove'
        setDragGhost(e, { kind: ARTIFACT_KIND_LABEL_ZH[artifact.kind], title: artifact.title || artifact.artifact_ref, sub: '拖到目录归类或放进输入框' })
      }}
      onClick={(e) => onOpen?.(artifact, e.currentTarget)}
      className={cn(
        'group flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-[var(--asset-radius,var(--radius-float))] bg-card text-left shadow-float hover:bg-control-hover',
        TRANSITION_FAST,
        FOCUS_RING,
        size === 'sm' ? 'w-32' : 'w-full',
        className,
      )}
    >
      <div
        aria-hidden={locked ? undefined : true}
        className={cn(
          'w-full overflow-hidden rounded-[var(--asset-radius,var(--radius-float))] bg-muted',
          !hideFooter && 'rounded-b-none',
          mediaClassName ?? (size === 'sm' ? 'h-20' : 'aspect-[4/3]'),
        )}
      >
        <Thumb artifact={artifact} url={url} locked={locked} />
      </div>
      {hideFooter ? null : (
        <div className="flex min-w-0 items-center gap-1.5 px-2.5 py-2">
          {showKind && <><KindBadge kind={artifact.kind} size="xs" /><span className="sr-only">{ARTIFACT_KIND_LABEL_ZH[artifact.kind]}：</span></>}
          {meta == null ? (showTitle && <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{artifact.title || artifact.artifact_ref}</span>) : (
            <span className="flex min-w-0 flex-1 flex-col">
              {showTitle && <span className="truncate text-xs font-medium text-foreground">{artifact.title || artifact.artifact_ref}</span>}
              {meta}
            </span>
          )}
        </div>
      )}
    </button>
  )
}
