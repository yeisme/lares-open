/**
 * Rich Text Studio — zero-dependency `raw_markdown ⇄ blocks` engine (M7).
 *
 * Hand-rolled on purpose: the studio bans TipTap / ProseMirror / Yjs and every markdown
 * library, so this module is the single source of truth for:
 *   • parsing GFM-flavoured markdown into the frozen `RichDocumentBlock` contract
 *   • serialising blocks back to markdown (round-trip stable for the supported subset)
 *   • stable GitHub-style heading IDs (slug + dedupe suffix) reused by the TOC
 *
 * Everything here is pure (no React, no DOM) so it is unit-testable in isolation.
 */
import {
  RICH_CALLOUT_KINDS,
  RichDocumentBlockSchema,
  type RichCalloutKind,
  type RichDocumentBlock,
} from '@pa/contracts'

export interface TocEntry {
  id: string
  level: number
  text: string
}

/** Callout markers follow GitHub's alert syntax: `> [!NOTE]` on the first line of a quote. */
const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^`]*)$/u
const MATH_BLOCK_RE = /^\s*(\$\$|\\\[)\s*$/
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/
const CHECKLIST_RE = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/
const BULLET_RE = /^\s*[-*+]\s+/
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/
const IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/
const ORDERED_RE = /^\s*\d+[.)]\s+/
const DETAILS_OPEN_RE = /^\s*<details(\s+open)?\s*>\s*$/
const DETAILS_CLOSE_RE = /^\s*<\/details>\s*$/
const SUMMARY_RE = /^\s*<summary>(.*?)<\/summary>\s*$/

/**
 * Minimal inline marker splitter for the read renderer: `**bold**`, `*em*`, `` `code` ``,
 * `~~strike~~`, `[text](url)`, `==highlight==`. Returns plain segments when nothing matches.
 */
export interface InlineNode {
  kind: 'text' | 'strong' | 'em' | 'code' | 'strike' | 'link' | 'mark'
  text: string
  href?: string
}

export function parseInline(text: string): InlineNode[] {
  const out: InlineNode[] = []
  // eslint-disable-next-line no-control-regex
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))|(==[^=\n]+==)/gu
  let last = 0
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0
    if (idx > last) out.push({ kind: 'text', text: text.slice(last, idx) })
    const tok = m[0]
    if (tok.startsWith('`')) out.push({ kind: 'code', text: tok.slice(1, -1) })
    else if (tok.startsWith('**')) out.push({ kind: 'strong', text: tok.slice(2, -2) })
    else if (tok.startsWith('~~')) out.push({ kind: 'strike', text: tok.slice(2, -2) })
    else if (tok.startsWith('==')) out.push({ kind: 'mark', text: tok.slice(2, -2) })
    else if (tok.startsWith('[')) {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/u.exec(tok)
      out.push(mm ? { kind: 'link', text: mm[1], href: mm[2] } : { kind: 'text', text: tok })
    } else out.push({ kind: 'em', text: tok.slice(1, -1) })
    last = idx + tok.length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out.length > 0 ? out : [{ kind: 'text', text }]
}

/** Escapes text for safe placement inside an HTML attribute or text node (no dangerouslySetInnerHTML anywhere). */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * GitHub-style slug: lowercase, strip punctuation (keeps CJK, letters, digits, `-`/`_`),
 * spaces → `-`, then a `-1`, `-2`… suffix when the slug was already handed out.
 * Deterministic for a given document, so the same heading always resolves to the same anchor.
 */
export function slugify(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
  return base
}

export function isHeadingBlock(b: RichDocumentBlock): b is Extract<RichDocumentBlock, { type: 'heading' }> {
  return b.type === 'heading'
}

/** Assigns stable, unique IDs to every heading in order (mutates copies, not the input). */
export function assignHeadingIds(blocks: RichDocumentBlock[]): RichDocumentBlock[] {
  const seen = new Map<string, number>()
  return blocks.map((b) => {
    if (b.type !== 'heading') return b
    const slug = slugify(b.text) || 'section'
    const n = seen.get(slug) ?? 0
    seen.set(slug, n + 1)
    return { ...b, id: n === 0 ? slug : `${slug}-${n}` }
  })
}

/** Headings (level 1..4 per the contract) collapsed to TOC entries in document order. */
export function buildToc(blocks: RichDocumentBlock[]): TocEntry[] {
  const out: TocEntry[] = []
  for (const b of blocks) {
    if (b.type === 'heading' && b.level >= 1 && b.level <= 4) out.push({ id: b.id, level: b.level, text: b.text })
  }
  return out
}

function splitTableRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
    } else if (ch === '|') {
      cells.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  cells.push(cur.trim())
  return cells
}

function joinTableRow(cells: string[]): string {
  return `| ${cells.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`
}

/** Collapses lines that belong to one paragraph (soft-wrapped) and strips setext fallbacks we do not model. */
function isBlank(line: string): boolean {
  return line.trim().length === 0
}

export interface ParseMarkdownOptions {
  /** Heading levels are clamped to the contract maximum (4); kept for forward-compatible callers. */
  maxHeadingLevel?: 1 | 2 | 3 | 4
}

/** Parses markdown into the frozen block contract. Unsupported constructs degrade gracefully to
 * paragraphs (never thrown), and the output always validates against `RichDocumentBlockSchema`.
 */
export function parseMarkdownToBlocks(markdown: string, opts: ParseMarkdownOptions = {}): RichDocumentBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  void opts.maxHeadingLevel
  const blocks: RichDocumentBlock[] = []
  let paragraph: string[] = []

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    const text = paragraph.join('\n').trim()
    paragraph = []
    if (text) blocks.push({ type: 'paragraph', text })
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = FENCE_RE.exec(line)
    if (fence) {
      flushParagraph()
      const marker = fence[1]
      const info = (fence[2] ?? '').trim()
      const body: string[] = []
      i++
      while (i < lines.length) {
        const close = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`).exec(lines[i])
        if (close) break
        body.push(lines[i])
        i++
      }
      i++ // consume closing fence (or EOF)
      const [lang = 'text', ...rest] = info.split(/\s+/)
      if (lang === 'mermaid') blocks.push({ type: 'mermaid', source: body.join('\n') })
      else if (lang === 'math' || lang === 'latex') blocks.push({ type: 'math', latex: body.join('\n') })
      else blocks.push({ type: 'code', language: lang || 'text', ...(rest.length ? { file_hint: rest.join(' ') } : {}), code: body.join('\n') })
      continue
    }

    const mathOpen = MATH_BLOCK_RE.exec(line)
    if (mathOpen) {
      flushParagraph()
      const closer = mathOpen[1] === '$$' ? /^\s*\$\$\s*$/ : /^\s*\\\]\s*$/
      const body: string[] = []
      i++
      while (i < lines.length && !closer.test(lines[i])) {
        body.push(lines[i])
        i++
      }
      i++
      blocks.push({ type: 'math', latex: body.join('\n').trim() })
      continue
    }

    const detailsOpen = DETAILS_OPEN_RE.exec(line)
    if (detailsOpen) {
      flushParagraph()
      const defaultOpen = Boolean(detailsOpen[1])
      let summary = 'Details'
      const body: string[] = []
      i++
      const sm = i < lines.length ? SUMMARY_RE.exec(lines[i]) : null
      if (sm) {
        summary = sm[1].trim()
        i++
      }
      while (i < lines.length && !DETAILS_CLOSE_RE.test(lines[i])) {
        body.push(lines[i])
        i++
      }
      i++
      blocks.push({ type: 'details', summary, body: body.join('\n').trim(), default_open: defaultOpen })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      flushParagraph()
      blocks.push({
        type: 'heading',
        level: Math.min(4, Math.max(1, heading[1].length)) as 1 | 2 | 3 | 4,
        id: '',
        text: heading[2].replace(/\s#+$/, '').trim(),
      })
      i++
      continue
    }

    // Blockquote / callout
    if (/^ {0,3}>/.test(line)) {
      flushParagraph()
      const quote: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quote.push(lines[i].replace(/^ {0,3}> ?/, ''))
        i++
      }
      const cm = CALLOUT_RE.exec(quote[0] ?? '')
      if (cm) {
        blocks.push({ type: 'callout', kind: cm[1] as RichCalloutKind, text: quote.slice(1).join('\n').trim() })
      } else {
        const text = quote.join('\n').trim()
        if (text) blocks.push({ type: 'paragraph', text: `> ${text}` })
      }
      continue
    }

    // GFM table: header row followed by a delimiter row
    if (line.includes('|') && i + 1 < lines.length && TABLE_DELIM_RE.test(lines[i + 1])) {
      flushParagraph()
      const headers = splitTableRow(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && !isBlank(lines[i]) && !FENCE_RE.test(lines[i])) {
        const cells = splitTableRow(lines[i])
        rows.push(headers.map((_, c) => cells[c] ?? ''))
        i++
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    if (CHECKLIST_RE.test(line)) {
      flushParagraph()
      const items: Array<{ text: string; checked: boolean }> = []
      while (i < lines.length && CHECKLIST_RE.test(lines[i])) {
        const m = CHECKLIST_RE.exec(lines[i])!
        items.push({ text: m[2].trim(), checked: m[1] !== ' ' })
        i++
      }
      blocks.push({ type: 'checklist', items })
      continue
    }

    const img = IMAGE_RE.exec(line)
    if (img) {
      flushParagraph()
      blocks.push({
        type: 'image',
        src: img[2],
        alt: img[1],
        ...(img[3] ? { caption: img[3] } : {}),
      })
      i++
      continue
    }

    if (HR_RE.test(line)) {
      flushParagraph()
      blocks.push({ type: 'paragraph', text: '---' })
      i++
      continue
    }

    // Bulleted / ordered lists are preserved verbatim as a paragraph so the raw source round-trips.
    if (BULLET_RE.test(line) || ORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && (BULLET_RE.test(lines[i]) || ORDERED_RE.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        items.push(lines[i])
        i++
      }
      blocks.push({ type: 'paragraph', text: items.join('\n') })
      continue
    }

    if (isBlank(line)) {
      flushParagraph()
      i++
      continue
    }

    paragraph.push(line.trim())
    i++
  }
  flushParagraph()

  const withIds = assignHeadingIds(blocks)
  // Defensive: never emit a block that violates the frozen contract.
  return withIds.filter((b) => RichDocumentBlockSchema.safeParse(b).success)
}

/**
 * Serialises blocks back to markdown. `parseMarkdownToBlocks(serializeBlocksToMarkdown(x))`
 * reproduces `x` for the supported subset, which is what the dual-state switch relies on.
 */
export function serializeBlocksToMarkdown(blocks: RichDocumentBlock[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        parts.push(`${'#'.repeat(b.level)} ${b.text}`)
        break
      case 'paragraph':
        parts.push(b.text)
        break
      case 'callout':
        parts.push(`> [!${b.kind}]\n${b.text.split('\n').map((line) => `> ${line}`).join('\n')}`)
        break
      case 'math':
        parts.push(`$$\n${b.latex}\n$$`)
        break
      case 'mermaid':
        parts.push('```mermaid\n' + `${b.source}\n` + '```')
        break
      case 'code': {
        const fence = b.code.includes('```') ? '````' : '```'
        const info = [b.language && b.language !== 'text' ? b.language : '', b.file_hint ?? ''].filter(Boolean).join(' ')
        parts.push(`${fence}${info}\n${b.code}\n${fence}`)
        break
      }
      case 'table':
        parts.push([joinTableRow(b.headers), joinTableRow(b.headers.map(() => '---')), ...b.rows.map(joinTableRow)].join('\n'))
        break
      case 'checklist':
        parts.push(b.items.map((item) => `- [${item.checked ? 'x' : ' '}] ${item.text}`).join('\n'))
        break
      case 'details':
        parts.push(`<details${b.default_open ? ' open' : ''}>\n<summary>${b.summary}</summary>\n\n${b.body}\n\n</details>`)
        break
      case 'image':
        parts.push(`![${b.alt}](${b.src}${b.caption ? ` "${b.caption}"` : ''})`)
        break
    }
  }
  return parts.join('\n\n') + (parts.length ? '\n' : '')
}

export const HEADING_LEVELS = [1, 2, 3, 4] as const
export const CALLOUT_KINDS: readonly RichCalloutKind[] = RICH_CALLOUT_KINDS

/** Block types the `/` inserter may create from scratch (everything except `heading`, which has its own toolbar). */
export const INSERTABLE_BLOCK_TYPES = [
  'paragraph',
  'heading',
  'callout',
  'math',
  'mermaid',
  'code',
  'table',
  'checklist',
  'details',
  'image',
] as const satisfies readonly RichDocumentBlock['type'][]
export type InsertableBlockType = (typeof INSERTABLE_BLOCK_TYPES)[number]

/** A freshly inserted block starts in a valid, contract-conforming shape. */
export function createEmptyBlock(type: InsertableBlockType, ordinal: number): RichDocumentBlock {
  switch (type) {
    case 'heading':
      return { type: 'heading', level: 2, id: `new-heading-${ordinal}`, text: '新小节' }
    case 'paragraph':
      return { type: 'paragraph', text: '' }
    case 'callout':
      return { type: 'callout', kind: 'NOTE', text: '' }
    case 'math':
      return { type: 'math', latex: 'E = mc^2' }
    case 'mermaid':
      return { type: 'mermaid', source: 'graph TD\n  A[开始] --> B[结束]' }
    case 'code':
      return { type: 'code', language: 'ts', code: '' }
    case 'table':
      return { type: 'table', headers: ['列 A', '列 B'], rows: [['', '']] }
    case 'checklist':
      return { type: 'checklist', items: [{ text: '', checked: false }] }
    case 'details':
      return { type: 'details', summary: '详情', body: '', default_open: false }
    case 'image':
      return { type: 'image', src: '', alt: '' }
  }
}

/** JSON Patch-ish edit of a block's text-bearing field, used by the native edit mode. */
export function updateBlockText(block: RichDocumentBlock, value: string): RichDocumentBlock {
  switch (block.type) {
    case 'heading':
      return { ...block, text: value }
    case 'paragraph':
    case 'callout':
      return { ...block, text: value }
    case 'math':
      return { ...block, latex: value }
    case 'mermaid':
      return { ...block, source: value }
    case 'code':
      return { ...block, code: value }
    case 'details':
      return { ...block, body: value }
    case 'image':
      return { ...block, alt: value }
    case 'table':
    case 'checklist':
      return block
  }
}

/** Re-derives heading IDs after an edit while keeping IDs of unchanged headings stable. */
export function reconcileHeadingIds(blocks: RichDocumentBlock[]): RichDocumentBlock[] {
  const before = new Map<string, string>()
  for (const b of blocks) if (b.type === 'heading' && b.id) before.set(b.text, b.id)
  const reissued = assignHeadingIds(blocks)
  return reissued.map((b) => {
    if (b.type !== 'heading') return b
    const kept = before.get(b.text)
    return kept && !reissued.some((o) => o !== b && o.type === 'heading' && o.id === kept) ? { ...b, id: kept } : b
  })
}

// ---------------------------------------------------------------------------
// Lightweight LaTeX → formatted display (no KaTeX; zero deps). Produces a compact
// readable rendering using Unicode + <sup>/<sub> markup strings that the caller
// renders through a tiny whitelist tokeniser (never raw HTML injection).
// ---------------------------------------------------------------------------

export interface MathSegment {
  kind: 'text' | 'sup' | 'sub' | 'frac' | 'sqrt' | 'space'
  text: string
  sup?: string
  sub?: string
  num?: string
  den?: string
}

const GREEK: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
}
const SYMBOLS: Record<string, string> = {
  times: '×', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', equiv: '≡', propto: '∝', infty: '∞', partial: '∂', nabla: '∇', cdot: '·', ast: '∗',
  in: '∈', notin: '∉', subset: '⊂', supset: '⊃', cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃',
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', to: '→', rightarrow: '→',
  leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', sum: '∑', prod: '∏', int: '∫',
}

function group(src: string, start: number): [string, number] {
  // start points at '{'
  if (src[start] !== '{') {
    const m = /^[A-Za-z0-9]/.exec(src.slice(start))
    return m ? [m[0], start + 1] : ['', start + 1]
  }
  let depth = 0
  for (let j = start; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') {
      depth--
      if (depth === 0) return [src.slice(start + 1, j), j + 1]
    }
  }
  return [src.slice(start + 1), src.length]
}

/** Converts a LaTeX expression into display segments. Unknown macros are left as readable text. */
export function formatLatex(latex: string): MathSegment[] {
  const src = latex.replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim()
  const out: MathSegment[] = []
  let buf = ''
  const flush = () => {
    if (buf) {
      out.push({ kind: 'text', text: buf })
      buf = ''
    }
  }
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') {
      const m = /^\\([A-Za-z]+)/.exec(src.slice(i))
      if (m) {
        flush()
        const name = m[1]
        i += m[0].length
        if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
          const [num, a] = group(src, i)
          const [den, b] = group(src, a)
          out.push({ kind: 'frac', text: `${num}/${den}`, num, den })
          i = b
        } else if (name === 'sqrt') {
          const [rad, a] = group(src, i)
          out.push({ kind: 'sqrt', text: `√${rad}`, num: rad })
          i = a
        } else if (name === 'text' || name === 'mathrm' || name === 'mathbf' || name === 'mathit') {
          const [t, a] = group(src, i)
          buf += t
          i = a
        } else if (name === 'left' || name === 'right' || name === 'displaystyle' || name === 'quad' || name === 'qquad') {
          if (name === 'quad') buf += ' '
          if (name === 'qquad') buf += '  '
        } else if (name === ',') {
          buf += ' '
        } else if (GREEK[name]) {
          buf += GREEK[name]
        } else if (SYMBOLS[name]) {
          buf += SYMBOLS[name]
        } else {
          buf += name
        }
        continue
      }
      const punct = src[i + 1]
      flush()
      if (punct === '{' || punct === '}') {
        i++
        continue
      }
      if (punct && PUNCT_MAP[punct]) buf += PUNCT_MAP[punct]
      else if (punct) buf += punct
      i += 2
      continue
    }
    if (ch === '^' || ch === '_') {
      const [g, a] = group(src, i + 1)
      flush()
      out.push({ kind: ch === '^' ? 'sup' : 'sub', text: g })
      i = a
      continue
    }
    if (ch === '{' || ch === '}') {
      i++
      continue
    }
    buf += ch
    i++
  }
  flush()
  return out
}

const PUNCT_MAP: Record<string, string> = { ',': ' ', ';': ' ', ':': ' ', '!': '', '{': '', '}': '' }

// ---------------------------------------------------------------------------
// SVG sanitiser shared by LazyMermaid and any inline-SVG preview (Media > svg).
// Whitelist-based: unknown elements and every `on*` / URL-bearing attribute are dropped.
// ---------------------------------------------------------------------------

const SVG_ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan',
  'title', 'desc', 'defs', 'marker', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'style', 'use', 'symbol', 'pattern', 'image', 'foreignObject', 'filter', 'feGaussianBlur', 'feOffset', 'feMerge', 'feMergeNode', 'feDropShadow', 'mask', 'switch', 'a', 'textPath', 'animate', 'label', 'foreignobject',
])
// Elements that can execute script or load remote content — stripped unconditionally.
const SVG_FORBIDDEN_ELEMENTS = new Set(['script', 'iframe', 'object', 'embed', 'audio', 'video', 'canvas', 'foreignObject', 'foreignobject', 'annotation-xml'])
const SVG_ALLOWED_ATTRS = new Set([
  'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'fill-opacity', 'fill-rule',
  'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points', 'transform', 'transform-origin',
  'viewBox', 'preserveAspectRatio', 'xmlns', 'xmlns:xlink', 'version', 'id', 'class', 'opacity', 'offset', 'stop-color', 'stop-opacity',
  'font-size', 'font-family', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'alignment-baseline', 'letter-spacing',
  'xlink:href', 'href', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'gradientUnits', 'gradientTransform',
  'patternUnits', 'patternTransform', 'clipPathUnits', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient', 'markerUnits', 'style', 'role', 'aria-label', 'aria-hidden', 'aria-labelledby', 'focusable', 'vector-effect', 'paint-order', 'shape-rendering', 'color', 'in', 'in2', 'result', 'stdDeviation', 'dx', 'dy', 'flood-color', 'flood-opacity', 'systemLanguage', 'requiredFeatures', 'path', 'startOffset', 'method', 'spacing', 'lengthAdjust', 'type', 'values', 'keyTimes', 'dur', 'repeatCount', 'begin', 'attributeName', 'to', 'from', 'by', 'additive', 'accumulate', 'calcMode',
])
const SVG_URL_ATTRS = new Set(['href', 'xlink:href'])

export interface SanitizeSvgResult {
  svg: string
  removed: string[]
}

export function sanitizeSvg(input: string): SanitizeSvgResult {
  const removed: string[] = []
  // Remove comments (could hide payloads) and CDATA blocks, then drop forbidden elements with content
  let out = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
  out = out.replace(/<\s*(script|iframe|object|embed|audio|video|canvas|foreignObject|annotation-xml)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, (_m, tag: string) => {
    removed.push(`<${tag}>`)
    return ''
  })
  // Drop self-closing / unclosed forbidden elements
  out = out.replace(/<\s*(script|iframe|object|embed|audio|video|canvas|foreignObject|annotation-xml)\b[^>]*\/?\s*>/gi, (_m, tag: string) => {
    removed.push(`<${tag}>`)
    return ''
  })
  // Processing instructions / doctype
  out = out.replace(/<\?[\s\S]*?\?>/g, () => {
    removed.push('<?xml?>')
    return ''
  }).replace(/<!doctype[^>]*>/gi, () => {
    removed.push('<!doctype>')
    return ''
  })

  // Attribute-level scrub on every remaining tag
  out = out.replace(/<([a-zA-Z][\w:-]*)([^<>]*?)\/?>/g, (_full, tag: string, attrs: string) => {
    if (!SVG_ALLOWED_ELEMENTS.has(tag) && !SVG_FORBIDDEN_ELEMENTS.has(tag)) {
      removed.push(`<${tag}>`)
      return ''
    }
    const clean = attrs.replace(/\s([a-zA-Z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g, (_a, name: string, _q: string, dq?: string, sq?: string, uq?: string) => {
      const value = dq ?? sq ?? uq ?? ''
      const lower = name.toLowerCase()
      if (lower.startsWith('on') || lower === 'formaction' || lower === 'srcdoc') {
        removed.push(`${tag}[${name}]`)
        return ''
      }
      if (!SVG_ALLOWED_ATTRS.has(name) && !SVG_ALLOWED_ATTRS.has(lower)) {
        removed.push(`${tag}[${name}]`)
        return ''
      }
      if (SVG_URL_ATTRS.has(lower)) {
        const v = value.trim().toLowerCase()
        if (!(v.startsWith('#') || v.startsWith('data:image/') || v === '')) {
          removed.push(`${tag}[${name}]`)
          return ''
        }
      }
      if (lower === 'style' && /(expression|javascript:|url\(|@import|behavior)/i.test(value)) {
        removed.push(`${tag}[style]`)
        return ''
      }
      if ((lower === 'fill' || lower === 'stroke' || lower === 'color' || lower === 'flood-color' || lower === 'stop-color') && /url\(|javascript:/i.test(value)) {
        removed.push(`${tag}[${name}]`)
        return ''
      }
      return ` ${name}="${value.replace(/"/g, '&quot;')}"`
    })
    return `<${tag}${clean}>`
  })

  // Any stray script text that survived (e.g. unbalanced) is removed as well
  out = out.replace(/<\/?\s*script\b[^>]*>/gi, () => {
    removed.push('<script>')
    return ''
  })
  // Style blocks: keep only if they do not contain url()/expression/@import
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, css: string) => {
    if (/(expression|javascript:|url\(|@import|behavior|-moz-binding)/i.test(css)) {
      removed.push('<style>')
      return ''
    }
    return m
  })
  return { svg: out, removed }
}

/** DOM-safe id for an element keyed by arbitrary text (reuses the heading slug rules). */
export function safeId(prefix: string, key: string): string {
  return `${prefix}-${slugify(key) || 'x'}`
}

export interface SourceHeading {
  level: number
  text: string
  line: number
}

/**
 * ATX heading outline for the raw source mode gutter — mirrors the server's `studioHeadings`
 * (fenced code blocks are skipped) so the client outline agrees with `GET /mira/studio/document`.
 */
export function studioHeadingsClient(markdown: string): SourceHeading[] {
  const out: SourceHeading[] = []
  let fence: string | undefined
  markdown.split(/\r?\n/).forEach((line, i) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (m) {
      if (!fence) fence = m[1]![0]
      else if (m[1]![0] === fence) fence = undefined
      return
    }
    if (fence) return
    const h = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) out.push({ level: h[1]!.length, text: h[2]!, line: i + 1 })
  })
  return out
}
