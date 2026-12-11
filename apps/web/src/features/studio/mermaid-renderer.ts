/**
 * Lazy Mermaid renderer chunk (M7).
 *
 * This module is ONLY pulled into the JS graph through `LazyMermaid.tsx`'s
 * `React.lazy(() => import('./mermaid-renderer'))`, which fires the first time a
 * `mermaid` block is actually mounted. Documents without a Mermaid block never
 * download or evaluate this code.
 *
 * The `mermaid` npm package is a HARD-BANNED dependency for this web app, so this
 * chunk ships a small native renderer for the diagram families Lares documents use
 * day-to-day (`flowchart` / `graph`, `sequenceDiagram`, `stateDiagram-v2`, `pie`,
 * `gantt-lite`) and, when the desktop host has registered a richer renderer on
 * `window.__LARES_MERMAID_RENDER__`, delegates to it first. Whatever produces the
 * SVG string, the result is always passed through the whitelist `sanitizeSvg`
 * before it is injected — never trusted.
 */
import { useEffect } from 'react'
import { sanitizeSvg } from './markdown-blocks'

export interface MermaidRenderInput {
  source: string
  id: string
}

export interface MermaidRenderSuccess {
  ok: true
  svg: string
  removed: string[]
  renderer: 'host' | 'native' | 'passthrough'
  diagramKind: MermaidDiagramKind | 'unknown'
}

export interface MermaidRenderFailure {
  ok: false
  error: string
  line?: number
  diagramKind: MermaidDiagramKind | 'unknown'
}

export type MermaidRenderResult = MermaidRenderSuccess | MermaidRenderFailure

export type MermaidDiagramKind = 'flowchart' | 'sequence' | 'state' | 'pie' | 'gantt' | 'class' | 'er' | 'journey' | 'gitGraph' | 'mindmap' | 'timeline' | 'quadrant' | 'xychart' | 'block'

export type MermaidDiagramKindOf = MermaidDiagramKind | 'unknown'

const KIND_PATTERNS: Array<{ kind: MermaidDiagramKind; re: RegExp }> = [
  { kind: 'flowchart', re: /^\s*(graph|flowchart)\s+(TD|TB|LR|RL|BT|RL)\b/im },
  { kind: 'sequence', re: /^\s*sequenceDiagram\b/im },
  { kind: 'state', re: /^\s*stateDiagram(-v2)?\b/im },
  { kind: 'pie', re: /^\s*pie\b(\s+(showData))?\b/im },
  { kind: 'gantt', re: /^\s*gantt\b/im },
  { kind: 'class', re: /^\s*classDiagram\b/im },
  { kind: 'er', re: /^\s*erDiagram\b/im },
  { kind: 'journey', re: /^\s*journey\b/im },
  { kind: 'gitGraph', re: /^\s*gitGraph\b/im },
  { kind: 'mindmap', re: /^\s*mindmap\b/im },
  { kind: 'timeline', re: /^\s*timeline\b/im },
  { kind: 'quadrant', re: /^\s*quadrantChart\b/im },
  { kind: 'xychart', re: /^\s*xychart-beta\b/im },
  { kind: 'block', re: /^\s*block-beta\b/im },
]

/** Detects the diagram family from the first non-comment, non-empty directive line. */
export function detectDiagramKind(source: string): MermaidDiagramKind | 'unknown' {
  const first = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('%%'))
  if (!first) return 'unknown'
  for (const { kind, re } of KIND_PATTERNS) if (re.test(first)) return kind
  return 'unknown'
}

export interface HostMermaidRenderer {
  (input: { source: string; id: string }): Promise<string> | string
}

declare global {
  interface Window {
    /** Optional desktop-host / extension-provided full renderer. Never required. */
    __LARES_MERMAID_RENDER__?: HostMermaidRenderer
  }
}

function hostRenderer(): HostMermaidRenderer | undefined {
  if (typeof window === 'undefined') return undefined
  const h = (window as Window).__LARES_MERMAID_RENDER__
  return typeof h === 'function' ? h : undefined
}

// ---------------------------------------------------------------------------
// Native mini-renderers. Output is a plain SVG string using semantic CSS vars
// so it follows light/dark graphite tokens without any hard-coded colours.
// ---------------------------------------------------------------------------

const FONT = 'ui-monospace, "SF Mono", JetBrains Mono, Menlo, monospace'
const C = {
  ink: 'var(--bg-foreground)',
  muted: 'var(--bg-muted-foreground)',
  line: 'var(--bg-border)',
  fill: 'var(--bg-card)',
  brand: 'var(--bg-brand)',
  brandSoft: 'var(--bg-brand-soft)',
  surface: 'var(--bg-surface-raised)',
  warning: 'var(--bg-warning)',
  success: 'var(--bg-success)',
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

interface NodeBox {
  id: string
  label: string
  shape: 'rect' | 'round' | 'diamond' | 'stadium' | 'circle'
  x: number
  y: number
  w: number
  h: number
}

interface Edge {
  from: string
  to: string
  label?: string
  dashed: boolean
}

const NODE_RE = /^\s*([A-Za-z0-9_-]+)(?:\[\s*([^\]]*)\s*\]|\(\s*([^)]*)\s*\)|\(\(\s*([^)]*)\s*\)\)|\{\s*([^}]*)\s*\}|>\s*([^<]*)\s*\])?/
const EDGE_RE = /^\s*([A-Za-z0-9_-]+)\s*(-->|---|-\.\s*->|-\.->|==>|--o|--x|<-->)\s*(?:\|([^|]*)\|\s*)?([A-Za-z0-9_-]+)/

function parseFlowchart(source: string): { nodes: NodeBox[]; edges: Edge[]; dir: 'TD' | 'LR' } {
  const lines = source.split(/\r?\n/)
  const first = lines[0] ?? ''
  const dirM = /^\s*(?:graph|flowchart)\s+(TD|TB|LR|RL|BT)\b/i.exec(first)
  const dir: 'TD' | 'LR' = dirM && /^L?R/i.test(dirM[1]) ? 'LR' : 'TD'
  const nodes = new Map<string, NodeBox>()
  const edges: Edge[] = []
  const order: string[] = []

  const ensure = (id: string, label?: string, shape?: NodeBox['shape']) => {
    const existing = nodes.get(id)
    if (existing) {
      if (label && existing.label === id) existing.label = label
      return existing
    }
    const nb: NodeBox = { id, label: label ?? id, shape: shape ?? 'rect', x: 0, y: 0, w: 0, h: 0 }
    nodes.set(id, nb)
    order.push(id)
    return nb
  }

  for (const raw of lines.slice(1)) {
    const line = raw.trim()
    if (!line || line.startsWith('%%')) continue
    const sub = /^subgraph\s+(.+)$/i.exec(line)
    if (sub) {
      ensure(`__sg__${sub[1].trim()}`, sub[1].trim(), 'stadium')
      continue
    }
    if (/^end$/i.test(line)) continue
    const e = EDGE_RE.exec(line)
    if (e) {
      const label = e[3]?.trim()
      ensure(e[1])
      ensure(e[4])
      edges.push({ from: e[1], to: e[4], label: label || undefined, dashed: /-\.->/.test(e[2]) })
      continue
    }
    const n = NODE_RE.exec(line)
    if (n && n[1]) {
      const id = n[1]
      const label = (n[2] ?? n[3] ?? n[4] ?? n[5] ?? n[6] ?? id).trim()
      let shape: NodeBox['shape'] = 'rect'
      if (n[2] !== undefined) shape = 'rect'
      else if (n[3] !== undefined) shape = 'round'
      else if (n[4] !== undefined) shape = 'circle'
      else if (n[5] !== undefined) shape = 'diamond'
      else if (n[6] !== undefined) shape = 'stadium'
      ensure(id, label, shape)
      // Chained edges on one line: A --> B --> C
      const rest = line.slice(n[0].length)
      const chain = /^\s*(-->|---|-\.->|==>|--o|--x)\s*([A-Za-z0-9_-]+)/.exec(rest)
      if (chain) {
        ensure(chain[2])
        edges.push({ from: id, to: chain[2], dashed: /-\.->/.test(chain[1]) })
      }
    }
  }

  // Simple layered layout: BFS levels from roots along edges.
  const level = new Map<string, number>()
  for (const id of order) level.set(id, 0)
  const indeg = new Map<string, number>()
  for (const id of order) indeg.set(id, 0)
  for (const ed of edges) indeg.set(ed.to, (indeg.get(ed.to) ?? 0) + 1)
  const queue = order.filter((id) => (indeg.get(id) ?? 0) === 0)
  const seen = new Set(queue)
  while (queue.length) {
    const id = queue.shift()!
    for (const ed of edges) {
      if (ed.from !== id) continue
      level.set(ed.to, Math.max(level.get(ed.to) ?? 0, (level.get(id) ?? 0) + 1))
      if (!seen.has(ed.to)) {
        seen.add(ed.to)
        queue.push(ed.to)
      }
    }
  }
  // Position
  const perLevel = new Map<number, string[]>()
  for (const id of order) {
    const lv = Math.min(level.get(id) ?? 0, 12)
    perLevel.set(lv, [...(perLevel.get(lv) ?? []), id])
  }
  const maxPerLevel = Math.max(1, ...[...perLevel.values()].map((v) => v.length))
  const NW = 156
  const NH = 44
  const GAPX = 64
  const GAPY = 56
  for (const [lv, ids] of perLevel) {
    ids.forEach((id, idx) => {
      const n = nodes.get(id)!
      n.w = NW
      n.h = NH
      const centre = idx - (ids.length - 1) / 2
      if (dir === 'TD') {
        n.x = centre * (NW + GAPX)
        n.y = lv * (NH + GAPY)
      } else {
        n.x = lv * (NW + GAPX)
        n.y = centre * (NH + GAPY)
      }
    })
  }
  void maxPerLevel
  return { nodes: order.map((id) => nodes.get(id)!), edges, dir }
}

function nodeSvg(n: NodeBox): string {
  const cx = n.x + n.w / 2
  const cy = n.y + n.h / 2
  const label = `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="12" fill="${C.ink}">${esc(fit(n.label, 22))}</text>`
  const common = `fill="${C.fill}" stroke="${C.line}" stroke-width="1.25"`
  switch (n.shape) {
    case 'diamond':
      return `<polygon points="${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}" ${common}/>${label}`
    case 'circle':
      return `<circle cx="${cx}" cy="${cy}" r="${Math.min(n.w, n.h) / 2}" ${common}/>${label}`
    case 'stadium':
      return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.h / 2}" ${common}/>${label}`
    case 'round':
      return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8" ${common}/>${label}`
    default:
      return `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="4" ${common}/>${label}`
  }
}

function fit(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function edgeSvg(e: Edge, nodes: Map<string, NodeBox>, dir: 'TD' | 'LR'): string {
  const a = nodes.get(e.from)
  const b = nodes.get(e.to)
  if (!a || !b) return ''
  let x1: number, y1: number, x2: number, y2: number
  if (dir === 'TD') {
    x1 = a.x + a.w / 2
    y1 = a.y + a.h
    x2 = b.x + b.w / 2
    y2 = b.y
    if (y2 < y1) {
      // back edge: route around the right side
      x1 = a.x + a.w
      y1 = a.y + a.h / 2
      x2 = b.x + b.w
      y2 = b.y + b.h / 2
    }
  } else {
    x1 = a.x + a.w
    y1 = a.y + a.h / 2
    x2 = b.x
    y2 = b.y + b.h / 2
  }
  const dash = e.dashed ? ' stroke-dasharray="4 3"' : ''
  const midX = (x1 + x2) / 2
  const midY = (y1 + y2) / 2
  const label = e.label
    ? `<text x="${midX}" y="${midY - 5}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${C.muted}">${esc(e.label)}</text>`
    : ''
  return `<path d="M ${x1} ${y1} L ${midX} ${midY} L ${x2} ${y2}" fill="none" stroke="${C.muted}" stroke-width="1.25"${dash} marker-end="url(#arrowhead)"/>${label}`
}

function renderFlowchart(source: string, id: string): string {
  const { nodes, edges, dir } = parseFlowchart(source)
  if (nodes.length === 0) throw new Error('未找到任何节点（需要 `graph TD` 与 `A --> B` 形式的声明）')
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const minX = Math.min(...nodes.map((n) => n.x)) - 24
  const minY = Math.min(...nodes.map((n) => n.y)) - 24
  const maxX = Math.max(...nodes.map((n) => n.x + n.w)) + 24
  const maxY = Math.max(...nodes.map((n) => n.y + n.h)) + 24
  const w = maxX - minX
  const h = maxY - minY
  const body = [
    ...edges.map((e) => edgeSvg(e, byId, dir)),
    ...nodes.map(nodeSvg),
  ].join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${w} ${h}" width="${w}" height="${h}" role="img" aria-labelledby="${id}-title" class="w-full h-auto">
  <title id="${id}-title">flowchart</title>
  <defs><marker id="arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${C.muted}"/></marker></defs>
  ${body}
</svg>`
}

function renderSequence(source: string, id: string): string {
  const lines = source.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'))
  const actors: string[] = []
  const notes: Array<{ actor: string; text: string }> = []
  const msgs: Array<{ from: string; to: string; text: string; dashed: boolean }> = []
  let autonumber = 0
  for (const line of lines.slice(1)) {
    const p = /^participant\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/.exec(line)
    if (p) {
      actors.push(p[1])
      if (p[2]) notes.push({ actor: p[1], text: `as ${p[2]}` })
      continue
    }
    const a = /^(?:actor\s+)?([A-Za-z0-9_-]+)\s*$/.exec(line)
    if (a && !/^(activate|deactivate|Note|loop|alt|else|end|opt|par|and|autonumber)$/.test(line)) {
      if (!actors.includes(a[1])) actors.push(a[1])
      continue
    }
    const n = /^Note\s+(over|left of|right of)\s+([A-Za-z0-9_-]+)(?:\s*,\s*([A-Za-z0-9_-]+))?\s*:\s*(.+)$/.exec(line)
    if (n) {
      notes.push({ actor: n[2], text: n[4] })
      if (n[3] && !actors.includes(n[3])) actors.push(n[3])
      continue
    }
    const m = /^([A-Za-z0-9_-]+)\s*(-->>|->>|-->|->|--)\s*([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line)
    if (m) {
      for (const p of [m[1], m[3]]) if (!actors.includes(p)) actors.push(p)
      msgs.push({ from: m[1], to: m[3], text: m[4], dashed: m[2].startsWith('--') })
    }
  }
  if (actors.length === 0) throw new Error('sequenceDiagram 需要 participant 或 A->>B: 消息声明')
  const AX = 56
  const step = (720 - AX) / Math.max(1, actors.length - 1)
  const top = 36
  const rowH = 36
  const H = top + rowH * Math.max(1, msgs.length) + 40
  const W = 720
  const xOf = (a: string) => AX + Math.max(0, actors.indexOf(a)) * step
  const head = actors
    .map((a) => {
      const x = xOf(a)
      return `<rect x="${x - 46}" y="8" width="92" height="28" rx="6" fill="${C.brandSoft}" stroke="${C.brand}" stroke-width="1"/><text x="${x}" y="22" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="12" font-weight="600" fill="${C.ink}">${esc(fit(a, 14))}</text><line x1="${x}" y1="36" x2="${x}" y2="${H - 8}" stroke="${C.line}" stroke-width="1" stroke-dasharray="3 4"/>`
    })
    .join('')
  const body = msgs
    .map((m, i) => {
      const y = top + rowH * i + 18
      const x1 = xOf(m.from)
      const x2 = xOf(m.to)
      const self_ = m.from === m.to
      autonumber += 1
      const arrow = self_
        ? `<path d="M ${x1} ${y} h 28 v 14 h -28" fill="none" stroke="${C.muted}" stroke-width="1.25" marker-end="url(#seq-arrow)"/>`
        : `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${C.muted}" stroke-width="1.25"${m.dashed ? ' stroke-dasharray="5 3"' : ''} marker-end="url(#seq-arrow)"/>`
      const mid = (x1 + x2) / 2
      return `${arrow}<circle cx="${x1 - 10}" cy="${y}" r="8" fill="${C.surface}" stroke="${C.line}"/><text x="${x1 - 10}" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="9" fill="${C.muted}">${autonumber}</text><text x="${mid}" y="${y - 6}" text-anchor="middle" font-family="${FONT}" font-size="11" fill="${C.ink}">${esc(fit(m.text, 40))}</text>`
    })
    .join('')
  const notesSvg = notes
    .map((n) => {
      const x = xOf(n.actor)
      const y = H - 28
      return `<text x="${x}" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${C.warning}">${esc(fit(n.text, 30))}</text>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="${id}-title" class="w-full h-auto">
  <title id="${id}-title">sequenceDiagram</title>
  <defs><marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${C.muted}"/></marker></defs>
  ${head}${body}${notesSvg}
</svg>`
}

function renderState(source: string, id: string): string {
  const lines = source.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'))
  const states = new Map<string, string>()
  const transitions: Array<{ from: string; to: string; label?: string }> = []
  for (const line of lines.slice(1)) {
    const s = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line)
    if (s) {
      states.set(s[1], s[2])
      continue
    }
    const t = /^\[*([A-Za-z0-9_-]+)\]*\s*-->\s*\[*([A-Za-z0-9_-]+)\]*\s*(?::\s*(.+))?$/.exec(line)
    if (t) {
      transitions.push({ from: t[1], to: t[2], label: t[3]?.trim() || undefined })
      if (!states.has(t[1])) states.set(t[1], t[1])
      if (!states.has(t[2])) states.set(t[2], t[2])
    }
  }
  if (states.size === 0) throw new Error('stateDiagram-v2 需要 `[*] --> A` 或 `A: 描述` 声明')
  const ids = [...states.keys()].filter((s) => s !== '[*]').slice(0, 10)
  const W = 720
  const colW = W / Math.max(1, ids.length)
  const H = 220
  const boxes = ids
    .map((s, i) => {
      const x = colW * i + colW / 2
      return `<rect x="${x - colW / 2 + 10}" y="70" width="${colW - 20}" height="60" rx="30" fill="${C.fill}" stroke="${C.line}"/><text x="${x}" y="92" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="12" font-weight="600" fill="${C.ink}">${esc(fit(s, 14))}</text><text x="${x}" y="110" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="10" fill="${C.muted}">${esc(fit(states.get(s) ?? '', 18))}</text>`
    })
    .join('')
  const xOf = (s: string) => colW * Math.max(0, ids.indexOf(s)) + colW / 2
  const arrows = transitions
    .filter((t) => t.from !== '[*]' && t.to !== '[*]')
    .map((t) => {
      const x1 = xOf(t.from)
      const x2 = xOf(t.to)
      const y = 160
      const mid = (x1 + x2) / 2
      return `<path d="M ${x1} 132 C ${x1} ${y}, ${x2} ${y}, ${x2} 132" fill="none" stroke="${C.muted}" stroke-width="1.25" marker-end="url(#st-arrow)"/>${t.label ? `<text x="${mid}" y="${y - 4}" text-anchor="middle" font-family="${FONT}" font-size="10" fill="${C.muted}">${esc(fit(t.label, 18))}</text>` : ''}`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="${id}-title" class="w-full h-auto">
  <title id="${id}-title">stateDiagram</title>
  <defs><marker id="st-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${C.muted}"/></marker></defs>
  ${boxes}${arrows}
</svg>`
}

function renderPie(source: string, id: string): string {
  const lines = source.split(/\r?\n/).map((l) => l.trim())
  const slices: Array<{ label: string; value: number }> = []
  for (const line of lines) {
    const m = /^\s*"([^"]+)"\s*:\s*([0-9.]+)\s*$/.exec(line) ?? /^\s*([^:\s"][^:]*)\s*:\s*([0-9.]+)\s*$/.exec(line)
    if (m && !/^(title|pie|showData)/i.test(m[1])) slices.push({ label: m[1], value: Number(m[2]) })
  }
  if (slices.length === 0) throw new Error('pie 需要 `"标签" : 数值` 数据行')
  const total = slices.reduce((a, s) => a + s.value, 0) || 1
  const cx = 110
  const cy = 110
  const r = 84
  let angle = -Math.PI / 2
  const palette = [C.brand, C.success, C.warning, C.muted, 'var(--bg-agent-2)', 'var(--bg-agent-4)', 'var(--bg-agent-7)']
  const arcs = slices
    .map((s, i) => {
      const a0 = angle
      const a1 = angle + (s.value / total) * Math.PI * 2
      angle = a1
      const large = a1 - a0 > Math.PI ? 1 : 0
      const x0 = cx + r * Math.cos(a0)
      const y0 = cy + r * Math.sin(a0)
      const x1 = cx + r * Math.cos(a1)
      const y1 = cy + r * Math.sin(a1)
      const pct = ((s.value / total) * 100).toFixed(0)
      return `<path d="M ${cx} ${cy} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z" fill="${palette[i % palette.length]}" fill-opacity="0.85" stroke="${C.fill}" stroke-width="1.5"/>`
        + `<text x="${240}" y="${40 + i * 22}" font-family="${FONT}" font-size="11" fill="${C.ink}">${esc(fit(s.label, 18))}</text>`
        + `<text x="${240}" y="${52 + i * 22}" font-family="${FONT}" font-size="10" fill="${C.muted}">${pct}% · ${s.value}</text>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 220" width="380" height="220" role="img" aria-labelledby="${id}-title" class="w-full h-auto max-w-md">
  <title id="${id}-title">pie</title>
  ${arcs}
</svg>`
}

function renderGanttLite(source: string, id: string): string {
  const lines = source.split(/\r?\n/).map((l) => l.trim())
  const tasks: Array<{ name: string; start: string; end: string }> = []
  let dateFormat = 'YYYY-MM-DD'
  for (const line of lines) {
    const d = /^dateFormat\s+(.+)$/.exec(line)
    if (d) {
      dateFormat = d[1]
      continue
    }
    const t = /^([A-Za-z0-9_-]+)\s*:\s*([^\s,]+)\s*,\s*([^\s,]+)(?:\s*,\s*(.+))?$/.exec(line)
    if (t && !/^(title|section|dateFormat|axisFormat|excludes|todayMarker)/i.test(t[1])) {
      tasks.push({ name: t[1], start: t[2], end: t[3] })
    }
  }
  if (tasks.length === 0) throw new Error(`gantt 需要 \`任务名 : 起点, 终点\` 行（dateFormat ${dateFormat}）`)
  const toTs = (s: string): number => {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
    if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))
    const d = new Date(s)
    return Number.isNaN(d.getTime()) ? 0 : d.getTime()
  }
  const pts = tasks.flatMap((t) => [toTs(t.start), toTs(t.end)])
  const min = Math.min(...pts)
  const max = Math.max(...pts) || min + 1
  const span = max - min || 1
  const W = 720
  const rowH = 30
  const H = 40 + rowH * tasks.length
  const labelW = 130
  const bars = tasks
    .map((t, i) => {
      const y = 28 + i * rowH
      const x0 = labelW + ((toTs(t.start) - min) / span) * (W - labelW - 16)
      const x1 = labelW + ((toTs(t.end) - min) / span) * (W - labelW - 16)
      return `<text x="8" y="${y + 14}" font-family="${FONT}" font-size="11" fill="${C.ink}">${esc(fit(t.name, 18))}</text><rect x="${Math.min(x0, x1)}" y="${y + 4}" width="${Math.max(6, Math.abs(x1 - x0))}" height="16" rx="4" fill="${C.brand}" fill-opacity="0.75"/>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="${id}-title" class="w-full h-auto">
  <title id="${id}-title">gantt</title>
  <line x1="${labelW}" y1="22" x2="${W - 16}" y2="22" stroke="${C.line}"/>
  ${bars}
</svg>`
}

/** Renders with the native renderer; throws with a human-readable message on unsupported/invalid input. */
export function renderNativeMermaid(source: string, id: string): string {
  const kind = detectDiagramKind(source)
  switch (kind) {
    case 'flowchart':
      return renderFlowchart(source, id)
    case 'sequence':
      return renderSequence(source, id)
    case 'state':
      return renderState(source, id)
    case 'pie':
      return renderPie(source, id)
    case 'gantt':
      return renderGanttLite(source, id)
    default:
      throw new Error(`原生渲染器暂不支持 \`${kind}\` 图类型；请改用 flowchart / sequenceDiagram / stateDiagram / pie / gantt，或由桌面宿主注册完整渲染器。`)
  }
}

/**
 * Entry used by `LazyMermaid`. Order: host renderer (if any) → native renderer → failure.
 * The resulting SVG is ALWAYS sanitised before being handed back to React.
 */
export async function renderMermaid({ source, id }: MermaidRenderInput): Promise<MermaidRenderResult> {
  const trimmed = source.trim()
  const diagramKind = detectDiagramKind(trimmed)
  if (!trimmed) return { ok: false, error: 'Mermaid 源码为空', diagramKind }
  if (/<\s*script\b/i.test(trimmed)) {
    // Never even hand script payloads to a renderer; fail closed.
    return { ok: false, error: 'Mermaid 源码包含被禁止的 <script> 标签，已拒绝渲染', diagramKind }
  }
  const host = hostRenderer()
  if (host) {
    try {
      const raw = await host({ source: trimmed, id })
      if (typeof raw === 'string' && raw.trim()) {
        const { svg, removed } = sanitizeSvg(raw)
        return { ok: true, svg, removed, renderer: 'host', diagramKind }
      }
    } catch {
      // fall through to native
    }
  }
  try {
    const raw = renderNativeMermaid(trimmed, id)
    const { svg, removed } = sanitizeSvg(raw)
    return { ok: true, svg, removed, renderer: 'native', diagramKind }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const line = firstErrorLine(trimmed)
    return { ok: false, error: message, line, diagramKind }
  }
}

function firstErrorLine(source: string): number | undefined {
  const idx = source.split(/\r?\n/).findIndex((l) => /<\s*script\b/i.test(l))
  return idx >= 0 ? idx + 1 : undefined
}

export { sanitizeSvg }

// ---------------------------------------------------------------------------
// Default export: the React surface of this chunk. `LazyMermaid.tsx` loads it via
// `React.lazy(() => import('./mermaid-renderer'))`, so this file — and everything it
// pulls in — is only downloaded when a Mermaid block is actually on screen.
// ---------------------------------------------------------------------------
export interface MermaidCanvasProps {
  source: string
  id: string
  onReady: (result: { svg: string; removed: string[]; renderer: string }) => void
  onError: (message: string) => void
}

export function MermaidCanvas({ source, id, onReady, onError }: MermaidCanvasProps) {
  // The render is synchronous for the native renderer and async for a host renderer; run it in an
  // effect so a lazy-chunk failure (offline) is caught by the surrounding error boundary.
  useEffect(() => {
    let cancelled = false
    void renderMermaid({ source, id }).then((res) => {
      if (cancelled) return
      if (res.ok) {
        // Defence in depth: sanitise again at the injection boundary and surface everything that was stripped.
        const second = sanitizeSvg(res.svg)
        onReady({ svg: second.svg, removed: [...res.removed, ...second.removed], renderer: res.renderer })
      } else {
        onError(res.error)
      }
    }).catch((err: unknown) => {
      if (!cancelled) onError(err instanceof Error ? err.message : String(err))
    })
    return () => {
      cancelled = true
    }
  }, [source, id, onReady, onError])
  return null
}

export default MermaidCanvas
