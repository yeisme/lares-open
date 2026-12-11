import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  GitHunkPatchSchema,
  SymbolOutlineNodeSchema,
  TestRunCaseSchema,
  type DiagnosticItem,
  type GitHunkPatch,
  type SymbolOutlineNode,
  type TestRunCase,
} from '@pa/contracts'
import { Bot, FileCode2, FolderTree, ListTree, Search, X } from 'lucide-react'
import { z } from 'zod'
import { apiRequest, isExplicitMockMode, type ApiErrorView } from '../../app/api-transport'
import { InlineError, Keycap } from '../../primitives'
import { FileTree, type IdeTreeEntry } from './FileTree'
import { QuickOpen } from './QuickOpen'
import {
  ReadOnlyCodeView,
  type IdeFileDocument,
  type MtimeConflictInfo,
} from './ReadOnlyCodeView'
import { WorkspaceSearch } from './WorkspaceSearch'
import { EditorTabs, type EditorTab } from './EditorTabs'
import {
  ProblemsTestsPanel,
  type HandToAgentPayload,
} from './ProblemsTestsPanel'
import { IDE_MOCK_DIAGNOSTICS, IDE_MOCK_TESTS, createIdeMockFetch } from './ide-mock-data'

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

/** Optional diagnostics / test-run endpoints (Fail-Closed: a 404 simply leaves the panel empty). */
const DiagnosticsResponseSchema = z.object({ diagnostics: z.array(z.object({ id: z.string(), path: z.string(), line: z.number().int().positive(), severity: z.enum(['error', 'warning', 'info']), source: z.string().default('typecheck'), message: z.string() })) })
const TestsResponseSchema = z.object({ cases: z.array(TestRunCaseSchema), running: z.boolean().default(false) })

export interface IdeWorkbenchProps {
  cwd?: string
  initialPath?: string
  fetchImpl?: typeof fetch
  diagnostics?: DiagnosticItem[]
  tests?: TestRunCase[]
  onOpenExternal?: (editor: 'vscode' | 'cursor', uri: string) => void
  /** Receives a fix brief when the user clicks "交给 Agent 修复" on a problem / failing test. */
  onHandToAgent?: (payload: HandToAgentPayload) => void
  /** Override mock-mode detection (tests). Defaults to the `?mode=mock` URL query. */
  mockMode?: boolean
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

/** State kept per open tab so dirty drafts survive tab switches. */
interface TabState {
  doc: IdeFileDocument
  draft: string
  outline: SymbolOutlineNode[]
  hunks: GitHunkPatch[]
}

export function IdeWorkbench({
  cwd,
  initialPath,
  fetchImpl: fetchProp,
  diagnostics: diagnosticsProp,
  tests: testsProp,
  onOpenExternal,
  onHandToAgent,
  mockMode,
}: IdeWorkbenchProps) {
  // `?mode=mock` → fixture-backed transport. Only when the caller did NOT inject a fetch (tests).
  const isMock = mockMode ?? (fetchProp === undefined && isExplicitMockMode())
  const fetchImpl = useMemo(
    () => fetchProp ?? (isMock ? createIdeMockFetch() : undefined),
    [fetchProp, isMock],
  )

  const [treeEntries, setTreeEntries] = useState<IdeTreeEntry[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [treeError, setTreeError] = useState<ApiErrorView | null>(null)

  // Multi-tab: ordered paths + per-tab state. `activePath` selects which tab the code view shows.
  const [openPaths, setOpenPaths] = useState<string[]>([])
  const [tabs, setTabs] = useState<Record<string, TabState>>({})
  const [activePath, setActivePath] = useState<string | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState<ApiErrorView | null>(null)
  const [activeLine, setActiveLine] = useState(1)
  const goToLineRef = useRef<(() => void) | null>(null)

  // Editing + expected_mtime_ms conflict state (editing is scoped to the active tab)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  const [mtimeConflict, setMtimeConflict] = useState<MtimeConflictInfo | null>(null)

  // Session-only sensitive value reveal (MUST default to false / masked)
  const [sensitiveRevealed, setSensitiveRevealed] = useState(false)

  // Problems & Test Runner
  const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>(diagnosticsProp ?? (isMock ? IDE_MOCK_DIAGNOSTICS : []))
  const [tests, setTests] = useState<TestRunCase[]>(testsProp ?? (isMock ? IDE_MOCK_TESTS : []))
  const [testsRunning, setTestsRunning] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<'problems' | 'tests'>('problems')
  const [agentHandoffs, setAgentHandoffs] = useState<HandToAgentPayload[]>([])

  // Modals & narrow-viewport drawers
  const [quickOpenVisible, setQuickOpenVisible] = useState(false)
  const [searchVisible, setSearchVisible] = useState(false)
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'tree' | 'outline'>('none')

  const activeTab = activePath ? tabs[activePath] ?? null : null
  const activeFile = activeTab?.doc ?? null
  const draftContent = activeTab?.draft ?? ''

  const openPath = useCallback((path: string) => {
    setActivePath(path)
    setOpenPaths((prev) => (prev.includes(path) ? prev : [...prev, path]))
  }, [])

  const loadFile = useCallback(
    async (path: string, targetLine = 1) => {
      openPath(path)
      setFileError(null)
      setSaveNotice(null)
      setMtimeConflict(null)
      // Always reset sensitive reveal back to masked when opening a file
      setSensitiveRevealed(false)
      setActiveLine(Math.max(1, targetLine))

      // Already loaded: keep the tab's draft (dirty edits survive tab switches); just leave edit mode.
      const existing = tabs[path]
      if (existing) {
        setEditing(false)
        return
      }

      setFileLoading(true)
      setEditing(false)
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

      setTabs((prev) => ({
        ...prev,
        [path]: { doc: fileRes.data, draft: fileRes.data.content, outline: [], hunks: [] },
      }))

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

      setTabs((prev) =>
        prev[path]
          ? {
              ...prev,
              [path]: {
                ...prev[path]!,
                outline: outlineRes.ok ? outlineRes.data.outline : [],
                hunks: diffRes.ok ? diffRes.data.hunks : [],
              },
            }
          : prev,
      )
    },
    [cwd, fetchImpl, openPath, tabs],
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
    if (Object.keys(tabs).length === 0) {
      const target = initialPath ?? firstFilePath(res.data.entries)
      if (target) {
        void loadFile(target, 1)
      }
    }
  }, [cwd, fetchImpl, initialPath, tabs, loadFile])

  useEffect(() => {
    void loadTree()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, initialPath])

  // Best-effort diagnostics / tests from the control plane (Fail-Closed: 404 → stays empty, never faked).
  useEffect(() => {
    if (diagnosticsProp || testsProp || isMock) return
    const qs = cwd ? `?root=${encodeURIComponent(cwd)}` : ''
    void apiRequest(`/api/v1/ide/diagnostics${qs}`, { schema: DiagnosticsResponseSchema, fetchImpl }).then((r) => {
      if (r.ok) setDiagnostics(r.data.diagnostics)
    })
    void apiRequest(`/api/v1/ide/tests${qs}`, { schema: TestsResponseSchema, fetchImpl }).then((r) => {
      if (r.ok) setTests(r.data.cases)
    })
  }, [cwd, fetchImpl, diagnosticsProp, testsProp, isMock])

  const runTests = useCallback(async () => {
    setTestsRunning(true)
    const qs = cwd ? `?root=${encodeURIComponent(cwd)}` : ''
    const r = await apiRequest(`/api/v1/ide/tests${qs}`, { schema: TestsResponseSchema, fetchImpl })
    setTestsRunning(false)
    if (r.ok) setTests(r.data.cases)
    else setFileError(r.error)
  }, [cwd, fetchImpl])

  const closeTab = useCallback((path: string) => {
    setOpenPaths((prev) => {
      const next = prev.filter((p) => p !== path)
      if (next.length === 0) return prev.length <= 1 ? prev : prev.slice(-1) // never close the last tab
      const idx = prev.indexOf(path)
      const fallback = next[Math.max(0, idx - 1)] ?? next[0]!
      setActivePath((cur) => (cur === path ? fallback : cur))
      setTabs((all) => {
        const { [path]: _removed, ...rest } = all
        void _removed
        return rest
      })
      return next
    })
    setEditing(false)
  }, [])

  const closeOthers = useCallback((keepPath: string) => {
    setOpenPaths([keepPath])
    setTabs((all) => (all[keepPath] ? { [keepPath]: all[keepPath]! } : all))
    setActivePath(keepPath)
  }, [])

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
      setTabs((prev) =>
        prev[activeFile.path]
          ? {
              ...prev,
              [activeFile.path]: { ...prev[activeFile.path]!, doc: { ...activeFile, content: draftContent, mtime_ms: res.data.mtime_ms }, draft: draftContent },
            }
          : prev,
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

  const handleHandToAgent = useCallback(
    (payload: HandToAgentPayload) => {
      setAgentHandoffs((prev) => [...prev, payload])
      onHandToAgent?.(payload)
    },
    [onHandToAgent],
  )

  // Keyboard shortcuts: ⌘P Quick Open, ⌘⇧F Search, ⌘S Save, ⌘G Go-to-Line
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
      } else if (key === 'g' && !e.shiftKey) {
        if (activeFile) {
          e.preventDefault()
          goToLineRef.current?.()
        }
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

  const editorTabs: EditorTab[] = useMemo(
    () =>
      openPaths.flatMap((p) => {
        const t = tabs[p]
        return t ? [{ path: p, language: t.doc.language, dirty: p === activePath ? dirty : t.draft !== t.doc.content }] : []
      }),
    [openPaths, tabs, activePath, dirty],
  )

  const outline = activeTab?.outline ?? []
  const diffHunks = activeTab?.hunks ?? []
  const activeLineCount = activeFile ? activeFile.content.split(/\r?\n/).length : 0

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

  const problemCount = diagnostics.filter((d) => d.severity !== 'info').length
  const failedTests = tests.filter((t) => t.status === 'failed').length

  const openPanel = (tab: 'problems' | 'tests') => {
    setPanelTab(tab)
    setPanelOpen(true)
  }

  return (
    <section
      data-testid="ide-workbench"
      data-mock={isMock || undefined}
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

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="ide-panel-trigger-problems"
            aria-pressed={panelOpen && panelTab === 'problems'}
            onClick={() => (panelOpen && panelTab === 'problems' ? setPanelOpen(false) : openPanel('problems'))}
            className={`inline-flex h-7 items-center gap-1 rounded-md border border-hairline px-2 text-xs text-foreground hover:bg-control-hover ${
              panelOpen && panelTab === 'problems' ? 'bg-selected text-brand' : 'bg-control'
            }`}
          >
            <X className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>问题</span>
            <span className={`rounded-sm px-1 font-mono text-[10px] tabular-nums ${problemCount > 0 ? 'bg-destructive/15 text-destructive' : 'bg-control text-muted-foreground'}`} data-testid="ide-problem-count">
              {problemCount}
            </span>
          </button>
          <button
            type="button"
            data-testid="ide-panel-trigger-tests"
            aria-pressed={panelOpen && panelTab === 'tests'}
            onClick={() => (panelOpen && panelTab === 'tests' ? setPanelOpen(false) : openPanel('tests'))}
            className={`inline-flex h-7 items-center gap-1 rounded-md border border-hairline px-2 text-xs text-foreground hover:bg-control-hover ${
              panelOpen && panelTab === 'tests' ? 'bg-selected text-brand' : 'bg-control'
            }`}
          >
            <Bot className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>测试</span>
            <span className={`rounded-sm px-1 font-mono text-[10px] tabular-nums ${failedTests > 0 ? 'bg-destructive/15 text-destructive' : 'bg-control text-muted-foreground'}`} data-testid="ide-test-count">
              {failedTests}
            </span>
          </button>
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
            activePath={activePath}
            loading={treeLoading}
            onSelectFile={(path) => void loadFile(path, 1)}
            onRefresh={() => void loadTree()}
          />
        </aside>

        <main className="flex min-h-0 min-w-0 flex-col">
          <EditorTabs
            tabs={editorTabs}
            activePath={activePath}
            onSelect={(path) => {
              if (path !== activePath) void loadFile(path, 1)
            }}
            onClose={closeTab}
            onCloseOthers={closeOthers}
            activeLineCount={activeLineCount}
            activeLine={activeLine}
            onGoToLine={setActiveLine}
            goToLineRef={goToLineRef}
          />
          <div className="min-h-0 flex-1">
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
                  setTabs((prev) => ({ ...prev, [activeFile.path]: { ...prev[activeFile.path]!, draft: activeFile.content } }))
                  setMtimeConflict(null)
                } else {
                  setTabs((prev) => ({ ...prev, [activeFile.path]: { ...prev[activeFile.path]!, draft: activeFile.content } }))
                  setEditing(true)
                }
              }}
              onChangeDraft={(next) => {
                if (!activeFile) return
                setTabs((prev) => ({ ...prev, [activeFile.path]: { ...prev[activeFile.path]!, draft: next } }))
                setSaveNotice(null)
              }}
              onSave={() => void handleSave()}
              onReloadFile={() => {
                if (activeFile) {
                  const path = activeFile.path
                  setTabs((prev) => {
                    const { [path]: _r, ...rest } = prev
                    void _r
                    return rest
                  })
                  void loadFile(path, activeLine)
                }
              }}
              onOpenExternal={onOpenExternal}
            />
          </div>
          {panelOpen ? (
            <div data-testid="ide-bottom-panel" className="h-48 shrink-0 border-t border-hairline">
              <ProblemsTestsPanel
                diagnostics={diagnostics}
                tests={tests}
                activePath={activePath}
                running={testsRunning}
                onJump={(path, line) => void loadFile(path, line)}
                onHandToAgent={onHandToAgent ? handleHandToAgent : isMock ? handleHandToAgent : undefined}
                onRunTests={isMock ? () => setTestsRunning(false) : () => void runTests()}
              />
            </div>
          ) : null}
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
                    activePath={activePath}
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

      {agentHandoffs.length > 0 ? (
        <div data-testid="ide-agent-handoffs" className="flex items-center gap-2 border-t border-hairline bg-sidebar px-3 py-1 text-[11px] text-muted-foreground">
          <Bot className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          <span>
            已交给 Agent <span className="font-mono text-foreground">{agentHandoffs.length}</span> 项
          </span>
          <span className="truncate font-mono" title={agentHandoffs[agentHandoffs.length - 1]?.title}>
            {agentHandoffs[agentHandoffs.length - 1]?.title}
          </span>
        </div>
      ) : null}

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
