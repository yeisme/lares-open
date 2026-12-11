/**
 * Social WorkOS v2 mobile surfaces (390px, touch targets >= 44px, no page-level horizontal overflow).
 *
 * Props-driven: the host app owns data fetching (BFF) and passes `locked`; when locked every
 * non-public text collapses to its `redacted_preview` and rulings/dispatch are disabled.
 * Only semantic Tailwind utility class names are used (no hex colors, no CSS files).
 */
import { useState } from 'react'
import {
  LOCKED_PREVIEW,
  formatUnits,
  redactBrief,
  type BrowserTakeoverView,
  type GenUiBlock,
  type OrgSpace,
  type RhythmBrief,
  type TemporalFactView,
} from '@pa/contracts'
import { NeedsYouRow, mobileLabels, sortNeedsYou, type NeedsYouItem } from './MobileCompanionApp'

export type RulingBlock = Extract<GenUiBlock, { type: 'decision_matrix' }>

const card = 'flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-foreground'
const primary = 'min-h-11 rounded-xl bg-primary px-4 py-2 text-center text-sm font-semibold text-primary-foreground disabled:opacity-50'
const secondary = 'min-h-11 rounded-xl border border-border bg-card px-4 py-2 text-center text-sm font-medium text-foreground disabled:opacity-50'
const badge = 'inline-flex self-start items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground'

const REASON_LABEL: Record<RulingBlock['reason'], string> = {
  turn_cap: '自动轮次已到上限',
  disagreement: '成员意见分歧',
  over_authority: '超出成员权限',
  user: '你发起的裁决',
}

/** 底部抽屉空间切换器 */
export function SpaceSwitcher({
  spaces,
  activeSpaceRef,
  onSelect,
}: {
  spaces: readonly OrgSpace[]
  activeSpaceRef?: string
  onSelect: (spaceRef: string) => void
}) {
  const [open, setOpen] = useState(false)
  const active = spaces.find((s) => s.space_ref === activeSpaceRef) ?? spaces[0]
  return (
    <div data-testid="space-switcher">
      <button
        type="button"
        className={`${secondary} flex w-full items-center justify-between`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        disabled={spaces.length === 0}
      >
        <span className="truncate">{active ? active.name : '暂无空间'}</span>
        <span className="shrink-0 pl-3 text-xs text-muted-foreground">切换空间</span>
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-foreground/30" data-testid="space-drawer">
          <div role="dialog" aria-modal="true" aria-label="选择空间" className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto rounded-t-2xl border border-border bg-card p-4 pb-6">
            <h2 className="text-base font-semibold">选择空间</h2>
            <ul className="flex flex-col gap-2">
              {spaces.map((s) => (
                <li key={s.space_ref}>
                  <button
                    type="button"
                    className={`${s.space_ref === active?.space_ref ? primary : secondary} flex w-full items-center justify-between`}
                    aria-current={s.space_ref === active?.space_ref ? 'true' : undefined}
                    data-testid={`space-${s.space_ref}`}
                    onClick={() => {
                      onSelect(s.space_ref)
                      setOpen(false)
                    }}
                  >
                    <span className="truncate">{s.name}</span>
                    <span className="shrink-0 pl-3 text-xs opacity-80">{s.roster.length} 位成员</span>
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className={secondary} onClick={() => setOpen(false)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** 群聊裁决卡：decision_matrix 一键裁决 */
export function GroupRulingCard({
  block,
  locked = false,
  onRule,
}: {
  block: RulingBlock
  locked?: boolean
  onRule?: (blockId: string, optionId: string) => void
}) {
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  return (
    <section className={card} aria-label="群聊裁决" data-testid={`ruling-${block.block_id}`} data-locked={locked ? 'true' : 'false'}>
      <div className="flex items-center justify-between gap-2">
        <span className={badge}>{REASON_LABEL[block.reason]}</span>
        {chosen ? <span className={badge}>已裁决</span> : null}
      </div>
      <h3 className="text-sm font-semibold">{locked ? LOCKED_PREVIEW : block.title}</h3>
      {locked ? (
        <p className="text-xs text-muted-foreground">设备已锁定，解锁后才能裁决。</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {block.options.map((o) => (
            <li key={o.option_id} className="flex flex-col gap-1.5 rounded-xl bg-muted p-2">
              <button
                type="button"
                className={o.option_id === block.recommended_option_id ? primary : secondary}
                disabled={Boolean(chosen)}
                data-testid={`ruling-option-${o.option_id}`}
                onClick={() => {
                  setChosen(o.option_id)
                  onRule?.(block.block_id, o.option_id)
                }}
              >
                {o.label}
                {o.option_id === block.recommended_option_id ? '（推荐）' : ''}
              </button>
              <p className="px-1 text-xs leading-relaxed text-muted-foreground">
                {o.pros.length ? `优：${o.pros.join('、')}` : ''}
                {o.pros.length && o.cons.length ? ' · ' : ''}
                {o.cons.length ? `劣：${o.cons.join('、')}` : ''}
              </p>
              <p className="px-1 text-xs text-muted-foreground">预估花费：{formatUnits(o.cost_units)}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const BRIEF_KIND_LABEL = { needs_you: '待你决定', done: '已完成', plan: '今日计划', note: '备注' } as const

/** 晨报卡：每日首次打开，支持批量派发 */
export function MorningBriefCard({
  brief,
  locked = false,
  onDispatch,
}: {
  brief: RhythmBrief
  locked?: boolean
  onDispatch?: (itemIds: string[]) => void
}) {
  const view = redactBrief(brief, locked)
  const plans = view.items.filter((i) => i.kind === 'plan')
  return (
    <section className={card} aria-label={brief.kind === 'morning' ? '今日晨报' : '昨日小记'} data-testid="morning-brief" data-locked={locked ? 'true' : 'false'}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{brief.kind === 'morning' ? '今日晨报' : '昨日小记'}</h3>
        <span className="text-xs text-muted-foreground">{brief.date}</span>
      </div>
      {view.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">暂无条目。</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {view.items.map((it) => (
            <li key={it.item_id} className="flex flex-col items-start gap-1 rounded-xl bg-muted px-3 py-2" data-kind={it.kind}>
              <span className={badge}>{BRIEF_KIND_LABEL[it.kind]}</span>
              <p className="break-words text-sm">{it.text}</p>
            </li>
          ))}
        </ul>
      )}
      {view.sparks.length > 0 ? (
        <ul className="flex flex-col gap-1" data-testid="brief-sparks">
          {view.sparks.map((s) => (
            <li key={s.spark_id} className="break-words text-xs text-muted-foreground">
              灵感：{s.text}
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        className={primary}
        disabled={locked || plans.length === 0}
        data-testid="brief-dispatch"
        onClick={() => onDispatch?.(plans.map((p) => p.item_id))}
      >
        批量派发今日计划（{plans.length}）
      </button>
    </section>
  )
}

export interface SocialMobileHomeProps {
  spaces: readonly OrgSpace[]
  activeSpaceRef?: string
  brief?: RhythmBrief
  rulings?: readonly RulingBlock[]
  contestedFacts?: readonly TemporalFactView[]
  pendingTakeovers?: readonly BrowserTakeoverView[]
  needsYou?: readonly NeedsYouItem[]
  locked?: boolean
  onSelectSpace: (spaceRef: string) => void
  onRule?: (blockId: string, optionId: string) => void
  onResolveFact?: (factRef: string, decision: 'keep' | 'discard') => void
  onResumeTakeover?: (takeoverRef: string) => void
  onDispatch?: (itemIds: string[]) => void
  onOpenItem?: (item: NeedsYouItem) => void
  onReconcile?: (item: NeedsYouItem) => void
}

/** 手机端时序冲突事实一键裁决卡（390px 安全触控 >= 44px） */
export function ContestedFactMobileCard({
  fact,
  locked = false,
  onResolve,
}: {
  fact: TemporalFactView
  locked?: boolean
  onResolve?: (factRef: string, decision: 'keep' | 'discard') => void
}) {
  return (
    <section className={card} aria-label="记忆冲突裁决" data-testid={`mobile-contested-${fact.fact_ref}`}>
      <div className="flex items-center justify-between gap-2">
        <span className={badge}>时序冲突 · {fact.topic}</span>
      </div>
      <p className="text-sm font-medium">{locked ? LOCKED_PREVIEW : fact.text}</p>
      {locked ? (
        <p className="text-xs text-muted-foreground">设备已锁定，解锁后才能裁决冲突事实。</p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            className={primary}
            data-testid={`mobile-keep-${fact.fact_ref}`}
            onClick={() => onResolve?.(fact.fact_ref, 'keep')}
          >
            采纳
          </button>
          <button
            type="button"
            className={secondary}
            data-testid={`mobile-discard-${fact.fact_ref}`}
            onClick={() => onResolve?.(fact.fact_ref, 'discard')}
          >
            废弃
          </button>
        </div>
      )}
    </section>
  )
}

/** 手机端浏览器人工接管恢复横幅 */
export function BrowserTakeoverMobileCard({
  takeover,
  locked = false,
  onResume,
}: {
  takeover: BrowserTakeoverView
  locked?: boolean
  onResume?: (takeoverRef: string) => void
}) {
  return (
    <section className={card} aria-label="浏览器接管提醒" data-testid={`mobile-takeover-${takeover.takeover_ref}`}>
      <span className={badge}>浏览器等待验证{takeover.domain ? ` · ${takeover.domain}` : ''}</span>
      <p className="text-sm font-medium">{locked ? LOCKED_PREVIEW : (takeover.note ?? `需在桌面端完成 ${takeover.reason} 验证`)}</p>
      <button
        type="button"
        className={primary}
        disabled={locked}
        data-testid={`mobile-resume-${takeover.takeover_ref}`}
        onClick={() => onResume?.(takeover.takeover_ref)}
      >
        已完成验证，恢复控制
      </button>
    </section>
  )
}

/** 手机社交工作台首页：空间切换 + 晨报 + 裁决 + V3 冲突/接管 + Needs You */
export function SocialMobileHome(props: SocialMobileHomeProps) {
  const { spaces, activeSpaceRef, brief, rulings = [], contestedFacts = [], pendingTakeovers = [], needsYou = [], locked = false } = props
  const t = mobileLabels('zh')
  const ordered = sortNeedsYou(needsYou)
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 bg-background p-4 text-foreground" data-testid="social-mobile-home">
      <SpaceSwitcher spaces={spaces} activeSpaceRef={activeSpaceRef} onSelect={props.onSelectSpace} />
      {brief ? <MorningBriefCard brief={brief} locked={locked} onDispatch={props.onDispatch} /> : null}
      {pendingTakeovers.map((tko) => (
        <BrowserTakeoverMobileCard key={tko.takeover_ref} takeover={tko} locked={locked} onResume={props.onResumeTakeover} />
      ))}
      {contestedFacts.map((f) => (
        <ContestedFactMobileCard key={f.fact_ref} fact={f} locked={locked} onResolve={props.onResolveFact} />
      ))}
      {rulings.map((b) => (
        <GroupRulingCard key={b.block_id} block={b} locked={locked} onRule={props.onRule} />
      ))}
      <section className="flex flex-col gap-2" aria-label={t('needsYou')}>
        <h2 className="text-base font-semibold">
          {t('needsYou')}（{ordered.length}）
        </h2>
        {ordered.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('needsYouEmpty')}</p>
        ) : (
          <ol className="flex flex-col gap-2" data-testid="social-needs-you-list">
            {ordered.map((item) => (
              <NeedsYouRow
                key={item.item_id}
                item={locked ? { ...item, title: LOCKED_PREVIEW } : item}
                t={t}
                locked={locked}
                onOpen={(i) => props.onOpenItem?.(i)}
                onReconcile={(i) => props.onReconcile?.(i)}
              />
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
