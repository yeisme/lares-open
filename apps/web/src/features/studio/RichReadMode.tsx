import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { highlightLine, normalizeLang, type CodeToken } from '@pa/ui-kit'
import { AlertTriangle, Check, CheckCircle2, ClipboardCopy, CornerDownRight, Info, Lightbulb, Link2, ShieldAlert, XCircle } from 'lucide-react'
import type { RichCalloutKind, RichDocumentBlock } from '@pa/contracts'
import { formatLatex, parseInline, safeId, type InlineNode, type MathSegment } from './markdown-blocks'
import { LazyMermaid } from './LazyMermaid'

export interface RichReadModeProps {
  blocks: RichDocumentBlock[]
  /** Heading id to scroll to on mount/update (from the TOC). */
  activeHeadingId?: string | null
  /** Called with `{ quote, headingId }` when the user selects text and chooses "quote". */
  onQuoteSelection?: (payload: { quote: string; headingId: string | null }) => void
  /** Called when the user applies Bold / Italic / Code / Link to the selection (Markdown inline syntax). */
  onFormatSelection?: (payload: SelectionFormatPayload) => void
  /** Called when the user clicks "Apply" on a code block that carries a `file_hint`. */
  onApplyCode?: (payload: { code: string; language: string; fileHint: string; blockIndex: number }) => void
  onCopyCode?: (code: string) => Promise<void> | void
  className?: string
}

const TOKEN_CLASS: Record<CodeToken['kind'], string> = {
  plain: 'text-foreground',
  keyword: 'text-[color:var(--bg-syntax-keyword)]',
  string: 'text-[color:var(--bg-syntax-string)]',
  comment: 'italic text-[color:var(--bg-syntax-comment)]',
  number: 'text-[color:var(--bg-syntax-number)]',
  add: 'text-success',
  del: 'text-destructive',
  meta: 'text-[color:var(--bg-syntax-type)]',
}

export const CALLOUT_META: Record<RichCalloutKind, { label: string; icon: typeof Info; tone: string }> = {
  NOTE: { label: '备注', icon: Info, tone: 'border-info/40 bg-info/10 text-info' },
  TIP: { label: '提示', icon: Lightbulb, tone: 'border-success/40 bg-success/10 text-success' },
  IMPORTANT: { label: '重要', icon: CornerDownRight, tone: 'border-brand/40 bg-brand-soft text-brand' },
  WARNING: { label: '警告', icon: AlertTriangle, tone: 'border-warning/40 bg-warning/10 text-warning' },
  CAUTION: { label: '危险', icon: ShieldAlert, tone: 'border-destructive/40 bg-destructive/10 text-destructive' },
}

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode {
  return nodes.map((n, i) => {
    const key = `${keyPrefix}-${i}`
    switch (n.kind) {
      case 'strong':
        return <strong key={key} className="font-semibold text-foreground">{renderInline(parseInline(n.text), key)}</strong>
      case 'em':
        return <em key={key} className="italic">{renderInline(parseInline(n.text), key)}</em>
      case 'code':
        return (
          <code key={key} className="rounded-sm bg-control px-1 py-0.5 font-mono text-[0.9em] text-foreground">
            {n.text}
          </code>
        )
      case 'strike':
        return <del key={key}>{n.text}</del>
      case 'mark':
        return <mark key={key} className="rounded-sm bg-brand-soft px-0.5 text-foreground">{n.text}</mark>
      case 'link': {
        const safe = /^(https?:|mailto:|\/|#)/i.test(n.href ?? '')
        return safe ? (
          <a key={key} href={n.href} target={n.href?.startsWith('http') ? '_blank' : undefined} rel="noreferrer noopener" className="text-brand underline-offset-2 hover:underline">
            {n.text}
          </a>
        ) : (
          <span key={key}>{n.text}</span>
        )
      }
      default:
        return <span key={key}>{n.text}</span>
    }
  })
}

function ParagraphText({ text, idPrefix }: { text: string; idPrefix: string }) {
  const lines = text.split('\n')
  const isListBlock = lines.length > 1 && lines.every((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l))
  if (isListBlock) {
    const ordered = /^\s*\d+[.)]\s+/.test(lines[0])
    const items = lines.map((l, i) => {
      const m = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l)!
      return (
        <li key={`${idPrefix}-li-${i}`} className="leading-6 text-foreground">
          {renderInline(parseInline(m[1]), `${idPrefix}-li-${i}`)}
        </li>
      )
    })
    return ordered ? <ol className="my-2 list-decimal space-y-1 pl-6">{items}</ol> : <ul className="my-2 list-disc space-y-1 pl-6">{items}</ul>
  }
  return <p className="my-2 leading-6 text-foreground">{renderInline(parseInline(text), idPrefix)}</p>
}

function MathDisplay({ latex, id }: { latex: string; id: string }) {
  const segs = useMemo(() => formatLatex(latex), [latex])
  return <MathSegments segs={segs} id={id} title={latex} />
}

/** Recursively renders segments; nested groups (frac/sqrt bodies) are formatted again so `^{}` inside them becomes <sup>. */
function MathSegments({ segs, id, title }: { segs: MathSegment[]; id: string; title?: string }) {
  return (
    <div
      data-testid={`math-block-${id}`}
      className="my-3 flex justify-center overflow-x-auto rounded-md border border-hairline bg-surface-sunken px-4 py-3 font-mono text-[15px] text-foreground"
      title={title}
    >
      <span className="whitespace-nowrap">
        {segs.map((s: MathSegment, i) => {
          const key = `${id}-m-${i}`
          switch (s.kind) {
            case 'sup':
              return <sup key={key} className="text-[0.72em]">{s.text}</sup>
            case 'sub':
              return <sub key={key} className="text-[0.72em]">{s.text}</sub>
            case 'frac':
              return (
                <span key={key} className="mx-0.5 inline-flex inline-block flex-col items-center align-middle text-[0.9em] leading-tight">
                  <span className="border-b border-foreground px-0.5"><MathSegments segs={formatLatex(s.num ?? '')} id={`${key}-n`} /></span>
                  <span className="px-0.5"><MathSegments segs={formatLatex(s.den ?? '')} id={`${key}-d`} /></span>
                </span>
              )
            case 'sqrt':
              return (
                <span key={key} className="whitespace-nowrap">
                  √<span className="border-t border-foreground pl-0.5"><MathSegments segs={formatLatex(s.num ?? '')} id={`${key}-r`} /></span>
                </span>
              )
            case 'space':
              return <span key={key}> </span>
            default:
              return <span key={key}>{s.text}</span>
          }
        })}
      </span>
    </div>
  )
}

export interface CodeBlockViewProps {
  code: string
  language: string
  fileHint?: string
  blockIndex: number
  onApplyCode?: RichReadModeProps['onApplyCode']
  onCopyCode?: RichReadModeProps['onCopyCode']
}

/** Syntax-highlighted read-only code block with Copy and (when `file_hint` exists) Apply. */
export function CodeBlockView({ code, language, fileHint, blockIndex, onApplyCode, onCopyCode }: CodeBlockViewProps) {
  const [copied, setCopied] = useState(false)
  const [applied, setApplied] = useState(false)
  const lang = normalizeLang(language)
  const lines = code.split('\n')
  const preRef = useRef<HTMLPreElement>(null)

  const handleCopy = useCallback(async () => {
    try {
      if (onCopyCode) await onCopyCode(code)
      else if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(code)
    } catch {
      /* clipboard unavailable — keep silent, the text is still selectable */
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }, [code, onCopyCode])

  const handleApply = useCallback(() => {
    if (!fileHint) return
    onApplyCode?.({ code, language, fileHint, blockIndex })
    setApplied(true)
    window.setTimeout(() => setApplied(false), 1400)
  }, [code, language, fileHint, blockIndex, onApplyCode])

  return (
    <div data-testid={`code-block-${blockIndex}`} data-language={language} className="group my-3 overflow-hidden rounded-lg border border-hairline bg-surface-sunken">
      <div className="flex items-center justify-between gap-2 border-b border-hairline bg-sidebar px-2.5 py-1.5">
        <span className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <span className="uppercase tracking-wide">{language || 'text'}</span>
          {fileHint ? (
            <span data-testid={`code-file-hint-${blockIndex}`} className="truncate text-foreground/80" title={fileHint}>
              → {fileHint}
            </span>
          ) : null}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid={`code-copy-${blockIndex}`}
            onClick={() => void handleCopy()}
            className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copied ? <Check className="h-3 w-3 text-success" aria-hidden="true" /> : <ClipboardCopy className="h-3 w-3" aria-hidden="true" />}
            {copied ? '已复制' : '复制'}
          </button>
          {fileHint ? (
            <button
              type="button"
              data-testid={`code-apply-${blockIndex}`}
              onClick={handleApply}
              className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] text-brand hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {applied ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : <XCircle className="h-3 w-3" aria-hidden="true" />}
              {applied ? '已应用' : '应用'}
            </button>
          ) : null}
        </div>
      </div>
      <pre ref={preRef} data-testid={`code-pre-${blockIndex}`} className="overflow-x-auto px-3 py-2.5 font-mono text-[12.5px] leading-5">
        <code>
          {lines.map((line, i) => (
            <div key={i} className="flex">
              <span aria-hidden="true" className="w-8 shrink-0 select-none pr-3 text-right text-[color:var(--bg-syntax-comment)] opacity-60">
                {i + 1}
              </span>
              <span className="whitespace-pre">
                {lang
                  ? highlightLine(line, lang).map((t, j) => (
                      <span key={j} className={TOKEN_CLASS[t.kind]}>{t.text}</span>
                    ))
                  : line}
              </span>
            </div>
          ))}
        </code>
      </pre>
    </div>
  )
}

export type SelectionFormat = 'bold' | 'italic' | 'code' | 'link' | 'quote'

export interface SelectionFormatPayload {
  format: SelectionFormat
  /** The raw selected text (before wrapping). */
  text: string
  /** The markdown-wrapped result, ready to paste / replace with. */
  markdown: string
  headingId: string | null
}

/** Wraps selected text in the chosen Markdown inline syntax (pure; exported for tests). */
export function formatSelectionMarkdown(format: SelectionFormat, text: string, href = ''): string {
  const t = text.trim()
  switch (format) {
    case 'bold':
      return `**${t}**`
    case 'italic':
      return `*${t}*`
    case 'code':
      return t.includes('`') ? `\`\`${t}\`\`` : `\`${t}\``
    case 'link': {
      const safe = /^(https?:|mailto:|\/|#)/i.test(href) ? href : 'https://'
      return `[${t}](${safe})`
    }
    case 'quote':
      return `> ${t}`
  }
}

const FORMAT_META: Array<{ id: SelectionFormat; label: string; title: string }> = [
  { id: 'bold', label: 'B', title: '加粗 **text**' },
  { id: 'italic', label: 'I', title: '斜体 *text*' },
  { id: 'code', label: '</>', title: '行内代码 `text`' },
  { id: 'link', label: '🔗', title: '链接 [text](url)' },
]

/** Selection bar ("highlight-to-quote" + Markdown formatting): appears above the user's text selection inside the article. */
export function SelectionQuoteBar({
  rect,
  onQuote,
  onDismiss,
  text,
  onFormat,
}: {
  rect: { top: number; left: number; width: number }
  onQuote: () => void
  onDismiss: () => void
  /** Selected text; when provided the Markdown formatting actions (B / I / </> / 🔗) are shown. */
  text?: string
  onFormat?: (format: SelectionFormat, markdown: string, href?: string) => void
}) {
  const [linkHref, setLinkHref] = useState<string | null>(null)
  const doFormat = (f: SelectionFormat) => {
    if (!onFormat || text === undefined) return
    if (f === 'link') {
      // Two-step: first click reveals the URL input; second confirms.
      if (linkHref === null) {
        setLinkHref('')
        return
      }
      onFormat('link', formatSelectionMarkdown('link', text, linkHref), linkHref)
      setLinkHref(null)
      return
    }
    onFormat(f, formatSelectionMarkdown(f, text))
  }
  return (
    <div
      role="toolbar"
      aria-label="选中操作"
      data-testid="selection-quote-bar"
      className="absolute z-20 flex -translate-y-full items-center gap-0.5 rounded-md border border-hairline bg-card px-1 py-1 shadow-hud-float"
      style={{ top: rect.top - 6, left: rect.left + rect.width / 2, transform: 'translate(-50%, -100%)' }}
      onMouseDown={(e) => e.preventDefault() /* keep the DOM selection while clicking the bar */}
    >
      {onFormat && text !== undefined ? (
        <>
          {FORMAT_META.map((f) => (
            <button
              key={f.id}
              type="button"
              data-testid={`selection-format-${f.id}`}
              aria-pressed={f.id === 'link' && linkHref !== null}
              title={f.title}
              onClick={() => doFormat(f.id)}
              className={`inline-flex h-7 min-w-7 items-center justify-center rounded-sm px-1.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                f.id === 'bold' ? 'font-bold' : f.id === 'italic' ? 'italic' : f.id === 'code' ? 'font-mono' : ''
              } ${f.id === 'link' && linkHref !== null ? 'bg-selected text-brand' : ''}`}
            >
              {f.id === 'link' ? <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> : f.label}
            </button>
          ))}
          {linkHref !== null ? (
            <input
              type="url"
              data-testid="selection-link-href"
              autoFocus
              value={linkHref}
              onChange={(e) => setLinkHref(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  doFormat('link')
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setLinkHref(null)
                }
              }}
              placeholder="https://…"
              aria-label="链接地址"
              className="h-7 w-36 rounded-sm border border-hairline bg-surface-sunken px-1.5 text-[11px] text-foreground focus:outline-none"
            />
          ) : null}
          <span className="mx-0.5 h-4 w-px bg-hairline" aria-hidden="true" />
        </>
      ) : null}
      <button
        type="button"
        data-testid="selection-quote-action"
        onClick={onQuote}
        className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CornerDownRight className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
        引用给 Agent
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭"
        className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground"
      >
        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}

export function RichReadMode({
  blocks,
  activeHeadingId = null,
  onQuoteSelection,
  onFormatSelection,
  onApplyCode,
  onCopyCode,
  className = '',
}: RichReadModeProps) {
  const articleRef = useRef<HTMLElement>(null)
  const [selection, setSelection] = useState<{ text: string; rect: { top: number; left: number; width: number }; headingId: string | null } | null>(null)

  // Scroll to active heading (TOC click)
  useEffect(() => {
    if (!activeHeadingId || !articleRef.current) return
    const el = articleRef.current.querySelector<HTMLElement>(`[data-heading-id="${CSS.escape ? CSS.escape(activeHeadingId) : activeHeadingId}"]`)
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [activeHeadingId])

  const handleMouseUp = useCallback((e: MouseEvent<HTMLElement>) => {
    if (typeof window === 'undefined') return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !articleRef.current) {
      setSelection(null)
      return
    }
    const text = sel.toString().trim()
    if (!text) {
      setSelection(null)
      return
    }
    const range = sel.getRangeAt(0)
    const articleRect = articleRef.current.getBoundingClientRect()
    // `Range.getBoundingClientRect` is unavailable in some engines (jsdom); fall back to the article origin.
    const rangeRect = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : { top: articleRect.top, left: articleRect.left, width: articleRect.width }
    // Nearest heading above the selection (if any). Uses positional bitmasks directly instead of the
    // `NodeFilter`/`Node` globals so it also works in minimal DOM embeddings (and test environments).
    const DOCUMENT_POSITION_FOLLOWING = 4
    let headingId: string | null = null
    for (const h of Array.from(articleRef.current.querySelectorAll<HTMLElement>('[data-heading-id]'))) {
      if (h.compareDocumentPosition(range.startContainer) & DOCUMENT_POSITION_FOLLOWING) headingId = h.dataset.headingId ?? null
    }
    setSelection({
      text,
      headingId,
      rect: {
        top: rangeRect.top - articleRect.top,
        left: rangeRect.left - articleRect.left,
        width: rangeRect.width,
      },
    })
    void e
  }, [])

  const dismiss = useCallback(() => setSelection(null), [])

  const handleQuote = useCallback(() => {
    if (!selection) return
    onQuoteSelection?.({ quote: selection.text, headingId: selection.headingId })
    setSelection(null)
  }, [selection, onQuoteSelection])

  const handleFormat = useCallback(
    (format: SelectionFormat, markdown: string, href?: string) => {
      if (!selection) return
      onFormatSelection?.({ format, text: selection.text, markdown, headingId: selection.headingId, ...(href !== undefined ? { href } : {}) })
      setSelection(null)
    },
    [selection, onFormatSelection],
  )

  return (
    <article
      ref={articleRef}
      data-testid="rich-read-mode"
      onMouseUp={handleMouseUp}
      className={`relative max-w-none px-5 py-4 text-[14px] text-foreground lg:px-8 ${className}`}
    >
      {selection ? (
        <SelectionQuoteBar
          rect={selection.rect}
          text={selection.text}
          onQuote={handleQuote}
          onDismiss={dismiss}
          onFormat={onFormatSelection ? handleFormat : undefined}
        />
      ) : null}
      {blocks.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">文档为空</p>
      ) : (
        blocks.map((b, i) => <ReadBlock key={i} block={b} index={i} onApplyCode={onApplyCode} onCopyCode={onCopyCode} />)
      )}
    </article>
  )
}

function ReadBlock({ block: b, index, onApplyCode, onCopyCode }: { block: RichDocumentBlock; index: number; onApplyCode: RichReadModeProps['onApplyCode']; onCopyCode: RichReadModeProps['onCopyCode'] }) {
  switch (b.type) {
    case 'heading': {
      const Tag = (`h${Math.min(6, b.level)}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6')
      const size = b.level === 1 ? 'text-title' : b.level === 2 ? 'text-display' : b.level === 3 ? 'text-xl' : 'text-lg'
      return (
        <Tag
          id={b.id}
          data-testid={`heading-${b.id}`}
          data-heading-id={b.id}
          className={`group mt-5 mb-2 scroll-mt-24 font-semibold tracking-tight text-foreground first:mt-0 ${size}`}
        >
          {b.text}
        </Tag>
      )
    }
    case 'paragraph':
      return <ParagraphText text={b.text} idPrefix={`p-${index}`} />
    case 'callout': {
      const meta = CALLOUT_META[b.kind]
      const Icon = meta.icon
      return (
        <aside data-testid={`callout-${b.kind.toLowerCase()}-${index}`} className={`my-3 flex gap-2.5 rounded-lg border px-3.5 py-2.5 text-[13px] ${meta.tone}`}>
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="mb-0.5 font-semibold">{meta.label}</div>
            <div className="whitespace-pre-wrap leading-5 text-foreground/90">{b.text}</div>
          </div>
        </aside>
      )
    }
    case 'math':
      return <MathDisplay latex={b.latex} id={safeId('math', `${index}-${b.latex.slice(0, 16)}`)} />
    case 'mermaid':
      return <LazyMermaid source={b.source} blockId={`b${index}`} className="my-3" />
    case 'code':
      return <CodeBlockView code={b.code} language={b.language} fileHint={b.file_hint} blockIndex={index} onApplyCode={onApplyCode} onCopyCode={onCopyCode} />
    case 'table':
      return (
        <div data-testid={`table-block-${index}`} className="my-3 overflow-x-auto rounded-lg border border-hairline">
          <table className="w-full border-collapse text-[13px]">
            <thead className="bg-sidebar">
              <tr>
                {b.headers.map((h, c) => (
                  <th key={c} scope="col" className="border-b border-hairline px-3 py-1.5 text-left font-semibold text-foreground">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, r) => (
                <tr key={r} className="odd:bg-card even:bg-surface-sunken">
                  {row.map((cell, c) => (
                    <td key={c} className="border-b border-hairline px-3 py-1.5 align-top text-foreground">
                      {renderInline(parseInline(cell), `t-${index}-${r}-${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'checklist':
      return (
        <ul data-testid={`checklist-block-${index}`} className="my-3 space-y-1">
          {b.items.map((it, k) => (
            <li key={k} className="flex items-start gap-2 text-foreground">
              <span
                aria-hidden="true"
                className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border ${it.checked ? 'border-brand bg-brand text-brand-foreground' : 'border-hairline bg-card'}`}
              >
                {it.checked ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
              </span>
              <span className={`${it.checked ? 'text-muted-foreground line-through' : ''}`}>{renderInline(parseInline(it.text), `c-${index}-${k}`)}</span>
            </li>
          ))}
        </ul>
      )
    case 'details':
      return (
        <details data-testid={`details-block-${index}`} open={b.default_open} className="my-3 rounded-lg border border-hairline bg-card px-3.5 py-2">
          <summary className="cursor-pointer select-none text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {b.summary}
          </summary>
          <div className="mt-2 text-[13px] leading-5 text-foreground/90">
            <ParagraphText text={b.body} idPrefix={`d-${index}`} />
          </div>
        </details>
      )
    case 'image':
      return (
        <figure data-testid={`image-block-${index}`} className="my-3">
          <img src={b.src} alt={b.alt || b.src} loading="lazy" className="max-w-full rounded-lg border border-hairline" />
          {b.caption ? <figcaption className="mt-1 text-center text-xs text-muted-foreground">{b.caption}</figcaption> : null}
        </figure>
      )
  }
}
