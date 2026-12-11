import * as React from 'react'
import { BoldIcon, CodeIcon, ItalicIcon, LinkIcon, ListChecksIcon, ListIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { SafeMarkdown } from './media-text'

/** 编辑一段文字：选区包上记号、或在每行行首加前缀；返回新文本和新选区 */
export interface MdEdit {
  text: string
  start: number
  end: number
}

export function mdWrap(src: string, start: number, end: number, mark: string, placeholder = '文字'): MdEdit {
  const sel = src.slice(start, end)
  // 已经包着同一种记号就拆掉（再按一次 ⌘B 取消粗体）
  if (sel && src.slice(start - mark.length, start) === mark && src.slice(end, end + mark.length) === mark) {
    const text = src.slice(0, start - mark.length) + sel + src.slice(end + mark.length)
    return { text, start: start - mark.length, end: end - mark.length }
  }
  const inner = sel || placeholder
  const text = src.slice(0, start) + mark + inner + mark + src.slice(end)
  return { text, start: start + mark.length, end: start + mark.length + inner.length }
}

export function mdPrefixLines(src: string, start: number, end: number, prefix: string): MdEdit {
  const lineStart = src.lastIndexOf('\n', start - 1) + 1
  const lineEndIdx = src.indexOf('\n', end)
  const lineEnd = lineEndIdx === -1 ? src.length : lineEndIdx
  const lines = src.slice(lineStart, lineEnd).split('\n')
  const all = lines.every((l) => l.startsWith(prefix))
  const next = lines.map((l) => (all ? l.slice(prefix.length) : prefix + l.replace(/^([-*]|\d+\.)\s+(\[[ xX]\]\s+)?/, ''))).join('\n')
  const text = src.slice(0, lineStart) + next + src.slice(lineEnd)
  // 没有选区时光标放到行尾，接着就能打字；有选区才选中改过的几行
  if (start === end) return { text, start: lineStart + next.length, end: lineStart + next.length }
  return { text, start: lineStart, end: lineStart + next.length }
}

/** 列表里按 Enter：续一个同类项；空项再按一次就退出列表。返回 null 表示不接管 */
export function mdContinueList(src: string, caret: number): MdEdit | null {
  const lineStart = src.lastIndexOf('\n', caret - 1) + 1
  const line = src.slice(lineStart, caret)
  const m = /^(\s*)([-*]|(\d+)\.)\s+(\[[ xX]\]\s+)?(.*)$/.exec(line)
  if (!m) return null
  if (!m[5].trim()) {
    // 空项：去掉记号，留一个空行
    const text = src.slice(0, lineStart) + src.slice(caret)
    return { text, start: lineStart, end: lineStart }
  }
  const bullet = m[3] ? `${Number(m[3]) + 1}.` : m[2]
  const box = m[4] ? '[ ] ' : ''
  const insert = `\n${m[1]}${bullet} ${box}`
  const text = src.slice(0, caret) + insert + src.slice(caret)
  return { text, start: caret + insert.length, end: caret + insert.length }
}

type Tool = { id: string; label: string; hint?: string; icon: typeof BoldIcon; run: (s: string, a: number, b: number) => MdEdit }

const TOOLS: Tool[] = [
  { id: 'bold', label: '粗体', hint: '⌘B', icon: BoldIcon, run: (s, a, b) => mdWrap(s, a, b, '**') },
  { id: 'italic', label: '斜体', hint: '⌘I', icon: ItalicIcon, run: (s, a, b) => mdWrap(s, a, b, '*') },
  { id: 'list', label: '列表', icon: ListIcon, run: (s, a, b) => mdPrefixLines(s, a, b, '- ') },
  { id: 'check', label: '清单', icon: ListChecksIcon, run: (s, a, b) => mdPrefixLines(s, a, b, '- [ ] ') },
  { id: 'code', label: '代码', icon: CodeIcon, run: (s, a, b) => mdWrap(s, a, b, '`', 'code') },
  {
    id: 'link',
    label: '链接',
    icon: LinkIcon,
    run: (s, a, b) => {
      const sel = s.slice(a, b) || '文字'
      const ins = `[${sel}](https://)`
      return { text: s.slice(0, a) + ins + s.slice(b), start: a + sel.length + 3, end: a + ins.length - 1 }
    },
  },
]

/**
 * 任务说明的 Markdown 输入：编辑 / 预览两个页签 + 一排插入记号的小工具。
 * ⌘B / ⌘I 包粗体斜体，列表里 Enter 续项；预览与详情侧栏同一个 SafeMarkdown（链接只显示文字，不可点）。
 */
export function MarkdownField({
  value,
  onChange,
  placeholder = '补充说明（可选，支持 Markdown）',
  label = '说明',
  maxLength = 4000,
  disabled,
  testId = 'md-field',
  className,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  label?: string
  maxLength?: number
  disabled?: boolean
  testId?: string
  className?: string
}) {
  const [tab, setTab] = React.useState<'edit' | 'preview'>('edit')
  const ref = React.useRef<HTMLTextAreaElement>(null)
  const pending = React.useRef<{ start: number; end: number } | null>(null)
  const id = React.useId()

  React.useLayoutEffect(() => {
    const p = pending.current
    if (!p || !ref.current) return
    pending.current = null
    ref.current.focus()
    ref.current.setSelectionRange(p.start, p.end)
  }, [value])

  const apply = (e: MdEdit) => {
    if (e.text.length > maxLength) return
    pending.current = { start: e.start, end: e.end }
    onChange(e.text)
  }
  const runTool = (t: Tool) => {
    const el = ref.current
    if (!el) return
    apply(t.run(value, el.selectionStart, el.selectionEnd))
  }
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    const el = e.currentTarget
    const mod = e.metaKey || e.ctrlKey
    if (mod && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'i')) {
      e.preventDefault()
      apply(mdWrap(value, el.selectionStart, el.selectionEnd, e.key === 'b' ? '**' : '*'))
      return
    }
    if (e.key === 'Enter' && !mod && !e.shiftKey && el.selectionStart === el.selectionEnd) {
      const next = mdContinueList(value, el.selectionStart)
      if (next) {
        e.preventDefault()
        apply(next)
      }
    }
  }

  const tabBtn = (t: 'edit' | 'preview', text: string) => (
    <button
      type="button"
      role="tab"
      id={`${id}-${t}`}
      aria-selected={tab === t}
      aria-controls={`${id}-panel`}
      onClick={() => setTab(t)}
      data-testid={`${testId}-tab-${t}`}
      className={cn(
        'h-6 cursor-pointer rounded-sm px-2 text-xs',
        TRANSITION_FAST,
        FOCUS_RING,
        tab === t ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {text}
    </button>
  )

  return (
    <div className={cn('overflow-hidden rounded-md border border-hairline bg-muted', className)} data-testid={testId}>
      <div className="flex items-center gap-1 px-1.5 pt-1.5">
        <div role="tablist" aria-label={`${label}：编辑或预览`} className="flex items-center gap-0.5 rounded-md bg-foreground/5 p-0.5">
          {tabBtn('edit', '编辑')}
          {tabBtn('preview', '预览')}
        </div>
        {tab === 'edit' ? (
          <div role="toolbar" aria-label="格式" className="ml-auto flex items-center gap-0.5">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                disabled={disabled}
                aria-label={t.hint ? `${t.label}（${t.hint}）` : t.label}
                title={t.hint ? `${t.label} ${t.hint}` : t.label}
                // 不抢焦点，选区才留得住
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => runTool(t)}
                data-testid={`${testId}-tool-${t.id}`}
                className={cn('grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING, DISABLED_STATE)}
              >
                <t.icon className="size-3.5" aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : (
          <span className="ml-auto pr-1.5 text-[11px] text-muted-foreground">链接只显示为文字</span>
        )}
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`}>
        {tab === 'edit' ? (
          <textarea
            ref={ref}
            className="block min-h-24 w-full resize-y border-0 bg-transparent px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            placeholder={placeholder}
            aria-label={label}
            value={value}
            maxLength={maxLength}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            data-testid={`${testId}-input`}
          />
        ) : (
          <div className="min-h-24 px-3 py-2 text-sm" data-testid={`${testId}-preview`}>
            {value.trim() ? <SafeMarkdown source={value} /> : <p className="text-muted-foreground">还没有内容</p>}
          </div>
        )}
      </div>
    </div>
  )
}
