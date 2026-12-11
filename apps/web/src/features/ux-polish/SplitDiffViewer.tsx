import { useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Columns2, Copy, Rows3 } from 'lucide-react'
import { clipboardRingStore } from './clipboard-ring-store'

export type DiffViewMode = 'split' | 'unified'

export interface WordSegment {
  text: string
  type: 'equal' | 'add' | 'remove'
}

export interface DiffLine {
  type: 'equal' | 'add' | 'remove'
  oldLineNo: number | null
  newLineNo: number | null
  content: string
}

export interface SplitRow {
  kind: 'pair' | 'collapsed'
  left?: DiffLine | null
  right?: DiffLine | null
  leftWords?: WordSegment[]
  rightWords?: WordSegment[]
  collapsedLines?: DiffLine[]
  hunkId?: string
}

function tokenizeWords(line: string): string[] {
  return line.match(/(\s+|[A-Za-z0-9_]+|[^\sA-Za-z0-9_]+)/g) ?? []
}

export function computeWordDiff(
  oldLine: string,
  newLine: string,
): { left: WordSegment[]; right: WordSegment[] } {
  const a = tokenizeWords(oldLine)
  const b = tokenizeWords(newLine)
  const m = a.length
  const n = b.length

  if (m * n > 4000) {
    return {
      left: [{ text: oldLine, type: 'remove' }],
      right: [{ text: newLine, type: 'add' }],
    }
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const left: WordSegment[] = []
  const right: WordSegment[] = []
  let i = 0
  let j = 0

  const pushSeg = (arr: WordSegment[], text: string, type: WordSegment['type']) => {
    const prev = arr[arr.length - 1]
    if (prev && prev.type === type) {
      prev.text += text
    } else {
      arr.push({ text, type })
    }
  }

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pushSeg(left, a[i], 'equal')
      pushSeg(right, b[j], 'equal')
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushSeg(left, a[i], 'remove')
      i++
    } else {
      pushSeg(right, b[j], 'add')
      j++
    }
  }
  while (i < m) {
    pushSeg(left, a[i++], 'remove')
  }
  while (j < n) {
    pushSeg(right, b[j++], 'add')
  }

  return { left, right }
}

export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText === '' ? [] : oldText.split('\n')
  const newLines = newText === '' ? [] : newText.split('\n')
  const m = oldLines.length
  const n = newLines.length

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? 1 + dp[i + 1][j + 1]
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const result: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push({ type: 'equal', oldLineNo: i + 1, newLineNo: j + 1, content: oldLines[i] })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'remove', oldLineNo: i + 1, newLineNo: null, content: oldLines[i] })
      i++
    } else {
      result.push({ type: 'add', oldLineNo: null, newLineNo: j + 1, content: newLines[j] })
      j++
    }
  }
  while (i < m) {
    result.push({ type: 'remove', oldLineNo: i + 1, newLineNo: null, content: oldLines[i] })
    i++
  }
  while (j < n) {
    result.push({ type: 'add', oldLineNo: null, newLineNo: j + 1, content: newLines[j] })
    j++
  }
  return result
}

function buildSplitRows(diffLines: DiffLine[], collapseThreshold: number): SplitRow[] {
  const rawRows: SplitRow[] = []
  let idx = 0

  while (idx < diffLines.length) {
    const line = diffLines[idx]
    if (line.type === 'equal') {
      rawRows.push({ kind: 'pair', left: line, right: line })
      idx++
      continue
    }

    const removes: DiffLine[] = []
    const adds: DiffLine[] = []
    while (idx < diffLines.length && diffLines[idx].type !== 'equal') {
      if (diffLines[idx].type === 'remove') removes.push(diffLines[idx])
      else adds.push(diffLines[idx])
      idx++
    }

    const pairCount = Math.max(removes.length, adds.length)
    for (let k = 0; k < pairCount; k++) {
      const l = removes[k] ?? null
      const r = adds[k] ?? null
      if (l && r) {
        const words = computeWordDiff(l.content, r.content)
        rawRows.push({
          kind: 'pair',
          left: l,
          right: r,
          leftWords: words.left,
          rightWords: words.right,
        })
      } else {
        rawRows.push({ kind: 'pair', left: l, right: r })
      }
    }
  }

  // Collapse long unchanged context runs
  const contextKeep = 2
  const collapsed: SplitRow[] = []
  let runStart = -1

  const flushEqualRun = (end: number) => {
    const len = end - runStart
    if (len > collapseThreshold && len > contextKeep * 2 + 1) {
      for (let k = runStart; k < runStart + contextKeep; k++) collapsed.push(rawRows[k])
      const hidden = rawRows.slice(runStart + contextKeep, end - contextKeep).map((r) => r.left!)
      collapsed.push({
        kind: 'collapsed',
        collapsedLines: hidden,
        hunkId: `hunk-${runStart}-${end}`,
      })
      for (let k = end - contextKeep; k < end; k++) collapsed.push(rawRows[k])
    } else {
      for (let k = runStart; k < end; k++) collapsed.push(rawRows[k])
    }
  }

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i]
    const isEqual = r.kind === 'pair' && r.left?.type === 'equal' && r.right?.type === 'equal'
    if (isEqual) {
      if (runStart === -1) runStart = i
    } else {
      if (runStart !== -1) {
        flushEqualRun(i)
        runStart = -1
      }
      collapsed.push(r)
    }
  }
  if (runStart !== -1) {
    flushEqualRun(rawRows.length)
  }

  return collapsed
}

export interface SplitDiffViewerProps {
  oldText: string
  newText: string
  filePath?: string
  oldTitle?: string
  newTitle?: string
  defaultMode?: DiffViewMode
  collapseContextThreshold?: number
  onCopyLine?: (ref: string) => void
  className?: string
}

export function SplitDiffViewer({
  oldText,
  newText,
  filePath = 'untitled',
  oldTitle = '变更前',
  newTitle = '变更后',
  defaultMode = 'split',
  collapseContextThreshold = 6,
  onCopyLine,
  className = '',
}: SplitDiffViewerProps) {
  const [mode, setMode] = useState<DiffViewMode>(defaultMode)
  const [expandedHunks, setExpandedHunks] = useState<Record<string, boolean>>({})
  const [copiedRef, setCopiedRef] = useState<string | null>(null)

  const diffLines = useMemo(() => computeLineDiff(oldText, newText), [oldText, newText])
  const splitRows = useMemo(
    () => buildSplitRows(diffLines, collapseContextThreshold),
    [diffLines, collapseContextThreshold],
  )

  const stats = useMemo(() => {
    let added = 0
    let removed = 0
    for (const line of diffLines) {
      if (line.type === 'add') added++
      else if (line.type === 'remove') removed++
    }
    return { added, removed }
  }, [diffLines])

  const handleCopyLineNo = async (lineNo: number | null) => {
    if (lineNo === null) return
    const ref = `${filePath}:${lineNo}`
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(ref)
      }
    } catch {
      // Clipboard may be unavailable in headless tests
    }
    clipboardRingStore.push(ref, 'path')
    setCopiedRef(ref)
    onCopyLine?.(ref)
    setTimeout(() => {
      setCopiedRef((prev) => (prev === ref ? null : prev))
    }, 1500)
  }

  const toggleHunk = (hunkId: string) => {
    setExpandedHunks((prev) => ({ ...prev, [hunkId]: !prev[hunkId] }))
  }

  const renderWords = (segments: WordSegment[] | undefined, fallback: string) => {
    if (!segments) return <span>{fallback}</span>
    return segments.map((seg, i) => {
      if (seg.type === 'remove') {
        return (
          <mark key={i} className="rounded-sm bg-destructive/25 px-0.5 text-foreground">
            {seg.text}
          </mark>
        )
      }
      if (seg.type === 'add') {
        return (
          <mark key={i} className="rounded-sm bg-success/25 px-0.5 text-foreground">
            {seg.text}
          </mark>
        )
      }
      return <span key={i}>{seg.text}</span>
    })
  }

  const renderLineButton = (lineNo: number | null, side: 'L' | 'R') => {
    if (lineNo === null) {
      return <span className="inline-block w-10 select-none px-1.5 text-right text-muted-foreground/40" />
    }
    const ref = `${filePath}:${lineNo}`
    const isCopied = copiedRef === ref
    return (
      <button
        type="button"
        onClick={() => handleCopyLineNo(lineNo)}
        title={`复制行号 ${ref}`}
        aria-label={`复制行号 ${side}${lineNo}`}
        className="inline-flex w-10 shrink-0 select-none items-center justify-end gap-0.5 px-1.5 font-mono text-[11px] text-muted-foreground tabular-nums hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {isCopied ? <Check className="h-2.5 w-2.5 text-success" /> : <span>{lineNo}</span>}
      </button>
    )
  }

  return (
    <div
      className={`overflow-hidden rounded-lg border border-hairline bg-card text-card-foreground shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface-raised px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs font-medium text-foreground">{filePath}</span>
          <span className="font-mono text-[11px] text-success tabular-nums">+{stats.added}</span>
          <span className="font-mono text-[11px] text-destructive tabular-nums">-{stats.removed}</span>
          {copiedRef && (
            <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              <Copy className="h-2.5 w-2.5" />
              已复制 {copiedRef}
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="Diff 视图模式"
          className="inline-flex items-center rounded-md border border-hairline bg-surface-sunken p-0.5"
        >
          <button
            type="button"
            onClick={() => setMode('split')}
            aria-pressed={mode === 'split'}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition-colors ${
              mode === 'split'
                ? 'bg-card text-foreground shadow-hud-control'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Columns2 className="h-3 w-3" />
            <span>并排</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('unified')}
            aria-pressed={mode === 'unified'}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition-colors ${
              mode === 'unified'
                ? 'bg-card text-foreground shadow-hud-control'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Rows3 className="h-3 w-3" />
            <span>统一</span>
          </button>
        </div>
      </div>

      {mode === 'split' && (
        <div className="grid grid-cols-2 border-b border-hairline bg-surface-sunken text-[11px] font-medium text-muted-foreground">
          <div className="border-r border-hairline px-3 py-1">{oldTitle}</div>
          <div className="px-3 py-1">{newTitle}</div>
        </div>
      )}

      <div className="overflow-x-auto font-mono text-xs leading-5">
        {splitRows.map((row, rowIdx) => {
          if (row.kind === 'collapsed' && row.hunkId && row.collapsedLines) {
            const isExpanded = Boolean(expandedHunks[row.hunkId])
            if (!isExpanded) {
              return (
                <div
                  key={row.hunkId}
                  className="flex items-center justify-center border-y border-hairline bg-surface-sunken py-1"
                >
                  <button
                    type="button"
                    onClick={() => toggleHunk(row.hunkId!)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight className="h-3 w-3" />
                    <span className="tabular-nums">展开 {row.collapsedLines.length} 行未变更上下文</span>
                  </button>
                </div>
              )
            }

            return (
              <div key={row.hunkId}>
                <div className="flex items-center justify-center border-y border-hairline bg-surface-sunken py-0.5">
                  <button
                    type="button"
                    onClick={() => toggleHunk(row.hunkId!)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground"
                  >
                    <ChevronDown className="h-3 w-3" />
                    <span>折叠上下文</span>
                  </button>
                </div>
                {row.collapsedLines.map((line, idx) =>
                  mode === 'split' ? (
                    <div key={`${row.hunkId}-${idx}`} className="grid grid-cols-2">
                      <div className="flex border-r border-hairline">
                        {renderLineButton(line.oldLineNo, 'L')}
                        <pre className="flex-1 whitespace-pre-wrap break-all px-2">{line.content || ' '}</pre>
                      </div>
                      <div className="flex">
                        {renderLineButton(line.newLineNo, 'R')}
                        <pre className="flex-1 whitespace-pre-wrap break-all px-2">{line.content || ' '}</pre>
                      </div>
                    </div>
                  ) : (
                    <div key={`${row.hunkId}-${idx}`} className="flex">
                      {renderLineButton(line.oldLineNo, 'L')}
                      {renderLineButton(line.newLineNo, 'R')}
                      <span className="w-4 select-none text-center text-muted-foreground"> </span>
                      <pre className="flex-1 whitespace-pre-wrap break-all px-2">{line.content || ' '}</pre>
                    </div>
                  ),
                )}
              </div>
            )
          }

          if (mode === 'split') {
            const leftBg =
              row.left?.type === 'remove'
                ? 'bg-destructive/10'
                : row.left
                  ? ''
                  : 'bg-surface-sunken/60'
            const rightBg =
              row.right?.type === 'add'
                ? 'bg-success/10'
                : row.right
                  ? ''
                  : 'bg-surface-sunken/60'

            return (
              <div key={rowIdx} className="grid grid-cols-2">
                <div className={`flex border-r border-hairline ${leftBg}`}>
                  {renderLineButton(row.left?.oldLineNo ?? null, 'L')}
                  <span className="w-4 select-none text-center text-destructive">
                    {row.left?.type === 'remove' ? '-' : ''}
                  </span>
                  <pre className="flex-1 whitespace-pre-wrap break-all px-1">
                    {row.left ? renderWords(row.leftWords, row.left.content || ' ') : ' '}
                  </pre>
                </div>
                <div className={`flex ${rightBg}`}>
                  {renderLineButton(row.right?.newLineNo ?? null, 'R')}
                  <span className="w-4 select-none text-center text-success">
                    {row.right?.type === 'add' ? '+' : ''}
                  </span>
                  <pre className="flex-1 whitespace-pre-wrap break-all px-1">
                    {row.right ? renderWords(row.rightWords, row.right.content || ' ') : ' '}
                  </pre>
                </div>
              </div>
            )
          }

          // Unified mode: emit left (if remove or equal), then right (if add)
          return (
            <div key={rowIdx}>
              {row.left && (
                <div className={`flex ${row.left.type === 'remove' ? 'bg-destructive/10' : ''}`}>
                  {renderLineButton(row.left.oldLineNo, 'L')}
                  {renderLineButton(row.left.type === 'equal' ? row.left.newLineNo : null, 'R')}
                  <span className="w-4 select-none text-center text-destructive">
                    {row.left.type === 'remove' ? '-' : ' '}
                  </span>
                  <pre className="flex-1 whitespace-pre-wrap break-all px-1">
                    {renderWords(row.leftWords, row.left.content || ' ')}
                  </pre>
                </div>
              )}
              {row.right && row.right.type === 'add' && (
                <div className="flex bg-success/10">
                  {renderLineButton(null, 'L')}
                  {renderLineButton(row.right.newLineNo, 'R')}
                  <span className="w-4 select-none text-center text-success">+</span>
                  <pre className="flex-1 whitespace-pre-wrap break-all px-1">
                    {renderWords(row.rightWords, row.right.content || ' ')}
                  </pre>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
