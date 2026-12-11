import { Check, ChevronDown, ChevronRight, Copy, Search } from 'lucide-react'
import { useMemo, useState } from 'react'

export interface JsonTreeViewerProps {
  data: unknown
  rootName?: string
  defaultExpandDepth?: number
  searchable?: boolean
  onCopyPath?: (path: string) => void
  className?: string
}

function isBranch(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null
}

function matchesQuery(keyName: string, value: unknown, query: string): boolean {
  if (!query) return true
  const lower = query.toLowerCase()
  if (keyName.toLowerCase().includes(lower)) return true
  if (!isBranch(value)) {
    return String(value).toLowerCase().includes(lower)
  }
  if (Array.isArray(value)) {
    return value.some((item, idx) => matchesQuery(String(idx), item, query))
  }
  return Object.entries(value).some(([k, v]) => matchesQuery(k, v, query))
}

function formatPrimitive(value: unknown): { text: string; toneClass: string } {
  if (value === null) return { text: 'null', toneClass: 'text-muted-foreground italic' }
  if (typeof value === 'string') return { text: `"${value}"`, toneClass: 'text-success' }
  if (typeof value === 'number') return { text: String(value), toneClass: 'text-info tabular-nums' }
  if (typeof value === 'boolean') return { text: String(value), toneClass: 'text-warning' }
  return { text: String(value), toneClass: 'text-foreground' }
}

interface JsonNodeRowProps {
  keyName: string
  value: unknown
  path: string
  depth: number
  defaultExpandDepth: number
  searchQuery: string
  copiedPath: string | null
  onCopy: (path: string) => void
}

function JsonNodeRow({
  keyName,
  value,
  path,
  depth,
  defaultExpandDepth,
  searchQuery,
  copiedPath,
  onCopy,
}: JsonNodeRowProps) {
  const branch = isBranch(value)
  const [expanded, setExpanded] = useState(depth < defaultExpandDepth)

  const trimmedQuery = searchQuery.trim()
  const visible = useMemo(
    () => matchesQuery(keyName, value, trimmedQuery),
    [keyName, value, trimmedQuery],
  )
  if (!visible) return null

  const isExpanded = trimmedQuery ? true : expanded
  const entries = branch
    ? Array.isArray(value)
      ? value.map((item, idx) => [String(idx), item] as const)
      : Object.entries(value)
    : []

  const summary = branch
    ? Array.isArray(value)
      ? `[${value.length}]`
      : `{${Object.keys(value).length}}`
    : ''

  const primitive = branch ? null : formatPrimitive(value)
  const isCopied = copiedPath === path

  return (
    <div className="font-mono text-xs leading-5">
      <div
        className="group flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 hover:bg-control-hover"
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
      >
        {branch ? (
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-label={`展开或折叠 ${keyName}`}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {isExpanded ? (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span className="inline-block size-4 shrink-0" />
        )}

        <span className="text-brand">{keyName}</span>
        <span className="text-muted-foreground">:</span>

        {branch ? (
          <span className="text-muted-foreground tabular-nums">{summary}</span>
        ) : primitive ? (
          <span className={`truncate ${primitive.toneClass}`}>{primitive.text}</span>
        ) : null}

        <button
          type="button"
          onClick={() => onCopy(path)}
          aria-label={`复制路径 ${path}`}
          title={`复制 ${path}`}
          className="ml-auto inline-flex items-center gap-1 rounded-xs bg-control px-1.5 py-0.5 text-[10px] text-muted-foreground opacity-0 transition-opacity hover:bg-control-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-hover:opacity-100"
        >
          {isCopied ? (
            <>
              <Check className="size-2.5 text-success" aria-hidden="true" />
              <span className="text-success">已复制</span>
            </>
          ) : (
            <>
              <Copy className="size-2.5" aria-hidden="true" />
              <span>Path</span>
            </>
          )}
        </button>
      </div>

      {branch && isExpanded ? (
        <div>
          {entries.map(([childKey, childVal]) => {
            const childPath = Array.isArray(value) ? `${path}[${childKey}]` : `${path}.${childKey}`
            return (
              <JsonNodeRow
                key={childPath}
                keyName={childKey}
                value={childVal}
                path={childPath}
                depth={depth + 1}
                defaultExpandDepth={defaultExpandDepth}
                searchQuery={searchQuery}
                copiedPath={copiedPath}
                onCopy={onCopy}
              />
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export function JsonTreeViewer({
  data,
  rootName = '$',
  defaultExpandDepth = 2,
  searchable = true,
  onCopyPath,
  className = '',
}: JsonTreeViewerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const handleCopy = (path: string) => {
    setCopiedPath(path)
    onCopyPath?.(path)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(path).catch(() => {})
    }
  }

  return (
    <div
      data-testid="kit-json-tree-viewer"
      className={`overflow-hidden rounded-lg border border-hairline bg-card ${className}`}
    >
      {searchable ? (
        <div className="border-b border-hairline bg-surface-sunken px-3 py-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="过滤 JSON 键或值..."
              aria-label="过滤 JSON 树"
              className="h-7 w-full rounded-md border border-hairline bg-card pr-2 pl-7 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>
      ) : null}
      <div className="max-h-80 overflow-auto p-2">
        <JsonNodeRow
          keyName={rootName}
          value={data}
          path={rootName}
          depth={0}
          defaultExpandDepth={defaultExpandDepth}
          searchQuery={searchQuery}
          copiedPath={copiedPath}
          onCopy={handleCopy}
        />
      </div>
    </div>
  )
}
