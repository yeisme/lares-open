import * as React from 'react'
import { ArrowUpIcon, CheckIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import type { BotAppearance } from '@pa/contracts'
import { AgentStatusDot, AgentStatusRing, agentMarkMeta, type AgentMarkState } from './monitor'

/**
 * Bot 会话中心原语（Grok Bot 式）：彩色圆形「小生物」头像、聊天气泡、居中系统事件行、
 * 交接胶囊、思考中三点、胶囊输入条。颜色全部走 tailwind.css 语义变量；头像色相由 --bot-hue 驱动。
 */

type HueStyle = React.CSSProperties & { '--bot-hue'?: number }

export function botHueStyle(hue: number | undefined): HueStyle {
  return { '--bot-hue': hue ?? 214 }
}

const AVATAR_SIZE = {
  xs: 'h-5 w-5',
  sm: 'h-7 w-7',
  md: 'h-9 w-9',
  lg: 'h-12 w-12',
  xl: 'h-20 w-20',
} as const

/** 几何首字母徽章：替代早期圆脸小眼睛卡通造型，保持克制原生桌面工具气质 */
function MonogramMark({ name, variant }: { name: string; variant: number }) {
  const clean = name.trim()
  const glyph = (clean.match(/[A-Za-z0-9\u4e00-\u9fa5]/)?.[0] ?? 'A').toUpperCase()
  const corner =
    variant === 1 ? (
      <circle cx="28" cy="8" r="2.2" className="fill-bot opacity-50" />
    ) : variant === 2 ? (
      <rect x="26" y="6" width="4" height="4" rx="1" className="fill-bot opacity-50" />
    ) : variant === 3 ? (
      <path d="M26 9.5 L28 6 L30 9.5 Z" className="fill-bot opacity-50" />
    ) : null
  return (
    <g>
      <rect x="1" y="1" width="34" height="34" rx="9" className="fill-bot-soft stroke-bot-ring" strokeWidth="1.2" />
      {corner}
      <text
        x="18"
        y="19"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="14"
        fontWeight="600"
        className="fill-bot"
      >
        {glyph}
      </text>
    </g>
  )
}


type AccentStyle = React.CSSProperties & { '--bot-accent-hue'?: number }

/** 有角色外观时的头像：头型、耳朵、眼睛、嘴与一件配饰（静态 SVG，颜色走 --bot-hue / 强调色相变量）。 */
function AppearanceFace({ appearance }: { appearance: BotAppearance }) {
  const { body, face, accessories } = appearance
  const stroke = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round' as const, strokeWidth: 2.2 }
  const head =
    body.head === 'box' ? (
      <rect x="8" y="9.5" width="20" height="18" rx="5" className="fill-bot" />
    ) : body.head === 'capsule' ? (
      <rect x="9.5" y="7" width="17" height="23" rx="8.5" className="fill-bot" />
    ) : body.head === 'bean' ? (
      <ellipse cx="18" cy="19" rx="11.5" ry="9.5" className="fill-bot" />
    ) : (
      <circle cx="18" cy="19" r="10.5" className="fill-bot" />
    )
  const accent = 'fill-[hsl(var(--bot-accent-hue)_var(--bot-sat)_var(--bot-light))]'
  const accentStroke = 'stroke-[hsl(var(--bot-accent-hue)_var(--bot-sat)_var(--bot-light))]'
  return (
    <g data-head={body.head}>
      {body.ears === 'cat' ? (
        <g className="fill-bot">
          <path d="M9 14 L10.5 5.5 L16 10.5 Z" />
          <path d="M27 14 L25.5 5.5 L20 10.5 Z" />
        </g>
      ) : null}
      {body.ears === 'bear' ? (
        <g className="fill-bot">
          <circle cx="10" cy="10" r="3.6" />
          <circle cx="26" cy="10" r="3.6" />
        </g>
      ) : null}
      {body.ears === 'antenna' ? (
        <g>
          <path d="M18 9 L18 3.8" className="stroke-bot" fill="none" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="18" cy="3.4" r="2" className={accent} />
        </g>
      ) : null}
      {head}
      {accessories.includes('scarf') ? <rect x="9" y="27" width="18" height="4.2" rx="2.1" className={accent} /> : null}
      {accessories.includes('backpack') ? <rect x="28.6" y="22" width="4.6" height="8" rx="2" className={accent} /> : null}
      {accessories.includes('badge') ? <circle cx="27.4" cy="29" r="2.6" className={accent} /> : null}
      <g>
        {face.eyes === 'dots' ? (
          <g fill="currentColor">
            <circle cx="14" cy="19" r="1.9" />
            <circle cx="22" cy="19" r="1.9" />
          </g>
        ) : face.eyes === 'arcs' ? (
          <g {...stroke}>
            <path d="M11.8 20 Q14 17 16.2 20" />
            <path d="M19.8 20 Q22 17 24.2 20" />
          </g>
        ) : face.eyes === 'bars' ? (
          <g fill="currentColor">
            <rect x="12.6" y="15.8" width="2.8" height="6" rx="1.4" />
            <rect x="20.6" y="15.8" width="2.8" height="6" rx="1.4" />
          </g>
        ) : face.eyes === 'slashes' ? (
          <g {...stroke}>
            <path d="M12.6 16.5 L14.6 21" />
            <path d="M21.4 16.5 L23.4 21" />
          </g>
        ) : (
          <rect x="10.5" y="16.5" width="15" height="4.2" rx="2.1" fill="currentColor" />
        )}
        {face.mouth === 'smile' ? <path d="M15 24 Q18 26.8 21 24" {...stroke} strokeWidth={1.8} /> : null}
        {face.mouth === 'line' ? <path d="M15.5 24.6 L20.5 24.6" {...stroke} strokeWidth={1.8} /> : null}
        {face.mouth === 'o' ? <circle cx="18" cy="24.6" r="1.7" {...stroke} strokeWidth={1.6} /> : null}
      </g>
      {accessories.includes('glasses') ? (
        <g fill="none" stroke="currentColor" strokeWidth="1.4">
          <circle cx="14" cy="19" r="3.6" />
          <circle cx="22" cy="19" r="3.6" />
          <path d="M17.6 19 L18.4 19" />
        </g>
      ) : null}
      {accessories.includes('headset') ? (
        <g fill="none" strokeLinecap="round" className={accentStroke} strokeWidth="2.2">
          <path d="M8.6 19 C8.6 8.5 27.4 8.5 27.4 19" />
          <path d="M8.2 18 L8.2 22" strokeWidth="3.4" />
          <path d="M27.8 18 L27.8 22" strokeWidth="3.4" />
        </g>
      ) : null}
      {accessories.includes('hat') ? (
        <g className={accent}>
          <rect x="9" y="7.6" width="18" height="2.4" rx="1.2" />
          <rect x="12.4" y="1.6" width="11.2" height="7" rx="2.4" />
        </g>
      ) : null}
      {accessories.includes('cap') ? (
        <g className={accent}>
          <path d="M8.2 13 C8.2 5 27.8 5 27.8 13 Z" />
          <rect x="18" y="12" width="11.5" height="2.2" rx="1.1" />
        </g>
      ) : null}
    </g>
  )
}

export function BotAvatar({
  hue,
  appearance,
  showAppearance = false,
  name,
  size = 'md',
  state,
  attention,
  decorative,
  className,
}: {
  hue?: number
  /** 控制面存的角色外观；默认统一使用克制几何首字母徽章，仅在显式开启 showAppearance（如外观预览）时渲染插画脸 */
  appearance?: BotAppearance
  showAppearance?: boolean
  name: string
  size?: keyof typeof AVATAR_SIZE
  state?: AgentMarkState
  attention?: boolean
  /** 旁边已经写了名字时设为 true，避免读屏重复 */
  decorative?: boolean
  className?: string
}) {
  // idle / done 不在头像上画点（沿用旧行为：安静状态不抢眼）；其余状态走全站统一的状态表
  const mark = state && state !== 'idle' && state !== 'done' ? agentMarkMeta(state) : undefined
  // 头像上只留一个角标，按优先级：需要你 > 受阻 > 其余状态。被压下去的状态仍写进可访问名
  const badge: 'attention' | 'state' | null = attention ? 'attention' : mark ? 'state' : null
  const variant = Math.floor((hue ?? 214) / 90) % 4
  const dotSize = size === 'xs' || size === 'sm' ? 'h-2 w-2' : 'h-2.5 w-2.5'
  const markSize = size === 'xs' || size === 'sm' ? 'xs' : 'sm'
  return (
    <span
      className={cn('relative inline-flex shrink-0', AVATAR_SIZE[size], className)}
      style={appearance ? ({ ...botHueStyle(hue), '--bot-accent-hue': appearance.palette.accent_hue } as AccentStyle) : botHueStyle(hue)}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : `${name}${attention ? ' · 需要你处理' : ''}${mark ? ` · ${mark.label}` : ''}`}
      data-badge={badge ?? undefined}
      aria-hidden={decorative ? true : undefined}
    >
      <svg viewBox="0 0 36 36" className="h-full w-full text-brand-foreground" aria-hidden="true">
        {showAppearance && appearance ? (
          <>
            <circle cx="18" cy="18" r="18" className="fill-bot-soft" />
            <AppearanceFace appearance={appearance} />
          </>
        ) : (
          <MonogramMark name={name} variant={variant} />
        )}
      </svg>
      {badge === 'state' && mark && state ? (
        <>
          <AgentStatusRing state={state} inset="-inset-[2px]" />
          <span title={mark.label} data-state={state} data-testid={`bot-avatar-state-${state}`} className="absolute -bottom-0.5 -right-0.5 inline-flex rounded-full ring-2 ring-card">
            <AgentStatusDot state={state} size={markSize} arc={false} />
          </span>
        </>
      ) : null}
      {badge === 'attention' ? (
        <span title="需要你处理" data-testid="bot-avatar-attention" className={cn('absolute -bottom-0.5 -right-0.5 rounded-full bg-attention ring-2 ring-card', dotSize)} />
      ) : null}
    </span>
  )
}

export function StackedAvatars({
  items,
  max = 3,
  size = 'sm',
  className,
}: {
  items: { hue?: number; name: string }[]
  max?: number
  size?: 'xs' | 'sm' | 'md'
  className?: string
}) {
  const shown = items.slice(0, max)
  const rest = items.length - shown.length
  return (
    <span className={cn('inline-flex items-center', className)} role="img" aria-label={items.map((i) => i.name).join('、')}>
      {shown.map((item, i) => (
        <BotAvatar
          key={`${item.name}_${i}`}
          hue={item.hue}
          name={item.name}
          size={size}
          decorative
          className={cn('rounded-full ring-2 ring-card', i > 0 && (size === 'md' ? '-ml-3' : '-ml-2'))}
        />
      ))}
      {rest > 0 ? (
        <span
          aria-hidden="true"
          className={cn(
            '-ml-2 inline-flex items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground ring-2 ring-card',
            AVATAR_SIZE[size],
          )}
        >
          +{rest}
        </span>
      ) : null}
    </span>
  )
}

/** 群聊头像：两到三个 Bot 叠成一个方块，列表里与单个 Bot 等大 */
export function GroupAvatar({ items, size = 'md' }: { items: { hue?: number; name: string }[]; size?: 'md' | 'lg' }) {
  const [a, b] = items
  return (
    <span className={cn('relative inline-flex shrink-0', size === 'lg' ? 'h-12 w-12' : 'h-9 w-9')} aria-hidden="true">
      {a ? <BotAvatar hue={a.hue} name={a.name} size={size === 'lg' ? 'md' : 'sm'} decorative className="absolute left-0 top-0" /> : null}
      {b ? (
        <BotAvatar
          hue={b.hue}
          name={b.name}
          size={size === 'lg' ? 'md' : 'sm'}
          decorative
          className="absolute bottom-0 right-0 rounded-full ring-2 ring-card"
        />
      ) : null}
    </span>
  )
}

export function ChatBubble({
  side,
  children,
  className,
  testId,
}: {
  side: 'bot' | 'user'
  children: React.ReactNode
  className?: string
  testId?: string
}) {
  return (
    <div
      data-testid={testId}
      data-side={side}
      className={cn(
        'max-w-[min(36rem,85%)] break-words px-4 py-2.5 text-sm leading-relaxed animate-bubble-in',
        side === 'user'
          ? 'ml-auto whitespace-pre-wrap rounded-lg rounded-br-sm bg-bubble text-bubble-foreground'
          : 'rounded-lg rounded-bl-sm bg-bubble text-bubble-foreground',
        className,
      )}
    >
      {children}
    </div>
  )
}

export function SystemEventLine({
  icon,
  children,
  testId,
  className,
}: {
  icon?: React.ReactNode
  children: React.ReactNode
  testId?: string
  className?: string
}) {
  return (
    <div data-testid={testId} className={cn('flex justify-center px-4 py-1', className)}>
      <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
        {icon ? <span className="inline-flex shrink-0 [&_svg]:h-3.5 [&_svg]:w-3.5">{icon}</span> : null}
        {children}
      </span>
    </div>
  )
}

/** 交接：「正在询问 X…」，左侧叠两个头像 */
export function HandoffChip({
  from,
  to,
  text,
  testId,
}: {
  from: { hue?: number; name: string }
  to: { hue?: number; name: string }
  text: React.ReactNode
  testId?: string
}) {
  return (
    <div data-testid={testId} className="flex justify-center px-4 py-1">
      <span className="inline-flex max-w-full items-center gap-2 rounded-md border border-hairline bg-card py-1 pl-1 pr-3 text-xs text-muted-foreground shadow-sm">
        <StackedAvatars items={[from, to]} size="xs" />
        <span className="min-w-0 truncate">{text}</span>
      </span>
    </div>
  )
}

export function ThinkingDots({ hue, label }: { hue?: number; label: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      className="inline-flex items-center gap-1 rounded-lg rounded-bl-sm bg-bubble px-4 py-3"
      style={botHueStyle(hue)}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full bg-bot animate-think motion-reduce:animate-none"
          style={{ animationDelay: `${i * 160}ms` }}
        />
      ))}
    </span>
  )
}

/** 胶囊单选：用来给 Bot 选一份工作 */
export function ChoiceChips<T extends string>({
  label,
  options,
  value,
  onChange,
  testIdPrefix,
}: {
  label: string
  options: { value: T; label: string; hint?: string }[]
  value: T | null
  onChange: (v: T) => void
  testIdPrefix?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.hint}
            data-testid={testIdPrefix ? `${testIdPrefix}-${opt.value}` : undefined}
            onClick={() => onChange(opt.value)}
            className={cn(
              'inline-flex h-9 items-center gap-2 rounded-md px-4 text-sm font-medium',
              TRANSITION_FAST,
              FOCUS_RING,
              active ? 'bg-foreground text-background' : cn('bg-muted text-foreground', HOVER_SURFACE),
            )}
          >
            {active ? <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * @deprecated 请改用 `PromptComposerProps` 与 `<PromptComposer layoutVariant="compact" | "floating" | "full" />`。
 * 保留兼容导出以兼容既有测试与外部引用。
 */
export interface ComposerProps {
  placeholder: string
  disabledReason?: string | null
  busy?: boolean
  maxChars?: number
  leading?: React.ReactNode
  onSubmit: (text: string) => Promise<boolean>
  testId?: string
}

/**
 * @deprecated 旧版单功能胶囊输入条，请迁移至 `PromptComposer`（`packages/ui-kit/src/composer/PromptComposer.tsx`）。
 * 保留兼容导出以免破坏外部引用与历史单测。
 */
export function Composer({ placeholder, disabledReason, busy, maxChars = 4000, leading, onSubmit, testId }: ComposerProps) {
  const [text, setText] = React.useState('')
  const ref = React.useRef<HTMLTextAreaElement>(null)
  const disabled = Boolean(disabledReason)
  const tooLong = text.length > maxChars
  const canSend = !disabled && !busy && text.trim().length > 0 && !tooLong
  const reasonId = React.useId()

  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [text])

  const send = async () => {
    if (!canSend) return
    const ok = await onSubmit(text)
    if (ok) setText('')
    ref.current?.focus()
  }

  return (
    // 整条输入栏（含发送键）都让悬浮球避开，不只是文本框
    <div data-testid={testId} data-bubble-avoid="">
      <div
        className={cn(
          'flex items-end gap-2 rounded-lg border border-hairline bg-card p-2 shadow-sm transition-shadow duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none focus-within:shadow-md',
          disabled && 'opacity-70',
        )}
      >
        {leading ? <div className="flex shrink-0 items-center self-center pl-1">{leading}</div> : null}
        <textarea
          ref={ref}
          rows={1}
          value={text}
          disabled={disabled}
          aria-label={placeholder}
          aria-describedby={disabledReason || tooLong ? reasonId : undefined}
          placeholder={disabled ? (disabledReason ?? placeholder) : placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
          className="max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed"
          data-testid={testId ? `${testId}-input` : undefined}
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={!canSend}
          className={cn('inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md bg-foreground text-background active:scale-95 disabled:active:scale-100 motion-reduce:active:scale-100', TRANSITION_FAST, FOCUS_RING, DISABLED_STATE)}
          data-testid={testId ? `${testId}-send` : undefined}
        >
          <ArrowUpIcon className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">发送</span>
        </button>
      </div>
      {disabledReason || tooLong ? (
        <p id={reasonId} className="px-4 pt-1.5 text-xs text-muted-foreground" data-testid={testId ? `${testId}-reason` : undefined}>
          {tooLong ? `超出 ${maxChars} 字上限` : disabledReason}
        </p>
      ) : null}
    </div>
  )
}
