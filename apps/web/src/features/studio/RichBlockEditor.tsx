import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Code2,
  Copy,
  Image as ImageIcon,
  ListChecks,
  Plus,
  Sigma,
  Table2,
  Trash2,
  Type,
  Wand2,
  WrapText,
} from 'lucide-react'
import type { RichCalloutKind, RichDocumentBlock } from '@pa/contracts'
import {
  CALLOUT_KINDS,
  INSERTABLE_BLOCK_TYPES,
  createEmptyBlock,
  reconcileHeadingIds,
  updateBlockText,
  type InsertableBlockType,
} from './markdown-blocks'

export interface RichBlockEditorProps {
  blocks: RichDocumentBlock[]
  onChange: (blocks: RichDocumentBlock[]) => void
  /** Index of the block that is "selected" in the selection bar sense. */
  selectedIndex?: number | null
  onSelect?: (index: number | null) => void
  className?: string
}

export const BLOCK_TYPE_META: Record<InsertableBlockType, { label: string; icon: typeof Type; hint: string; slash: string }> = {
  paragraph: { label: '段落', icon: WrapText, hint: '普通文本', slash: 'p' },
  heading: { label: '标题', icon: Type, hint: 'H2 小节', slash: 'h' },
  callout: { label: '提示框', icon: AlertCircle, hint: 'NOTE / TIP / WARNING…', slash: 'callout' },
  math: { label: '公式', icon: Sigma, hint: 'LaTeX 块', slash: 'math' },
  mermaid: { label: 'Mermaid 图', icon: Wand2, hint: '按需渲染', slash: 'mermaid' },
  code: { label: '代码块', icon: Code2, hint: '带语言与文件提示', slash: 'code' },
  table: { label: '表格', icon: Table2, hint: 'GFM 表格', slash: 'table' },
  checklist: { label: '清单', icon: ListChecks, hint: '可勾选任务', slash: 'todo' },
  details: { label: '折叠块', icon: ChevronDown, hint: '<details>', slash: 'details' },
  image: { label: '图片', icon: ImageIcon, hint: '引用与图注', slash: 'img' },
}

const INSERT_ORDER: InsertableBlockType[] = [...INSERTABLE_BLOCK_TYPES]

export function RichBlockEditor({ blocks, onChange, selectedIndex = null, onSelect, className = '' }: RichBlockEditorProps) {
  const [insertAt, setInsertAt] = useState<number | null>(null)
  const [slashQuery, setSlashQuery] = useState('')
  const [slashAnchor, setSlashAnchor] = useState<{ top: number; left: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const setBlocks = useCallback(
    (next: RichDocumentBlock[] | ((prev: RichDocumentBlock[]) => RichDocumentBlock[])) => {
      const arr = typeof next === 'function' ? next(blocks) : next
      onChange(reconcileHeadingIds(arr))
    },
    [blocks, onChange],
  )

  const insertBlock = useCallback(
    (at: number, type: InsertableBlockType) => {
      setBlocks((prev) => {
        const copy = [...prev]
        copy.splice(at, 0, createEmptyBlock(type, prev.length + 1))
        return copy
      })
      setInsertAt(null)
      setSlashQuery('')
      setSlashAnchor(null)
      onSelect?.(at)
    },
    [setBlocks, onSelect],
  )

  // "/" opens the block inserter anchored to the focused block
  const handleBlockKeyDown = useCallback(
    (index: number) => (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (e.key === '/' && !slashQuery && !slashAnchor) {
        const el = e.currentTarget
        const rootRect = rootRef.current?.getBoundingClientRect()
        const rect = el.getBoundingClientRect()
        setInsertAt(index + 1)
        setSlashQuery('')
        setSlashAnchor({
          top: rect.bottom - (rootRect?.top ?? 0) + 4,
          left: rect.left - (rootRect?.left ?? 0),
        })
        e.preventDefault()
      } else if (e.key === 'Escape') {
        setInsertAt(null)
        setSlashQuery('')
        setSlashAnchor(null)
      }
    },
    [slashQuery, slashAnchor],
  )

  useEffect(() => {
    if (!slashAnchor) return
    const onDoc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInsertAt(null)
        setSlashQuery('')
        setSlashAnchor(null)
      }
    }
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof HTMLElement) || !e.target.closest('[data-block-inserter]')) {
        // Keep the inserter open while the user is typing a query; close on outside click.
        if (!(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLInputElement)) {
          setInsertAt(null)
          setSlashQuery('')
          setSlashAnchor(null)
        }
      }
    }
    document.addEventListener('keydown', onDoc)
    document.addEventListener('mousedown', onClick)
    return () => {
      document.removeEventListener('keydown', onDoc)
      document.removeEventListener('mousedown', onClick)
    }
  }, [slashAnchor])

  const filtered = useMemo(() => {
    const q = slashQuery.trim().toLowerCase()
    if (!q) return INSERT_ORDER
    return INSERT_ORDER.filter((t) => {
      const m = BLOCK_TYPE_META[t]
      return m.label.includes(q) || m.slash.startsWith(q) || t.startsWith(q) || m.hint.toLowerCase().includes(q)
    })
  }, [slashQuery])

  const move = useCallback(
    (index: number, dir: -1 | 1) => {
      setBlocks((prev) => {
        const to = index + dir
        if (to < 0 || to >= prev.length) return prev
        const copy = [...prev]
        const tmp = copy[index]
        copy[index] = copy[to]
        copy[to] = tmp
        return copy
      })
      onSelect?.(index + dir)
    },
    [setBlocks, onSelect],
  )

  const remove = useCallback(
    (index: number) => {
      setBlocks((prev) => prev.filter((_, i) => i !== index))
      onSelect?.(null)
    },
    [setBlocks, onSelect],
  )

  const duplicate = useCallback(
    (index: number) => {
      setBlocks((prev) => {
        const copy = [...prev]
        copy.splice(index + 1, 0, structuredClone(prev[index]))
        return copy
      })
      onSelect?.(index + 1)
    },
    [setBlocks, onSelect],
  )

  const changeType = useCallback(
    (index: number, type: InsertableBlockType) => {
      setBlocks((prev) => {
        const copy = [...prev]
        copy[index] = createEmptyBlock(type, prev.length + index + 1)
        return copy
      })
    },
    [setBlocks],
  )

  return (
    <div ref={rootRef} data-testid="rich-block-editor" className={`relative px-4 py-3 lg:px-6 ${className}`}>
      {blocks.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
          <p>还没有内容块</p>
          <button
            type="button"
            data-testid="block-insert-first"
            onClick={() => insertBlock(0, 'paragraph')}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            插入第一个段落
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {blocks.map((b, i) => (
            <BlockRow
              key={i}
              block={b}
              index={i}
              total={blocks.length}
              selected={selectedIndex === i}
              onSelect={() => onSelect?.(i)}
              onChangeText={(v) => setBlocks((prev) => prev.map((x, k) => (k === i ? updateBlockText(x, v) : x)))}
              onChangeKind={(kind) =>
                setBlocks((prev) => prev.map((x, k) => (k === i && x.type === 'callout' ? { ...x, kind } : x)))
              }
              onChangeLevel={(lvl) =>
                setBlocks((prev) => prev.map((x, k) => (k === i && x.type === 'heading' ? { ...x, level: lvl } : x)))
              }
              onChangeChecklist={(k, checked, text) =>
                setBlocks((prev) =>
                  prev.map((x, ki) =>
                    ki === i && x.type === 'checklist'
                      ? { ...x, items: x.items.map((it, kk) => (kk === k ? { text: text ?? it.text, checked: checked ?? it.checked } : it)) }
                      : x,
                  ),
                )
              }
              onChangeTable={(r, c, v) =>
                setBlocks((prev) =>
                  prev.map((x, ki) => {
                    if (ki !== i || x.type !== 'table') return x
                    const headers = r === -1 ? x.headers.map((h, hc) => (hc === c ? v : h)) : x.headers
                    const rows = r >= 0 ? x.rows.map((row, rk) => row.map((cell, ck) => (rk === r && ck === c ? v : cell))) : x.rows
                    return { ...x, headers, rows }
                  }),
                )
              }
              onChangeDetails={(summary, body, open) =>
                setBlocks((prev) =>
                  prev.map((x, k) => (k === i && x.type === 'details' ? { ...x, summary: summary ?? x.summary, body: body ?? x.body, default_open: open ?? x.default_open } : x)),
                )
              }
              onChangeImage={(alt, src, caption) =>
                setBlocks((prev) =>
                  prev.map((x, k) => (k === i && x.type === 'image' ? { ...x, alt: alt ?? x.alt, src: src ?? x.src, caption: caption === undefined ? x.caption : caption || undefined } : x)),
                )
              }
              setLanguage={(v) => setBlocks((prev) => prev.map((x, k) => (k === i && x.type === 'code' ? { ...x, language: v || 'text' } : x)))}
              setFileHint={(v) => setBlocks((prev) => prev.map((x, k) => (k === i && x.type === 'code' ? { ...x, file_hint: v || undefined } : x)))}
              onAddColumn={() =>
                setBlocks((prev) =>
                  prev.map((x, k) =>
                    k === i && x.type === 'table'
                      ? { ...x, headers: [...x.headers, ''], rows: x.rows.map((row) => [...row, '']) }
                      : x,
                  ),
                )
              }
              onAddRow={() =>
                setBlocks((prev) =>
                  prev.map((x, k) => (k === i && x.type === 'table' ? { ...x, rows: [...x.rows, x.headers.map(() => '')] } : x)),
                )
              }
              onRemoveRow={(r) =>
                setBlocks((prev) =>
                  prev.map((x, k) => (k === i && x.type === 'table' ? { ...x, rows: x.rows.filter((_, rk) => rk !== r) } : x)),
                )
              }
              onAddItem={() =>
                setBlocks((prev) =>
                  prev.map((x, k) => (k === i && x.type === 'checklist' ? { ...x, items: [...x.items, { text: '', checked: false }] } : x)),
                )
              }
              onKeyDown={handleBlockKeyDown(i)}
              onMove={(d) => move(i, d)}
              onRemove={() => remove(i)}
              onDuplicate={() => duplicate(i)}
              onChangeType={(t) => changeType(i, t)}
              onInsertAfter={() => {
                setInsertAt(i + 1)
                setSlashQuery('')
                const row = rootRef.current?.querySelector<HTMLElement>(`[data-block-row="${i}"]`)
                const rootRect = rootRef.current?.getBoundingClientRect()
                const rect = row?.getBoundingClientRect()
                setSlashAnchor(rect && rootRect ? { top: rect.bottom - rootRect.top + 4, left: rect.left - rootRect.left + 36 } : { top: 0, left: 0 })
              }}
            />
          ))}
        </div>
      )}

      {insertAt !== null && slashAnchor ? (
        <div
          data-block-inserter
          data-testid="block-inserter"
          role="dialog"
          aria-label="插入内容块"
          className="absolute z-30 w-72 overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-lift"
          style={{ top: slashAnchor.top, left: Math.max(8, slashAnchor.left) }}
        >
          <div className="flex items-center gap-2 border-b border-hairline px-2.5 py-2">
            <Plus className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <input
              autoFocus
              data-testid="block-inserter-query"
              value={slashQuery}
              onChange={(e) => setSlashQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && filtered[0]) {
                  e.preventDefault()
                  insertBlock(insertAt, filtered[0])
                }
              }}
              placeholder="输入以筛选：代码 / 表格 / mermaid…"
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            <span className="font-mono text-[10px] text-muted-foreground">↑↓ Enter</span>
          </div>
          <ul className="max-h-72 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <li className="px-2 py-3 text-center text-[11px] text-muted-foreground">无匹配块类型</li>
            ) : (
              filtered.map((t, k) => {
                const m = BLOCK_TYPE_META[t]
                const Icon = m.icon
                return (
                  <li key={t}>
                    <button
                      type="button"
                      data-testid={`block-inserter-option-${t}`}
                      data-focused={k === 0 || undefined}
                      onClick={() => insertBlock(insertAt, t)}
                      className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-raised text-muted-foreground">
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-foreground">{m.label}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">{m.hint}</span>
                      </span>
                      <span className="ml-auto font-mono text-[10px] text-muted-foreground">/{m.slash}</span>
                    </button>
                  </li>
                )
              })
            )}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

interface BlockRowProps {
  block: RichDocumentBlock
  index: number
  total: number
  selected: boolean
  onSelect: () => void
  onChangeText: (v: string) => void
  onChangeKind: (k: RichCalloutKind) => void
  onChangeLevel: (l: 1 | 2 | 3 | 4) => void
  onChangeChecklist: (k: number, checked?: boolean, text?: string) => void
  onChangeTable: (r: number, c: number, v: string) => void
  onChangeDetails: (summary?: string, body?: string, open?: boolean) => void
  onChangeImage: (alt?: string, src?: string, caption?: string) => void
  setLanguage: (v: string) => void
  setFileHint: (v: string) => void
  onAddColumn: () => void
  onAddRow: () => void
  onRemoveRow: (r: number) => void
  onAddItem: () => void
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => void
  onMove: (d: -1 | 1) => void
  onRemove: () => void
  onDuplicate: () => void
  onChangeType: (t: InsertableBlockType) => void
  onInsertAfter: () => void
}

const FIELD = 'w-full resize-none rounded-md border border-transparent bg-transparent px-1 py-1 text-[14px] leading-6 text-foreground outline-none hover:border-hairline focus:border-brand focus:bg-card'

function BlockRow(p: BlockRowProps) {
  const { block: b, index, selected } = p
  const meta = BLOCK_TYPE_META[b.type as InsertableBlockType]
  const typeLabel = meta?.label ?? b.type
  return (
    <div
      data-block-row={index}
      data-testid={`block-row-${index}`}
      data-block-type={b.type}
      onClick={(e) => {
        e.stopPropagation()
        p.onSelect()
      }}
      className={`group relative flex gap-2 rounded-lg border px-2 py-1.5 transition-colors ${
        selected ? 'border-brand/50 bg-selected' : 'border-transparent hover:border-hairline'
      }`}
    >
      {/* Selection bar (left gutter) */}
      <div
        className={`flex w-7 shrink-0 flex-col items-center gap-0.5 pt-1 transition-opacity ${
          selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-70'
        }`}
      >
        <span className="font-mono text-[10px] text-muted-foreground" title={typeLabel}>
          {index + 1}
        </span>
        <button type="button" aria-label="上移" title="上移" data-testid={`block-up-${index}`} disabled={index === 0} onClick={() => p.onMove(-1)} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-30">
          <ArrowUp className="h-3 w-3" aria-hidden="true" />
        </button>
        <button type="button" aria-label="下移" title="下移" data-testid={`block-down-${index}`} disabled={index === p.total - 1} onClick={() => p.onMove(1)} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-30">
          <ArrowDown className="h-3 w-3" aria-hidden="true" />
        </button>
        <button type="button" aria-label="在下方插入" title="在下方插入（/）" data-testid={`block-insert-after-${index}`} onClick={p.onInsertAfter} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-foreground">
          <Plus className="h-3 w-3" aria-hidden="true" />
        </button>
        <button type="button" aria-label="复制块" title="复制块" data-testid={`block-duplicate-${index}`} onClick={p.onDuplicate} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-foreground">
          <Copy className="h-3 w-3" aria-hidden="true" />
        </button>
        <button type="button" aria-label="删除块" title="删除块" data-testid={`block-delete-${index}`} onClick={p.onRemove} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-destructive">
          <Trash2 className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      <div className="min-w-0 flex-1">
        {b.type === 'heading' ? (
          <div className="flex items-center gap-2">
            <select
              aria-label="标题级别"
              data-testid={`block-heading-level-${index}`}
              value={b.level}
              onChange={(e) => p.onChangeLevel(Number(e.target.value) as 1 | 2 | 3 | 4)}
              className="h-7 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground"
            >
              <option value={1}>H1</option>
              <option value={2}>H2</option>
              <option value={3}>H3</option>
              <option value={4}>H4</option>
            </select>
            <input
              data-testid={`block-field-${index}`}
              value={b.text}
              onChange={(e) => p.onChangeText(e.target.value)}
              onKeyDown={p.onKeyDown}
              placeholder="标题"
              className={`${FIELD} text-lg font-semibold`}
            />
            <span className="hidden shrink-0 font-mono text-[10px] text-muted-foreground sm:inline" title="稳定锚点 ID">
              {b.id || '—'}
            </span>
          </div>
        ) : null}
        {b.type === 'paragraph' || b.type === 'callout' ? (
          <div className="flex items-start gap-2">
            {b.type === 'callout' ? (
              <select
                aria-label="提示类型"
                data-testid={`block-callout-kind-${index}`}
                value={b.kind}
                onChange={(e) => p.onChangeKind(e.target.value as RichCalloutKind)}
                className="mt-1 h-7 shrink-0 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground"
              >
                {CALLOUT_KINDS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            ) : null}
            <textarea
              rows={Math.max(1, b.text.split('\n').length)}
              data-testid={`block-field-${index}`}
              value={b.text}
              onChange={(e) => p.onChangeText(e.target.value)}
              onKeyDown={p.onKeyDown}
              placeholder={b.type === 'callout' ? '提示内容…' : '输入文字；按 / 插入新块'}
              className={FIELD}
            />
          </div>
        ) : null}
        {b.type === 'math' ? (
          <textarea
            rows={Math.max(1, b.latex.split('\n').length)}
            data-testid={`block-field-${index}`}
            value={b.latex}
            onChange={(e) => p.onChangeText(e.target.value)}
            onKeyDown={p.onKeyDown}
            placeholder="\\frac{a}{b}"
            className={`${FIELD} font-mono`}
          />
        ) : null}
        {b.type === 'mermaid' ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <select
                aria-label="Mermaid 模板"
                data-testid={`block-mermaid-template-${index}`}
                defaultValue=""
                onChange={(e) => {
                  const tpl = MERMAID_TEMPLATES[e.target.value]
                  if (tpl) p.onChangeText(tpl)
                }}
                className="h-7 w-36 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground"
              >
                <option value="">插入模板…</option>
                {Object.keys(MERMAID_TEMPLATES).map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
              <span className="text-[11px] text-muted-foreground">阅读模式下按需懒加载渲染</span>
            </div>
            <textarea
              rows={Math.max(3, b.source.split('\n').length)}
              data-testid={`block-field-${index}`}
              value={b.source}
              onChange={(e) => p.onChangeText(e.target.value)}
              onKeyDown={p.onKeyDown}
              placeholder="graph TD"
              className={`${FIELD} font-mono text-[12.5px]`}
            />
          </div>
        ) : null}
        {b.type === 'code' ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <input
                aria-label="语言"
                data-testid={`block-code-lang-${index}`}
                value={b.language}
                onChange={(e) => p.setLanguage?.(e.target.value)}
                placeholder="语言"
                className="h-7 w-28 rounded-md border border-hairline bg-control px-1.5 text-[11px] text-foreground"
              />
              <input
                aria-label="文件提示"
                data-testid={`block-code-file-${index}`}
                value={b.file_hint ?? ''}
                onChange={(e) => p.setFileHint?.(e.target.value)}
                placeholder="文件提示（可选，如 src/app.ts）"
                className="h-7 min-w-0 flex-1 rounded-md border border-hairline bg-control px-1.5 font-mono text-[11px] text-foreground"
              />
            </div>
            <textarea
              rows={Math.max(2, b.code.split('\n').length)}
              data-testid={`block-field-${index}`}
              value={b.code}
              onChange={(e) => p.onChangeText(e.target.value)}
              onKeyDown={p.onKeyDown}
              placeholder="const x = 1"
              className={`${FIELD} font-mono text-[12.5px]`}
            />
          </div>
        ) : null}
        {b.type === 'table' ? (
          <div className="overflow-x-auto">
            <table data-testid={`block-table-${index}`} className="border-collapse text-[12px]">
              <thead>
                <tr>
                  {b.headers.map((h, c) => (
                    <th key={c} className="border border-hairline p-0">
                      <input
                        aria-label={`表头 ${c + 1}`}
                        data-testid={`block-table-header-${index}-${c}`}
                        value={h}
                        onChange={(e) => p.onChangeTable(-1, c, e.target.value)}
                        onKeyDown={p.onKeyDown}
                        className="w-32 bg-sidebar px-2 py-1 font-semibold text-foreground outline-none focus:bg-card"
                      />
                    </th>
                  ))}
                  <th className="w-8 border border-hairline p-0.5 text-center">
                    <button type="button" aria-label="新增列" data-testid={`block-table-add-col-${index}`} onClick={() => p.onAddColumn?.()} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-foreground">
                      <Plus className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className="border border-hairline p-0">
                        <input
                          aria-label={`单元格 ${r + 1},${c + 1}`}
                          data-testid={`block-table-cell-${index}-${r}-${c}`}
                          value={cell}
                          onChange={(e) => p.onChangeTable(r, c, e.target.value)}
                          onKeyDown={p.onKeyDown}
                          className="w-32 bg-transparent px-2 py-1 text-foreground outline-none focus:bg-card"
                        />
                      </td>
                    ))}
                    <td className="border border-hairline p-0.5 text-center">
                      <button type="button" aria-label="删除行" data-testid={`block-table-del-row-${index}-${r}`} onClick={() => p.onRemoveRow?.(r)} className="rounded-sm p-0.5 text-muted-foreground hover:bg-control-hover hover:text-destructive">
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" data-testid={`block-table-add-row-${index}`} onClick={() => p.onAddRow?.()} className="mt-1 inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover">
              <Plus className="h-3 w-3" aria-hidden="true" />
              新增行
            </button>
          </div>
        ) : null}
        {b.type === 'checklist' ? (
          <ul className="flex flex-col gap-0.5">
            {b.items.map((it, k) => (
              <li key={k} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`已勾选 ${k + 1}`}
                  data-testid={`block-check-${index}-${k}`}
                  checked={it.checked}
                  onChange={(e) => p.onChangeChecklist(k, e.target.checked)}
                  className="h-4 w-4 accent-[var(--bg-brand)]"
                />
                <input
                  data-testid={`block-check-text-${index}-${k}`}
                  value={it.text}
                  onChange={(e) => p.onChangeChecklist(k, undefined, e.target.value)}
                  onKeyDown={p.onKeyDown}
                  placeholder="任务项"
                  className={FIELD}
                />
              </li>
            ))}
            <li>
              <button type="button" data-testid={`block-check-add-${index}`} onClick={() => p.onAddItem?.()} className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground">
                <Plus className="h-3 w-3" aria-hidden="true" />
                新增任务项
              </button>
            </li>
          </ul>
        ) : null}
        {b.type === 'details' ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <input
                aria-label="摘要"
                data-testid={`block-details-summary-${index}`}
                value={b.summary}
                onChange={(e) => p.onChangeDetails(e.target.value)}
                onKeyDown={p.onKeyDown}
                placeholder="摘要"
                className={`${FIELD} font-semibold`}
              />
              <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                <input type="checkbox" data-testid={`block-details-open-${index}`} checked={b.default_open} onChange={(e) => p.onChangeDetails(undefined, undefined, e.target.checked)} className="h-3.5 w-3.5 accent-[var(--bg-brand)]" />
                默认展开
              </label>
            </div>
            <textarea
              rows={Math.max(2, b.body.split('\n').length)}
              data-testid={`block-field-${index}`}
              value={b.body}
              onChange={(e) => p.onChangeDetails(undefined, e.target.value)}
              onKeyDown={p.onKeyDown}
              placeholder="折叠内容（Markdown）"
              className={FIELD}
            />
          </div>
        ) : null}
        {b.type === 'image' ? (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1fr]">
            <input aria-label="图片地址" data-testid={`block-image-src-${index}`} value={b.src} onChange={(e) => p.onChangeImage(undefined, e.target.value)} onKeyDown={p.onKeyDown} placeholder="https:// 或 /path/to.png" className={`${FIELD} font-mono text-[12px]`} />
            <input aria-label="替代文本" data-testid={`block-image-alt-${index}`} value={b.alt} onChange={(e) => p.onChangeImage(e.target.value)} onKeyDown={p.onKeyDown} placeholder="alt 文本" className={`${FIELD} text-[12px]`} />
            <input aria-label="图注" data-testid={`block-image-caption-${index}`} value={b.caption ?? ''} onChange={(e) => p.onChangeImage(undefined, undefined, e.target.value)} onKeyDown={p.onKeyDown} placeholder="图注（可选）" className={`${FIELD} text-[12px] sm:col-span-2`} />
          </div>
        ) : null}
      </div>

      {/* Type switcher (right gutter) */}
      <div className={`flex shrink-0 items-start pt-1 transition-opacity ${selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-70'}`}>
        <select
          aria-label="更改块类型"
          data-testid={`block-type-${index}`}
          value={b.type}
          onChange={(e) => p.onChangeType(e.target.value as InsertableBlockType)}
          className="h-7 rounded-md border border-hairline bg-control px-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {INSERT_ORDER.map((t) => (
            <option key={t} value={t}>{BLOCK_TYPE_META[t].label}</option>
          ))}
        </select>
      </div>
    </div>
  )
}

export const MERMAID_TEMPLATES: Record<string, string> = {
  '流程图 (flowchart)': 'graph TD\n  A[需求] --> B{评审通过?}\n  B -->|是| C[实现]\n  B -->|否| A\n  C --> D[发布]',
  '时序图 (sequence)': 'sequenceDiagram\n  participant U as 用户\n  participant S as 服务端\n  U->>S: 提交请求\n  S-->>U: 返回结果',
  '状态图 (state)': 'stateDiagram-v2\n  [*] --> 草稿\n  草稿 --> 已发布: 审核\n  已发布 --> [*]',
  '饼图 (pie)': 'pie showData\n  title 占比\n  "前端" : 40\n  "后端" : 35\n  "测试" : 25',
  '甘特图 (gantt)': 'gantt\n  title 里程碑\n  dateFormat YYYY-MM-DD\n  section 开发\n  实现 :a1, 2026-01-01, 2026-01-10\n  验收 :a2, 2026-01-11, 2026-01-14',
}
