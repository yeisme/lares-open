/// <reference types="bun" />
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import type {
  GitBranchItem,
  GitChangesSnapshot,
  GitCommitGraphNode,
  GitWorktreeOverview,
} from '@pa/contracts'
import { appStore } from '../app/app-store'
import { IdeWorkbench, buildExternalEditorUri, isSensitiveOwnerConfigPath } from '../features/ide'
import { GitWorkbench, evaluateWorktreeDeleteGates } from '../features/git'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/ide',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.SVGElement = dom.window.SVGElement
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.InputEvent = dom.window.InputEvent
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.DOMException = dom.window.DOMException
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
}

installDomGlobals()
const { cleanup, fireEvent, render, waitFor, within } = await import('@testing-library/react')

beforeAll(() => {
  installDomGlobals()
})

beforeEach(() => {
  appStore.resetForTests()
})

afterEach(() => {
  cleanup()
  appStore.resetForTests()
})

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('M6 Lightweight IDE Workbench', () => {
  it('defaults .env.local and ~/.ssh/config values to ScreenShareMask blurred state and supports session toggle', async () => {
    expect(isSensitiveOwnerConfigPath('.env.local')).toBe(true)
    expect(isSensitiveOwnerConfigPath('~/.ssh/config')).toBe(true)
    expect(isSensitiveOwnerConfigPath('.env.example')).toBe(false)

    const secretToken = 'sk-live-super-secret-token-987654'

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/ide/tree') {
        return jsonResponse({
          entries: [
            { name: '.env.local', path: '.env.local', kind: 'file', is_sensitive_env: true },
            { name: 'main.ts', path: 'src/main.ts', kind: 'file' },
          ],
        })
      }
      if (url.pathname === '/api/v1/ide/file') {
        return jsonResponse({
          schema: 'lares.ide_file.v1',
          path: '.env.local',
          content: `# local secrets\nAPI_TOKEN=${secretToken}\n`,
          language: 'properties',
          size: 48,
          mtime_ms: 1700000001000,
          is_sensitive_env: true,
        })
      }
      if (url.pathname === '/api/v1/ide/outline') {
        return jsonResponse({ outline: [] })
      }
      if (url.pathname === '/api/v1/ide/diff') {
        return jsonResponse({ hunks: [] })
      }
      return jsonResponse({ message: 'not found' }, 404)
    }) as unknown as typeof fetch

    const { getByTestId, queryByText } = render(
      <IdeWorkbench initialPath=".env.local" fetchImpl={mockFetch} />,
    )

    await waitFor(() => {
      expect(getByTestId('sensitive-file-mask-banner')).toBeTruthy()
    })

    // Default state: masked, secret value MUST NOT appear in DOM text
    expect(getByTestId('sensitive-file-mask-banner').getAttribute('data-masked')).toBe('true')
    expect(getByTestId('sensitive-masked-value').getAttribute('data-masked')).toBe('true')
    expect(queryByText(secretToken)).toBeNull()

    // Explicit session toggle reveals plaintext
    fireEvent.click(getByTestId('sensitive-mask-toggle'))
    await waitFor(() => {
      expect(getByTestId('sensitive-revealed-value').textContent).toBe(secretToken)
    })
    expect(getByTestId('sensitive-file-mask-banner').getAttribute('data-masked')).toBe('false')

    // Toggle back re-masks
    fireEvent.click(getByTestId('sensitive-mask-toggle'))
    await waitFor(() => {
      expect(queryByText(secretToken)).toBeNull()
    })
  })

  it('blocks overwrite and shows mtime conflict banner when expected_mtime_ms mismatches on save', async () => {
    const saveCalls: Array<Record<string, unknown>> = []
    const jumpCalls: Array<{ editor: string; uri: string }> = []

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/ide/tree') {
        return jsonResponse({
          entries: [{ name: 'app.ts', path: 'src/app.ts', kind: 'file' }],
        })
      }
      if (url.pathname === '/api/v1/ide/file') {
        return jsonResponse({
          schema: 'lares.ide_file.v1',
          path: 'src/app.ts',
          resolved_path: '/workspace/src/app.ts',
          content: 'export const version = 1\n',
          language: 'typescript',
          size: 25,
          mtime_ms: 1700000123456,
          is_sensitive_env: false,
        })
      }
      if (url.pathname === '/api/v1/ide/outline') {
        return jsonResponse({
          outline: [{ name: 'version', kind: 'const', line: 1, depth: 0 }],
        })
      }
      if (url.pathname === '/api/v1/ide/diff') {
        return jsonResponse({ hunks: [] })
      }
      if (url.pathname === '/api/v1/ide/file-save' && init?.method === 'POST') {
        saveCalls.push(JSON.parse(String(init.body)))
        return jsonResponse(
          {
            code: 'mtime_conflict',
            message: 'file changed on disk since 1700000123456',
          },
          409,
        )
      }
      return jsonResponse({ message: 'not found' }, 404)
    }) as unknown as typeof fetch

    const { getByTestId } = render(
      <IdeWorkbench
        initialPath="src/app.ts"
        fetchImpl={mockFetch}
        onOpenExternal={(editor, uri) => jumpCalls.push({ editor, uri })}
      />,
    )

    await waitFor(() => {
      expect(getByTestId('ide-active-file-path').textContent).toBe('src/app.ts')
    })

    // Verify exact-line jump to VS Code and Cursor
    fireEvent.click(getByTestId('jump-vscode'))
    fireEvent.click(getByTestId('jump-cursor'))
    expect(jumpCalls).toEqual([
      { editor: 'vscode', uri: buildExternalEditorUri('vscode', '/workspace/src/app.ts', 1) },
      { editor: 'cursor', uri: buildExternalEditorUri('cursor', '/workspace/src/app.ts', 1) },
    ])

    // Enter inline edit mode, modify content, trigger save
    fireEvent.click(getByTestId('ide-toggle-edit-mode'))
    const textarea = getByTestId('ide-inline-editor-textarea') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'export const version = 2\n' } })
    fireEvent.click(getByTestId('ide-save-button'))

    await waitFor(() => {
      expect(getByTestId('mtime-conflict-banner')).toBeTruthy()
    })

    expect(saveCalls.length).toBe(1)
    expect(saveCalls[0]).toMatchObject({
      path: 'src/app.ts',
      content: 'export const version = 2\n',
      expected_mtime_ms: 1700000123456,
    })
    expect(getByTestId('mtime-conflict-banner').textContent).toContain('1700000123456')
  })

  it('supports ⌘P Quick Open and ⌘⇧F Regex Search with max 500 cap', async () => {
    const requestedUrls: string[] = []
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      requestedUrls.push(`${url.pathname}${url.search}`)
      if (url.pathname === '/api/v1/ide/tree') {
        return jsonResponse({ entries: [] })
      }
      if (url.pathname === '/api/v1/ide/quick-open') {
        return jsonResponse({
          entries: [
            { path: 'src/router.ts', name: 'router.ts', machine_ref: 'local', size_bytes: 512, is_sensitive_config: false },
          ],
        })
      }
      if (url.pathname === '/api/v1/ide/search') {
        return jsonResponse({
          hits: [{ path: 'src/router.ts', line: 12, column: 3, preview: 'export function route() {}' }],
          engine: 'ripgrep',
          truncated: false,
        })
      }
      if (url.pathname === '/api/v1/ide/file') {
        return jsonResponse({
          schema: 'lares.ide_file.v1',
          path: 'src/router.ts',
          content: 'export function route() {}\n',
          language: 'typescript',
          size: 27,
          mtime_ms: 1700000002000,
          is_sensitive_env: false,
        })
      }
      if (url.pathname === '/api/v1/ide/outline') return jsonResponse({ outline: [] })
      if (url.pathname === '/api/v1/ide/diff') return jsonResponse({ hunks: [] })
      return jsonResponse({}, 200)
    }) as unknown as typeof fetch

    const { getByTestId } = render(<IdeWorkbench fetchImpl={mockFetch} />)

    // ⌘P opens Quick Open
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    await waitFor(() => {
      expect(getByTestId('ide-quick-open-modal')).toBeTruthy()
      expect(getByTestId('quick-open-entry-src/router.ts')).toBeTruthy()
    })
    fireEvent.click(getByTestId('quick-open-entry-src/router.ts'))

    // ⌘⇧F opens Workspace Search
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true })
    await waitFor(() => {
      expect(getByTestId('ide-workspace-search-modal')).toBeTruthy()
    })
    fireEvent.change(getByTestId('ide-search-query-input'), { target: { value: 'export\\s+function' } })
    fireEvent.click(getByTestId('ide-search-submit'))

    await waitFor(() => {
      expect(getByTestId('search-hit-0')).toBeTruthy()
    })
    expect(requestedUrls.some((u) => u.includes('/api/v1/ide/search') && u.includes('max_results=500'))).toBe(true)
  })
})

describe('M6 Full Git & Worktree Workbench', () => {
  const sampleChanges: GitChangesSnapshot = {
    schema: 'lares.git_changes.v1',
    repo_root_label: 'lares',
    branch: 'feat/reboot-m6-ide-git',
    head_sha: 'a1b2c3d4e5f60000',
    ahead: 1,
    behind: 0,
    staged: [],
    unstaged: [
      {
        path: 'apps/web/src/features/ide/IdeWorkbench.tsx',
        status: 'M',
        staged: false,
        conflicted: false,
        insertions: 2,
        deletions: 1,
        hunks: [
          {
            hunk_id: 'hunk-1',
            header: '@@ -1,2 +1,3 @@',
            old_start: 1,
            old_count: 2,
            new_start: 1,
            new_count: 3,
            patch_text: '@@ -1,2 +1,3 @@\n-old\n+new\n',
            lines: [
              { kind: 'del', old_line: 1, text: 'old' },
              { kind: 'add', new_line: 1, text: 'new' },
            ],
          },
        ],
      },
    ],
    conflicted: [],
  }

  const sampleGraph: GitCommitGraphNode[] = [
    {
      sha: 'a1b2c3d4e5f60001',
      short_sha: 'a1b2c3d',
      parents: ['b2c3d4e5f6000002', 'c3d4e5f600000003'],
      lane: 0,
      refs: ['HEAD -> feat/reboot-m6-ide-git'],
      subject: 'feat: merge IDE and Git workbenches',
      author: 'Owner',
      authored_at: '2026-12-11T10:00:00Z',
    },
    {
      sha: 'b2c3d4e5f6000002',
      short_sha: 'b2c3d4e',
      parents: ['d4e5f60000000004'],
      lane: 0,
      refs: ['main'],
      subject: 'chore: baseline main',
      author: 'Owner',
      authored_at: '2026-12-11T09:00:00Z',
    },
    {
      sha: 'c3d4e5f600000003',
      short_sha: 'c3d4e5f',
      parents: ['d4e5f60000000004'],
      lane: 1,
      refs: ['feat/svg-graph'],
      subject: 'feat: native SVG lane graph',
      author: 'Owner',
      authored_at: '2026-12-11T08:30:00Z',
    },
    {
      sha: 'd4e5f60000000004',
      short_sha: 'd4e5f60',
      parents: [],
      lane: 0,
      refs: [],
      subject: 'init: repo',
      author: 'Owner',
      authored_at: '2026-12-10T08:00:00Z',
    },
  ]

  const sampleBranches: GitBranchItem[] = [
    { name: 'feat/reboot-m6-ide-git', is_current: true, is_remote: false, ahead: 1, behind: 0 },
    { name: 'main', is_current: false, is_remote: false, ahead: 0, behind: 0 },
  ]

  const sampleWorktrees: GitWorktreeOverview[] = [
    {
      branch: 'main',
      path_label: 'lares-main',
      is_primary: true,
      lease_status: 'unmanaged',
      ahead: 0,
      behind: 0,
      dirty_count: 0,
      checkpoint_count: 0,
    },
    {
      branch: 'feat/active-writer',
      path_label: 'wt-active',
      is_primary: false,
      lease_status: 'active',
      bound_agent_label: 'run run_01',
      ahead: 0,
      behind: 0,
      dirty_count: 0,
      checkpoint_count: 2,
    },
    {
      branch: 'feat/unmerged-commits',
      path_label: 'wt-unmerged',
      is_primary: false,
      lease_status: 'released',
      ahead: 3,
      behind: 0,
      dirty_count: 0,
      checkpoint_count: 1,
    },
    {
      branch: 'feat/dirty-only',
      path_label: 'wt-dirty',
      is_primary: false,
      lease_status: 'dirty_held',
      ahead: 0,
      behind: 0,
      dirty_count: 2,
      checkpoint_count: 0,
    },
  ]

  it('renders native SVG multi-lane CommitLaneGraph with current branch blue lane and parent edges', async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/git/changes') return jsonResponse(sampleChanges)
      if (url.pathname === '/api/v1/git/graph') return jsonResponse({ nodes: sampleGraph })
      if (url.pathname === '/api/v1/git/branches') return jsonResponse({ branches: sampleBranches })
      if (url.pathname === '/api/v1/git/stashes') return jsonResponse({ stashes: [] })
      if (url.pathname === '/api/v1/git/worktrees') return jsonResponse({ overview: sampleWorktrees })
      return jsonResponse({}, 200)
    }) as unknown as typeof fetch

    const { getByTestId } = render(
      <GitWorkbench
        fetchImpl={mockFetch}
        initialSection="history"
        initialHistorySubTab="graph"
      />,
    )

    await waitFor(() => {
      expect(getByTestId('commit-lane-graph-svg')).toBeTruthy()
    })

    const svg = getByTestId('commit-lane-graph-svg')
    expect(svg.tagName.toLowerCase()).toBe('svg')
    expect(svg.querySelectorAll('circle').length).toBe(4)
    expect(svg.querySelectorAll('path').length).toBeGreaterThanOrEqual(4)
    expect(getByTestId('commit-node-a1b2c3d').getAttribute('fill')).toBe('var(--bg-brand)')
  })

  it('enforces 3-gate worktree deletion protection and requires ConfirmDialog confirmed_by_owner for dirty worktree', async () => {
    // Unit-check the pure 3-gate evaluator
    expect(evaluateWorktreeDeleteGates(sampleWorktrees[1]).canDelete).toBe(false)
    expect(evaluateWorktreeDeleteGates(sampleWorktrees[1]).blockedReasons[0]?.code).toBe('worktree_busy')
    expect(evaluateWorktreeDeleteGates(sampleWorktrees[2]).canDelete).toBe(false)
    expect(evaluateWorktreeDeleteGates(sampleWorktrees[2]).blockedReasons[0]?.code).toBe('worktree_unmerged')
    expect(evaluateWorktreeDeleteGates(sampleWorktrees[3]).canDelete).toBe(true)
    expect(evaluateWorktreeDeleteGates(sampleWorktrees[3]).requiresDestructiveConfirm).toBe(true)

    const deleteCalls: Array<Record<string, unknown>> = []
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/git/changes') return jsonResponse(sampleChanges)
      if (url.pathname === '/api/v1/git/graph') return jsonResponse({ nodes: sampleGraph })
      if (url.pathname === '/api/v1/git/branches') return jsonResponse({ branches: sampleBranches })
      if (url.pathname === '/api/v1/git/stashes') return jsonResponse({ stashes: [] })
      if (url.pathname === '/api/v1/git/worktrees' && init?.method === 'DELETE') {
        deleteCalls.push(JSON.parse(String(init.body)))
        return jsonResponse({ overview: sampleWorktrees.slice(0, 3) })
      }
      if (url.pathname === '/api/v1/git/worktrees') {
        return jsonResponse({
          overview: sampleWorktrees,
          worktrees: [
            { path: '/tmp/wt-dirty', branch: 'feat/dirty-only' },
          ],
        })
      }
      return jsonResponse({}, 200)
    }) as unknown as typeof fetch

    const { getByTestId } = render(
      <GitWorkbench
        fetchImpl={mockFetch}
        initialSection="history"
        initialHistorySubTab="worktrees"
      />,
    )

    await waitFor(() => {
      expect(getByTestId('worktree-card-feat/active-writer')).toBeTruthy()
    })

    // Gate 1: active writer lease -> disabled
    const activeBtn = getByTestId('worktree-delete-feat/active-writer') as HTMLButtonElement
    expect(activeBtn.disabled).toBe(true)
    expect(getByTestId('worktree-gates-feat/active-writer').textContent).toContain('活跃写租约阻断')

    // Gate 3: unmerged commits -> disabled
    const unmergedBtn = getByTestId('worktree-delete-feat/unmerged-commits') as HTMLButtonElement
    expect(unmergedBtn.disabled).toBe(true)
    expect(getByTestId('worktree-gates-feat/unmerged-commits').textContent).toContain('未合并提交')

    // Gate 2: dirty worktree -> requires ConfirmDialog + confirm_destructive: true + confirmed_by_owner: true
    const dirtyBtn = getByTestId('worktree-delete-feat/dirty-only') as HTMLButtonElement
    expect(dirtyBtn.disabled).toBe(false)
    fireEvent.click(dirtyBtn)

    await waitFor(() => {
      expect(getByTestId('confirm-dialog')).toBeTruthy()
    })
    fireEvent.click(within(getByTestId('confirm-dialog')).getByRole('button', { name: '确认销毁脏工作区' }))

    await waitFor(() => {
      expect(deleteCalls.length).toBe(1)
    })
    expect(deleteCalls[0]).toMatchObject({
      branch: 'feat/dirty-only',
      path: '/tmp/wt-dirty',
      confirm_destructive: true,
      confirmed_by_owner: true,
    })
  })

  it('supports hunk_id stage and merge-tree dry-run preview', async () => {
    const stageCalls: Array<Record<string, unknown>> = []
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/git/changes') return jsonResponse(sampleChanges)
      if (url.pathname === '/api/v1/git/graph') return jsonResponse({ nodes: sampleGraph })
      if (url.pathname === '/api/v1/git/branches') return jsonResponse({ branches: sampleBranches })
      if (url.pathname === '/api/v1/git/stashes') return jsonResponse({ stashes: [] })
      if (url.pathname === '/api/v1/git/worktrees') return jsonResponse({ overview: sampleWorktrees })
      if (url.pathname === '/api/v1/git/stage' && init?.method === 'POST') {
        stageCalls.push(JSON.parse(String(init.body)))
        return jsonResponse({ staged: true })
      }
      if (url.pathname === '/api/v1/git/merge-tree' && init?.method === 'POST') {
        return jsonResponse({
          base_branch: 'main',
          source_branch: 'feat/reboot-m6-ide-git',
          clean: true,
          tree_sha: 'abcdef1234567890',
          conflict_files: [],
        })
      }
      return jsonResponse({ hunks: sampleChanges.unstaged[0].hunks })
    }) as unknown as typeof fetch

    const { getByTestId } = render(<GitWorkbench fetchImpl={mockFetch} />)

    await waitFor(() => {
      expect(
        getByTestId('git-change-item-unstaged-apps/web/src/features/ide/IdeWorkbench.tsx'),
      ).toBeTruthy()
    })

    // Click file -> switches to Review tab with hunks
    fireEvent.click(
      getByTestId('git-change-item-unstaged-apps/web/src/features/ide/IdeWorkbench.tsx'),
    )
    await waitFor(() => {
      expect(getByTestId('git-stage-hunk-hunk-1')).toBeTruthy()
    })

    fireEvent.click(getByTestId('git-stage-hunk-hunk-1'))
    await waitFor(() => {
      expect(stageCalls.length).toBe(1)
    })
    expect(stageCalls[0]).toMatchObject({
      path: 'apps/web/src/features/ide/IdeWorkbench.tsx',
      hunk_id: 'hunk-1',
    })

    // Run merge-tree preview
    fireEvent.click(getByTestId('merge-tree-run-button'))
    await waitFor(() => {
      expect(getByTestId('merge-tree-result').textContent).toContain('合并干净无冲突')
    })
  })
})

describe('Hard Ban Audit (Zero Monaco / CodeMirror / ECharts)', () => {
  it('contains zero Monaco, CodeMirror, or ECharts imports in features/ide and features/git', () => {
    const dirs = [
      join(process.cwd(), 'apps/web/src/features/ide'),
      join(process.cwd(), 'apps/web/src/features/git'),
    ]
    const bannedRe = /\b(monaco-editor|@monaco-editor|codemirror|@codemirror|echarts)\b/i
    for (const dir of dirs) {
      for (const file of readdirSync(dir)) {
        if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue
        const src = readFileSync(join(dir, file), 'utf8')
        expect(bannedRe.test(src)).toBe(false)
      }
    }
  })
})
