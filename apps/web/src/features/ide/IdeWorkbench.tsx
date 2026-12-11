import { useCallback, useEffect, useState } from 'react'
import {
  GitHunkPatchSchema,
  SymbolOutlineNodeSchema,
  type DiagnosticItem,
  type GitHunkPatch,
  type SymbolOutlineNode,
} from '@pa/contracts'
import { FileCode2, FolderTree, ListTree, Search, X } from 'lucide-react'
import { z } from 'zod'
import { apiRequest, type ApiErrorView } from '../../app/api-transport'
import { InlineError, Keycap } from '../../primitives'
import { FileTree, type IdeTreeEntry } from './FileTree'
import { QuickOpen } from './QuickOpen'
import {
  ReadOnlyCodeView,
  type IdeFileDocument,
  type MtimeConflictInfo,
} from './ReadOnlyCodeView'
import { WorkspaceSearch } from './WorkspaceSearch'

const IdeTreeEntrySchema: z.ZodType<IdeTreeEntry> = z.lazy(() =>
  z.object({
    name: z.string(),
    path: z.string(),
    kind: z.enum(['directory', 'file']),
    size_bytes: z.number().optional(),
    children: z.array(IdeTreeEntrySchema).optional(),
    is_sensitive_env: z.boolean().optional(),
  }),
)

const IdeTreeResponseSchema = z.object({
  entries: z.array(IdeTreeEntrySchema),
})

const IdeFileResponseSchema = z.object({
  path: z.string(),
  resolved_path: z.string().optional(),
  content: z.string(),
  language: z.string().default('plaintext'),
  size: z.number().default(0),
  mtime_ms: z.number().int().nonnegative(),
  is_sensitive_env: z.boolean().optional(),
})

const IdeOutlineResponseSchema = z.object({
  outline: z.array(SymbolOutlineNodeSchema),
})

const IdeDiffResponseSchema = z.object({
  hunks: z.array(GitHunkPatchSchema).default([]),
})

const IdeFileSaveResponseSchema = z.object({
  saved: z.literal(true),
  path: z.string(),
  mtime_ms: z.number().int().nonnegative(),
})

export interface IdeWorkbenchProps {
  cwd?: string
  initialPath?: string
  fetchImpl?: typeof fetch
  diagnostics?: DiagnosticItem[]
  onOpenExternal?: (editor: 'vscode' | 'cursor', uri: string) => void
}

function firstFilePath(entries: IdeTreeEntry[]): string | null {
  for (const entry of entries) {
    if (entry.kind === 'file') return entry.path
    if (entry.children && entry.children.length > 0) {
      const nested = firstFilePath(entry.children)
      if (nested) return nested
    }
  }
  return null
}

const SYMBOL_KIND_BADGE: Record<SymbolOutlineNode['kind'], string> = {
  class: 'C',
  interface: 'I',
  type: 'T',
  function: 'f',
  method: 'm',
  const: 'k',
  struct: 'S',
  heading: '#',
}

export function IdeWorkbench({
  cwd,
  initialPath,
  fetchImpl,
  diagnostics = [],
  onOpenExternal,
}: IdeWorkbenchProps) {
  const [treeEntries, setTreeEntries] = useState<IdeTreeEntry[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeError, setTreeError] = useState<ApiErrorView | null>(null)

  const [activeFile, setActiveFile] = useState<IdeFileDocument | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState<ApiErrorView | null>(null)
  const [activeLine, setActiveLine] = useState(1)

  const [outline, setOutline] = useState<SymbolOutlineNode[]>([])
  const [diffHunks, setDiffHunks] = useState<GitHunkPatch[]>([])

  // Editing + expected_mtime_ms conflict state
  const [editing, setEditing] = useState(false)
  const [draftContent, setDraftContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  const [mtimeConflict, setMtimeConflict] = useState<MtimeConflictInfo | null>(null)

  // Session-only sensitive value reveal (MUST default to false / masked)
  const [sensitiveRevealed, setSensitiveRevealed] = useState(false)

  // Modals & narrow-viewport drawers
  const [quickOpenVisible, setQuickOpenVisible] = useState(false)
  const [searchVisible, setSearchVisible] = useState(false)
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'tree' | 'outline'>('none')

  const loadFile = useCallback(
    async (path: string, targetLine = 1) => {
      setFileLoading(true)
      setFileError(null)
      setSaveNotice(null)
      setMtimeConflict(null)
      setEditing(false)
      // Always reset sensitive reveal back to masked when opening a file
      setSensitiveRevealed(false)
      setActiveLine(Math.max(1, targetLine))

      const params = new URLSearchParams({ path })
      if (cwd) params.set('root', cwd)

      const fileRes = await apiRequest(`/api/v1/ide/file?${params.toString()}`, {
        schema: IdeFileResponseSchema,
        fetchImpl,
      })

      setFileLoading(false)
      if (!fileRes.ok) {
        setFileError(fileRes.error)
        return
      }

      setActiveFile(fileRes.data)
      setDraftContent(fileRes.data.content)

      // Fetch AST-lite outline & diff gutter markers in parallel (best-effort)
      const [outlineRes, diffRes] = await Promise.all([
        apiRequest(`/api/v1/ide/outline?${params.toString()}`, {
          schema: IdeOutlineResponseSchema,
          fetchImpl,
        }),
        apiRequest(`/api/v1/ide/diff?${params.toString()}`, {
          schema: IdeDiffResponseSchema,
          fetchImpl,
        }),
      ])

      setOutline(outlineRes.ok ? outlineRes.data.outline : [])
      setDiffHunks(diffRes.ok ? diffRes.data.hunks : [])
    },
    [cwd, fetchImpl],
  )

  const loadTree = useCallback(async () => {
    setTreeLoading(true)
    setTreeError(null)
    const params = new URLSearchParams({ depth: '4' })
    if (cwd) params.set('root', cwd)

    const res = await apiRequest(`/api/v1/ide/tree?${params.toString()}`, {
      schema: IdeTreeResponseSchema,
      fetchImpl,
    })

    setTreeLoading(false)
    if (!res.ok) {
      setTreeError(res.error)
      return
    }
    setTreeEntries(res.data.entries)
    if (!activeFile) {
      const target = initialPath ?? firstFilePath(res.data.entries)
      if (target) {
        void loadFile(target, 1)
      }
    }
  }, [cwd, fetchImpl, initialPath, activeFile, loadFile])

  useEffect(() => {
    void loadTree()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, initialPath])

  const handleSave = useCallback(async () => {
    if (!activeFile || !editing || saving) return
    setSaving(true)
    setSaveNotice(null)
    setMtimeConflict(null)

    const res = await apiRequest('/api/v1/ide/file-save', {
      method: 'POST',
      body: {
        ...(cwd ? { root: cwd } : {}),
        path: activeFile.path,
        content: draftContent,
        expected_mtime_ms: activeFile.mtime_ms,
      },
      schema: IdeFileSaveResponseSchema,
      fetchImpl,
    })

    setSaving(false)
    if (res.ok) {
      setActiveFile((prev) =>
        prev ? { ...prev, content: draftContent, mtime_ms: res.data.mtime_ms } : prev,
      )
      setSaveNotice('已写回磁盘')
      return
    }

    if (res.error.status === 409 || res.error.code === 'mtime_conflict') {
      setMtimeConflict({
        code: res.error.code,
        message: res.error.message,
        expected_mtime_ms: activeFile.mtime_ms,
      })
      return
    }

    setFileError(res.error)
  }, [activeFile, cwd, draftContent, editing, fetchImpl, saving])

  // Keyboard shortcuts: ⌘P Quick Open, ⌘⇧F Search, ⌘S Save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const key = e.key.toLowerCase()
      if (key === 'p' && !e.shiftKey) {
        e.preventDefault()
        setQuickOpenVisible(true)
      } else if (key === 'f' && e.shiftKey) {
        e.preventDefault()
        setSearchVisible(true)
      } else if (key === 's' && !e.shiftKey) {
        if (editing && activeFile) {
          e.preventDefault()
          void handleSave()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeFile, editing, handleSave])

  const dirty = Boolean(activeFile && editing && draftContent !== activeFile.content)

  const outlinePanel = (
    <div data-testid="ide-outline-panel" className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="flex items-center justify-between border-b border-hairline px-2.5 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          大纲 Outline
        </span>
        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
          {outline.length}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {outline.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">当前文件无符号大纲</p>
        ) : (
          <ul className="space-y-0.5">
            {outline.map((sym, idx) => (
              <li key={`${sym.name}:${sym.line}:${idx}`}>
                <button
                  type="button"
                  data-testid={`outline-symbol-${sym.name}`}
                  onClick={() => {
                    setActiveLine(sym.line)
                    setMobileDrawer('none')
                  }}
                  style={{ paddingLeft: 8 + sym.depth * 10 }}
                  className="flex w-full items-center justify-between gap-1.5 rounded-sm py-1 pr-2 text-left text-xs text-foreground hover:bg-control-hover"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm bg-surface-raised font-mono text-[10px] font-semibold text-brand">
                      {SYMBOL_KIND_BADGE[sym.kind]}
                    </span>
                    <span className="truncate font-mono">{sym.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                    {sym.line}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )

  return (
    <section
      data-testid="ide-workbench"
      className="flex h-[calc(100vh-11rem)] min-h-[520px] flex-col overflow-hidden rounded-lg border border-hairline bg-card shadow-hud-float"
    >
      {/* Top command toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3 py-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="ide-mobile-tree-trigger"
            onClick={() => setMobileDrawer((d) => (d === 'tree' ? 'none' : 'tree'))}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover lg:hidden"
          >
            <FolderTree className="h-3.5 w-3.5" aria-hidden="true" />
            <span>文件树</span>
          </button>
          <button
            type="button"
            data-testid="ide-quick-open-trigger"
            onClick={() => setQuickOpenVisible(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
          >
            <FileCode2 className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>快速打开</span>
            <Keycap>⌘P</Keycap>
          </button>
          <button
            type="button"
            data-testid="ide-search-trigger"
            onClick={() => setSearchVisible(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
          >
            <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>全局搜索</span>
            <Keycap>⌘⇧F</Keycap>
          </button>
        </div>

        <button
          type="button"
          data-testid="ide-mobile-outline-trigger"
          onClick={() => setMobileDrawer((d) => (d === 'outline' ? 'none' : 'outline'))}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover lg:hidden"
        >
          <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
          <span>大纲</span>
        </button>
      </div>

      {treeError ? <InlineError error={treeError} onAction={() => void loadTree()} className="m-3" /> : null}
      {fileError ? <InlineError error={fileError} className="mx-3 mt-2" /> : null}

      {/* Desktop 3-pane grid: 208px File Tree | minmax(0,1fr) Code View | 208px Outline */}
      <div
        data-testid="ide-three-pane-grid"
        className="relative grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[208px_minmax(0,1fr)_208px]"
      >
        <aside className="hidden min-h-0 border-r border-hairline lg:block">
          <FileTree
            entries={treeEntries}
            activePath={activeFile?.path ?? null}
            loading={treeLoading}
            onSelectFile={(path) => void loadFile(path, 1)}
            onRefresh={() => void loadTree()}
          />
        </aside>

        <main className="min-h-0 min-w-0">
          <ReadOnlyCodeView
            file={activeFile}
            loading={fileLoading}
            activeLine={activeLine}
            onSelectLine={setActiveLine}
            diagnostics={diagnostics}
            diffHunks={diffHunks}
            editing={editing}
            draftContent={draftContent}
            dirty={dirty}
            saving={saving}
            saveNotice={saveNotice}
            mtimeConflict={mtimeConflict}
            sensitiveRevealed={sensitiveRevealed}
            onToggleSensitiveReveal={() => setSensitiveRevealed((v) => !v)}
            onToggleEditing={() => {
              if (!activeFile) return
              if (editing) {
                setEditing(false)
                setDraftContent(activeFile.content)
                setMtimeConflict(null)
              } else {
                setDraftContent(activeFile.content)
                setEditing(true)
              }
            }}
            onChangeDraft={(next) => {
              setDraftContent(next)
              setSaveNotice(null)
            }}
            onSave={() => void handleSave()}
            onReloadFile={() => {
              if (activeFile) void loadFile(activeFile.path, activeLine)
            }}
            onOpenExternal={onOpenExternal}
          />
        </main>

        <aside className="hidden min-h-0 border-l border-hairline lg:block">{outlinePanel}</aside>

        {/* Narrow viewport slide-over drawer for File Tree / Outline */}
        {mobileDrawer !== 'none' ? (
          <div
            data-testid={`ide-mobile-drawer-${mobileDrawer}`}
            className="absolute inset-0 z-30 flex bg-overlay lg:hidden"
          >
            <div
              className={`flex h-full w-64 flex-col border-hairline bg-sidebar shadow-hud-lift ${
                mobileDrawer === 'outline' ? 'ml-auto border-l' : 'border-r'
              }`}
            >
              <div className="flex items-center justify-end border-b border-hairline px-2 py-1.5">
                <button
                  type="button"
                  onClick={() => setMobileDrawer('none')}
                  aria-label="关闭抽屉"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="min-h-0 flex-1">
                {mobileDrawer === 'tree' ? (
                  <FileTree
                    entries={treeEntries}
                    activePath={activeFile?.path ?? null}
                    loading={treeLoading}
                    onSelectFile={(path) => {
                      void loadFile(path, 1)
                      setMobileDrawer('none')
                    }}
                    onRefresh={() => void loadTree()}
                  />
                ) : (
                  outlinePanel
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <QuickOpen
        open={quickOpenVisible}
        cwd={cwd}
        fetchImpl={fetchImpl}
        onSelect={(path) => void loadFile(path, 1)}
        onClose={() => setQuickOpenVisible(false)}
      />

      <WorkspaceSearch
        open={searchVisible}
        cwd={cwd}
        fetchImpl={fetchImpl}
        onJumpToHit={(path, line) => void loadFile(path, line)}
        onClose={() => setSearchVisible(false)}
      />
    </section>
  )
}
