import type { ArtifactKind } from '@pa/contracts'
import { cn } from '../primitives'
import type { DomainIcon } from './base'
import {
  AssetAudioGlyph,
  AssetCodeGlyph,
  AssetDocGlyph,
  AssetFileGlyph,
  AssetImageGlyph,
  AssetLinkGlyph,
  AssetModelGlyph,
  AssetNoteGlyph,
  AssetTableGlyph,
  AssetVideoGlyph,
} from './index'

export const KIND_LABEL_ZH: Record<ArtifactKind | 'model', string> = {
  image: '图片',
  audio: '音频',
  video: '视频',
  document: '文档',
  markdown: '笔记',
  code: '代码',
  table: '表格',
  web_link: '链接',
  file: '文件',
  model: '3D 模型',
  html: '交互网页',
  react: '微应用',
  mermaid: '流程图',
  svg: '矢量图',
  office_doc: '办公文档',
  diff: '变更对比',
  unsupported: '文件',
}

const KIND_ICON: Record<ArtifactKind | 'model', DomainIcon> = {
  image: AssetImageGlyph,
  audio: AssetAudioGlyph,
  video: AssetVideoGlyph,
  document: AssetDocGlyph,
  markdown: AssetNoteGlyph,
  code: AssetCodeGlyph,
  table: AssetTableGlyph,
  web_link: AssetLinkGlyph,
  file: AssetFileGlyph,
  model: AssetModelGlyph,
  html: AssetCodeGlyph,
  react: AssetCodeGlyph,
  mermaid: AssetNoteGlyph,
  svg: AssetImageGlyph,
  office_doc: AssetDocGlyph,
  diff: AssetCodeGlyph,
  unsupported: AssetFileGlyph,
}

/** 只用语义色（带透明度）；同一类始终同一色 */
const KIND_TONE: Record<ArtifactKind | 'model', string> = {
  image: 'bg-info/15 text-info',
  audio: 'bg-success/15 text-success',
  video: 'bg-primary/15 text-primary',
  document: 'bg-warning/15 text-warning',
  markdown: 'bg-warning/15 text-warning',
  code: 'bg-muted text-foreground',
  table: 'bg-success/15 text-success',
  web_link: 'bg-info/15 text-info',
  file: 'bg-muted text-muted-foreground',
  model: 'bg-primary/15 text-primary',
  html: 'bg-info/15 text-info',
  react: 'bg-primary/15 text-primary',
  mermaid: 'bg-success/15 text-success',
  svg: 'bg-info/15 text-info',
  office_doc: 'bg-warning/15 text-warning',
  diff: 'bg-muted text-foreground',
  unsupported: 'bg-muted text-muted-foreground',
}

export function KindIcon({ kind, className, size }: { kind: ArtifactKind | 'model'; className?: string; size?: number }) {
  const Icon = KIND_ICON[kind] ?? AssetFileGlyph
  return <Icon className={className} size={size ?? 20} aria-hidden="true" />
}

/** 彩色底块 + 类型图标；装饰性，文字名由相邻文本或 sr-only 提供 */
export function KindBadge({ kind, size = 'md', className }: { kind: ArtifactKind | 'model'; size?: 'xs' | 'sm' | 'md' | 'lg'; className?: string }) {
  const box = size === 'xs' ? 'h-5 w-5 rounded-md' : size === 'sm' ? 'h-6 w-6 rounded-md' : size === 'lg' ? 'h-10 w-10 rounded-xl' : 'h-8 w-8 rounded-lg'
  const px = size === 'xs' ? 12 : size === 'sm' ? 14 : size === 'lg' ? 22 : 17
  return (
    <span aria-hidden="true" data-kind-badge={kind} className={cn('inline-flex shrink-0 items-center justify-center', box, KIND_TONE[kind] ?? KIND_TONE.file, className)}>
      <KindIcon kind={kind} size={px} />
    </span>
  )
}
