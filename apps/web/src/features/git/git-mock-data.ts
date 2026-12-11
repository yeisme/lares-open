/**
 * Git `?mode=mock` fixtures (Lane D · item 6) + the deterministic Conventional-Commit message
 * generator (item 4). Only consumed when the URL explicitly carries `?mode=mock`; Live Mode never
 * reads these — the workbench keeps hitting `/api/v1/git/*` and shows `InlineError` on failure.
 */
import type {
  GitBranchItem,
  GitChangesSnapshot,
  GitCommitGraphNode,
  GitFileChange,
  GitHunkPatch,
  GitStashEntry,
  GitWorktreeOverview,
} from '@pa/contracts'

export const COMMIT_PREFIXES = ['feat', 'fix', 'refactor', 'docs', 'chore', 'test', 'perf', 'style', 'build', 'ci'] as const
export type CommitPrefix = (typeof COMMIT_PREFIXES)[number]

export const COMMIT_PREFIX_META: Record<CommitPrefix, { label: string; hint: string; tone: string }> = {
  feat: { label: 'feat:', hint: '新功能', tone: 'text-brand' },
  fix: { label: 'fix:', hint: '缺陷修复', tone: 'text-destructive' },
  refactor: { label: 'refactor:', hint: '重构', tone: 'text-info' },
  docs: { label: 'docs:', hint: '文档', tone: 'text-warning' },
  chore: { label: 'chore:', hint: '杂务', tone: 'text-muted-foreground' },
  test: { label: 'test:', hint: '测试', tone: 'text-success' },
  perf: { label: 'perf:', hint: '性能', tone: 'text-success' },
  style: { label: 'style:', hint: '格式', tone: 'text-muted-foreground' },
  build: { label: 'build:', hint: '构建', tone: 'text-info' },
  ci: { label: 'ci:', hint: 'CI', tone: 'text-info' },
}

/** Quick chips shown above the composer (the 5 the brief asks for, in conventional order). */
export const QUICK_COMMIT_PREFIXES: CommitPrefix[] = ['feat', 'fix', 'refactor', 'docs', 'chore']

const SCOPE_RE = /^(?:apps|packages|server|node|desktop|scripts|docs)\/([^/]+)/

/** Derives a Conventional-Commit scope from a path (`apps/web/...` → `web`, `server/src/...` → `server`). */
export function inferScope(path: string): string | null {
  const m = SCOPE_RE.exec(path)
  if (m) return m[1] === 'web' || m[1] === 'mobile' ? m[1] : m[1]
  const top = path.split('/')[0] ?? ''
  return top && !top.includes('.') ? top : null
}

function mostCommon<T>(values: T[]): T | null {
  const counts = new Map<T, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best: T | null = null
  let bestN = 0
  for (const [v, n] of counts) {
    if (n > bestN) {
      best = v
      bestN = n
    }
  }
  return best
}

function basename(path: string): string {
  const base = path.split('/').pop() ?? path
  return base.replace(/\.[^.]+$/, '')
}

/** Turns an identifier (`StudioStage`) into spaced words (`studio stage`). */
function wordsOf(id: string): string {
  return id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .toLowerCase()
    .trim()
}

function stripTrailingPunct(s: string): string {
  return s.replace(/[.。!！]+$/u, '').trim()
}

/** Reads a hunk's added/removed lines to guess a verb (add/update/remove/fix). */
function inferVerbFromHunks(hunks: GitHunkPatch[]): { verb: string; obj: string | null } {
  let add = 0
  let del = 0
  const addedIds: string[] = []
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.kind === 'add') {
        add++
        const m = /\b(?:function|const|class|interface|type|func|type|struct|def|fn)\s+([A-Za-z_][\w-]*)/.exec(l.text)
        if (m) addedIds.push(m[1]!)
      } else if (l.kind === 'del') del++
    }
  }
  const obj = mostCommon(addedIds.map(wordsOf))
  if (add > 0 && del === 0) return { verb: 'add', obj }
  if (del > 0 && add === 0) return { verb: 'remove', obj: null }
  return { verb: 'update', obj }
}

export interface GeneratedCommitMessage {
  subject: string
  body: string[]
  prefix: CommitPrefix
  scope: string | null
  /** Short explanation of how the generator arrived at this (shown in the UI tooltip). */
  rationale: string
}

/**
 * Deterministic "AI" commit-message generator: infers prefix/scope/subject from the staged file set
 * and hunks, and writes a bulleted body. No network, no model — reproducible in tests.
 */
export function generateCommitMessage(staged: GitFileChange[]): GeneratedCommitMessage {
  if (staged.length === 0) {
    return { subject: 'chore: update workspace', body: [], prefix: 'chore', scope: null, rationale: '无暂存文件' }
  }

  const paths = staged.map((f) => f.path)
  const onlyTests = paths.every((p) => /\.(test|spec)\.[tj]sx?$|_test\.go$|\/__tests__\//.test(p))
  const onlyDocs = paths.every((p) => /\.mdx?$|^docs\/|^README|^AGENTS\.md$|(^|\/)CHANGELOG/.test(p))
  const onlyLockOrConfig = paths.every((p) => /bun\.lock$|package\.json$|\.eslintrc|tsconfig.*\.json$|\.gitignore$/.test(p))
  const allDeleted = staged.every((f) => f.status === 'D')
  const allAdded = staged.every((f) => f.status === 'A')
  const anyFix = staged.some((f) => f.hunks.some((h) => h.lines.some((l) => l.kind === 'add' && /\b(fix|bug|workaround|hotfix|regression)\b/i.test(l.text))))

  let prefix: CommitPrefix
  if (onlyTests) prefix = 'test'
  else if (onlyDocs) prefix = 'docs'
  else if (onlyLockOrConfig) prefix = 'chore'
  else if (anyFix) prefix = 'fix'
  else if (allAdded) prefix = 'feat'
  else prefix = 'refactor'

  const scope = mostCommon(paths.map(inferScope).filter((s): s is string => s !== null))

  const allHunks = staged.flatMap((f) => f.hunks)
  const { verb, obj } = inferVerbFromHunks(allHunks)
  const primary = basename(paths[0]!)
  const subjectTarget = obj ?? wordsOf(primary)

  let subject: string
  if (allDeleted) subject = `${prefix}: remove ${wordsOf(primary)}${scope ? ` in ${scope}` : ''}`
  else if (staged.length === 1) subject = `${prefix}: ${verb} ${subjectTarget}${scope ? ` in ${scope}` : ''}`
  else {
    // Multi-file: name the common area (scope + dominant file stem) rather than a bare file count.
    const stems = paths.map((p) => wordsOf(basename(p)))
    const commonStem = mostCommon(stems.map((s) => s.split(' ')[0] ?? s).filter((s) => s.length > 1))
    const noun = commonStem ?? 'files'
    subject = `${prefix}: ${verb} ${scope ? `${scope} ` : ''}${noun} (${staged.length} files)`
  }

  const body: string[] = []
  for (const f of staged.slice(0, 8)) {
    const sign = f.status === 'A' ? '+' : f.status === 'D' ? '-' : f.status === 'R' ? '→' : '·'
    body.push(`${sign} ${f.path}${f.insertions + f.deletions > 0 ? ` (+${f.insertions} −${f.deletions})` : ''}`)
  }
  if (staged.length > 8) body.push(`… and ${staged.length - 8} more files`)

  const rationale = `prefix←${onlyTests ? 'only tests' : onlyDocs ? 'only docs' : onlyLockOrConfig ? 'config/lock' : anyFix ? 'fix keywords' : allAdded ? 'all new files' : 'mixed edits'} · scope←${scope ?? 'none'} · verb←hunk analysis (${verb}${obj ? ` ${obj}` : ''})`

  return { subject: stripTrailingPunct(subject), body, prefix, scope, rationale }
}

// ---------------------------------------------------------------------------
// Mock repository state
// ---------------------------------------------------------------------------

const HUNK_STAGE: GitHunkPatch = {
  hunk_id: 'mock-h-1',
  header: '@@ -9,6 +9,10 @@',
  old_start: 9,
  old_count: 6,
  new_start: 9,
  new_count: 10,
  patch_text: '@@ -9,6 +9,10 @@\n export function StudioStage({ surface }: StudioStageProps) {\n+  const [ready, setReady] = useState(false)\n+\n+  useEffect(() => {\n+    setReady(true)\n+  }, [])\n \n   const label = useCallback(() => surface.tool.toUpperCase(), [surface.tool])\n',
  lines: [
    { kind: 'context', old_line: 9, new_line: 9, text: 'export function StudioStage({ surface }: StudioStageProps) {' },
    { kind: 'add', new_line: 10, text: '  const [ready, setReady] = useState(false)' },
    { kind: 'add', new_line: 11, text: '' },
    { kind: 'add', new_line: 12, text: '  useEffect(() => {' },
    { kind: 'add', new_line: 13, text: '    setReady(true)' },
    { kind: 'add', new_line: 14, text: '  }, [])' },
    { kind: 'context', old_line: 10, new_line: 15, text: '' },
    { kind: 'context', old_line: 11, new_line: 16, text: '  const label = useCallback(() => surface.tool.toUpperCase(), [surface.tool])' },
  ],
}

const HUNK_TESTS: GitHunkPatch = {
  hunk_id: 'mock-h-2',
  header: '@@ -120,4 +120,6 @@',
  old_start: 120,
  old_count: 4,
  new_start: 120,
  new_count: 6,
  patch_text: '@@ -120,4 +120,6 @@\n   it(\'enforces 3-gate worktree deletion\', async () => {\n+    // regression: dirty gate must require confirmed_by_owner\n+    expect(evaluateWorktreeDeleteGates(dirty).requiresDestructiveConfirm).toBe(true)\n     fireEvent.click(dirtyBtn)\n',
  lines: [
    { kind: 'context', old_line: 120, new_line: 120, text: "  it('enforces 3-gate worktree deletion', async () => {" },
    { kind: 'add', new_line: 121, text: '    // regression: dirty gate must require confirmed_by_owner' },
    { kind: 'add', new_line: 122, text: '    expect(evaluateWorktreeDeleteGates(dirty).requiresDestructiveConfirm).toBe(true)' },
    { kind: 'context', old_line: 121, new_line: 123, text: '    fireEvent.click(dirtyBtn)' },
  ],
}

const HUNK_PROPS: GitHunkPatch = {
  hunk_id: 'mock-h-3',
  header: '@@ -14,7 +14,9 @@',
  old_start: 14,
  old_count: 7,
  new_start: 14,
  new_count: 9,
  patch_text: '@@ -14,7 +14,9 @@\n export interface IdeWorkbenchProps {\n   cwd?: string\n   initialPath?: string\n+  /** Receives a fix brief when the user clicks "交给 Agent 修复". */\n+  onHandToAgent?: (payload: HandToAgentPayload) => void\n   fetchImpl?: typeof fetch\n',
  lines: [
    { kind: 'context', old_line: 14, new_line: 14, text: 'export interface IdeWorkbenchProps {' },
    { kind: 'context', old_line: 15, new_line: 15, text: '  cwd?: string' },
    { kind: 'context', old_line: 16, new_line: 16, text: '  initialPath?: string' },
    { kind: 'add', new_line: 17, text: '  /** Receives a fix brief when the user clicks "交给 Agent 修复". */' },
    { kind: 'add', new_line: 18, text: '  onHandToAgent?: (payload: HandToAgentPayload) => void' },
    { kind: 'context', old_line: 17, new_line: 19, text: '  fetchImpl?: typeof fetch' },
  ],
}

const HUNK_STYLES: GitHunkPatch = {
  hunk_id: 'mock-h-4',
  header: '@@ -3,3 +3,4 @@',
  old_start: 3,
  old_count: 3,
  new_start: 3,
  new_count: 4,
  patch_text: '@@ -3,3 +3,4 @@\n @import "./tailwind.css";\n+@import "./tokens.css";\n \n',
  lines: [
    { kind: 'context', old_line: 3, new_line: 3, text: '@import "./tailwind.css";' },
    { kind: 'add', new_line: 4, text: '@import "./tokens.css";' },
    { kind: 'context', old_line: 4, new_line: 5, text: '' },
  ],
}

const HUNK_CONFLICT: GitHunkPatch = {
  hunk_id: 'mock-h-5',
  header: '@@ -22,8 +22,12 @@',
  old_start: 22,
  old_count: 8,
  new_start: 22,
  new_count: 12,
  patch_text: '@@ -22,8 +22,12 @@\n+<<<<<<< HEAD\n export const LazyIdeWorkbench = lazy(() => import(\'../features/ide\').then((m) => ({ default: m.IdeWorkbench })))\n+=======\n+const LazyIde = lazy(() => import(\'../features/ide\').then((m) => ({ default: m.IdeWorkbench })))\n+>>>>>>> feat/polish-wb2\n',
  lines: [
    { kind: 'add', new_line: 22, text: '<<<<<<< HEAD' },
    { kind: 'context', old_line: 22, new_line: 23, text: "export const LazyIdeWorkbench = lazy(() => import('../features/ide').then((m) => ({ default: m.IdeWorkbench })))" },
    { kind: 'add', new_line: 24, text: '=======' },
    { kind: 'add', new_line: 25, text: "const LazyIde = lazy(() => import('../features/ide').then((m) => ({ default: m.IdeWorkbench })))" },
    { kind: 'add', new_line: 26, text: '>>>>>>> feat/polish-wb2' },
  ],
}

export const GIT_MOCK_CHANGES: GitChangesSnapshot = {
  schema: 'lares.git_changes.v1',
  repo_root_label: 'lares',
  branch: 'feat/polish-wb2',
  head_sha: 'e4f5a6b7c8d90001',
  ahead: 2,
  behind: 1,
  staged: [
    {
      path: 'apps/web/src/features/ide/IdeWorkbench.tsx',
      status: 'M',
      staged: true,
      conflicted: false,
      insertions: 2,
      deletions: 0,
      hunks: [HUNK_PROPS],
    },
    {
      path: 'apps/web/src/__tests__/ide-git.test.tsx',
      status: 'M',
      staged: true,
      conflicted: false,
      insertions: 2,
      deletions: 0,
      hunks: [HUNK_TESTS],
    },
  ],
  unstaged: [
    {
      path: 'apps/web/src/app-shell/StudioStage.tsx',
      status: 'M',
      staged: false,
      conflicted: false,
      insertions: 4,
      deletions: 0,
      hunks: [HUNK_STAGE],
    },
    {
      path: 'apps/web/src/styles/tailwind.css',
      status: 'M',
      staged: false,
      conflicted: false,
      insertions: 1,
      deletions: 0,
      hunks: [HUNK_STYLES],
    },
    { path: 'apps/web/src/features/ide/EditorTabs.tsx', status: 'A', staged: false, conflicted: false, insertions: 210, deletions: 0, hunks: [] },
    { path: 'apps/web/src/features/ide/ProblemsTestsPanel.tsx', status: 'A', staged: false, conflicted: false, insertions: 260, deletions: 0, hunks: [] },
    { path: 'temp/integration-test-runs/old-run', status: 'D', staged: false, conflicted: false, insertions: 0, deletions: 3, hunks: [] },
  ],
  conflicted: [
    {
      path: 'apps/web/src/app-shell/StudioStage.lazy.ts',
      status: 'U',
      staged: false,
      conflicted: true,
      insertions: 3,
      deletions: 0,
      hunks: [HUNK_CONFLICT],
    },
  ],
}

export const GIT_MOCK_GRAPH: GitCommitGraphNode[] = [
  { sha: 'e4f5a6b7c8d90001', short_sha: 'e4f5a6b', parents: ['d4c3b2a1f0e90002', 'c3b2a1f0e9d80005'], lane: 0, refs: ['HEAD -> feat/polish-wb2'], subject: 'feat: IDE multi-tab bar, Problems & Test Runner', author: 'Owner', authored_at: '2026-12-13T10:00:00Z' },
  { sha: 'd4c3b2a1f0e90002', short_sha: 'd4c3b2a', parents: ['b2a1f0e9d8c70003'], lane: 0, refs: ['origin/feat/polish-wb2'], subject: 'feat: Conventional Commit chips + hunk-by-hunk diff', author: 'Owner', authored_at: '2026-12-13T09:30:00Z' },
  { sha: 'c3b2a1f0e9d80005', short_sha: 'c3b2a1f', parents: ['b2a1f0e9d8c70003'], lane: 1, refs: ['feat/svg-graph'], subject: 'fix(graph): keep lane stroke on merge edges', author: 'Owner', authored_at: '2026-12-13T08:50:00Z' },
  { sha: 'b2a1f0e9d8c70003', short_sha: 'b2a1f0e', parents: ['a1f0e9d8c7b60004', '9e8d7c6b5a490006'], lane: 0, refs: [], subject: 'merge: M7 Zero-TipTap Studio + Media Studio', author: 'Owner', authored_at: '2026-12-12T18:00:00Z' },
  { sha: 'a1f0e9d8c7b60004', short_sha: 'a1f0e9d', parents: ['8c7b6a5f4e30007'], lane: 0, refs: ['main'], subject: 'chore: baseline main', author: 'Owner', authored_at: '2026-12-12T12:00:00Z' },
  { sha: '9e8d7c6b5a490006', short_sha: '9e8d7c6', parents: ['8c7b6a5f4e30007'], lane: 1, refs: ['feat/media-studio'], subject: 'feat(media): 6-category gallery + Other bucket', author: 'Owner', authored_at: '2026-12-12T11:00:00Z' },
  { sha: '8c7b6a5f4e30007', short_sha: '8c7b6a5', parents: ['7b6a5f4e3d20008'], lane: 0, refs: [], subject: 'docs: integration evidence contract', author: 'Owner', authored_at: '2026-12-11T16:00:00Z' },
  { sha: '7b6a5f4e3d20008', short_sha: '7b6a5f4', parents: ['6a5f4e3c2100009'], lane: 2, refs: [], subject: 'feat(node): stdio NDJSON tunnel multiplexing', author: 'Owner', authored_at: '2026-12-11T10:00:00Z' },
  { sha: '6a5f4e3c2100009', short_sha: '6a5f4e3', parents: [], lane: 0, refs: [], subject: 'init: lares monorepo', author: 'Owner', authored_at: '2026-12-10T08:00:00Z' },
]

export const GIT_MOCK_BRANCHES: GitBranchItem[] = [
  { name: 'feat/polish-wb2', is_current: true, is_remote: false, upstream: 'origin/feat/polish-wb2', ahead: 2, behind: 1 },
  { name: 'main', is_current: false, is_remote: false, ahead: 0, behind: 0 },
  { name: 'feat/svg-graph', is_current: false, is_remote: false, ahead: 1, behind: 0 },
  { name: 'feat/media-studio', is_current: false, is_remote: false, ahead: 0, behind: 2 },
  { name: 'feat/abandoned-wip', is_current: false, is_remote: false, ahead: 4, behind: 3 },
  { name: 'origin/main', is_current: false, is_remote: true, ahead: 0, behind: 0 },
  { name: 'origin/feat/polish-wb2', is_current: false, is_remote: true, ahead: 0, behind: 0 },
]

export const GIT_MOCK_STASHES: GitStashEntry[] = [
  { ref: 'stash@{0}', branch: 'feat/polish-wb2', message: 'WIP: commit graph node inspector', created_at: '2026-12-13T09:10:00Z' },
  { ref: 'stash@{1}', branch: 'feat/polish-wb2', message: 'temp: scratch benchmark numbers', created_at: '2026-12-12T20:40:00Z' },
  { ref: 'stash@{2}', branch: 'main', message: 'experiment: tailwind v4 token mirror', created_at: '2026-12-11T14:00:00Z' },
]

/** Three worktrees showcasing all three deletion gates (active lease / unmerged / dirty). */
export const GIT_MOCK_WORKTREES: GitWorktreeOverview[] = [
  { branch: 'feat/polish-wb2', path_label: 'lares-open-p1-wb2', is_primary: true, lease_status: 'active', bound_agent_label: 'lane-d polish', ahead: 2, behind: 1, dirty_count: 7, checkpoint_count: 3 },
  { branch: 'main', path_label: 'lares-main', is_primary: false, lease_status: 'unmanaged', ahead: 0, behind: 0, dirty_count: 0, checkpoint_count: 0 },
  { branch: 'feat/svg-graph', path_label: 'wt-svg-graph', is_primary: false, lease_status: 'active', bound_agent_label: 'run run_02', ahead: 1, behind: 0, dirty_count: 0, checkpoint_count: 2 },
  { branch: 'feat/unmerged-lane', path_label: 'wt-unmerged', is_primary: false, lease_status: 'released', ahead: 3, behind: 0, dirty_count: 0, checkpoint_count: 1 },
  { branch: 'feat/dirty-only', path_label: 'wt-dirty', is_primary: false, lease_status: 'dirty_held', ahead: 0, behind: 0, dirty_count: 2, checkpoint_count: 0 },
]

export const GIT_MOCK_WORKTREE_PATHS: Record<string, string> = {
  'feat/polish-wb2': '/tmp/lares-open-p1-wb2',
  main: '/Users/owner/lares',
  'feat/svg-graph': '/tmp/lares-wt-svg-graph',
  'feat/unmerged-lane': '/tmp/lares-wt-unmerged',
  'feat/dirty-only': '/tmp/lares-wt-dirty',
}

/** Per-commit detail (files changed) for the node inspector. Keyed by short sha. */
export const GIT_MOCK_COMMIT_FILES: Record<string, Array<{ path: string; status: GitFileChange['status']; insertions: number; deletions: number }>> = {
  e4f5a6b: [
    { path: 'apps/web/src/features/ide/IdeWorkbench.tsx', status: 'M', insertions: 184, deletions: 61 },
    { path: 'apps/web/src/features/ide/EditorTabs.tsx', status: 'A', insertions: 210, deletions: 0 },
    { path: 'apps/web/src/features/ide/ProblemsTestsPanel.tsx', status: 'A', insertions: 260, deletions: 0 },
    { path: 'apps/web/src/features/ide/index.ts', status: 'M', insertions: 4, deletions: 0 },
  ],
  d4c3b2a: [
    { path: 'apps/web/src/features/git/ChangesList.tsx', status: 'M', insertions: 92, deletions: 18 },
    { path: 'apps/web/src/features/git/DiffReview.tsx', status: 'M', insertions: 34, deletions: 6 },
  ],
  c3b2a1f: [{ path: 'apps/web/src/features/git/CommitLaneGraph.tsx', status: 'M', insertions: 3, deletions: 1 }],
  b2a1f0e: [
    { path: 'apps/web/src/app-shell/StudioStage.tsx', status: 'M', insertions: 40, deletions: 2 },
    { path: 'apps/web/src/features/media/MediaWorkbench.tsx', status: 'M', insertions: 12, deletions: 4 },
  ],
  a1f0e9d: [{ path: 'AGENTS.md', status: 'M', insertions: 20, deletions: 4 }],
  '9e8d7c6': [
    { path: 'apps/web/src/features/media/MediaWorkbench.tsx', status: 'A', insertions: 363, deletions: 0 },
    { path: 'apps/web/src/features/media/media-utils.ts', status: 'A', insertions: 309, deletions: 0 },
  ],
  '8c7b6a5': [{ path: 'docs/integration-test-evidence.md', status: 'A', insertions: 80, deletions: 0 }],
  '7b6a5f4': [
    { path: 'node/internal/tunnel/mux.go', status: 'A', insertions: 420, deletions: 0 },
    { path: 'node/internal/tunnel/mux_test.go', status: 'A', insertions: 150, deletions: 0 },
  ],
  '6a5f4e3': [{ path: 'README.md', status: 'A', insertions: 12, deletions: 0 }],
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** In-memory mock repo so mutations (stage/commit/stash) visibly change the snapshot. */
function createMockRepo() {
  const state = {
    changes: structuredClone(GIT_MOCK_CHANGES),
    graph: [...GIT_MOCK_GRAPH],
    stashes: [...GIT_MOCK_STASHES],
    worktrees: [...GIT_MOCK_WORKTREES],
    counter: 0,
  }
  const write = () => {
    state.changes.staged = [...state.changes.staged]
    state.changes.unstaged = [...state.changes.unstaged]
  }
  return { state, write }
}

/** Builds a `fetch`-compatible transport backed by the fixtures above (Git only). */
export function createGitMockFetch(): typeof fetch {
  const { state } = createMockRepo()
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:5173')
    const p = url.pathname
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}

    if (p === '/api/v1/git/changes') return json(state.changes)
    if (p === '/api/v1/git/graph') return json({ nodes: state.graph })
    if (p === '/api/v1/git/branches') return json({ branches: GIT_MOCK_BRANCHES })
    if (p === '/api/v1/git/stashes' && method === 'GET') return json({ stashes: state.stashes })
    if (p === '/api/v1/git/worktrees' && method === 'GET') {
      return json({ overview: state.worktrees, worktrees: Object.entries(GIT_MOCK_WORKTREE_PATHS).map(([branch, path]) => ({ branch, path })) })
    }
    if (p === '/api/v1/git/hunks') {
      const path = url.searchParams.get('path') ?? ''
      const staged = url.searchParams.get('staged') === '1'
      const all = [...state.changes.staged, ...state.changes.unstaged, ...state.changes.conflicted]
      const f = all.find((x) => x.path === path && x.staged === staged) ?? all.find((x) => x.path === path)
      return json({ hunks: f?.hunks ?? [] })
    }
    if (p === '/api/v1/git/commit-detail') {
      const sha = url.searchParams.get('sha') ?? ''
      const node = state.graph.find((n) => n.sha === sha || n.short_sha === sha)
      if (!node) return json({ code: 'not_found', message: `mock: unknown commit ${sha}` }, 404)
      return json({ sha: node.sha, short_sha: node.short_sha, parents: node.parents, refs: node.refs, subject: node.subject, author: node.author, authored_at: node.authored_at, files: GIT_MOCK_COMMIT_FILES[node.short_sha] ?? [] })
    }

    if (method === 'POST' || method === 'DELETE') {
      if (p === '/api/v1/git/stage') {
        const idx = state.changes.unstaged.findIndex((f) => f.path === body.path)
        if (idx >= 0) {
          const [f] = state.changes.unstaged.splice(idx, 1)
          state.changes.staged.push({ ...f!, staged: true })
        }
        return json({ staged: true })
      }
      if (p === '/api/v1/git/unstage') {
        const idx = state.changes.staged.findIndex((f) => f.path === body.path)
        if (idx >= 0) {
          const [f] = state.changes.staged.splice(idx, 1)
          state.changes.unstaged.push({ ...f!, staged: false })
        }
        return json({ unstaged: true })
      }
      if (p === '/api/v1/git/commit') {
        const msg = String(body.message ?? '')
        const files = state.changes.staged.map((f) => ({ path: f.path, status: f.status, insertions: f.insertions, deletions: f.deletions }))
        state.counter += 1
        const sha = `f${state.counter}a2b3c4d5e6f000${state.counter}`.padEnd(16, '0')
        const short = sha.slice(0, 7)
        state.graph.unshift({ sha, short_sha: short, parents: [state.changes.head_sha], lane: 0, refs: ['HEAD -> feat/polish-wb2'], subject: msg.split('\n')[0] ?? msg, author: 'Owner', authored_at: new Date().toISOString() })
        GIT_MOCK_COMMIT_FILES[short] = files
        state.changes.staged = []
        state.changes.head_sha = sha
        state.changes.ahead += 1
        return json({ committed: true, sha })
      }
      if (p === '/api/v1/git/stashes') {
        const action = String(body.action ?? '')
        if (action === 'push') {
          state.stashes.unshift({ ref: `stash@{${state.stashes.length}}`, branch: state.changes.branch, message: String(body.message ?? '') || 'WIP', created_at: new Date().toISOString() })
          state.changes.unstaged = []
        } else if (action === 'drop' || action === 'pop') {
          state.stashes = state.stashes.filter((s) => s.ref !== body.ref)
        }
        return json({ ok: true })
      }
      if (p === '/api/v1/git/worktrees' && method === 'DELETE') {
        state.worktrees = state.worktrees.filter((w) => w.branch !== body.branch)
        return json({ overview: state.worktrees })
      }
      if (p === '/api/v1/git/worktrees') {
        const branch = String(body.branch ?? '')
        state.worktrees.push({ branch, path_label: `wt-${branch.split('/').pop()}`, is_primary: false, lease_status: 'unmanaged', ahead: 0, behind: 0, dirty_count: 0, checkpoint_count: 0 })
        return json({ overview: state.worktrees })
      }
      if (p === '/api/v1/git/cherry-pick') return json({ cherry_picked: true, sha: body.sha })
      if (p === '/api/v1/git/branches') {
        const action = String(body.action ?? '')
        if (action === 'create') return json({ created: true })
        if (action === 'delete') return json({ deleted: true })
        return json({ ok: true })
      }
      if (p === '/api/v1/git/merge-tree') {
        return json({ base_branch: String(body.base_ref ?? 'main'), source_branch: String(body.head_ref ?? 'HEAD'), clean: true, tree_sha: 'abcdef1234567890', conflict_files: [] })
      }
      if (p === '/api/v1/git/sync') return json({ synced: true, action: body.action })
    }
    return json({ code: 'not_found', message: `mock: ${method} ${p} not implemented` }, 404)
  }) as typeof fetch
}
