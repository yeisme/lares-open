/**
 * IDE `?mode=mock` workspace fixtures (Lane D · item 3).
 *
 * Only used when the URL explicitly carries `?mode=mock`. Live Mode never reads this module's data —
 * the workbench keeps hitting `/api/v1/ide/*` and surfaces `InlineError` on failure (Fail-Closed).
 *
 * The tree intentionally includes `.env.local`, `~/.ssh/config`, the StudioStage shell, a server
 * route and a Go file so every IDE feature (sensitive masking, outline, diff gutter, tabs) can be
 * exercised immediately. Secret-looking values below are obvious placeholders, not credentials.
 */
import type { DiagnosticItem, GitHunkPatch, SymbolOutlineNode, TestRunCase } from '@pa/contracts'
import type { IdeTreeEntry } from './FileTree'
import type { IdeFileDocument } from './ReadOnlyCodeView'

const FILE_TSX = `import { useCallback, useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'

export interface StudioStageProps {
  surface: { tool: 'ide' | 'git' | 'studio' | 'media' }
}

/** StudioStage hosts the lazy workbenches. Keep this shell free of heavy editors. */
export function StudioStage({ surface }: StudioStageProps) {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    setReady(true)
  }, [])

  const label = useCallback(() => surface.tool.toUpperCase(), [surface.tool])

  if (!ready) return null
  return (
    <section data-testid="studio-stage">
      <GitBranch className="h-4 w-4" aria-hidden="true" />
      <span>{label()}</span>
    </section>
  )
}
`

const FILE_ROUTES = `import { Hono } from 'hono'
import { z } from 'zod'
import { GitChangesSnapshotSchema } from '@pa/contracts'

export const gitRoutes = new Hono()

gitRoutes.get('/changes', async (c) => {
  const snapshot = await readChanges(c.req.query('cwd'))
  return c.json(GitChangesSnapshotSchema.parse(snapshot))
})

gitRoutes.post('/stage', async (c) => {
  const body = await c.req.json()
  return c.json({ staged: true, path: body.path })
})
`

const FILE_GO = `package gitx

import (
	"context"
	"strings"
)

// Status runs \`git status --porcelain=v2 --branch\` and parses it into a snapshot.
func (ctx *Context) Status(ctx context.Context) (*StatusSnapshot, error) {
	out, err := ctx.run(ctx, "status", "--porcelain=v2", "--branch")
	if err != nil {
		return nil, err
	}
	return parsePorcelainV2(strings.NewReader(out))
}
`

const FILE_ENV = `# Local development secrets — Owner-only. Values are masked by ScreenShareMask.
# Every value below is an obviously-fake placeholder so the fixture can never be mistaken for a credential.
LARES_DATABASE_URL=postgres://lares:fake-db-password-placeholder@127.0.0.1:5432/lares
ANTHROPIC_API_KEY=fake-antrophic-key-placeholder
OPENAI_API_KEY=fake-openai-key-placeholder
GITHUB_TOKEN=fake-github-token-placeholder
SESSION_SECRET=fake-session-secret-placeholder-not-a-real-value
`

const FILE_SSH = `# ~/.ssh/config — masked by default (IdentityFile / HostName are sensitive directives)
Host github.com
  HostName github.com
  User git
  IdentityFile ~/.ssh/id_ed25519_github
  IdentitiesOnly yes

Host lares-prod
  HostName 203.0.113.42
  User deploy
  Port 2222
  IdentityFile ~/.ssh/id_ed25519_lares
  ProxyJump bastion.lares.internal
`

const FILE_PACKAGE = `{
  "name": "@lares/web",
  "private": true,
  "version": "0.6.3",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "typecheck": "tsc --noEmit"
  }
}
`

export const IDE_MOCK_TREE: IdeTreeEntry[] = [
  {
    name: '.',
    path: '.',
    kind: 'directory',
    children: [
      { name: '.env.local', path: '.env.local', kind: 'file', is_sensitive_env: true, size_bytes: 420 },
      { name: '.env.example', path: '.env.example', kind: 'file', size_bytes: 96 },
      { name: 'AGENTS.md', path: 'AGENTS.md', kind: 'file', size_bytes: 5120 },
      {
        name: 'apps',
        path: 'apps',
        kind: 'directory',
        children: [
          {
            name: 'web',
            path: 'apps/web',
            kind: 'directory',
            children: [
              { name: 'package.json', path: 'apps/web/package.json', kind: 'file', size_bytes: 180 },
              {
                name: 'src',
                path: 'apps/web/src',
                kind: 'directory',
                children: [
                  {
                    name: 'app-shell',
                    path: 'apps/web/src/app-shell',
                    kind: 'directory',
                    children: [
                      { name: 'StudioStage.tsx', path: 'apps/web/src/app-shell/StudioStage.tsx', kind: 'file', size_bytes: 740 },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        name: 'node',
        path: 'node',
        kind: 'directory',
        children: [
          {
            name: 'internal',
            path: 'node/internal',
            kind: 'directory',
            children: [
              {
                name: 'gitx',
                path: 'node/internal/gitx',
                kind: 'directory',
                children: [{ name: 'porcelain.go', path: 'node/internal/gitx/porcelain.go', kind: 'file', size_bytes: 420 }],
              },
            ],
          },
        ],
      },
      {
        name: 'server',
        path: 'server',
        kind: 'directory',
        children: [
          {
            name: 'src',
            path: 'server/src',
            kind: 'directory',
            children: [
              {
                name: 'routes',
                path: 'server/src/routes',
                kind: 'directory',
                children: [
                  { name: 'mira-v7-routes.ts', path: 'server/src/routes/mira-v7-routes.ts', kind: 'file', size_bytes: 410 },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: '~',
    path: '~',
    kind: 'directory',
    children: [
      {
        name: '.ssh',
        path: '~/.ssh',
        kind: 'directory',
        children: [{ name: 'config', path: '~/.ssh/config', kind: 'file', is_sensitive_env: true, size_bytes: 300 }],
      },
    ],
  },
]

export interface IdeMockFileMeta {
  content: string
  language: string
}

const MOCK_FILE_TABLE: Record<string, IdeMockFileMeta> = {
  '.env.local': { content: FILE_ENV, language: 'properties' },
  '.env.example': { content: '# Copy to .env.local and fill in real values.\nLARES_DATABASE_URL=\nSESSION_SECRET=\n', language: 'properties' },
  'AGENTS.md': { content: '# Lares\n\n单仓 owner：控制面、多机节点与全平台体验消费端。\n\n## 核心不变量\n\n1. 禁止运行 `-race` 检测\n2. 禁止重型编辑器壳\n3. `lares-node` 零监听端口\n', language: 'markdown' },
  'apps/web/package.json': { content: FILE_PACKAGE, language: 'json' },
  'apps/web/src/app-shell/StudioStage.tsx': { content: FILE_TSX, language: 'typescript' },
  'node/internal/gitx/porcelain.go': { content: FILE_GO, language: 'go' },
  'server/src/routes/mira-v7-routes.ts': { content: FILE_ROUTES, language: 'typescript' },
  '~/.ssh/config': { content: FILE_SSH, language: 'properties' },
}

const SENSITIVE_MTIME = 1700000001000

/** Returns a mock document for a tree path, or null when the path is not in the fixture table. */
export function ideMockFileFor(path: string): IdeFileDocument | null {
  const meta = MOCK_FILE_TABLE[path]
  if (!meta) return null
  const content = meta.content
  return {
    path,
    resolved_path: path.startsWith('~') ? path : `/workspace/${path}`,
    content,
    language: meta.language,
    size: new TextEncoder().encode(content).length,
    mtime_ms: path === '.env.local' ? SENSITIVE_MTIME : 1700000123456,
    is_sensitive_env: path === '.env.local' || path === '~/.ssh/config',
  }
}

/** Walks the tree depth-first returning every file path (used by Quick Open in mock mode). */
export function ideMockFilePaths(entries: IdeTreeEntry[] = IDE_MOCK_TREE): string[] {
  const out: string[] = []
  const walk = (nodes: IdeTreeEntry[]) => {
    for (const n of nodes) {
      if (n.kind === 'file') out.push(n.path)
      else if (n.children) walk(n.children)
    }
  }
  walk(entries)
  return out
}

const OUTLINE_TSX: SymbolOutlineNode[] = [
  { name: 'StudioStageProps', kind: 'interface', line: 5, depth: 0 },
  { name: 'StudioStage', kind: 'function', line: 11, depth: 0 },
  { name: 'ready', kind: 'const', line: 12, depth: 1 },
  { name: 'label', kind: 'const', line: 18, depth: 1 },
]

const OUTLINE_ROUTES: SymbolOutlineNode[] = [
  { name: 'gitRoutes', kind: 'const', line: 4, depth: 0 },
  { name: 'changes', kind: 'function', line: 6, depth: 1 },
  { name: 'stage', kind: 'function', line: 11, depth: 1 },
]

const OUTLINE_GO: SymbolOutlineNode[] = [{ name: 'Context', kind: 'struct', line: 1, depth: 0 }, { name: 'Status', kind: 'method', line: 9, depth: 1 }]

/** Lightweight per-file symbol outline keyed by path (empty when the file has no symbols). */
export function ideMockOutlineFor(path: string): SymbolOutlineNode[] {
  if (path.endsWith('StudioStage.tsx')) return OUTLINE_TSX
  if (path.endsWith('mira-v7-routes.ts')) return OUTLINE_ROUTES
  if (path.endsWith('.go')) return OUTLINE_GO
  return []
}

const DIFF_HUNK_STAGE: GitHunkPatch = {
  hunk_id: 'mock-hunk-1',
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

/** Working-tree diff gutter markers; only StudioStage.tsx is "modified" in the mock workspace. */
export function ideMockDiffFor(path: string): GitHunkPatch[] {
  return path.endsWith('StudioStage.tsx') ? [DIFF_HUNK_STAGE] : []
}

/** Mock Problems (diagnostics) for the Problems & Test Runner panel. */
export const IDE_MOCK_DIAGNOSTICS: DiagnosticItem[] = [
  { id: 'd-1', path: 'apps/web/src/app-shell/StudioStage.tsx', line: 12, severity: 'error', source: 'typecheck', message: "Property 'ready' is declared but its value is never read. (TS6133)" },
  { id: 'd-2', path: 'apps/web/src/app-shell/StudioStage.tsx', line: 18, severity: 'warning', source: 'eslint', message: 'react-hooks/exhaustive-deps: useCallback has a missing dependency: "surface"' },
  { id: 'd-3', path: 'server/src/routes/mira-v7-routes.ts', line: 12, severity: 'warning', source: 'typecheck', message: "'body' is of type 'unknown'. (TS18046)" },
  { id: 'd-4', path: 'node/internal/gitx/porcelain.go', line: 4, severity: 'info', source: 'golangci-lint', message: 'ctx context.Context should be the first parameter (revive)' },
]

/** Mock Test Runner cases. */
export const IDE_MOCK_TESTS: TestRunCase[] = [
  { id: 't-1', file: 'apps/web/src/__tests__/ide-git.test.tsx', name: 'defaults .env.local values to ScreenShareMask', status: 'passed', duration_ms: 42 },
  { id: 't-2', file: 'apps/web/src/__tests__/ide-git.test.tsx', name: 'blocks overwrite on mtime mismatch', status: 'passed', duration_ms: 31 },
  { id: 't-3', file: 'apps/web/src/__tests__/ide-git.test.tsx', name: 'supports ⌘P Quick Open and ⌘⇧F Search', status: 'failed', duration_ms: 118, error_excerpt: 'Unable to find an element by: [data-testid="ide-quick-open-modal"]' },
  { id: 't-4', file: 'node/internal/gitx/porcelain_test.go', name: 'TestParsePorcelainV2/renamed', status: 'failed', duration_ms: 9, error_excerpt: 'expected 2 entries, got 1 (porcelain.go:27)' },
  { id: 't-5', file: 'server/src/routes/mira-v7-routes.test.ts', name: 'GET /changes returns contract snapshot', status: 'running', duration_ms: 0 },
  { id: 't-6', file: 'packages/contracts/src/ide-workbench.test.ts', name: 'DiagnosticItemSchema defaults source', status: 'skipped', duration_ms: 0 },
]

// ---------------------------------------------------------------------------
// Mock transport: mirrors `/api/v1/ide/*` so the workbench keeps its real code paths + zod schemas.
// Anything not covered by the fixture table is a 404 — mock mode never invents data either.
// ---------------------------------------------------------------------------

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** Builds a `fetch`-compatible transport backed by the fixtures above (IDE only). */
export function createIdeMockFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:5173')
    const p = url.pathname
    if (p === '/api/v1/ide/tree') return json({ entries: IDE_MOCK_TREE })
    if (p === '/api/v1/ide/file') {
      const path = url.searchParams.get('path') ?? ''
      const doc = ideMockFileFor(path)
      if (!doc) return json({ code: 'not_found', message: `mock: no fixture for ${path}` }, 404)
      return json({ schema: 'lares.ide_file.v1', ...doc })
    }
    if (p === '/api/v1/ide/outline') return json({ outline: ideMockOutlineFor(url.searchParams.get('path') ?? '') })
    if (p === '/api/v1/ide/diff') return json({ hunks: ideMockDiffFor(url.searchParams.get('path') ?? '') })
    if (p === '/api/v1/ide/quick-open') {
      const q = (url.searchParams.get('query') ?? '').toLowerCase()
      const all = ideMockFilePaths()
        .filter((path) => !q || path.toLowerCase().includes(q))
        .map((path) => {
          const doc = ideMockFileFor(path)!
          return { path, name: path.split('/').pop() ?? path, machine_ref: 'local', size_bytes: doc.size, is_sensitive_config: Boolean(doc.is_sensitive_env) }
        })
      return json({ entries: all.slice(0, 100) })
    }
    if (p === '/api/v1/ide/search') {
      const q = url.searchParams.get('q') ?? url.searchParams.get('query') ?? ''
      if (!q) return json({ hits: [], engine: 'ripgrep', truncated: false })
      let re: RegExp
      try {
        re = new RegExp(q)
      } catch {
        return json({ code: 'bad_query', message: 'invalid regex' }, 400)
      }
      const hits: Array<{ path: string; line: number; column: number; preview: string }> = []
      for (const path of ideMockFilePaths()) {
        ideMockFileFor(path)!.content.split('\n').forEach((text, i) => {
          if (re.test(text)) hits.push({ path, line: i + 1, column: 1, preview: text.trim() })
        })
      }
      return json({ hits: hits.slice(0, 500), engine: 'ripgrep', truncated: hits.length > 500 })
    }
    if (p === '/api/v1/ide/file-save' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { path: string; expected_mtime_ms?: number }
      const doc = ideMockFileFor(body.path)
      if (!doc) return json({ code: 'not_found', message: `mock: no fixture for ${body.path}` }, 404)
      if (body.expected_mtime_ms !== undefined && body.expected_mtime_ms !== doc.mtime_ms) {
        return json({ code: 'mtime_conflict', message: `file changed on disk since ${body.expected_mtime_ms}` }, 409)
      }
      return json({ saved: true, path: body.path, mtime_ms: Date.now() })
    }
    return json({ code: 'not_found', message: `mock: ${p} not implemented` }, 404)
  }) as typeof fetch
}
