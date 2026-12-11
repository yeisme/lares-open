import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { Dialog as DialogPrimitive } from 'radix-ui'
import {
  AlertTriangleIcon,
  BarChart2Icon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  HelpCircleIcon,
  InboxIcon,
  ListIcon,
  PlugIcon,
  ShieldAlertIcon,
  XIcon,
} from 'lucide-react'
import type { GroundingState, RiskTier } from '@pa/contracts'
import { statusVocab } from './vocab'

// 基础 UI 原语与状态徽章配方
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

/** 全站唯一焦点环规格（focus-visible ring-2 ring-ring） */
export const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** 全站唯一禁用态规格（opacity-50 + cursor-not-allowed） */
export const DISABLED_STATE = 'disabled:cursor-not-allowed disabled:opacity-50'

/** 全站唯一悬停反馈（背景表面抬升，不与描边变色混用） */
export const HOVER_SURFACE = 'hover:bg-control-hover'

/** 全站标准微交互过渡：140ms + cubic-bezier(0.2,0,0,1) + 尊重减少动效 */
export const TRANSITION_FAST =
  'transition-[background-color,border-color,color,opacity,transform,box-shadow] duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none'

/** 给 <a>/<Link> 用的按钮外观；行为仍是链接 */
export const buttonVariants = cva(
  `relative touch-hit inline-flex items-center justify-center gap-2 rounded-md text-xs font-medium ${TRANSITION_FAST} active:scale-[0.96] disabled:active:scale-100 motion-reduce:active:scale-100 ${FOCUS_RING} ${DISABLED_STATE} cursor-pointer select-none`,
  {
    variants: {
      variant: {
        // 石墨按钮：主按钮黑白反转；次要/描边是叠在任意层上的半透明面 + 1px 发丝边
        primary: 'bg-primary text-primary-foreground shadow-control hover:bg-primary/90',
        secondary: 'bg-control text-foreground shadow-control hover:bg-control-hover active:bg-control-active',
        outline: 'bg-control text-foreground shadow-control hover:bg-control-hover active:bg-control-active',
        ghost: 'text-muted-foreground hover:text-foreground hover:bg-control',
        destructive: 'bg-destructive/10 text-destructive hover:bg-destructive/20',
        warning: 'bg-warning/10 text-warning hover:bg-warning/20',
      },
      size: {
        sm: 'h-7 px-3 text-xs',
        md: 'h-(--control-h) px-4 text-xs',
        lg: 'h-10 px-4 text-sm',
        icon: 'h-8 w-8 p-0',
      },
    },
    defaultVariants: {
      variant: 'outline',
      size: 'md',
    },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => (
    <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  ),
)
Button.displayName = 'Button'

const badgeVariants = cva(
  'inline-flex h-5 items-center whitespace-nowrap gap-1 rounded-sm border px-2 text-[11px] leading-4 font-medium tabular-nums',
  {
    variants: {
      tone: {
        neutral: 'bg-control text-muted-foreground border-hairline',
        primary: 'bg-primary/12 text-primary border-primary/25',
        success: 'bg-success/15 text-success border-success/25',
        warning: 'bg-warning/15 text-warning border-warning/30',
        destructive: 'bg-destructive/15 text-destructive border-destructive/30',
        info: 'bg-info/15 text-info border-info/25',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  // 琥珀（等你处理）芯片出现时弹一下：0.92 → 1，只播一次，不循环；减少动效下由 data-motion 规则取消
  const pop = tone === 'warning'
  return <span data-component="badge" data-tone={tone ?? 'neutral'} data-motion={pop ? 'pop' : undefined} className={cn(badgeVariants({ tone }), pop && 'animate-chip-pop', className)} {...props} />
}

/** 完成勾：出现时笔画 320ms 画出（路径 pathLength=1）；减少动效时直接是画好的勾 */
export function DrawCheck({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn('h-3 w-3 shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7" pathLength={1} data-motion="check" className="animate-check-draw" />
    </svg>
  )
}

/** 状态徽章：只显示中文，英文原名在悬停里（用语见 vocab.ts） */
export function StatusPill({ status, className }: { status: string; className?: string }) {
  const info = statusVocab(status)
  return (
    <Badge tone={info.tone} className={className} title={info.en} data-status={status}>
      {info.tone === 'success' ? <DrawCheck /> : null}
      {info.label}
    </Badge>
  )
}

export function RiskTierBadge({ tier }: { tier: RiskTier }) {
  if (tier === 0) return <Badge tone="neutral">Tier 0 · 只读查询</Badge>
  if (tier === 1) return <Badge tone="success">Tier 1 · 可逆直执</Badge>
  if (tier === 2) return <Badge tone="warning">Tier 2 · 需解锁确认</Badge>
  if (tier === 3) return <Badge tone="destructive">Tier 3 · 默认禁用</Badge>
  return <Badge tone="destructive">未知风险等级 · 只读锁定</Badge>
}

export function GroundingBadge({ state }: { state: GroundingState }) {
  if (state === 'grounded') {
    return (
      <Badge tone="success">
        <CheckCircle2Icon className="h-3 w-3" />
        有来源（Pinax）
      </Badge>
    )
  }
  if (state === 'partially_grounded') {
    return (
      <Badge tone="info">
        <HelpCircleIcon className="h-3 w-3" />
        部分有来源
      </Badge>
    )
  }
  if (state === 'ungrounded') {
    return (
      <Badge tone="warning">
        <AlertTriangleIcon className="h-3 w-3" />
        无来源
      </Badge>
    )
  }
  return (
    <Badge tone="warning">
      <ShieldAlertIcon className="h-3 w-3" />
      来源核对不可用
    </Badge>
  )
}

export function DigestTag({
  label,
  value,
  compact = false,
}: {
  label?: string
  value: string
  compact?: boolean
}) {
  const [expanded, setExpanded] = React.useState(false)
  const expandable = compact && value.length > 14
  const displayValue = expandable && !expanded ? `${value.slice(0, 9)}…${value.slice(-4)}` : value
  const cls = `inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums ${TRANSITION_FAST}`
  const body = (
    <>
      {label ? <span className="shrink-0 font-sans text-foreground/70">{label}</span> : null}
      <span className="min-w-0 break-all">{displayValue}</span>
    </>
  )
  // 截短的可以点开看全；用按钮，键盘也能展开
  return expandable ? (
    <button
      type="button"
      onClick={() => setExpanded((v) => !v)}
      aria-expanded={expanded}
      title={value}
      className={cn(cls, 'cursor-pointer text-left hover:text-foreground', HOVER_SURFACE, FOCUS_RING)}
    >
      {body}
    </button>
  ) : (
    <span className={cls}>{body}</span>
  )
}

export function Card({ className, interactive = false, ...props }: React.HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      data-component="card"
      data-interactive={interactive ? 'true' : undefined}
      className={cn('rounded-lg border border-hairline bg-card text-card-foreground', interactive ? 'card-interactive' : 'card-surface', className)}
      {...props}
    />
  )
}

/** 复制按钮：点击写入剪贴板，150ms 原地切换为对勾并保持 1.5s */
export function CopyButton({
  value,
  label = '复制',
  copiedLabel = '已复制',
  className,
  onCopied,
}: {
  value: string
  label?: string
  copiedLabel?: string
  className?: string
  onCopied?: () => void
}) {
  const [copied, setCopied] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const copy = () => {
    void Promise.resolve(globalThis.navigator?.clipboard?.writeText(value)).then(
      () => {
        setCopied(true)
        onCopied?.()
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      },
      () => undefined,
    )
  }
  const iconCls = 'absolute inset-0 m-auto transition-[opacity,transform,filter] duration-150 ease-(--ease-spring) motion-reduce:transition-none'
  return (
    <button
      type="button"
      data-component="copy-button"
      data-copied={copied ? 'true' : undefined}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={copy}
      className={cn('relative touch-hit inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-control hover:text-foreground', FOCUS_RING, className)}
    >
      <CopyIcon aria-hidden className={cn(iconCls, 'size-3.5', copied ? 'scale-50 opacity-0 blur-[2px]' : 'scale-100 opacity-100')} />
      <CheckIcon aria-hidden className={cn(iconCls, 'size-3.5 text-success', copied ? 'scale-100 opacity-100' : 'scale-50 opacity-0 blur-[2px]')} />
    </button>
  )
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-2 border-b border-hairline px-(--card-pad) py-2', className)} {...props} />
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn('text-sm font-semibold tracking-tight text-foreground', className)} {...props} />
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-xs text-muted-foreground', className)} {...props} />
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-(--card-pad)', className)} {...props} />
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description: string
  actions?: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-hairline pb-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1">
        <h1 className="text-display font-semibold tracking-tight text-foreground">{title}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function EmptyBlocker({
  title,
  description,
  correlationId,
  action,
  tone = 'neutral',
}: {
  title: string
  description: string
  correlationId?: string
  action?: React.ReactNode
  tone?: 'neutral' | 'warning' | 'destructive'
}) {
  const borderClass =
    tone === 'destructive'
      ? 'border-destructive/30 bg-destructive/5'
      : tone === 'warning'
        ? 'border-warning/30 bg-warning/5'
        : 'border-hairline bg-card shadow-float'
  return (
    <div
      role="region"
      aria-label={title}
      data-component="empty-blocker"
      data-tone={tone}
      data-grid="8px"
      className={cn('flex flex-col items-start gap-2 rounded-lg border p-4', borderClass)}
    >
      <div className="space-y-1">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {correlationId ? <DigestTag label="追踪号" value={correlationId} /> : null}
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  )
}

/** 内嵌卡：面板里的一条记录 / 说明块，统一圆角与 8px 栅格 */
export function InsetCard({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div data-component="inset-card" className={cn('rounded-md border border-hairline bg-surface-sunken p-4', className)} {...props} />
}

export type EmptyIllustration = 'inbox' | 'list' | 'chart' | 'plug' | 'doc'

const EMPTY_ICON: Record<EmptyIllustration, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  inbox: InboxIcon,
  list: ListIcon,
  chart: BarChart2Icon,
  plug: PlugIcon,
  doc: FileTextIcon,
}

function EmptyArt({ kind }: { kind: EmptyIllustration }) {
  const Icon = EMPTY_ICON[kind]
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface-sunken text-muted-foreground"
    >
      <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
    </span>
  )
}

/** 空状态：lucide 图标框 + 标题 + 提示 + 可选动作（统一 8px 栅格） */
export function EmptyState({
  title,
  hint,
  action,
  illustration = 'inbox',
  compact = false,
  testId,
  className,
}: {
  title: React.ReactNode
  hint?: React.ReactNode
  action?: React.ReactNode
  illustration?: EmptyIllustration | 'none'
  compact?: boolean
  testId?: string
  className?: string
}) {
  return (
    <div
      data-testid={testId}
      data-component="empty-state"
      data-illustration={illustration}
      data-compact={compact ? 'true' : 'false'}
      data-grid="8px"
      className={cn('flex flex-col items-center gap-2 rounded-lg text-center', compact ? 'p-4' : 'px-4 py-6', className)}
    >
      {illustration === 'none' ? null : <EmptyArt kind={illustration} />}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint ? <p className="max-w-xs text-xs text-muted-foreground">{hint}</p> : null}
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  )
}

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close

export type DialogPlacement = 'center' | 'drawer-right' | 'sheet-bottom'

const DIALOG_PLACEMENT_CLASS: Record<DialogPlacement, string> = {
  center:
    'fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-hairline bg-card p-4 text-card-foreground shadow-lift animate-pop focus:outline-none',
  'drawer-right':
    'fixed right-0 top-0 bottom-0 left-auto z-50 h-dvh max-h-dvh w-full max-w-md translate-x-0 translate-y-0 overflow-y-auto rounded-none rounded-l-lg border-l border-hairline bg-card p-4 text-card-foreground shadow-lift focus:outline-none max-[820px]:top-auto max-[820px]:left-0 max-[820px]:h-auto max-[820px]:max-h-[85dvh] max-[820px]:max-w-none max-[820px]:rounded-none max-[820px]:rounded-t-lg max-[820px]:border-l-0 max-[820px]:border-t',
  'sheet-bottom':
    'fixed bottom-0 left-0 right-0 top-auto z-50 max-h-[85dvh] w-full max-w-none translate-x-0 translate-y-0 overflow-y-auto rounded-none rounded-t-lg border-t border-hairline bg-card p-4 text-card-foreground shadow-lift focus:outline-none',
}

export function DialogContent({
  title,
  description,
  children,
  className,
  placement = 'center',
  testId,
  hideClose = false,
  onOpenAutoFocus,
  onEscapeKeyDown,
  onPointerDownOutside,
}: {
  title: string
  description?: string
  children: React.ReactNode
  className?: string
  placement?: DialogPlacement
  testId?: string
  hideClose?: boolean
  onOpenAutoFocus?: (event: Event) => void
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  onPointerDownOutside?: (event: Event) => void
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay transition-opacity duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none" />
      <DialogPrimitive.Content
        data-testid={testId}
        data-placement={placement}
        onOpenAutoFocus={onOpenAutoFocus}
        onEscapeKeyDown={onEscapeKeyDown}
        onPointerDownOutside={onPointerDownOutside}
        className={cn(DIALOG_PLACEMENT_CLASS[placement], className)}
      >
        <div className="flex items-start justify-between gap-2 pb-4">
          <div className="space-y-1">
            <DialogPrimitive.Title className="text-base font-semibold text-foreground">{title}</DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="text-xs text-muted-foreground">
                {description}
              </DialogPrimitive.Description>
            ) : null}
          </div>
          {hideClose ? null : (
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size="icon" aria-label="关闭对话框">
                <XIcon className="h-4 w-4" />
              </Button>
            </DialogPrimitive.Close>
          )}
        </div>
        <div className="mt-4">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
