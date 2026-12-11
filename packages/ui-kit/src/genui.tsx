import * as React from 'react'
import { ClipboardListIcon, FilePenLineIcon, LightbulbIcon, ListChecksIcon, LockIcon, PackageIcon, ReceiptIcon, ScaleIcon, SlidersHorizontalIcon, CheckIcon } from 'lucide-react'
import { LOCKED_PREVIEW, budgetReceiptLabel, formatUnits, type GenUiBlock } from '@pa/contracts'
import { Badge, Button, DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { Select } from './select'

/**
 * GenUI 白名单渲染器：8 种受控卡片 + 一种折叠的“未识别”安全卡。
 * 所有文本都是文本节点（不使用 dangerouslySetInnerHTML）；金额未知一律显示“未知”，绝不显示 0；
 * 锁屏时只给 redacted_preview；写类动作只通过回调交给宿主（宿主负责 Tier 2 审批）。
 */
export interface GenUiCardState {
  /** decision_matrix 已裁决；nudge 已保存 / 已忽略；表单已提交 */
  status?: 'ruled' | 'saved' | 'dismissed' | 'submitted'
  chosen?: string
  claimed?: Record<string, string>
}
export interface GenUiRendererProps {
  blocks: GenUiBlock[]
  locked?: boolean
  /** 按 block_id 记录的本地卡片状态 */
  cardState?: Record<string, GenUiCardState | undefined>
  onRule?: (blockId: string, optionId: string) => void
  onClaimQuest?: (blockId: string, questId: string) => void
  onSubmitForm?: (blockId: string, values: Record<string, string>) => void
  onOpenDiff?: (blockId: string, targetRef: string) => void
  onSaveNudge?: (blockId: string, ruleText: string) => void
  onDismissNudge?: (blockId: string) => void
  /** budget_receipt 含未知金额时唯一允许的动作 */
  onReconcile?: (blockId: string) => void
  className?: string
}

export const GENUI_TYPE_LABEL: Record<GenUiBlock['type'], string> = {
  decision_matrix: '待你裁决',
  quest_plan: '任务拆解',
  param_form: '参数表单',
  diff_proposal: '修改建议',
  budget_receipt: '花费回执',
  standup_digest: '站会',
  ecosystem_artifact: '生态产物',
  preference_nudge: '偏好提示',
  unsupported: '未识别',
}

const TYPE_ICON: Record<GenUiBlock['type'], React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>> = {
  decision_matrix: ScaleIcon,
  quest_plan: ListChecksIcon,
  param_form: SlidersHorizontalIcon,
  diff_proposal: FilePenLineIcon,
  budget_receipt: ReceiptIcon,
  standup_digest: ClipboardListIcon,
  ecosystem_artifact: PackageIcon,
  preference_nudge: LightbulbIcon,
  unsupported: LockIcon,
}

const field = `h-8 w-full rounded-md border border-hairline bg-surface-sunken px-2 text-xs text-foreground ${TRANSITION_FAST} ${HOVER_SURFACE} ${FOCUS_RING} ${DISABLED_STATE}`

/**
 * 八张卡共用一套骨架：页眉（图标 + 标题 + 类型 + 状态）/ 正文 / 页脚（提示在左，动作在右）。
 * 用容器查询（@container）让同一张卡在 320px 的群聊栏和 640px 的主区都排得下。
 * subtle：偏好提示这类“顺手一提”的卡，虚线描边、没有页眉分隔线，不抢决策卡的注意力。
 */
function Shell({ block, status, footer, hint, subtle, children }: { block: GenUiBlock; status?: React.ReactNode; footer?: React.ReactNode; hint?: React.ReactNode; subtle?: boolean; children?: React.ReactNode }) {
  const headingId = `genui-h-${block.block_id}`
  const Icon = TYPE_ICON[block.type]
  const typeLabel = GENUI_TYPE_LABEL[block.type]
  const hasFooter = Boolean(footer) || Boolean(hint)
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`genui-${block.type}`}
      data-block-id={block.block_id}
      className={cn('@container flex flex-col overflow-hidden rounded-lg border', subtle ? 'border-dashed border-hairline bg-muted/30' : 'border-hairline bg-card')}
    >
      <header className={cn('flex items-center gap-2.5 px-3 py-2.5', !subtle && 'border-b border-hairline')}>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h4 id={headingId} className="truncate text-xs font-semibold text-foreground">
            {block.title || typeLabel}
          </h4>
          {block.title && block.title !== typeLabel ? <p className="truncate text-[11px] text-muted-foreground">{typeLabel}</p> : null}
        </div>
        {status}
      </header>
      <div className={cn('flex flex-col gap-2.5 px-3', subtle ? 'pb-2.5' : 'py-2.5')}>{children}</div>
      {hasFooter ? (
        <footer className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2', !subtle && 'border-t border-hairline bg-muted/25')}>
          <div className="min-w-0 flex-1 text-[11px] leading-snug text-muted-foreground">{hint}</div>
          {footer ? <div className="flex shrink-0 items-center gap-1.5">{footer}</div> : null}
        </footer>
      ) : null}
    </section>
  )
}

/** 金额：已知用等宽数字右对齐；未知是一枚虚线小标，不是 0，也不是空白 */
function Units({ value, className }: { value: number | null | undefined; className?: string }) {
  if (value === null || value === undefined) {
    return (
      <span className={cn('inline-flex items-center rounded-md border border-dashed border-border bg-muted/50 px-1.5 py-px text-[11px] font-medium text-muted-foreground', className)} title="金额未知：先对账，不要当作 0" data-unknown="true">
        {formatUnits(null)}
      </span>
    )
  }
  return <span className={cn('tabular-nums font-semibold text-foreground', className)}>{formatUnits(value)}</span>
}

function LockedCard({ block }: { block: GenUiBlock }) {
  return (
    <section data-testid="genui-locked" data-block-id={block.block_id} className="flex items-center gap-2.5 rounded-lg border border-hairline bg-muted/50 px-3 py-2.5 text-xs text-muted-foreground">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted">
        <LockIcon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
      <span>{GENUI_TYPE_LABEL[block.type]} · {LOCKED_PREVIEW}</span>
    </section>
  )
}

const CELL = 'px-2.5 py-2 align-top @max-md:block @max-md:px-0 @max-md:py-0'
function DecisionMatrix({ block, state, onRule }: { block: Extract<GenUiBlock, { type: 'decision_matrix' }>; state?: GenUiCardState; onRule?: GenUiRendererProps['onRule'] }) {
  const [pick, setPick] = React.useState<string>(block.recommended_option_id ?? '')
  const ruled = state?.status === 'ruled'
  const chosen = block.options.find((o) => o.option_id === (state?.chosen ?? pick))
  const name = `rule-${block.block_id}`
  if (ruled) {
    return (
      <Shell block={block} status={<Badge tone="success">已裁决</Badge>}>
        <p className="flex items-center gap-1.5 text-xs text-foreground" data-testid="ruling-summary">
          <CheckIcon className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
          已选择：{chosen?.label ?? '（选项已过期）'}
        </p>
      </Shell>
    )
  }
  const recommended = block.options.find((o) => o.option_id === block.recommended_option_id)
  return (
    <Shell
      block={block}
      status={<Badge tone="warning">待裁决</Badge>}
      hint={recommended ? `已预选推荐项「${recommended.label}」，可以改选。` : '选一个再裁决。'}
      footer={
        <Button size="sm" variant="primary" disabled={!pick || !onRule} onClick={() => pick && onRule?.(block.block_id, pick)} data-testid="ruling-submit">
          裁决
        </Button>
      }
    >
      <div role="radiogroup" aria-label={`${block.title || '裁决'}选项`} className="-mx-1 overflow-hidden">
        <table role="table" className="w-full border-separate border-spacing-0 text-xs @max-md:block">
          <thead role="rowgroup" className="@max-md:sr-only">
            <tr role="row" className="text-left text-[11px] font-medium text-muted-foreground">
              <th role="columnheader" scope="col" className="px-2.5 pb-1.5 font-medium">选项</th>
              <th role="columnheader" scope="col" className="px-2.5 pb-1.5 font-medium">利</th>
              <th role="columnheader" scope="col" className="px-2.5 pb-1.5 font-medium">弊</th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="@max-md:flex @max-md:flex-col @max-md:gap-1.5">
            {block.options.map((o) => {
              const on = pick === o.option_id
              return (
                <tr role="row" key={o.option_id} onClick={() => setPick(o.option_id)} data-selected={on || undefined} className={cn('cursor-pointer @max-md:block @max-md:rounded-md @max-md:border @max-md:border-hairline @max-md:p-2', TRANSITION_FAST, on ? 'bg-selected' : 'hover:bg-muted/50')}>
                  <td role="cell" className={cn(CELL, 'rounded-l-md')}>
                    <label className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1">
                      <input type="radio" name={name} value={o.option_id} checked={on} onChange={() => setPick(o.option_id)} data-testid={`ruling-option-${o.option_id}`} className="h-3.5 w-3.5 shrink-0 accent-primary" />
                      <span className="min-w-0 flex-1 font-medium text-foreground">{o.label}</span>
                      {block.recommended_option_id === o.option_id ? <Badge tone="info">推荐</Badge> : null}
                      <span className="flex basis-full items-center gap-1.5 pl-[22px] text-[11px] text-muted-foreground">
                        花费 <Units value={o.cost_units} />
                      </span>
                    </label>
                  </td>
                  <td role="cell" className={cn(CELL, 'text-muted-foreground @max-md:mt-0.5 @max-md:pl-5')}>
                    <span className="hidden text-foreground/70 @max-md:mr-1.5 @max-md:inline">利</span>
                    {o.pros.length ? o.pros.join('、') : <span aria-label="无">—</span>}
                  </td>
                  <td role="cell" className={cn(CELL, 'rounded-r-md text-muted-foreground @max-md:mt-0.5 @max-md:pl-5')}>
                    <span className="hidden text-foreground/70 @max-md:mr-1.5 @max-md:inline">弊</span>
                    {o.cons.length ? o.cons.join('、') : <span aria-label="无">—</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Shell>
  )
}

function QuestPlan({ block, state, onClaim }: { block: Extract<GenUiBlock, { type: 'quest_plan' }>; state?: GenUiCardState; onClaim?: GenUiRendererProps['onClaimQuest'] }) {
  const titleOf = (id: string) => block.quests.find((x) => x.quest_id === id)?.title ?? id
  const doneCount = block.quests.filter((q) => q.state === 'done').length
  return (
    <Shell block={block} status={<Badge tone="neutral">{doneCount}/{block.quests.length} 完成</Badge>}>
      <ol className="-mx-3 flex flex-col divide-y divide-hairline">
        {block.quests.map((q, i) => {
          const claimedBy = state?.claimed?.[q.quest_id] ?? q.claimed_by
          const claimed = Boolean(claimedBy) || q.state !== 'open'
          return (
            <li key={q.quest_id} className="flex items-start gap-2.5 px-3 py-2 text-xs" data-testid={`quest-step-${q.quest_id}`}>
              <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium tabular-nums text-muted-foreground" aria-hidden="true">{i + 1}</span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-foreground">{q.title}</span>
                {q.depends_on.length ? (
                  <ul className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground" aria-label="依赖">
                    <li aria-hidden="true">依赖</li>
                    {q.depends_on.map((d) => (
                      <li key={d} title={d} className="max-w-full truncate rounded-md border border-border bg-muted/50 px-1.5 py-px text-foreground/80">{titleOf(d)}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge tone={q.state === 'done' ? 'success' : claimed ? 'info' : 'neutral'}>{q.state === 'done' ? '已完成' : claimed ? `已认领${claimedBy ? ` · ${claimedBy}` : ''}` : '未认领'}</Badge>
                {!claimed && onClaim ? (
                  <Button size="sm" variant="secondary" onClick={() => onClaim(block.block_id, q.quest_id)} data-testid={`quest-claim-${q.quest_id}`}>
                    认领
                  </Button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ol>
    </Shell>
  )
}

function ParamForm({ block, state, onSubmit }: { block: Extract<GenUiBlock, { type: 'param_form' }>; state?: GenUiCardState; onSubmit?: GenUiRendererProps['onSubmitForm'] }) {
  const [values, setValues] = React.useState<Record<string, string>>({})
  const [touched, setTouched] = React.useState(false)
  const missing = block.fields.filter((f) => f.required && !(values[f.key] ?? '').trim())
  const submitted = state?.status === 'submitted'
  const idBase = `pf-${block.block_id}`
  const formId = `${idBase}-form`
  return (
    <Shell
      block={block}
      status={<Badge tone={submitted ? 'success' : 'neutral'}>{submitted ? '已提交' : touched && missing.length ? '待补全' : '填写中'}</Badge>}
      hint={touched && missing.length ? `还差 ${missing.length} 项必填。` : block.fields.some((f) => f.required) ? '标“必填”的项填完才能提交。' : undefined}
      footer={
        <Button type="submit" form={formId} size="sm" variant="primary" disabled={submitted || !onSubmit} data-testid="param-form-submit">
          {block.submit_label}
        </Button>
      }
    >
      <form
        id={formId}
        className="grid gap-x-3 gap-y-2.5 @md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault()
          setTouched(true)
          if (missing.length || submitted) return
          onSubmit?.(block.block_id, values)
        }}
      >
        {block.fields.map((f) => {
          const id = `${idBase}-${f.key}`
          const invalid = touched && f.required && !(values[f.key] ?? '').trim()
          const toggle = f.kind === 'toggle'
          return (
            <div key={f.key} className={cn('flex gap-1 text-xs', toggle ? 'items-center justify-between rounded-md bg-muted/40 px-2.5 py-1.5 @md:col-span-2' : 'flex-col')}>
              <label htmlFor={id} className="font-medium text-foreground">
                {f.label}
                {f.required ? <span className="font-normal text-muted-foreground">（必填）</span> : null}
              </label>
              {f.kind === 'select' ? (
                <Select id={id} variant="field" value={values[f.key] ?? ''} disabled={submitted} aria-invalid={invalid || undefined} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} className="w-full">
                  <option value="">请选择</option>
                  {f.options.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </Select>
              ) : toggle ? (
                <input id={id} type="checkbox" checked={values[f.key] === 'true'} disabled={submitted} onChange={(e) => setValues({ ...values, [f.key]: e.target.checked ? 'true' : '' })} className="h-4 w-4 accent-primary" />
              ) : (
                <input id={id} type={f.kind === 'number' ? 'number' : 'text'} inputMode={f.kind === 'number' ? 'decimal' : undefined} value={values[f.key] ?? ''} disabled={submitted} aria-invalid={invalid || undefined} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} className={cn(field, invalid && 'border-destructive')} />
              )}
              {invalid ? <span role="alert" className="text-[11px] text-destructive">这一项必填</span> : null}
            </div>
          )
        })}
      </form>
    </Shell>
  )
}

const HUNK_SEG = { accepted: 'bg-success', rejected: 'bg-destructive/70', pending: 'bg-info/60' } as const
function DiffProposal({ block, onOpen }: { block: Extract<GenUiBlock, { type: 'diff_proposal' }>; onOpen?: GenUiRendererProps['onOpenDiff'] }) {
  const pending = block.hunks.filter((h) => h.status === 'pending').length
  const accepted = block.hunks.filter((h) => h.status === 'accepted').length
  const rejected = block.hunks.filter((h) => h.status === 'rejected').length
  const label = block.hunks.length === 0 ? '无改动' : pending === block.hunks.length ? '已提出' : pending === 0 ? (accepted === 0 ? '已拒绝' : '已应用') : '部分应用'
  return (
    <Shell
      block={block}
      status={<Badge tone={pending ? 'info' : 'neutral'}>{label}</Badge>}
      hint={`基于第 ${block.revision} 版`}
      footer={
        <Button size="sm" variant="secondary" disabled={!onOpen} onClick={() => onOpen?.(block.block_id, block.target_ref)} data-testid="diff-open">
          在画布中逐处审阅
        </Button>
      }
    >
      {block.hunks.length ? (
        <div className="flex gap-0.5" aria-hidden="true">
          {block.hunks.map((h) => (
            <span key={h.hunk_id} className={cn('h-1.5 min-w-3 flex-1 rounded-sm', HUNK_SEG[h.status])} />
          ))}
        </div>
      ) : null}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
        <span className="font-medium text-foreground">共 {block.hunks.length} 处</span>
        <span>待定 {pending}</span>
        <span>接受 {accepted}</span>
        <span>拒绝 {rejected}</span>
      </p>
    </Shell>
  )
}

function BudgetReceipt({ block, onReconcile }: { block: Extract<GenUiBlock, { type: 'budget_receipt' }>; onReconcile?: GenUiRendererProps['onReconcile'] }) {
  const hasUnknown = block.verified_units === null || block.pending_units === null || block.estimated_units === null
  const needsReconcile = block.status !== 'estimated' && hasUnknown
  const cells: Array<[string, number | null]> = [['预估', block.estimated_units], ['已核实', block.verified_units], ['待结算', block.pending_units]]
  return (
    <Shell
      block={block}
      status={<Badge tone={block.status === 'verified' ? 'success' : 'warning'}>{block.status === 'verified' ? '已核实' : block.status === 'estimated' ? '仅估算' : '待核实'}</Badge>}
      hint={needsReconcile ? '有金额结果未知，先对账，不要当作 0。' : undefined}
      footer={
        needsReconcile ? (
          <Button size="sm" variant="secondary" disabled={!onReconcile} onClick={() => onReconcile?.(block.block_id)} data-testid="budget-reconcile">
            对账
          </Button>
        ) : undefined
      }
    >
      <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-md border border-hairline bg-border" data-testid="budget-line" title={budgetReceiptLabel(block)}>
        {cells.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-1 bg-card px-2.5 py-2">
            <dt className="text-[11px] text-muted-foreground">{k}</dt>
            <dd className="m-0 flex h-5 items-center text-sm"><Units value={v} /></dd>
          </div>
        ))}
      </dl>
    </Shell>
  )
}

function Lines({ label, items }: { label: string; items: string[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-1 text-xs @md:px-3 @md:first:pl-0 @md:last:pr-0">
      <h5 className="flex items-center gap-1.5 font-medium text-foreground">
        {label}
        <span className="rounded-sm bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{items.length}</span>
      </h5>
      {items.length ? (
        <ul className="flex flex-col gap-0.5 text-muted-foreground">
          {items.map((t, i) => (
            <li key={i} className="flex gap-1.5"><span aria-hidden="true" className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" />{t}</li>
          ))}
        </ul>
      ) : (
        <span className="text-muted-foreground" aria-label="无">—</span>
      )}
    </section>
  )
}

const OWNER_LABEL: Record<string, string> = { pinax: 'Pinax', drivebridge: 'DriveBridge', eikona: 'Eikona', scaena: 'Scaena', sonora: 'Sonora', auctra: 'Auctra', manju: 'Manju', unknown: '未知来源' }

function renderBlock(block: GenUiBlock, p: GenUiRendererProps): React.ReactNode {
  const state = p.cardState?.[block.block_id]
  switch (block.type) {
    case 'decision_matrix':
      return <DecisionMatrix block={block} state={state} onRule={p.onRule} />
    case 'quest_plan':
      return <QuestPlan block={block} state={state} onClaim={p.onClaimQuest} />
    case 'param_form':
      return <ParamForm block={block} state={state} onSubmit={p.onSubmitForm} />
    case 'diff_proposal':
      return <DiffProposal block={block} onOpen={p.onOpenDiff} />
    case 'budget_receipt':
      return <BudgetReceipt block={block} onReconcile={p.onReconcile} />
    case 'standup_digest':
      return (
        <Shell block={block}>
          <div className="grid gap-3 @md:grid-cols-3 @md:gap-0 @md:divide-x @md:divide-hairline">
            <Lines label="昨日完成" items={block.done} />
            <Lines label="进行中" items={block.in_progress} />
            <Lines label="阻塞" items={block.blocked} />
          </div>
        </Shell>
      )
    case 'ecosystem_artifact':
      return (
        <Shell block={block} status={<Badge tone="neutral">只读</Badge>}>
          <p className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <Badge tone="neutral" className="shrink-0">{OWNER_LABEL[block.owner] ?? '未知来源'}</Badge>
            <span className="min-w-0 truncate font-mono" title={block.artifact_ref}>{block.artifact_ref}</span>
          </p>
          {block.preview_text ? <p className="rounded-md bg-muted/50 px-2.5 py-2 text-xs leading-relaxed text-foreground">{block.preview_text}</p> : null}
        </Shell>
      )
    case 'preference_nudge': {
      const done = state?.status === 'saved' || state?.status === 'dismissed'
      return (
        <Shell
          block={block}
          subtle
          status={<Badge tone={state?.status === 'saved' ? 'success' : 'neutral'}>{state?.status === 'saved' ? '已保存' : state?.status === 'dismissed' ? '已忽略' : '建议'}</Badge>}
          footer={
            !done ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => p.onDismissNudge?.(block.block_id)} disabled={!p.onDismissNudge} data-testid="nudge-dismiss">
                  忽略
                </Button>
                <Button size="sm" variant="secondary" onClick={() => p.onSaveNudge?.(block.block_id, block.rule_text)} disabled={!p.onSaveNudge} data-testid="nudge-save">
                  记住
                </Button>
              </>
            ) : undefined
          }
        >
          <p className="text-xs leading-relaxed text-foreground" data-testid="nudge-text">建议规则：{block.rule_text}</p>
        </Shell>
      )
    }
    default:
      return (
        <details data-testid="genui-unsupported" data-block-id={block.block_id} className="rounded-lg border border-hairline bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
          <summary className="cursor-pointer text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">未识别的卡片</summary>
          <p className="mt-1.5">这张卡片的类型当前客户端不认识，内容不会展开显示。</p>
        </details>
      )
  }
}

export function GenUiRenderer(props: GenUiRendererProps) {
  const { blocks, locked, className } = props
  if (!blocks.length) return null
  return (
    <div className={cn('flex flex-col gap-2', className)} data-testid="genui-list">
      {blocks.map((b) => (
        <React.Fragment key={b.block_id}>{locked ? <LockedCard block={b} /> : renderBlock(b, props)}</React.Fragment>
      ))}
    </div>
  )
}
