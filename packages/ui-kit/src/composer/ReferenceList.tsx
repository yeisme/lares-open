import * as React from 'react'
import { CheckIcon, FileTextIcon, ShieldAlertIcon, UsersIcon } from 'lucide-react'
import { cn } from '../primitives'
import { BotAvatar } from '../bots'
import { CommandGlyph, MentionGlyph, TodoHashGlyph } from '../icons/composer'
import { REF_VOCAB } from '../vocab'
import type { ComposerMention, PickerGroup, PickerMenu, PickerRow } from './types'

/**
 * 引用列表：`@` 菜单、「+」引用面板、会话目标选择、任务负责人共用的一列。
 * 分组标题吸顶；每行左侧是头像 / 缩略图 / 类型图标，右侧名字（命中高亮）+ 说明 + 标签。
 * 键盘由外壳负责（输入框 aria-activedescendant 指向这里的 option id）。
 */
export interface ReferenceListProps {
  id: string
  groups: PickerGroup<PickerRow>[]
  activeIndex: number
  onPick: (row: PickerRow, e: React.MouseEvent) => void
  onHover: (index: number) => void
  /** 命中高亮用的筛选词（已去掉范围前缀） */
  query?: string
  testId?: string
  /** 行左侧自定义（例如资产缩略图）；返回 undefined 用默认图标 */
  renderLeading?: (row: PickerRow) => React.ReactNode | undefined
  /** 多选：已勾选的行 key；给了才画勾选框 */
  selected?: ReadonlySet<string>
  /** 已在芯片条里 / 不可选的行 key：显示「已附带」并置灰 */
  disabledKeys?: ReadonlySet<string>
  disabledHint?: string
  /** listbox 的可访问名 */
  label?: string
  role?: 'listbox' | 'radiogroup'
  /** radiogroup：当前选中的行 key（不给按高亮行） */
  checkedKey?: string
  /** 行右侧追加（例如 Bot 状态徽标） */
  renderTrailing?: (row: PickerRow) => React.ReactNode
}

/** 提及候选 → 列表行：`@` 菜单与「+」面板同一套映射（key、标签、说明） */
export function mentionPickerGroups(menu: PickerMenu<ComposerMention>): PickerGroup<PickerRow>[] {
  return menu.groups.map((g) => ({
    id: g.id,
    label: g.label,
    items: g.items.map((m) => ({ key: `${m.kind}:${m.ref}`, label: m.label, detail: m.detail, tag: REF_VOCAB.kind[m.kind], mention: m })),
  }))
}

export const optionId = (id: string, index: number) => `${id}-opt-${index}`

/**
 * 命中位置（纯函数）：先找连续子串；找不到再按顺序跳字匹配（rvw → review），
 * 与 matchRank 的模糊档对应。都不中返回空数组。
 */
export function matchIndices(text: string, query?: string): number[] {
  const q = query?.trim().toLowerCase()
  if (!q) return []
  const t = text.toLowerCase()
  const i = t.indexOf(q)
  if (i >= 0) return Array.from({ length: q.length }, (_, k) => i + k)
  if (q.length < 2) return []
  const out: number[] = []
  for (let k = 0; k < t.length && out.length < q.length; k++) if (t[k] === q[out.length]) out.push(k)
  return out.length === q.length ? out : []
}

/** 名字里命中筛选词的字加强显示（子串整段标，模糊逐字标） */
export function Highlight({ text, query }: { text: string; query?: string }) {
  const hits = matchIndices(text, query)
  if (hits.length === 0) return <>{text}</>
  const set = new Set(hits)
  const out: React.ReactNode[] = []
  let k = 0
  while (k < text.length) {
    const on = set.has(k)
    let e = k
    while (e < text.length && set.has(e) === on) e++
    const part = text.slice(k, e)
    out.push(on ? <mark key={k} className="rounded-sm bg-primary/12 text-primary">{part}</mark> : <React.Fragment key={k}>{part}</React.Fragment>)
    k = e
  }
  return <>{out}</>
}

/** 每行左侧的默认图标：Bot 画头像，其余是类型图标方块 */
export function ReferenceLeading({ row }: { row: PickerRow }) {
  const kind = row.mention?.kind
  if (kind === 'bot') return <BotAvatar hue={row.mention?.hue} name={row.label} size="sm" decorative />
  const cls = 'h-4 w-4'
  const icon = row.glyph ? (
    row.glyph
  ) : row.command ? (
    row.danger ? <ShieldAlertIcon className={cls} aria-hidden="true" /> : <CommandGlyph className={cls} aria-hidden="true" />
  ) : kind === 'team' ? (
    <UsersIcon className={cls} aria-hidden="true" />
  ) : kind === 'todo' ? (
    <TodoHashGlyph className={cls} aria-hidden="true" />
  ) : kind === 'artifact' ? (
    <FileTextIcon className={cls} aria-hidden="true" />
  ) : (
    <MentionGlyph className={cls} aria-hidden="true" />
  )
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid h-7 w-7 shrink-0 place-items-center rounded-lg',
        row.danger ? 'bg-destructive/12 text-destructive' : row.mention ? 'bg-primary/10 text-primary' : 'bg-foreground/[0.06] text-foreground',
      )}
    >
      {icon}
    </span>
  )
}

export function ReferenceList({ id, groups, activeIndex, onPick, onHover, query, testId, renderLeading, selected, disabledKeys, disabledHint = '已附带', label = '候选项', role = 'listbox', checkedKey, renderTrailing }: ReferenceListProps) {
  let index = -1
  const activeRef = React.useRef<HTMLLIElement>(null)
  React.useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex])
  const multi = Boolean(selected)
  const radio = role === 'radiogroup'
  return (
    <ul id={id} role={role} aria-label={label} aria-multiselectable={multi || undefined} className="space-y-0.5">
      {groups.map((g) => (
        <li key={g.id} role="presentation">
          {/* 组标题吸顶：长列表滚到资产时也知道自己在哪一组 */}
          <div className="sticky top-0 z-[1] flex items-center gap-2 bg-card px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground" role="presentation" data-testid={testId ? `${testId}-group-${g.id}` : undefined}>
            <span>{g.label}</span>
            <span className="tabular-nums">{g.items.length}</span>
          </div>
          <ul role="group" aria-label={g.label} className="space-y-0.5">
            {g.items.map((row) => {
              index += 1
              const i = index
              const active = i === activeIndex
              const off = disabledKeys?.has(row.key) ?? false
              const on = selected?.has(row.key) ?? false
              const lead = renderLeading?.(row)
              const checked = radio && (checkedKey === undefined ? active : row.key === checkedKey)
              return (
                <li
                  key={row.key}
                  ref={active ? activeRef : undefined}
                  id={optionId(id, i)}
                  role={radio ? 'radio' : 'option'}
                  aria-selected={radio ? undefined : multi ? on : active}
                  aria-checked={radio ? checked : undefined}
                  aria-disabled={off || undefined}
                  data-active={active || undefined}
                  data-testid={testId ? `${testId}-option` : undefined}
                  data-option-key={row.key}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== activeIndex && onHover(i)}
                  onClick={(e) => !off && onPick(row, e)}
                  className={cn(
                    'flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm',
                    active ? 'bg-foreground/[0.07]' : 'hover:bg-foreground/[0.04]',
                    off && 'cursor-default opacity-60',
                  )}
                >
                  {multi && row.mention?.placement === 'tray' ? (
                    <span
                      data-check=""
                      aria-hidden="true"
                      className={cn('inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border', on || off ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card')}
                    >
                      {on || off ? <CheckIcon className="h-3 w-3" /> : null}
                    </span>
                  ) : null}
                  {lead ?? <ReferenceLeading row={row} />}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="min-w-0 shrink truncate font-medium text-foreground" data-picker-label="">
                        <Highlight text={row.label} query={query} />
                      </span>
                      {row.hint ? <span className="shrink-0 text-xs text-muted-foreground">{row.hint}</span> : null}
                    </span>
                    {off || row.detail ? <span className="min-w-0 truncate text-xs text-muted-foreground">{off ? disabledHint : row.detail}</span> : null}
                  </span>
                  {row.tag ? <span className="shrink-0 rounded-sm bg-muted px-1.5 text-[10px] text-muted-foreground">{row.tag}</span> : null}
                  {row.danger ? <span className="shrink-0 rounded-sm border border-destructive/30 bg-destructive/15 px-1.5 text-[10px] text-destructive">危险</span> : null}
                  {renderTrailing?.(row)}
                  {checked ? <CheckIcon className="h-3.5 w-3.5 shrink-0 text-foreground" aria-hidden="true" /> : null}
                </li>
              )
            })}
          </ul>
        </li>
      ))}
    </ul>
  )
}
