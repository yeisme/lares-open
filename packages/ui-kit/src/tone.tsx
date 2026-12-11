import * as React from 'react'
import { cn } from './primitives'

/**
 * 语义色调：全部来自 @pa/tokens 的语义 token，零硬编码色值。
 * - brand 品牌蓝：只给图标、指示条、圆点；小号文字落到对比 ≥ 4.5:1 的 info；
 * - info 进行中 / 信息，success 完成，warning 待你决策，attention 提醒（小号文字用 attention-text），destructive 高危，neutral 中性。
 * 色调只是提示：数字与正文一律保持前景色，形状（图标）+ 文字两路编码，色弱也读得出。
 */
export type SemanticTone = 'neutral' | 'brand' | 'info' | 'success' | 'warning' | 'attention' | 'destructive'

export const TONES: readonly SemanticTone[] = ['neutral', 'brand', 'info', 'success', 'warning', 'attention', 'destructive']

/** 柔和底色（10%） */
export const TONE_BG: Record<SemanticTone, string> = {
  neutral: 'bg-muted',
  brand: 'bg-brand/10',
  info: 'bg-info/10',
  success: 'bg-success/10',
  warning: 'bg-warning/10',
  attention: 'bg-attention/10',
  destructive: 'bg-destructive/10',
}

/** 小号文字前景：每一项都满足 4.5:1 */
export const TONE_TEXT: Record<SemanticTone, string> = {
  neutral: 'text-muted-foreground',
  brand: 'text-info',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  attention: 'text-attention-text',
  destructive: 'text-destructive',
}

/** 图标 / 圆点前景（非文字，可以用品牌蓝与提醒红） */
export const TONE_ICON: Record<SemanticTone, string> = {
  neutral: 'text-muted-foreground',
  brand: 'text-brand',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  attention: 'text-attention',
  destructive: 'text-destructive',
}

/** 实心填充：进度条、图例点、状态点 */
export const TONE_FILL: Record<SemanticTone, string> = {
  neutral: 'bg-muted-foreground/40',
  brand: 'bg-brand',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  attention: 'bg-attention',
  destructive: 'bg-destructive',
}

/** 1px 同色描边 */
export const TONE_BORDER: Record<SemanticTone, string> = {
  neutral: 'border-hairline',
  brand: 'border-brand/30',
  info: 'border-info/30',
  success: 'border-success/30',
  warning: 'border-warning/30',
  attention: 'border-attention/30',
  destructive: 'border-destructive/30',
}

type IconType = React.ComponentType<{ className?: string }>

const ICON_BOX = { xs: 'size-5 rounded-sm', sm: 'size-6 rounded-md', md: 'size-7 rounded-md', lg: 'size-9 rounded-lg' } as const
const ICON_GLYPH = { xs: 'size-3', sm: 'size-3.5', md: 'size-4', lg: 'size-4.5' } as const

/** 图标徽：柔和底色小方块里放一个 lucide 图标，用在区块标题、KPI、列表行首 */
export function ToneIcon({ icon: Icon, tone = 'neutral', size = 'md', className }: { icon: IconType; tone?: SemanticTone; size?: keyof typeof ICON_BOX; className?: string }) {
  return (
    <span aria-hidden="true" data-component="tone-icon" data-tone={tone} className={cn('inline-grid shrink-0 place-items-center', ICON_BOX[size], TONE_BG[tone], TONE_ICON[tone], className)}>
      <Icon className={ICON_GLYPH[size]} />
    </span>
  )
}

/** 状态圆点：6px 实心点，配合文字一起出现 */
export function ToneDot({ tone = 'neutral', className }: { tone?: SemanticTone; className?: string }) {
  return <span aria-hidden="true" data-component="tone-dot" data-tone={tone} className={cn('inline-block size-1.5 shrink-0 rounded-full', TONE_FILL[tone], className)} />
}

/** 语义胶囊：可选图标 + 文字，柔和底色 + 1px 同色描边，4px 圆角 */
export function ToneChip({
  tone = 'neutral',
  icon: Icon,
  children,
  className,
  ...rest
}: { tone?: SemanticTone; icon?: IconType; children: React.ReactNode } & Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'>) {
  return (
    <span
      data-component="tone-chip"
      data-tone={tone}
      className={cn('inline-flex h-5 min-w-0 max-w-full shrink-0 items-center gap-1 rounded-sm border px-1.5 text-xs font-medium leading-none', TONE_BG[tone], TONE_TEXT[tone], TONE_BORDER[tone], className)}
      {...rest}
    >
      {Icon ? <Icon className={cn('size-3 shrink-0', TONE_ICON[tone])} /> : null}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  )
}

/** 区块标题：图标徽 + 标题 + 计数 + 一句说明 + 右侧动作，一行扫清层级 */
export function SectionHeading({
  icon,
  tone = 'neutral',
  title,
  count,
  hint,
  actions,
  as: As = 'h2',
  className,
  testId,
}: {
  icon?: IconType
  tone?: SemanticTone
  title: React.ReactNode
  count?: React.ReactNode
  hint?: React.ReactNode
  actions?: React.ReactNode
  as?: 'h2' | 'h3' | 'h4'
  className?: string
  testId?: string
}) {
  return (
    <div data-component="section-heading" data-testid={testId} className={cn('card-surface flex min-w-0 items-center gap-2', className)}>
      {icon ? <ToneIcon icon={icon} tone={tone} size="sm" /> : null}
      <As className="min-w-0 shrink-0 truncate text-sm font-semibold tracking-tight text-foreground">{title}</As>
      {count !== undefined && count !== null ? <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs leading-none tabular-nums slashed-zero text-muted-foreground">{count}</span> : null}
      {hint ? <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span> : null}
      {actions ? <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  )
}

/**
 * KPI 指标卡：图标徽 + 名称 + 大号等宽数字 + 一行注解。
 * 数字保持前景色（一排彩色数字太吵），色调只落在图标徽与注解上；未知值由调用方传「未上报」，不填 0。
 */
export function KpiCard({
  icon,
  tone = 'neutral',
  label,
  value,
  hint,
  footer,
  className,
  testId,
}: {
  icon?: IconType
  tone?: SemanticTone
  label: React.ReactNode
  value: React.ReactNode
  hint?: React.ReactNode
  footer?: React.ReactNode
  className?: string
  testId?: string
}) {
  return (
    <div data-component="kpi-card" data-tone={tone} data-testid={testId} className={cn('card-surface flex min-w-0 flex-col gap-2 rounded-lg border border-hairline bg-card p-3', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {icon ? <ToneIcon icon={icon} tone={tone} size="sm" /> : null}
        <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="text-2xl font-light leading-none tracking-tight tabular-nums slashed-zero text-foreground">{value}</span>
        {hint ? <span className={cn('min-w-0 truncate text-xs', TONE_TEXT[tone])}>{hint}</span> : null}
      </div>
      {footer}
    </div>
  )
}

/** 细进度条：已知比例才画；比例未知时调用方别渲染它（未知不归零） */
export function ToneMeter({ value, tone = 'info', label, className, testId }: { value: number; tone?: SemanticTone; label: string; className?: string; testId?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)))
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      data-testid={testId}
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}
    >
      <div className={cn('h-full rounded-full transition-[width] duration-(--motion-base) ease-(--ease-spring) motion-reduce:transition-none', TONE_FILL[tone])} style={{ width: `${pct}%` }} />
    </div>
  )
}
