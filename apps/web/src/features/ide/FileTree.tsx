import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen, RefreshCw, Shield } from 'lucide-react'
import { isSensitiveOwnerConfigPath } from './SensitiveFileMask'

export interface IdeTreeEntry {
  name: string
  path: string
  kind: 'directory' | 'file'
  size_bytes?: number
  children?: IdeTreeEntry[]
  is_sensitive_env?: boolean
}

export interface FileTreeProps {
  entries: IdeTreeEntry[]
  activePath: string | null
  loading?: boolean
  onSelectFile: (path: string) => void
  onRefresh?: () => void
}

function filterTree(entries: IdeTreeEntry[], needle: string): IdeTreeEntry[] {
  if (!needle) return entries
  const lower = needle.toLowerCase()
  const out: IdeTreeEntry[] = []
  for (const entry of entries) {
    if (entry.kind === 'directory') {
      const filteredChildren = filterTree(entry.children ?? [], needle)
      if (entry.name.toLowerCase().includes(lower) || filteredChildren.length > 0) {
        out.push({ ...entry, children: filteredChildren })
      }
    } else if (entry.name.toLowerCase().includes(lower) || entry.path.toLowerCase().includes(lower)) {
      out.push(entry)
    }
  }
  return out
}

export function FileTree({
  entries,
  activePath,
  loading = false,
  onSelectFile,
  onRefresh,
}: FileTreeProps) {
  const [filterText, setFilterText] = useState('')
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({})

  const visibleEntries = useMemo(() => filterTree(entries, filterText.trim()), [entries, filterText])

  const toggleDir = (path: string) => {
    setCollapsedDirs((prev) => ({ ...prev, [path]: !prev[path] }))
  }

  const renderNode = (entry: IdeTreeEntry, depth: number) => {
    const isDir = entry.kind === 'directory'
    const isCollapsed = Boolean(collapsedDirs[entry.path]) && !filterText.trim()
    const isActive = !isDir && activePath === entry.path
    const isSensitive = Boolean(entry.is_sensitive_env) || isSensitiveOwnerConfigPath(entry.path)
    const paddingLeft = 8 + depth * 12

    return (
      <li key={entry.path}>
        <button
          type="button"
          data-testid={`file-tree-item-${entry.path}`}
          onClick={() => (isDir ? toggleDir(entry.path) : onSelectFile(entry.path))}
          style={{ paddingLeft }}
          className={`flex w-full items-center gap-1.5 rounded-sm py-1 pr-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            isActive
              ? 'bg-selected font-medium text-brand'
              : 'text-foreground hover:bg-control-hover'
          }`}
        >
          {isDir ? (
            <>
              {isCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              {isCollapsed ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
              )}
            </>
          ) : (
            <>
              <span className="w-3.5 shrink-0" aria-hidden="true" />
              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </>
          )}
          <span className="min-w-0 flex-1 truncate font-mono">{entry.name}</span>
          {isSensitive ? (
            <Shield
              className="h-3 w-3 shrink-0 text-warning"
              aria-label="敏感配置文件"
            />
          ) : null}
        </button>

        {isDir && !isCollapsed && entry.children && entry.children.length > 0 ? (
          <ul className="space-y-0.5">{entry.children.map((child) => renderNode(child, depth + 1))}</ul>
        ) : null}
      </li>
    )
  }

  return (
    <div data-testid="ide-file-tree" className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="flex items-center justify-between gap-1.5 border-b border-hairline px-2.5 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          文件树
        </span>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="刷新文件树"
            aria-label="刷新文件树"
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className="border-b border-hairline p-2">
        <input
          type="search"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="筛选文件..."
          aria-label="筛选文件"
          className="h-7 w-full rounded-md border border-hairline bg-surface-sunken px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {loading && entries.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">正在加载目录树...</p>
        ) : visibleEntries.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">暂无匹配文件</p>
        ) : (
          <ul className="space-y-0.5">{visibleEntries.map((entry) => renderNode(entry, 0))}</ul>
        )}
      </div>
    </div>
  )
}
