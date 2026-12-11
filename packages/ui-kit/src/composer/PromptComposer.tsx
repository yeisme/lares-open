import * as React from 'react'
import { ArrowUpIcon, XIcon } from 'lucide-react'
import type { SlashCommandItem } from '@pa/contracts'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from '../primitives'
import { botHueStyle } from '../bots'
import { haptic } from '../sfx/synth'
import { CommandGlyph, MentionGlyph, TodoHashGlyph } from '../icons/composer'
import { mentionPickerGroups } from './ReferenceList'
import { PICKER_PAGE, PickerLayer, optionId, pickerStep, stripScope } from './PickerLayer'
import { tokenBackspace, tokenizeComposer, type ComposerSegment } from './tokens'
import type { CommandOptionSource, CommandSource, ComposerMention, MentionSource, PickerGroup, PickerRow } from './types'

/**
 * 输入条版式（Wave 14 统一三档）：
 * - `full`：正文独占上一行、底下一行放工具栏（主对话）；
 * - `compact`：单行紧凑（机群窗格、实体卡）；
 * - `floating`：全局悬浮条的双行版式，上行正文 + 芯片，下行 leading / footer / trailing / 发送键，
 *   所有浮层强制优先向上弹出（放不下时仍由 PickerLayer 按视口自动翻转）。
 */
export type PromptComposerLayoutVariant = 'full' | 'compact' | 'floating'

/**
 * 命令式句柄：外面要聚焦、改草稿、插字，一律走它，
 * 不再去碰 `HTMLTextAreaElement.prototype.value` 的原型 setter 或伪造 `input` 事件。
 */
export interface PromptComposerHandle {
  /** 聚焦输入框；给了 caret 就把光标放到那个位置 */
  focus: (opts?: { caret?: number }) => void
  /**
   * 往草稿里插字。at 缺省 `caret`（光标处，前面不是空白就补一个空格）；
   * `end` 追加到末尾（与 `insert` 属性同规则，隔一个空行）；数字 = 字符下标，原样插入、不补空格。
   */
  insertText: (text: string, at?: 'end' | 'caret' | number) => void
  /** 整体替换草稿；caret 缺省放到末尾。同样会通知 onValueChange */
  setValue: (text: string, caret?: number) => void
  /** 同步读取最新草稿（包含刚 setValue / insertText、还没来得及重渲染的改动） */
  getValue: () => string
  /** 在光标处插入触发符，等同「+」菜单里的「@ / # / 命令」 */
  trigger: (sym: '@' | '#' | '/') => void
  /** 清空草稿、已选提及与命令芯片 */
  reset: () => void
}

export interface PromptComposerProps {
  placeholder: string
  /** 输入框的可访问名；缺省用 placeholder（占位文字被缩短时用它保留完整含义） */
  label?: string
  disabledReason?: string | null
  busy?: boolean
  maxChars?: number
  /** 旧写法，等价于 `layoutVariant="compact"`；两者都给时以 layoutVariant 为准（现有调用方很多，逐步迁移，暂不标废弃） */
  compact?: boolean
  /** 版式：缺省 `full`（给了旧的 `compact` 时按 `compact`） */
  layoutVariant?: PromptComposerLayoutVariant
  leading?: React.ReactNode
  /** 可用命令；没有 commandSource 时按名字前缀过滤并只给一个分组 */
  commands?: SlashCommandItem[]
  commandSource?: CommandSource
  mentionSource?: MentionSource
  onSubmit: (text: string, mentions: ComposerMention[]) => Promise<boolean>
  /** ⌘/Ctrl+Enter 的另一种发送（如跑着时直接插话引导）；不给时 ⌘↵ 与回车一样 */
  onAltSubmit?: (text: string, mentions: ComposerMention[]) => Promise<boolean>
  /** ⌘/Ctrl+⌥+Enter：发出去然后把这条会话转到后台（T3 Code 式）；不给时与 ⌘↵ 一样 */
  onBackgroundSubmit?: (text: string, mentions: ComposerMention[]) => Promise<boolean>
  /**
   * 草稿为空时把发送键换成这个动作（如跑着时「中断」）；有字就变回发送。
   * disabledReason 有值时按钮禁用并把原因写在 title / data-blocked 上
   */
  idleAction?: { label: string; icon: React.ReactNode; onClick: () => void; disabledReason?: string | null; testId: string }
  onCommand?: (name: string, args: string) => Promise<boolean>
  testId?: string
  autoFocus?: boolean
  /**
   * 外部要放进草稿的文字；id 变了才放一次，放完回调 onInserted。
   * at = end（默认）追加到末尾；caret 插到光标处。mentions 一并登记为已选提及（会高亮、发送时算用到）
   */
  insert?: { id: number; text: string; at?: 'end' | 'caret'; mentions?: ComposerMention[] } | null
  onInserted?: (id: number) => void
  /** 选中 placement = tray 的项（资产）：删掉 `@筛选词`，交给外面放进芯片条；不给就按正文 token 插入 */
  onTrayPick?: (m: ComposerMention) => void
  /** `@` 菜单顶部的范围标签；prefix 为空表示全部 */
  scopes?: { id: string; label: string; prefix: string }[]
  /** 行左侧自定义（资产缩略图） */
  renderLeading?: (row: PickerRow) => React.ReactNode | undefined
  /** 正文为空也能发（芯片条里有引用消息 / 附带时） */
  allowEmpty?: boolean
  /** 提及的角色色：给了 hue 的提及按 Bot 角色色染底，没给回退默认色 */
  mentionHue?: (m: ComposerMention) => number | undefined
  /** 发送键左边的附加控件（如麦克风） */
  trailing?: React.ReactNode
  /** 右侧显示 @ # / 三个插入按钮；默认不显示（入口统一收进「+」菜单） */
  showTriggers?: boolean
  /**
   * 输入框底部工具栏（Codex / T3 式）：给了且非紧凑档时，正文独占上一行，
   * 底下一行左侧放 leading + footer，右侧放 trailing 与发送键
   */
  footer?: React.ReactNode
  /** 当前已选提及变化（工具栏按类型计数） */
  onMentionsChange?: (mentions: ComposerMention[]) => void
  /** 外部请求在光标处插入触发符（如「+」菜单里的「命令…」）；id 变了才插一次 */
  triggerRequest?: { id: number; sym: '@' | '#' | '/' } | null
  /** 选了命令后的参数候选：有候选时浮层不关，改列可选值，选中即带值执行 */
  commandOptions?: CommandOptionSource
  /**
   * 交互式参数补全表单插槽（MCP elicitation）：渲染在输入面板正上方（芯片条之下）。
   * 控制面 / 工具说缺参数时，由外面放进 Input / 选择器 / 开关，填好后再续发；
   * 纯展示：本组件不管内容，也不拦截提交。
   */
  elicitationSlot?: React.ReactNode
  /**
   * 草稿任何变化都会通知：键入、命令式 setValue / insertText、`insert` 放字、发送成功后清空。
   * 外面要镜像草稿（行内提示、字数）时用它，不用再监听 DOM 的 input 事件。
   */
  onValueChange?: (text: string) => void
}

type Trigger = { trigger: '/' | '@' | '#'; query: string; start: number }

/** 光标前的触发词；与 client-core 的 triggerAt 同规则（`/` 只认行首） */
function findTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret)
  const slash = before.match(/^\/([^\s/]*)$/)
  if (slash) return { trigger: '/', query: slash[1] ?? '', start: 0 }
  const m = before.match(/(^|\s)([@#])([^\s@#]*)$/)
  if (!m) return null
  const q = m[3] ?? ''
  return { trigger: m[2] as '@' | '#', query: q, start: caret - q.length - 1 }
}

function cmdRow(c: SlashCommandItem): PickerRow {
  return { key: `cmd:${c.name}`, label: `/${c.name}`, detail: c.description, hint: c.hint, danger: c.danger, command: c }
}

/** 高亮段的样式：只改颜色 / 底色 / ring（box-shadow），不改字重与内边距，镜像层才能和 textarea 逐字对齐 */
const SEG_CLASS: Record<NonNullable<ComposerSegment['kind']>, string> = {
  mention: 'rounded-[0.3rem] bg-primary/12 text-primary ring-2 ring-primary/12 [box-decoration-break:clone]',
  todo: 'rounded-[0.3rem] bg-attention/15 text-foreground ring-2 ring-attention/15 [box-decoration-break:clone]',
  command: 'rounded-[0.3rem] bg-foreground/[0.08] text-foreground ring-2 ring-foreground/[0.08]',
}

/** 有角色色的提及用 Bot 自己的颜色染底（同样只动底色与 ring，不影响逐字对齐） */
const HUED_MENTION = 'rounded-[0.3rem] bg-bot-soft text-foreground ring-2 ring-bot-ring [box-decoration-break:clone]'
function segProps(s: ComposerSegment, mentionHue?: (m: ComposerMention) => number | undefined): { className: string; style?: React.CSSProperties; 'data-hue'?: number } {
  const hue = s.kind === 'mention' && s.mention ? mentionHue?.(s.mention) : undefined
  if (hue === undefined) return { className: SEG_CLASS[s.kind!] }
  return { className: HUED_MENTION, style: botHueStyle(hue) as React.CSSProperties, 'data-hue': hue }
}

/**
 * 实体卡面输入面板（Wave 16 收口对齐 design-system 门禁）：使用 `bg-card` 实体卡面 + 1px 发丝线描边，
 * 聚焦时描边转品牌色并起一圈柔和光晕；`compact` 使用 `rounded-xl`，`full` / `floating` 保留 22px 连续圆角。
 */
const SURFACE: Record<PromptComposerLayoutVariant, string> = {
  compact: 'flex items-center gap-2 rounded-xl border border-hairline bg-card px-2.5 py-1.5 shadow-xs',
  full: 'flex items-end gap-2 rounded-[22px] border border-hairline bg-card p-2.5 shadow-composer focus-within:border-brand/45 focus-within:shadow-lift focus-within:ring-[3px] focus-within:ring-brand/12',
  floating:
    'flex items-end gap-2 rounded-[22px] border border-hairline bg-card p-2 shadow-lift focus-within:border-brand/45 focus-within:shadow-lift focus-within:ring-[3px] focus-within:ring-brand/12',
}

/** 正文与镜像层共用的内边距 / 高度：必须逐字一致，高亮才对得齐 */
const FIELD_PAD: Record<PromptComposerLayoutVariant, string> = {
  compact: 'h-7 px-2 py-1',
  full: 'max-h-40 min-h-9 px-4 pt-3 pb-2 max-[820px]:max-h-24 max-[820px]:py-1.5',
  floating: 'max-h-28 min-h-9 px-3 pt-2.5 pb-1.5 max-[820px]:max-h-24 max-[820px]:py-1.5',
}
/** 自适应高度的像素上限（与 FIELD_PAD 里的 max-h 对应） */
const FIELD_MAX_PX: Record<PromptComposerLayoutVariant, number> = { compact: 28, full: 160, floating: 112 }

/** 圆形发送 / 中断键：两者同尺寸同描边，空草稿 ↔ 有字互换时不跳动 */
const CIRCLE_BTN =
  'relative touch-hit inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background shadow-xs ring-1 ring-foreground/10 hover:bg-foreground/90 active:scale-[0.94] disabled:active:scale-100 motion-reduce:active:scale-100'

/**
 * 支持 `/` 命令、`@` 提及、`#` 待办的输入条。纯展示组件：数据与动作全由 props 注入。
 * 成功后才清空；选命令后带提示的进入「参数态」（命令芯片 + 提示占位）。
 * 草稿由本组件持有；外面要读写走 ref 上的 {@link PromptComposerHandle}。
 */
export const PromptComposer = React.forwardRef<PromptComposerHandle, PromptComposerProps>(function PromptComposer(
  {
    placeholder,
    label,
    disabledReason,
    busy,
    maxChars = 4000,
    compact,
    layoutVariant,
    leading,
    commands = [],
    commandSource,
    mentionSource,
    onSubmit,
    onAltSubmit,
    onBackgroundSubmit,
    idleAction,
    onCommand,
    testId,
    autoFocus,
    insert,
    onInserted,
    onTrayPick,
    scopes,
    renderLeading,
    allowEmpty,
    mentionHue,
    trailing,
    showTriggers = false,
    triggerRequest,
    commandOptions,
    footer,
    onMentionsChange,
    elicitationSlot,
    onValueChange,
  },
  handleRef,
) {
  const variant: PromptComposerLayoutVariant = layoutVariant ?? (compact ? 'compact' : 'full')
  const isCompact = variant === 'compact'
  const isFloating = variant === 'floating'
  const [text, setTextState] = React.useState('')
  // 草稿的同步镜像：命令式 getValue / 连续 setValue + insertText 不必等重渲染
  const textRef = React.useRef('')
  const valueCb = React.useRef(onValueChange)
  // 布局副作用而不是普通 useEffect：提交时同步更新，任何事件处理都不可能读到上一轮的回调。
  // （用 useEffect 会有一拍的滞后窗口 —— 外面的回调闭包里带着「附件能力是否已加载」这类状态，读到旧的会静默漏掉自动附带）
  React.useLayoutEffect(() => {
    valueCb.current = onValueChange
  })
  const setText = React.useCallback((v: string | ((prev: string) => string)) => {
    const next = typeof v === 'function' ? v(textRef.current) : v
    if (next === textRef.current) return
    textRef.current = next
    setTextState(next)
    valueCb.current?.(next)
  }, [])
  const [caret, setCaret] = React.useState(0)
  const [mentions, setMentions] = React.useState<ComposerMention[]>([])
  const [pending, setPending] = React.useState<SlashCommandItem | null>(null)
  const [dismissed, setDismissed] = React.useState<string | null>(null)
  const [active, setActive] = React.useState(0)
  const [placement, setPlacement] = React.useState<'above' | 'below'>('above')
  const [submitting, setSubmitting] = React.useState(false)
  const ref = React.useRef<HTMLTextAreaElement>(null)
  const caretRef = React.useRef(0)
  caretRef.current = caret
  /** 先改同步镜像再改状态：紧接着的命令式调用读到的光标也是新的 */
  const moveCaret = (pos: number) => {
    caretRef.current = pos
    setCaret(pos)
  }
  /** 重渲染落地后再聚焦并放光标（受控 textarea 的值被程序改过，光标会被浏览器甩到末尾） */
  const focusAt = (pos: number) => {
    requestAnimationFrame(() => {
      const el = ref.current
      if (!el) return
      el.focus()
      el.setSelectionRange(pos, pos)
      moveCaret(pos)
    })
  }
  const insertAt = (ins: string, at: 'end' | 'caret' | number, extra?: ComposerMention[]) => {
    const prev = textRef.current
    let next: string
    let pos: number
    if (at === 'end') {
      next = prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${ins}` : ins
      pos = next.length
    } else {
      // 光标以输入框自身为准（失焦后它仍记得选区；程序设置选区不一定触发 onSelect）
      const dom = ref.current
      const raw = at === 'caret' ? (dom && dom.value === prev ? dom.selectionStart : caretRef.current) : at
      const idx = Math.min(Math.max(0, raw), prev.length)
      // 只有「光标处」才按词补空格；明确给了下标就原样插在那里
      const pad = at === 'caret' && idx > 0 && !/\s/.test(prev[idx - 1] ?? '') ? ' ' : ''
      next = prev.slice(0, idx) + pad + ins + prev.slice(idx)
      pos = idx + pad.length + ins.length
    }
    setText(next)
    moveCaret(pos)
    if (extra?.length) setMentions((prevM) => [...prevM.filter((m) => !extra.some((x) => x.ref === m.ref)), ...extra])
    focusAt(pos)
  }
  React.useEffect(() => {
    if (!insert) return
    insertAt(insert.text, insert.at ?? 'end', insert.mentions)
    onInserted?.(insert.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insert?.id])
  const wrapRef = React.useRef<HTMLDivElement>(null)
  /** 整条输入栏的根：finish() 用它判断焦点是否还在输入条里 */
  const rootRef = React.useRef<HTMLDivElement>(null)
  const uid = React.useId()
  const listId = `${uid}-list`
  const reasonId = `${uid}-reason`
  const disabled = Boolean(disabledReason)
  const tooLong = text.length > maxChars

  const commandKnown = (name: string) => commands.length === 0 || commands.some((c) => c.name.toLowerCase() === name.toLowerCase())
  const segments = React.useMemo(() => tokenizeComposer(text, mentions, commandKnown), [text, mentions, commands])
  // 正文里真的还在的提及（删掉的不算），去重后告诉外面（工具栏角标）
  const liveKey = segments.flatMap((sg) => (sg.mention ? [`${sg.mention.kind}:${sg.mention.ref}`] : [])).filter((k, i, all) => all.indexOf(k) === i).join('|')
  const mentionsCb = React.useRef(onMentionsChange)
  React.useEffect(() => {
    mentionsCb.current = onMentionsChange
  })
  React.useEffect(() => {
    const seen = new Set<string>()
    mentionsCb.current?.(segments.flatMap((sg) => (sg.mention && !seen.has(sg.mention.ref) && seen.add(sg.mention.ref) ? [sg.mention] : [])))
    // 只在集合真的变了时通知
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey])
  /** 刚插入的提及段起点：淡入一次后清掉 */
  const [popAt, setPopAt] = React.useState<number | null>(null)
  React.useEffect(() => {
    if (popAt === null) return
    const id = window.setTimeout(() => setPopAt(null), 400)
    return () => window.clearTimeout(id)
  }, [popAt])
  const highlighted = segments.some((s) => s.kind)
  const mirrorRef = React.useRef<HTMLDivElement>(null)

  const trig = React.useMemo(() => (pending || disabled ? null : findTrigger(text, caret)), [text, caret, pending, disabled])
  // 参数态：命令有固定可选值时，浮层改列这些值（按已输入的文字筛）
  const argOptions = React.useMemo(() => (pending && commandOptions && !disabled ? commandOptions(pending) : []), [pending, commandOptions, disabled])
  const argQuery = pending ? text.trim() : ''
  const argKey = pending && argOptions.length ? `arg:${pending.name}:${argQuery}` : null
  const trigKey = trig ? `${trig.trigger}${trig.start}:${trig.query}` : argKey
  const open = (trig !== null || argKey !== null) && dismissed !== trigKey

  const groups = React.useMemo<PickerGroup<PickerRow>[]>(() => {
    if (pending && argOptions.length) {
      const q = argQuery.toLowerCase()
      const items = argOptions
        .filter((o) => !q || o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q))
        .map((o) => ({ key: `arg:${o.value}`, label: o.label, detail: o.detail, arg: o.value, glyph: <CommandGlyph className="h-4 w-4" aria-hidden="true" /> }))
      return items.length ? [{ id: 'arg', label: '可选值', items }] : []
    }
    if (!trig) return []
    if (trig.trigger === '/') {
      if (commandSource) {
        return commandSource(trig.query).groups.map((g) => ({ id: g.id, label: g.label, items: g.items.map(cmdRow) }))
      }
      const q = trig.query.toLowerCase()
      const items = commands.filter((c) => c.name.toLowerCase().startsWith(q)).map(cmdRow)
      return items.length ? [{ id: 'all', label: '命令', items }] : []
    }
    if (!mentionSource) return []
    return mentionPickerGroups(mentionSource(trig.trigger, trig.query))
  }, [trig, commandSource, commands, mentionSource, pending, argOptions, argQuery])
  const flat = React.useMemo(() => groups.flatMap((g) => g.items), [groups])

  React.useEffect(() => setActive(0), [trigKey])
  React.useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])

  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (isCompact) {
      el.style.height = ''
      return
    }
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, FIELD_MAX_PX[variant])}px`
  }, [text, isCompact, variant])

  // 偏好哪边：悬浮条永远先往上；其余上面不到 200px 就偏好下面。真正的翻转与限高由 PickerLayer 按可用空间决定
  React.useLayoutEffect(() => {
    if (!open) return
    const top = wrapRef.current?.getBoundingClientRect().top ?? 999
    setPlacement(isFloating ? 'above' : top < 200 + 8 ? 'below' : 'above')
  }, [open, groups.length, isFloating])

  // Esc：浮层开着时只关浮层，不让它冒泡去关外层对话框。窗口捕获阶段先于 Radix 的 document 监听。
  React.useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.target !== ref.current) return
      e.stopPropagation()
      e.preventDefault()
      setDismissed(trigKey)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, trigKey])

  const reset = () => {
    setText('')
    setMentions([])
    setPending(null)
    moveCaret(0)
  }

  const finish = async (run: () => Promise<boolean>) => {
    if (submitting) return
    setSubmitting(true)
    try {
      if (await run()) reset()
    } finally {
      setSubmitting(false)
      // 命令可能把焦点交给了别处（引用面板、确认框、对话框）：那是刻意的，不能抢回来 ——
      // 非模态的浮层一旦发现焦点跑到外面就会自己关掉。只有焦点还在输入条里（或已掉到 body）才还给输入框
      const active = document.activeElement
      if (!active || active === document.body || rootRef.current?.contains(active)) ref.current?.focus()
    }
  }

  const blocked = disabled || busy || submitting
  const canSend = !blocked && !tooLong && (pending ? true : text.trim().length > 0 || Boolean(allowEmpty))

  // 发送微交互：每按一次箭头向上飞出、再从下方回位（只播一次，减少动效时被 CSS 压成一帧）
  const [launches, setLaunches] = React.useState(0)
  const send = (alt = false, background = false) => {
    if (!canSend) return
    setLaunches((n) => n + 1)
    haptic('send')
    if (pending) {
      if (!onCommand) return
      return void finish(() => onCommand(pending.name, text.trim()))
    }
    const raw = text.trim()
    const slash = raw.match(/^\/([a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i)
    if (slash && onCommand && commandKnown(slash[1] ?? '')) {
      return void finish(() => onCommand((slash[1] ?? '').toLowerCase(), (slash[2] ?? '').trim()))
    }
    const used = mentions.filter((m) => raw.includes(`@${m.token ?? m.label}`) || raw.includes(`#${m.token ?? m.label}`))
    void finish(() => (background && onBackgroundSubmit ? onBackgroundSubmit : alt && onAltSubmit ? onAltSubmit : onSubmit)(raw, used))
  }

  // 输入条上的 @ / # / / 按钮：在光标处插入触发符（/ 只在空输入时可用，命令只认行首）
  const insertTrigger = (sym: '@' | '#' | '/') => {
    const el = ref.current
    if (!el || disabled) return
    if (sym === '/') {
      // 已有正文：命令只认开头，不动草稿，只把焦点交回输入框
      if (textRef.current.trim() !== '' || pending) return void el.focus()
      setText('/')
      moveCaret(1)
      setDismissed(null)
      focusAt(1)
      return
    }
    const prev = textRef.current
    const at = Math.min(el.value === prev ? (el.selectionStart ?? prev.length) : caretRef.current, prev.length)
    const pad = at > 0 && !/\s/.test(prev[at - 1] ?? '') ? ' ' : ''
    const next = prev.slice(0, at) + pad + sym + prev.slice(at)
    const pos = at + pad.length + 1
    setText(next)
    moveCaret(pos)
    setDismissed(null)
    focusAt(pos)
  }
  React.useEffect(() => {
    if (triggerRequest) insertTrigger(triggerRequest.sym)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggerRequest?.id])

  // 命令式句柄：每次渲染都重建（不给依赖），闭包永远读到最新的 pending / disabled
  React.useImperativeHandle(handleRef, () => ({
    focus: (opts) => {
      const el = ref.current
      if (!el) return
      el.focus()
      if (opts?.caret !== undefined) {
        const pos = Math.min(Math.max(0, opts.caret), textRef.current.length)
        el.setSelectionRange(pos, pos)
        moveCaret(pos)
      }
    },
    insertText: (ins, at = 'caret') => insertAt(ins, at),
    setValue: (next, caretPos) => {
      const pos = Math.min(Math.max(0, caretPos ?? next.length), next.length)
      setText(next)
      moveCaret(pos)
      setDismissed(null)
      // 只在输入框本来就有焦点时放光标，不抢别处的焦点
      requestAnimationFrame(() => {
        const el = ref.current
        if (el && document.activeElement === el) el.setSelectionRange(pos, pos)
      })
    },
    getValue: () => textRef.current,
    trigger: insertTrigger,
    reset,
  }))

  const triggers: { sym: '@' | '#' | '/'; label: string; icon: React.ReactNode; id: string }[] = []
  if (mentionSource) {
    triggers.push({ sym: '@', label: '引用 Bot、编队或资产', icon: <MentionGlyph className="h-4 w-4" aria-hidden="true" />, id: 'at' })
    triggers.push({ sym: '#', label: '引用待办', icon: <TodoHashGlyph className="h-4 w-4" aria-hidden="true" />, id: 'hash' })
  }
  if (onCommand && (commands.length || commandSource)) triggers.push({ sym: '/', label: '命令', icon: <CommandGlyph className="h-4 w-4" aria-hidden="true" />, id: 'slash' })

  const pick = (row: PickerRow) => {
    if (row.arg !== undefined && pending) {
      if (!onCommand || !canSend) return
      const name = pending.name
      const arg = row.arg
      haptic('send')
      return void finish(() => onCommand(name, arg))
    }
    if (!trig) return
    if (row.command) {
      const c = row.command
      // 输入框自己的无参命令（/upload、/clear…）选中即执行：还在这次按键里，文件对话框才打得开
      if (c.scope === 'client' && !c.danger && !c.hint && onCommand && !blocked) {
        haptic('send')
        return void finish(() => onCommand(c.name, ''))
      }
      setText('')
      moveCaret(0)
      setPending(c)
      requestAnimationFrame(() => ref.current?.focus())
      return
    }
    if (!row.mention) return
    const sym = trig.trigger
    // 资产这类「带上什么」：不进正文，删掉 `@筛选词` 交给芯片条
    if (row.mention.placement === 'tray' && onTrayPick) {
      const next = text.slice(0, trig.start) + text.slice(caret)
      const pos = trig.start
      setText(next)
      moveCaret(pos)
      onTrayPick(row.mention)
      requestAnimationFrame(() => {
        ref.current?.focus()
        ref.current?.setSelectionRange(pos, pos)
      })
      return
    }
    // 范围行：把筛选词换成 `@bots:`，菜单保持打开继续筛
    const scopeRow = row.mention.kind === 'scope'
    const inserted = scopeRow ? `${sym}${row.mention.token ?? ''}` : `${sym}${row.mention.token ?? row.mention.label} `
    const next = text.slice(0, trig.start) + inserted + text.slice(caret)
    const pos = trig.start + inserted.length
    setText(next)
    moveCaret(pos)
    if (scopeRow) {
      setDismissed(null)
      requestAnimationFrame(() => {
        ref.current?.focus()
        ref.current?.setSelectionRange(pos, pos)
      })
      return
    }
    setMentions((prev) => (prev.some((m) => m.ref === row.mention!.ref) ? prev : [...prev, row.mention!]))
    setPopAt(trig.start)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(pos, pos)
    })
  }

  // 范围标签：把 `@筛选词` 换成 `@bots:筛选词`（全部 = 去掉前缀），菜单保持打开
  const scopeChips =
    trig?.trigger === '@' && scopes?.length
      ? (() => {
          const q = trig.query.toLowerCase()
          const cur = scopes.find((s) => s.prefix && q.startsWith(s.prefix.toLowerCase()))?.id ?? scopes.find((s) => !s.prefix)?.id
          return scopes.map((s) => ({ id: s.id, label: s.label, active: s.id === cur }))
        })()
      : undefined
  const onScope = (id: string) => {
    const s = scopes?.find((x) => x.id === id)
    if (!trig || !s) return
    const q = `${s.prefix}${stripScope(trig.query) ?? ''}`
    const next = text.slice(0, trig.start + 1) + q + text.slice(caret)
    const pos = trig.start + 1 + q.length
    setText(next)
    moveCaret(pos)
    setDismissed(null)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(pos, pos)
    })
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (composing) return
    if (open && flat.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % flat.length)
        return
      }
      // 长列表翻页：PageUp / PageDown 跳 5 行（不回绕），Home / End 不抢（留给光标）
      if (e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault()
        setActive((i) => pickerStep(i, flat.length, e.key === 'PageDown' ? PICKER_PAGE : -PICKER_PAGE))
        return
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault()
        const row = flat[Math.min(active, flat.length - 1)]
        if (row) pick(row)
        return
      }
    }
    if (e.key === 'Backspace' && pending && text === '') {
      e.preventDefault()
      setPending(null)
      return
    }
    if (e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey) {
      const el = e.currentTarget
      const cut = tokenBackspace(text, segments, el.selectionStart, el.selectionEnd)
      if (cut) {
        e.preventDefault()
        setText(cut.text)
        moveCaret(cut.caret)
        requestAnimationFrame(() => {
          ref.current?.setSelectionRange(cut.caret, cut.caret)
        })
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send(e.metaKey || e.ctrlKey, (e.metaKey || e.ctrlKey) && e.altKey)
    }
  }
  // 空草稿：发送键让位给 idleAction（中断等）；有命令芯片或允许空发时仍是发送
  const idle = idleAction && !pending && !allowEmpty && text.trim().length === 0 ? idleAction : null

  const activeId = open && flat.length > 0 ? optionId(listId, Math.min(active, flat.length - 1)) : undefined
  const showReason = Boolean(disabledReason) || tooLong
  // 两行版式：给了底部工具栏的 full，以及悬浮条（即使没有工具栏，也要把 leading / 发送键放到第二行）
  const stacked = !isCompact && (Boolean(footer) || isFloating)
  const emptyText = argKey ? '没有匹配的值，回车按原样执行' : trig?.trigger === '/' ? '没有匹配的命令' : trig?.trigger === '@' ? '没有匹配的 Bot、编队或资产（点 + 浏览全部）' : '没有匹配的对象'
  const circleSize = isCompact ? 'h-7 w-7' : stacked ? 'h-8 w-8' : 'h-9 w-9'

  return (
    // 整条输入栏（含发送键）都让悬浮球避开，不只是文本框
    <div ref={rootRef} data-testid={testId} data-bubble-avoid="" data-layout-variant={variant}>
      {/* 参数补全表单放在浮层锚点（wrapRef）之外：这样 / @ # 浮层仍然紧贴输入面板，不会被表单顶高 */}
      {elicitationSlot ? (
        <div
          role="group"
          aria-label="补全命令参数"
          data-testid={testId ? `${testId}-elicitation` : undefined}
          className="mb-1.5 animate-rise rounded-xl border border-hairline bg-card p-3 shadow-control motion-reduce:animate-none"
        >
          {elicitationSlot}
        </div>
      ) : null}
      <div ref={wrapRef} className="relative">
        {open ? (
          <PickerLayer
            id={listId}
            groups={groups}
            activeIndex={Math.min(active, Math.max(flat.length - 1, 0))}
            placement={placement}
            emptyText={emptyText}
            onPick={pick}
            onHover={setActive}
            trigger={trig?.trigger ?? (argKey ? '/' : undefined)}
            query={trig ? trig.query : argQuery}
            title={argKey && pending ? `/${pending.name} 的可选值` : undefined}
            testId={testId ? `${testId}-picker` : undefined}
            scopes={scopeChips}
            onScope={onScope}
            renderLeading={renderLeading}
          />
        ) : null}
        <div
          data-testid={testId ? `${testId}-surface` : undefined}
          data-surface={isCompact ? 'macos-glass-compact' : isFloating ? 'macos-glass-floating' : 'macos-glass'}
          className={cn(
            SURFACE[variant],
            !isCompact && TRANSITION_FAST,
            stacked && (isFloating ? 'flex-wrap gap-y-1 px-2.5 pt-1.5 pb-2' : 'flex-wrap gap-y-1.5 px-3 pt-2.5 pb-2'),
            disabled && 'opacity-70',
          )}
        >
          {leading ? <div className={cn('flex shrink-0 items-center self-center pl-1', stacked && 'order-3')}>{leading}</div> : null}
          {pending ? (
            <span className="inline-flex h-7 shrink-0 items-center gap-1 self-center rounded-md bg-muted pl-2.5 pr-1 text-xs font-medium text-foreground" data-testid={testId ? `${testId}-chip` : undefined}>
              /{pending.name}
              {pending.danger ? <span className="text-destructive">危险</span> : null}
              <button
                type="button"
                onClick={() => {
                  setPending(null)
                  ref.current?.focus()
                }}
                className="inline-flex h-5 w-5 items-center justify-center rounded-sm hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon className="h-3 w-3" aria-hidden="true" />
                <span className="sr-only">取消命令</span>
              </button>
            </span>
          ) : null}
          <div className={cn('relative grid min-w-0 flex-1', stacked && 'min-w-[60%]')}>
          {highlighted ? (
            <div
              ref={mirrorRef}
              aria-hidden="true"
              data-testid={testId ? `${testId}-highlight` : undefined}
              className={cn('pointer-events-none col-start-1 row-start-1 overflow-hidden whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground', FIELD_PAD[variant])}
            >
              {(() => {
                let at = 0
                return segments.map((s, i) => {
                  const start = at
                  at += s.text.length
                  if (!s.kind) return <React.Fragment key={i}>{s.text}</React.Fragment>
                  const p = segProps(s, mentionHue)
                  // 刚从菜单选进来的那一段淡入一次（行内元素只动透明度，不影响逐字对齐）
                  const fresh = start === popAt
                  return (
                    <span key={`${start}:${s.text}`} {...p} className={cn(p.className, fresh && 'animate-chip-pop')} data-token={s.kind} data-fresh={fresh || undefined}>
                      {s.text}
                    </span>
                  )
                })
              })()}
              {/* 末尾换行在 textarea 里占一行，镜像里补一个零宽字符才同高 */}
              {text.endsWith('\n') ? '​' : null}
            </div>
          ) : null}
          <textarea
            ref={ref}
            rows={1}
            value={text}
            disabled={disabled}
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-label={label ?? placeholder}
            aria-describedby={showReason ? reasonId : undefined}
            placeholder={disabled ? (disabledReason ?? placeholder) : pending ? (pending.hint ?? '回车执行') : placeholder}
            onChange={(e) => {
              setText(e.target.value)
              moveCaret(e.target.selectionStart)
              setDismissed(null)
            }}
            onSelect={(e) => moveCaret(e.currentTarget.selectionStart)}
            onScroll={(e) => {
              if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop
            }}
            onKeyDown={onKeyDown}
            className={cn(
              'col-start-1 row-start-1 w-full resize-none bg-transparent text-sm leading-relaxed placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed',
              // 有高亮时文字由镜像层画，textarea 只留光标与选区
              highlighted ? 'text-transparent caret-foreground selection:bg-primary/20' : 'text-foreground',
              isCompact ? cn(FIELD_PAD.compact, 'min-w-0 overflow-hidden') : FIELD_PAD[variant],
              // 空态占位只占一行（超出省略），否则长占位折两行会把空输入框撑高 26px
              'placeholder-shown:overflow-hidden placeholder-shown:text-ellipsis placeholder-shown:whitespace-nowrap',
            )}
            data-testid={testId ? `${testId}-input` : undefined}
          />
          </div>
          {!isCompact && showTriggers && triggers.length ? (
            <div className="flex shrink-0 items-center gap-0.5 self-end pb-1" role="group" aria-label="插入">
              {triggers.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertTrigger(t.sym)}
                  disabled={disabled || (t.sym === '/' && (text.trim() !== '' || Boolean(pending)))}
                  title={`${t.label}（输入 ${t.sym}）`}
                  className={cn('inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING, DISABLED_STATE)}
                  data-testid={testId ? `${testId}-trigger-${t.id}` : undefined}
                >
                  {t.icon}
                  <span className="sr-only">{t.label}</span>
                </button>
              ))}
            </div>
          ) : null}
          {stacked ? (
            <>
              <div aria-hidden="true" className="order-2 h-0 basis-full" />
              {/* 没给 footer 的悬浮条也留着这一格：它撑满第二行，把 trailing 与发送键推到右边 */}
              <div className="order-3 flex min-w-0 flex-1 items-center" data-testid={testId && footer ? `${testId}-footer` : undefined}>
                {footer}
              </div>
            </>
          ) : null}
          {trailing ? <div className={cn('flex shrink-0 items-center', stacked ? 'order-3' : 'self-end pb-1')}>{trailing}</div> : null}
          {idle ? (
            <button
              type="button"
              onClick={idle.onClick}
              disabled={Boolean(idle.disabledReason) || disabled}
              title={idle.disabledReason ?? idle.label}
              aria-label={idle.label}
              data-blocked={idle.disabledReason ?? undefined}
              data-role="stop"
              className={cn(CIRCLE_BTN, TRANSITION_FAST, FOCUS_RING, DISABLED_STATE, circleSize, stacked && 'order-3')}
              data-testid={idle.testId}
            >
              {idle.icon}
            </button>
          ) : (
          <button
            type="button"
            onClick={() => send()}
            disabled={!canSend}
            data-role="send"
            className={cn(CIRCLE_BTN, TRANSITION_FAST, FOCUS_RING, DISABLED_STATE, circleSize, stacked && 'order-3')}
            data-testid={testId ? `${testId}-send` : undefined}
          >
            {/* 只把升起的箭头裁在键内；按钮本身不裁，::after 命中区才能伸出去 */}
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden rounded-full">
              <ArrowUpIcon key={launches} className={cn('h-4 w-4', launches > 0 && 'animate-send-lift')} aria-hidden="true" data-testid={testId ? `${testId}-send-icon` : undefined} />
            </span>
            <span className="sr-only">{pending ? '执行命令' : '发送'}</span>
          </button>
          )}
        </div>
      </div>
      {showReason ? (
        <p id={reasonId} className="px-4 pt-1.5 text-xs text-muted-foreground" data-testid={testId ? `${testId}-reason` : undefined}>
          {tooLong ? `超出 ${maxChars} 字上限` : disabledReason}
        </p>
      ) : null}
    </div>
  )
})
