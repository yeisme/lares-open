import * as React from 'react'
import type { BotAppearance, StageActivity } from '@pa/contracts'
import { DISABLED_STATE, FOCUS_RING, TRANSITION_FAST, cn } from './primitives'
import { botHueStyle } from './bots'
import { StageFigure } from './live-stage'

/**
 * 角色名片：全身立绘站在同色相的柔光舞台上，右侧（窄时下方）是名字、职位徽章与一句职责。
 * 同心圆角：外层 rounded-float（8px）+ p-2（8px），内层信息槽 rounded-md（6px）。
 * 立绘动画走 StageFigure 的 WAAPI，减少动态效果时静止；按钮按压缩放在 motion-reduce 下关闭。
 */
export interface BotPersonaCardProps {
  name: string
  /** 职位 / 一行身份 */
  role?: string
  /** 一句职责摘要 */
  summary?: string
  hue?: number
  appearance?: BotAppearance
  activity?: StageActivity
  /** 小徽章（语气、档位、来源…） */
  badges?: string[]
  /** hero：空态大名片；compact：悬停预览 / 抽屉里的小卡 */
  size?: 'hero' | 'compact'
  /** 名片下方的操作区（开场建议、按钮…） */
  children?: React.ReactNode
  className?: string
  testId?: string
}

export function BotPersonaCard({ name, role, summary, hue, appearance, activity = 'idle', badges = [], size = 'hero', children, className, testId }: BotPersonaCardProps) {
  const hero = size === 'hero'
  return (
    <section
      data-testid={testId}
      aria-label={`${name}${role ? ` · ${role}` : ''}`}
      style={botHueStyle(appearance?.palette.hue ?? hue)}
      className={cn('rounded-float border border-bot-ring bg-card p-2 shadow-float transition-shadow duration-(--motion-base) ease-(--ease-spring) hover:shadow-lift motion-reduce:transition-none', className)}
    >
      <div className={cn('flex gap-4', hero ? 'flex-col items-center sm:flex-row sm:items-stretch' : 'items-center')}>
        <div
          aria-hidden="true"
          className={cn(
            'relative flex shrink-0 items-end justify-center overflow-hidden rounded-md bg-bot-glow',
            hero ? 'h-36 w-28' : 'h-16 w-12',
          )}
        >
          <span className="absolute inset-x-2 bottom-1 h-1 rounded-sm bg-bot/20" />
          <StageFigure actor={{ activity, appearance, hue }} className={hero ? 'h-32 w-24' : 'h-14 w-10'} />
        </div>
        <div className={cn('flex min-w-0 flex-1 flex-col justify-center gap-2 rounded-md', hero ? 'px-2 py-2 text-center sm:text-left' : 'py-1 pr-2')}>
          <div className={cn('flex flex-wrap items-center gap-2', hero ? 'justify-center sm:justify-start' : '')}>
            <h3 className={cn('truncate font-semibold text-foreground', hero ? 'text-lg' : 'text-sm')}>{name}</h3>
            {role ? <span className="rounded-sm bg-bot-soft px-2 py-0.5 text-[11px] font-medium text-foreground/80">{role}</span> : null}
            {badges.map((b) => (
              <span key={b} className="rounded-sm border border-hairline px-2 py-0.5 text-[11px] text-muted-foreground">{b}</span>
            ))}
          </div>
          {summary ? <p className={cn('text-muted-foreground', hero ? 'text-sm leading-relaxed' : 'line-clamp-2 text-xs')}>{summary}</p> : null}
        </div>
      </div>
      {children ? <div className="p-2">{children}</div> : null}
    </section>
  )
}

/** 名片下方的可点击建议卡（开场白 / 快捷动作）：按压 0.96 缩放，禁用时给原因 */
export function PersonaPromptCard({ title, hint, disabled, disabledReason, onPick, icon, testId }: { title: string; hint?: string; disabled?: boolean; disabledReason?: string; onPick: () => void; icon?: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      onClick={onPick}
      className={cn(
        'group flex min-h-11 w-full cursor-pointer items-start gap-2 rounded-md border border-hairline bg-surface-sunken px-3 py-2 text-left text-sm hover:bg-bot-soft/60 active:scale-[0.96] disabled:active:scale-100 motion-reduce:active:scale-100',
        TRANSITION_FAST,
        FOCUS_RING,
        DISABLED_STATE,
      )}
    >
      {icon ? <span aria-hidden="true" className="mt-0.5 shrink-0 text-bot">{icon}</span> : null}
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-foreground">{title}</span>
        {hint ? <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span> : null}
      </span>
    </button>
  )
}
