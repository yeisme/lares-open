import * as React from 'react'
import { TOKEN_CLASS, highlightLine } from './code-highlight'
import { cn } from './primitives'

/** 文本类成果的安全渲染：全部走文本节点，绝不使用 dangerouslySetInnerHTML。 */

export type MdBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[]; /** 任务清单：`- [ ]` / `- [x]`；普通项为 undefined */ checks?: (boolean | undefined)[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; text: string }
  | { type: 'table'; rows: string[][] }

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: MdBlock[] = []
  let i = 0
  const isSpecial = (l: string) => /^(#{1,3}\s|```|>\s?|[-*]\s|\d+\.\s|\|)/.test(l)
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = /^```(\S*)/.exec(line)
    if (fence) {
      const buf: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++])
      i++
      out.push({ type: 'code', lang: fence[1] ?? '', text: buf.join('\n') })
      continue
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line)
    if (h) {
      out.push({ type: 'heading', level: h[1].length as 1 | 2 | 3, text: h[2] })
      i++
      continue
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''))
      out.push({ type: 'quote', text: buf.join(' ') })
      continue
    }
    if (line.trimStart().startsWith('|')) {
      const rows: string[][] = []
      while (i < lines.length && lines[i].trimStart().startsWith('|')) {
        const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
        i++
        if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue
        rows.push(cells)
      }
      out.push({ type: 'table', rows })
      continue
    }
    const li = /^([-*]|\d+\.)\s+/.exec(line)
    if (li) {
      const ordered = /\d/.test(li[1])
      const items: string[] = []
      const checks: (boolean | undefined)[] = []
      while (i < lines.length) {
        const m = /^([-*]|\d+\.)\s+(.*)$/.exec(lines[i])
        if (!m || /\d/.test(m[1]) !== ordered) break
        const box = /^\[([ xX])\]\s+(.*)$/.exec(m[2])
        items.push(box ? box[2] : m[2])
        checks.push(box ? box[1] !== ' ' : undefined)
        i++
      }
      out.push(checks.some((c) => c !== undefined) ? { type: 'list', ordered, items, checks } : { type: 'list', ordered, items })
      continue
    }
    const buf: string[] = []
    while (i < lines.length && lines[i].trim() && !(buf.length && isSpecial(lines[i]))) buf.push(lines[i++])
    out.push({ type: 'paragraph', text: buf.join(' ') })
  }
  return out
}

/** 行内：**粗体**、*斜体*、~~删除线~~、`代码`；链接 [文字](地址) 只显示为「文字（地址）」文本，不生成可点击元素。 */
export function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|~~[^~]+~~|(?<![\w*])\*[^*\s][^*]*\*(?![\w*])|`[^`]+`|\[[^\]]+\]\([^)]+\))/g
  let last = 0
  let k = 0
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0
    if (idx > last) nodes.push(text.slice(last, idx))
    const tok = m[0]
    if (tok.startsWith('**')) nodes.push(<strong key={k++}>{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('~~')) nodes.push(<del key={k++} className="text-muted-foreground">{tok.slice(2, -2)}</del>)
    else if (tok.startsWith('*')) nodes.push(<em key={k++}>{tok.slice(1, -1)}</em>)
    else if (tok.startsWith('`')) nodes.push(<code key={k++} className="rounded bg-muted px-1 font-mono text-[0.92em]">{tok.slice(1, -1)}</code>)
    else {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)
      nodes.push(<span key={k++} className="underline decoration-dotted">{lm ? `${lm[1]}（${lm[2]}）` : tok}</span>)
    }
    last = idx + tok.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

/** 卡片与列表行里的纯文本摘要：去掉 Markdown 记号，清单项保留成「☐ / ☑」 */
export function stripMarkdown(src: string): string {
  return src
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n([\s\S]*?)(```|$)/g, '$1')
    .split('\n')
    .map((l) =>
      l
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s?/, '')
        .replace(/^\s*([-*]|\d+\.)\s+\[[xX]\]\s+/, '☑ ')
        .replace(/^\s*([-*]|\d+\.)\s+\[ \]\s+/, '☐ ')
        .replace(/^\s*[-*]\s+/, '· ')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/~~([^~]+)~~/g, '$1')
        .replace(/(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .trim(),
    )
    .filter(Boolean)
    .join(' ')
}

export function SafeMarkdown({ source, className }: { source: string; className?: string }) {
  const blocks = React.useMemo(() => parseMarkdown(source), [source])
  return (
    <div className={cn('space-y-3 text-sm leading-relaxed text-foreground', className)} data-testid="safe-markdown">
      {blocks.map((b, i) => {
        switch (b.type) {
          case 'heading':
            return (
              <p key={i} role="heading" aria-level={b.level + 1} className={cn('font-semibold', b.level === 1 ? 'text-xl' : b.level === 2 ? 'text-base' : 'text-sm')}>
                {renderInline(b.text)}
              </p>
            )
          case 'list': {
            const Tag = b.ordered ? 'ol' : 'ul'
            if (b.checks)
              return (
                <ul key={i} className="space-y-1" data-testid="md-checklist">
                  {b.items.map((it, j) => {
                    const c = b.checks![j]
                    return (
                      <li key={j} className="flex items-start gap-2" data-checked={c === undefined ? undefined : String(c)}>
                        {c === undefined ? (
                          <span aria-hidden="true" className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground" />
                        ) : (
                          <span
                            role="img"
                            aria-label={c ? '已勾选' : '未勾选'}
                            className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-sm ring-1 ring-inset', c ? 'bg-foreground text-background ring-foreground' : 'ring-border')}
                          >
                            {c ? (
                              <svg viewBox="0 0 12 12" className="size-3" aria-hidden="true">
                                <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            ) : null}
                          </span>
                        )}
                        <span className={cn('min-w-0', c && 'text-muted-foreground line-through')}>{renderInline(it)}</span>
                      </li>
                    )
                  })}
                </ul>
              )
            return (
              <Tag key={i} className={cn('space-y-1 pl-5', b.ordered ? 'list-decimal' : 'list-disc')}>
                {b.items.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </Tag>
            )
          }
          case 'code':
            return <CodeView key={i} text={b.text} language={b.lang} compact />
          case 'table':
            return <CsvRows key={i} rows={b.rows} />
          case 'quote':
            return (
              <blockquote key={i} className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {renderInline(b.text)}
              </blockquote>
            )
          default:
            return <p key={i}>{renderInline(b.text)}</p>
        }
      })}
    </div>
  )
}

export function CodeView({ text, language, compact, className }: { text: string; language?: string; compact?: boolean; className?: string }) {
  const lines = React.useMemo(() => text.replace(/\n$/, '').split('\n'), [text])
  return (
    <div className={cn('overflow-hidden rounded-md bg-muted', className)} data-testid="code-view">
      {language ? <div className="px-3 pt-2 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">{language}</div> : null}
      <pre className={cn('overflow-auto px-3 py-2 font-mono text-xs leading-5 text-foreground', compact ? 'max-h-64' : 'max-h-[70vh]')} tabIndex={0}>
        <code>
          {lines.map((l, i) => (
            <div key={i} className="flex gap-3">
              <span aria-hidden="true" className="w-8 shrink-0 select-none text-right tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <span className="whitespace-pre">
                {l
                  ? highlightLine(l, language).map((tk, j) => (tk.kind === 'plain' ? <React.Fragment key={j}>{tk.text}</React.Fragment> : <span key={j} data-token={tk.kind} className={TOKEN_CLASS[tk.kind]}>{tk.text}</span>))
                  : ' '}
              </span>
            </div>
          ))}
        </code>
      </pre>
    </div>
  )
}

/** RFC4180 子集：双引号转义、引号内换行。 */
export function parseCsv(src: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let q = false
  const text = src.replace(/\r\n?/g, '\n')
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else q = false
      } else cell += c
    } else if (c === '"') q = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c !== ''))
}

export function CsvTable({ source, maxRows = 200, className }: { source: string; maxRows?: number; className?: string }) {
  const rows = React.useMemo(() => parseCsv(source), [source])
  return <CsvRows rows={rows} maxRows={maxRows} className={className} />
}

export function CsvRows({ rows, maxRows = 200, className }: { rows: string[][]; maxRows?: number; className?: string }) {
  if (!rows.length) return <p className="text-xs text-muted-foreground">表格是空的。</p>
  const [head, ...body] = rows
  return (
    <div className={cn('max-h-[70vh] overflow-auto rounded-md bg-muted/50', className)} tabIndex={0}>
      <table className="w-full text-left text-xs" data-testid="csv-table">
        <thead className="sticky top-0 bg-muted">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="whitespace-nowrap px-3 py-2 font-semibold text-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.slice(0, maxRows).map((r, i) => (
            <tr key={i} className="odd:bg-card/40">
              {head.map((_, j) => (
                <td key={j} className="whitespace-nowrap px-3 py-1.5 tabular-nums text-foreground">
                  {r[j] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > maxRows ? <p className="px-3 py-2 text-[11px] text-muted-foreground">仅显示前 {maxRows} 行，共 {body.length} 行。</p> : null}
    </div>
  )
}
