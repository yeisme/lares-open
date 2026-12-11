import * as React from 'react'
import { cn } from '../primitives'
import { createIcon, type DomainIconProps } from './base'

/**
 * 官方工具 / 文件类型图标：轻量内联 SVG，描边走 currentColor，配色只用语义 token，
 * 零硬编码色值、零外部 CDN。
 */
export type BrandName = 'aigora' | 'claude' | 'codex' | 'gemini' | 'ollama' | 'herdr' | 'github' | 'vscode' | 'terminal' | 'typescript' | 'markdown' | 'pdf' | 'image' | 'video' | 'audio'

export const BRAND_NAMES: readonly BrandName[] = ['aigora', 'claude', 'codex', 'gemini', 'ollama', 'herdr', 'github', 'vscode', 'terminal', 'typescript', 'markdown', 'pdf', 'image', 'video', 'audio']

const GLYPHS: Record<BrandName, React.ReactNode> = {
  aigora: (
    <>
      <circle cx="12" cy="12" r="8.5" /><path d="M8 15.5 12 7l4 8.5M9.6 12.5h4.8" />
    </>
  ),
  claude: (
    <>
      <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />
    </>
  ),
  codex: (
    <>
      <path d="m9 8-4 4 4 4M15 8l4 4-4 4M13 6l-2 12" />
    </>
  ),
  gemini: (
    <>
      <path d="M12 3c.6 5 4 8.4 9 9-5 .6-8.4 4-9 9-.6-5-4-8.4-9-9 5-.6 8.4-4 9-9z" />
    </>
  ),
  ollama: (
    <>
      <path d="M8 10V5.5a1.5 1.5 0 0 1 3 0V8M16 10V5.5a1.5 1.5 0 0 0-3 0V8" /><rect x="5.5" y="8" width="13" height="11" rx="5.5" /><circle cx="10" cy="13" r=".8" /><circle cx="14" cy="13" r=".8" /><path d="M11 16h2" />
    </>
  ),
  herdr: (
    <>
      <rect x="3.5" y="4" width="7" height="7" rx="1.5" /><rect x="13.5" y="4" width="7" height="7" rx="1.5" /><rect x="3.5" y="13" width="17" height="7" rx="1.5" />
    </>
  ),
  github: (
    <>
      <path d="M9 19c-4 1.2-4-2-6-2.5M15 21v-3.2c0-1 .1-1.5-.5-2.1 2.8-.3 5.5-1.4 5.5-6A4.7 4.7 0 0 0 18.7 6.4 4.4 4.4 0 0 0 18.6 3S17.5 2.7 15 4.400a12 12 0 0 0-6 0C6.5 2.7 5.4 3 5.4 3a4.4 4.4 0 0 0-.1 3.400A4.7 4.7 0 0 0 4 9.700c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2.100V21" />
    </>
  ),
  vscode: (
    <>
      <path d="m16.5 3 4.5 2v14l-4.5 2L7 12.500zM7 11.5 3.5 9v6L7 12.500M16.5 3 7 11.500M16.5 21 7 12.5" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="m7.5 10 3 2.5-3 2.500M13 15h4" />
    </>
  ),
  typescript: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><path d="M8 11h5M10.5 11v7M17 11.500c-.6-.5-1.3-.7-2-.7-1 0-1.8.5-1.8 1.3 0 1.9 3.8.9 3.8 3 0 .9-.9 1.5-2 1.5-.8 0-1.5-.3-2-.8" />
    </>
  ),
  markdown: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 15v-6l2.5 3L11 9v6M16 9v6M14 13l2 2 2-2" />
    </>
  ),
  pdf: (
    <>
      <path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M8.5 17h1.500a1.2 1.2 0 0 0 0-2.400H8.500V19M13 14.600V19M13 14.600h2M13 16.700h1.5" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.5" /><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="m10.5 9.5 4 2.5-4 2.500z" />
    </>
  ),
  audio: (
    <>
      <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.500v3" />
    </>
  ),
}

const ICONS = Object.fromEntries(BRAND_NAMES.map((n) => [n, createIcon(`Brand_${n}`, GLYPHS[n])])) as Record<BrandName, ReturnType<typeof createIcon>>

export function BrandIcon({ name, ...props }: { name: BrandName } & DomainIconProps) {
  const Icon = ICONS[name]
  return <Icon data-brand={name} {...props} />
}

/** 文件 / 工具类别 → 语义色（全部来自 token） */
const TILE_TONE: Record<BrandName, string> = {
  aigora: 'bg-brand/10 text-brand',
  claude: 'bg-attention/10 text-attention',
  codex: 'bg-info/10 text-info',
  gemini: 'bg-team-2/10 text-team-2',
  ollama: 'bg-muted text-foreground',
  herdr: 'bg-success/10 text-success',
  github: 'bg-muted text-foreground',
  vscode: 'bg-info/10 text-info',
  terminal: 'bg-muted text-foreground',
  typescript: 'bg-info/10 text-info',
  markdown: 'bg-muted text-muted-foreground',
  pdf: 'bg-destructive/10 text-destructive',
  image: 'bg-success/10 text-success',
  video: 'bg-team-3/10 text-team-3',
  audio: 'bg-tag-2/10 text-tag-2',
}

export function BrandTile({ name, size = 32, label, className }: { name: BrandName; size?: number; label?: string; className?: string }) {
  return (
    <span
      data-component="brand-tile"
      data-brand={name}
      role={label ? 'img' : undefined}
      aria-label={label}
      style={{ width: size, height: size }}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-md', TILE_TONE[name], className)}
    >
      <BrandIcon name={name} size={Math.round(size * 0.58)} aria-hidden />
    </span>
  )
}
