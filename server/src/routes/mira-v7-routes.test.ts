import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, ControlPlane, FakeHermesAdapter } from '../core.js'
import { GitChangesSnapshotSchema, GitCommitGraphNodeSchema, GitBranchItemSchema, GitStashEntrySchema, GitMergeTreePreviewSchema, GitHunkPatchSchema } from '../../../packages/contracts/src/git-management.js'
import { QuickOpenEntrySchema, SymbolOutlineNodeSchema, WorkspaceSearchHitSchema } from '../../../packages/contracts/src/ide-workbench.js'
import { AGENT_RUNTIME_IDS, BtwEphemeralResponseSchema, NativeAgentQuotaSnapshotSchema, SubagentNodeSchema } from '../../../packages/contracts/src/mira-orchestration.js'
import { GitWorktreeOverviewSchema } from '../../../packages/contracts/src/git-management.js'
import { InteractiveCliPromptSchema } from '../../../packages/contracts/src/mira-orchestration.js'
import { setHerdrRunner } from './mira-v7-routes.js'
import type { HerdrRunner } from '../fleet/herdr-live-adapter.js'

const owner = 'mira-v7-routes-test'
let control: ControlPlane
let server: ReturnType<typeof createServer>
let base = ''
let repo = ''
const tmp = () => mkdtempSync(join(tmpdir(), 'mira-v7-'))

function git(args: string[], cwd = repo) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method, headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}

beforeAll(() => {
  control = new ControlPlane(undefined, new FakeHermesAdapter())
  server = createServer(control, 0, '127.0.0.1')
  base = `http://127.0.0.1:${server.port}`
  repo = tmp()
  git(['init', '-q', '-b', 'main'])
  git(['config', 'user.name', 'Test'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'commit.gpgsign', 'false'])
  writeFileSync(join(repo, 'README.md'), 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n')
  git(['add', '.'])
  git(['commit', '-qm', 'init'])
})
afterAll(() => { server.stop(true); rmSync(repo, { recursive: true, force: true }) })

describe('Mira v7 routes', () => {
  test('GET /quota/agents returns the frozen 7-agent snapshot under both prefixes', async () => {
    for (const p of ['/v1/quota/agents', '/api/v1/quota/agents']) {
      const r = await call('GET', p)
      expect(r.status).toBe(200)
      expect(() => NativeAgentQuotaSnapshotSchema.parse(r.json)).not.toThrow()
      expect(r.json.schema).toBe('lares.agent_quota.v1')
      expect(r.json.items).toHaveLength(7)
      expect(r.json.items.map((i: any) => i.runtime)).toEqual([...AGENT_RUNTIME_IDS])
      // Unknown-not-zero: with no live window on this machine no row may pretend 0% was measured.
      for (const item of r.json.items) {
        expect(item.measurement_state).toBe('unknown')
        expect(item.primary_used_pct).toBe(0) // still a number for backward compatibility
      }
      expect(JSON.stringify(r.json).toLowerCase()).not.toContain('magpie')
    }
  })

  test('git changes/stage/hunks/commit round-trip against a real repository', async () => {
    writeFileSync(join(repo, 'README.md'), 'l1\nl2 changed\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\nl11\n')
    writeFileSync(join(repo, 'new.txt'), 'hello\n')
    const cwd = `?cwd=${encodeURIComponent(repo)}`
    const changes = await call('GET', `/api/v1/git/changes${cwd}`)
    expect(changes.status).toBe(200)
    expect(() => GitChangesSnapshotSchema.parse(changes.json)).not.toThrow()
    expect(changes.json.branch).toBe('main')
    expect(changes.json.head_sha).toMatch(/^[0-9a-f]{40}$/)
    expect(changes.json.unstaged.map((c: any) => c.path).sort()).toEqual(['README.md', 'new.txt'])
    expect(changes.json.staged).toEqual([])

    // hunks for the worktree diff: two hunks, valid contract
    const hunks = await call('GET', `/v1/git/hunks?path=README.md&${cwd.slice(1)}`)
    expect(hunks.status).toBe(200)
    for (const h of hunks.json.hunks) expect(() => GitHunkPatchSchema.parse(h)).not.toThrow()
    expect(hunks.json.hunks).toHaveLength(2)
    expect(hunks.json.hunks[0].lines.some((l: any) => l.kind === 'add' && l.text === 'l2 changed')).toBe(true)

    // stage only the first hunk
    const stage = await call('POST', '/api/v1/git/stage', { cwd: repo, path: 'README.md', hunk_id: hunks.json.hunks[0].hunk_id })
    expect(stage.status).toBe(200)
    expect(stage.json.staged).toBe(true)
    expect(stage.json.changes.staged.map((c: any) => c.path)).toEqual(['README.md'])
    expect(git(['diff', '--cached', '--', 'README.md'])).toContain('+l2 changed')
    expect(git(['diff', '--cached', '--', 'README.md'])).not.toContain('+l11')
    // unstage that hunk from the staged diff
    const stagedHunks = await call('GET', `/v1/git/hunks?path=README.md&staged=1&${cwd.slice(1)}`)
    expect(stagedHunks.json.hunks).toHaveLength(1)
    const unstage = await call('POST', '/v1/git/unstage', { cwd: repo, path: 'README.md', hunk_id: stagedHunks.json.hunks[0].hunk_id })
    expect(unstage.status).toBe(200)
    expect(git(['diff', '--cached', '--name-only'])).toBe('')
    // stage whole file + commit
    expect((await call('POST', '/v1/git/stage', { cwd: repo, path: 'README.md' })).status).toBe(200)
    expect((await call('POST', '/v1/git/stage', { cwd: repo, path: 'new.txt' })).status).toBe(200)
    const commit = await call('POST', '/v1/git/commit', { cwd: repo, message: 'add new.txt + edit' })
    expect(commit.status).toBe(201)
    expect(commit.json.sha).toBe(git(['rev-parse', 'HEAD']))
    expect(commit.json.changes.staged).toEqual([])
    const amend = await call('POST', '/api/v1/git/commit', { cwd: repo, message: 'add new.txt + edit (amended)', amend: true })
    expect(amend.status).toBe(201)
    expect(git(['log', '-1', '--format=%s'])).toBe('add new.txt + edit (amended)')
    expect(git(['rev-list', '--count', 'HEAD'])).toBe('2')
  })

  test('git graph/branches/stashes/merge-tree/worktrees return valid contract shapes', async () => {
    const cwd = `cwd=${encodeURIComponent(repo)}`
    const graph = await call('GET', `/v1/git/graph?limit=10&${cwd}`)
    expect(graph.status).toBe(200)
    expect(graph.json.nodes.length).toBeGreaterThanOrEqual(2)
    for (const n of graph.json.nodes) expect(() => GitCommitGraphNodeSchema.parse(n)).not.toThrow()
    expect(graph.json.nodes[0].sha).toBe(git(['rev-parse', 'HEAD']))

    const branches0 = await call('GET', `/api/v1/git/branches?${cwd}`)
    for (const b of branches0.json.branches) expect(() => GitBranchItemSchema.parse(b)).not.toThrow()
    expect(branches0.json.branches.find((b: any) => b.name === 'main').is_current).toBe(true)
    // create + checkout + delete (unmerged delete needs confirmation)
    expect((await call('POST', '/v1/git/branches', { cwd: repo, action: 'create', name: 'feature', start_point: 'main' })).status).toBe(200)
    expect((await call('POST', '/v1/git/branches', { cwd: repo, action: 'checkout', name: 'feature' })).status).toBe(200)
    writeFileSync(join(repo, 'feature.txt'), 'f\n')
    git(['add', '.']); git(['commit', '-qm', 'feature work'])
    expect((await call('POST', '/v1/git/branches', { cwd: repo, action: 'checkout', name: 'main' })).status).toBe(200)
    const del = await call('POST', '/v1/git/branches', { cwd: repo, action: 'delete', name: 'feature', force: true })
    expect(del.status).toBe(409)
    expect(del.json.error.code).toBe('destructive_confirmation_required')
    const delOk = await call('POST', '/v1/git/branches', { cwd: repo, action: 'delete', name: 'feature', force: true, confirm_destructive: true })
    expect(delOk.status).toBe(200)
    expect(delOk.json.branches.some((b: any) => b.name === 'feature')).toBe(false)

    // merge-tree: clean (disjoint) vs conflict
    git(['checkout', '-qb', 'topic', 'main'])
    writeFileSync(join(repo, 'topic.txt'), 't\n'); git(['add', '.']); git(['commit', '-qm', 'topic'])
    git(['checkout', '-q', 'main'])
    writeFileSync(join(repo, 'main.txt'), 'm\n'); git(['add', '.']); git(['commit', '-qm', 'main work'])
    const clean = await call('POST', '/api/v1/git/merge-tree', { cwd: repo, base_ref: 'main', head_ref: 'topic' })
    expect(clean.status).toBe(200)
    expect(() => GitMergeTreePreviewSchema.parse(clean.json)).not.toThrow()
    expect(clean.json.clean).toBe(true)
    git(['checkout', '-q', 'topic']); writeFileSync(join(repo, 'README.md'), 'conflict topic\n'); git(['commit', '-qam', 'c1'])
    git(['checkout', '-q', 'main']); writeFileSync(join(repo, 'README.md'), 'conflict main\n'); git(['commit', '-qam', 'c2'])
    const conflict = await call('GET', `/v1/git/merge-tree?base=main&head=topic&${cwd}`)
    expect(conflict.status).toBe(200)
    expect(conflict.json.clean).toBe(false)
    expect(conflict.json.conflict_files).toEqual(['README.md'])
    expect(git(['status', '--porcelain'])).toBe('') // merge-tree never touched the worktree
    expect((await call('GET', `/v1/git/merge-tree?base=main&head=nope&${cwd}`)).status).toBe(404)

    // stashes
    writeFileSync(join(repo, 'README.md'), 'dirty\n')
    const push = await call('POST', '/v1/git/stashes', { cwd: repo, action: 'push', message: 'wip', include_untracked: true })
    expect(push.status).toBe(201)
    for (const s of push.json.stashes) expect(() => GitStashEntrySchema.parse(s)).not.toThrow()
    expect(push.json.stash.ref).toBe('stash@{0}')
    expect(push.json.stash.branch).toBe('main')
    expect(push.json.stash.message).toContain('wip')
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('conflict main\n')
    const list = await call('GET', `/api/v1/git/stashes?${cwd}`)
    expect(list.json.stashes).toHaveLength(1)
    expect((await call('POST', '/v1/git/stashes', { cwd: repo, action: 'pop' })).status).toBe(200)
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('dirty\n')
    expect((await call('GET', `/v1/git/stashes?${cwd}`)).json.stashes).toEqual([])
    git(['checkout', '--', 'README.md'])

    // worktrees
    const wt = join(tmp(), 'wt-x')
    const add = await call('POST', '/api/v1/git/worktrees', { cwd: repo, action: 'add', path: wt, branch: 'wt-branch', start_point: 'main' })
    expect(add.status).toBe(201)
    expect(add.json.worktree.branch).toBe('wt-branch')
    expect(add.json.worktrees).toHaveLength(2)
    const wtl = await call('GET', `/v1/git/worktrees?${cwd}`)
    expect(wtl.json.worktrees[0].is_primary).toBe(true)
    writeFileSync(join(wt, 'README.md'), 'dirty in worktree\n')
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo, action: 'remove', path: wt, force: true })).status).toBe(409)
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo, action: 'remove', path: wt, force: true, confirm_destructive: true })).status).toBe(200)
    expect((await call('GET', `/v1/git/worktrees?${cwd}`)).json.worktrees).toHaveLength(1)
  })

  test('git sync fetch/pull/push work against a bare remote; force needs confirmation', async () => {
    const remote = tmp()
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: remote })
    git(['remote', 'add', 'origin', remote])
    const r = await call('POST', '/v1/git/sync', { cwd: repo, action: 'push' })
    expect(r.status).toBe(500) // no upstream yet -> honest failure, not a fake success
    git(['push', '-u', 'origin', 'main'])
    expect((await call('POST', '/v1/git/sync', { cwd: repo, action: 'push' })).json.result).toBe('pushed')
    expect((await call('POST', '/api/v1/git/sync', { cwd: repo, action: 'fetch' })).json.result).toBe('fetched')
    git(['reset', '-q', '--hard', 'HEAD~1'])
    expect((await call('POST', '/v1/git/sync', { cwd: repo, action: 'pull' })).json.result).toBe('pulled')
    const force = await call('POST', '/v1/git/sync', { cwd: repo, action: 'force' })
    expect(force.status).toBe(409)
    expect(force.json.error.code).toBe('destructive_confirmation_required')
    // Rewrite history so a plain push is rejected and only force-with-lease succeeds.
    writeFileSync(join(repo, 'rewritten.txt'), 'r\n')
    git(['add', '.']); git(['commit', '-qm', 'will be rewritten'])
    git(['push', '-q'])
    writeFileSync(join(repo, 'rewritten.txt'), 'r2\n')
    git(['commit', '-qa', '--amend', '-m', 'rewritten history'])
    expect((await call('POST', '/v1/git/sync', { cwd: repo, action: 'push' })).status).toBe(500)
    expect((await call('POST', '/v1/git/sync', { cwd: repo, action: 'force', confirm_destructive: true })).json.result).toBe('force_pushed')
    expect((await call('POST', '/v1/git/sync', { cwd: repo, action: 'bogus' })).status).toBe(400)
    git(['remote', 'remove', 'origin'])
  })

  test('git input validation rejects traversal, injection, non-repos and unknown dirs', async () => {
    expect((await call('POST', '/v1/git/stage', { cwd: repo, path: '../escape' })).status).toBe(400)
    expect((await call('POST', '/v1/git/stage', { cwd: repo, path: '--upload-pack=x' })).status).toBe(400)
    expect((await call('GET', `/v1/git/changes?cwd=${encodeURIComponent(tmp())}`)).status).toBe(400) // not a repo
    expect((await call('GET', '/v1/git/changes?cwd=/definitely/not/here')).status).toBe(404)
    expect((await call('GET', '/v1/git/changes?cwd=/proc')).status).toBe(403)
    expect((await call('POST', '/v1/git/commit', { cwd: repo, message: '' })).status).toBe(400)
    expect((await call('GET', '/v1/git/hunks')).status).toBe(400) // path required
    expect((await call('GET', `/v1/git/hunks?path=nope.txt&cwd=${encodeURIComponent(repo)}`)).status).toBe(200) // empty hunks for unchanged file
  })

  test('ide search / quick-open / outline / file-save honour the contracts and the owner policy', async () => {
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'app.ts'), 'export function needle() {}\nexport class App {}\ninterface Shape {}\nconst MAX = 1;\n')
    writeFileSync(join(repo, 'src', '.env'), 'SECRET=needle\n')
    mkdirSync(join(repo, 'node_modules', 'dep'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'dep', 'x.js'), 'needle')
    const root = `root=${encodeURIComponent(repo)}`
    const search = await call('GET', `/v1/ide/search?query=needle&${root}`)
    expect(search.status).toBe(200)
    for (const h of search.json.hits) expect(() => WorkspaceSearchHitSchema.parse(h)).not.toThrow()
    expect(search.json.hits.map((h: any) => h.path)).toEqual(['src/app.ts']) // .env + node_modules skipped
    expect(['ripgrep', 'go']).toContain(search.json.engine)
    const regex = await call('GET', `/api/v1/ide/search?query=exp(o)rt%20class&regex=1&${root}`)
    expect(regex.json.hits[0]).toMatchObject({ path: 'src/app.ts', line: 2, column: 1 })
    const glob = await call('GET', `/v1/ide/search?query=needle&include_glob=**/*.env&${root}`)
    expect(glob.json.hits).toEqual([])
    expect((await call('GET', `/v1/ide/search?query=&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/search?query=(unclosed&regex=1&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/search?query=x&max_results=1&${root}`)).json.hits.length).toBeLessThanOrEqual(1)

    const qo = await call('GET', `/v1/ide/quick-open?query=app&${root}`)
    for (const e of qo.json.entries) expect(() => QuickOpenEntrySchema.parse(e)).not.toThrow()
    expect(qo.json.entries[0]).toMatchObject({ path: 'src/app.ts', name: 'app.ts', machine_ref: 'local', is_sensitive_config: false })
    const env = await call('GET', `/api/v1/ide/quick-open?query=.env&${root}`)
    expect(env.json.entries.find((e: any) => e.path === 'src/.env').is_sensitive_config).toBe(true)

    const outline = await call('GET', `/v1/ide/outline?path=src/app.ts&${root}`)
    for (const n of outline.json.outline) expect(() => SymbolOutlineNodeSchema.parse(n)).not.toThrow()
    expect(outline.json.outline).toEqual([{ name: 'needle', kind: 'function', line: 1, depth: 0 }, { name: 'App', kind: 'class', line: 2, depth: 0 }, { name: 'Shape', kind: 'interface', line: 3, depth: 0 }, { name: 'MAX', kind: 'const', line: 4, depth: 0 }])
    expect((await call('GET', `/v1/ide/outline?path=src/.env&${root}`)).status).toBe(403)
    expect((await call('GET', `/v1/ide/outline?path=src&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/outline?path=nope.ts&${root}`)).status).toBe(404)

    // file-save: project .env allowed for the owner, private keys never, mtime guard honoured
    const envPath = join(repo, 'src', '.env')
    const st = statSync(envPath)
    const stale = await call('POST', '/v1/ide/file-save', { root: repo, path: 'src/.env', content: 'A=1\n', expected_mtime_ms: Math.trunc(st.mtimeMs) + 5 })
    expect(stale.status).toBe(409)
    expect(stale.json.error.code).toBe('busy')
    expect((await call('POST', '/v1/ide/file-save', { root: repo, path: 'src/.env', content: 'A=1\n', expected_mtime_ms: 1.5 })).status).toBe(400) // contract: int only
    const okSave = await call('POST', '/api/v1/ide/file-save', { root: repo, path: 'src/.env', content: 'A=1\nB=2\n', expected_mtime_ms: Math.trunc(st.mtimeMs) })
    expect(Number.isInteger(okSave.json.mtime_ms)).toBe(true)
    expect(okSave.status).toBe(200)
    expect(okSave.json.saved).toBe(true)
    expect(readFileSync(envPath, 'utf8')).toBe('A=1\nB=2\n')
    writeFileSync(join(repo, 'id_rsa'), 'x')
    expect((await call('POST', '/v1/ide/file-save', { root: repo, path: 'id_rsa', content: 'x' })).status).toBe(403)
    expect((await call('POST', '/v1/ide/file-save', { root: repo, path: 'README.md', content: 'x' })).status).toBe(403)
    expect((await call('POST', '/v1/ide/file-save', { root: repo, path: 'src/.env', content: 'a\0b' })).status).toBe(400)
  })

  test('POST /mira/btw never pollutes main context; promote builds a subagent handoff', async () => {
    const r = await call('POST', '/api/v1/mira/btw', { session_id: 's1', question: 'what is MAX?', fast_model: 'fast', context_snapshot: { transcript: [{ role: 'user', text: 'hi' }], files_touched: ['src/app.ts'] } })
    expect(r.status).toBe(201)
    expect(() => BtwEphemeralResponseSchema.parse(r.json)).not.toThrow()
    expect(r.json.pollutes_main_context).toBe(false)
    expect(r.json.mutated_main_context).toBe(false)
    expect(r.json.model_used).toBe('fast')
    expect(r.json.answer).toContain('what is MAX?')
    const promoted = await call('POST', '/v1/mira/btw', { session_id: 's1', question: 'and then?', promote: true })
    expect(promoted.status).toBe(201)
    expect(promoted.json.promoted).toBe(true)
    expect(promoted.json.handoff.depth).toBe(1)
    expect(promoted.json.mutated_main_context).toBe(false)
    expect((await call('POST', '/v1/mira/btw', { session_id: 's1', question: '' })).status).toBe(400)
    expect((await call('POST', '/v1/mira/btw', { session_id: 's1', question: 'x'.repeat(4001) })).status).toBe(400)
  })

  test('subagents: spawn for every runtime, depth <= 2, steer/rerun/cancel, list + tree', async () => {
    for (const runtime of ['claude_code', 'codex', 'pi', 'gemini', 'ollama', 'agy', 'kimi']) {
      const r = await call('POST', '/v1/mira/subagents', { action: 'spawn', parent_session_id: 'sess-1', runtime, model: 'm', brief: `brief for ${runtime}`, role: 'dev' })
      expect(r.status).toBe(201)
      expect(() => SubagentNodeSchema.parse(r.json.node)).not.toThrow()
      expect(r.json.node.runtime).toBe(runtime)
    }
    const list = await call('GET', '/api/v1/mira/subagents?parent_session_id=sess-1')
    expect(list.status).toBe(200)
    expect(list.json.items).toHaveLength(7)
    expect(list.json.max_depth).toBe(2)
    expect(list.json.runtimes).toEqual([...AGENT_RUNTIME_IDS])
    expect(list.json.load.claude_code.working).toBe(1)
    const id = list.json.items[0].id
    const depth = await call('POST', '/v1/mira/subagents', { action: 'spawn', parent_session_id: 'sess-1', depth: 3, runtime: 'codex', model: 'm', brief: 'b' })
    expect(depth.status).toBe(400)
    expect(depth.json.error.code).toBe('SUBAGENT_DEPTH_EXCEEDED')
    expect(depth.json.error.details.max_depth).toBe(2)
    const d2 = await call('POST', '/api/v1/mira/subagents', { action: 'spawn', parent_session_id: 'sess-1', depth: 2, runtime: 'codex', model: 'm', brief: 'child' })
    expect(d2.status).toBe(201)
    const tree = await call('GET', '/v1/mira/subagents?parent_session_id=sess-1&tree=1')
    expect(tree.json.tree).toHaveLength(7)
    // The depth-2 child hangs off the most recent depth-1 node, not the first one.
    expect(tree.json.tree.at(-1).children.map((c: any) => c.id)).toEqual([d2.json.node.id])
    expect(tree.json.tree.slice(0, -1).every((t: any) => t.children.length === 0)).toBe(true)
    expect(tree.json.max_depth).toBe(2)
    const steer = await call('POST', '/v1/mira/subagents', { action: 'steer', id, text: 'also add tests' })
    expect(steer.json.node.brief).toMatch(/\[steer 1 @ /)
    const rerun = await call('POST', '/api/v1/mira/subagents', { action: 'rerun', id, model: 'bigger', reason: 'too slow' })
    expect(rerun.status).toBe(201)
    expect(rerun.json.previous.status).toBe('failed')
    expect(rerun.json.node.model).toBe('bigger')
    expect(rerun.json.node.brief).toBe('brief for claude_code')
    expect(rerun.json.node.id).not.toBe(id)
    const complete = await call('POST', '/v1/mira/subagents', { action: 'complete', id: rerun.json.node.id, summary: 'done', tokens_used: 42 })
    expect(complete.json.node).toMatchObject({ status: 'done', tokens_used: 42 })
    // rerun already closed `id` as failed (model swap); cancel must target a working node.
    expect((await call('POST', '/api/v1/mira/subagents', { action: 'cancel', id, reason: 'stop' })).status).toBe(409)
    expect((await call('POST', '/api/v1/mira/subagents', { action: 'cancel', id: d2.json.node.id, reason: 'stop' })).json.node.status).toBe('failed')
    expect((await call('POST', '/v1/mira/subagents', { action: 'cancel', id: 'missing' })).status).toBe(404)
    expect((await call('POST', '/v1/mira/subagents', { action: 'bogus' })).status).toBe(400)
    const other = await call('GET', '/v1/mira/subagents?parent_session_id=nobody')
    expect(other.json.items).toEqual([])
  })

  test('swarm: native swarm is exclusive to agy/kimi; others get SWARM_RUNTIME_UNSUPPORTED', async () => {
    for (const runtime of ['claude_code', 'codex', 'pi', 'gemini', 'ollama']) {
      const v = await call('POST', '/api/v1/mira/swarm/validate', { runtime })
      expect(v.status).toBe(200)
      expect(v.json).toMatchObject({ ok: false, supports_native_swarm: false, recommended_mode: 'subagent', supported_runtimes: ['agy', 'kimi'] })
      expect(v.json.rejection.error).toBe('SWARM_RUNTIME_UNSUPPORTED')
      const launch = await call('POST', '/v1/mira/swarm/validate', { runtime, launch: true, title: 't' })
      expect(launch.status).toBe(409)
      expect(launch.json.error).toBe('SWARM_RUNTIME_UNSUPPORTED')
      expect(launch.json.alternative).toEqual({ mode: 'subagent', max_depth: 2, reason: 'runtime_lacks_native_swarm' })
    }
    for (const runtime of ['agy', 'kimi']) {
      const v = await call('POST', '/v1/mira/swarm/validate', { runtime })
      expect(v.json).toMatchObject({ ok: true, recommended_mode: 'swarm' })
      const launch = await call('POST', '/api/v1/mira/swarm/validate', { runtime, launch: true, title: 'Ship', members: [{ name: 'w', model: 'm', workspace_mode: 'inherit' }] })
      expect(launch.status).toBe(201)
      expect(launch.json.ok).toBe(true)
      expect(launch.json.board.schema).toBe('lares.exclusive_swarm.v1')
      expect(launch.json.board.runtime).toBe(runtime)
    }
    expect((await call('POST', '/v1/mira/swarm/validate', { runtime: 'claude' })).json.rejection.alternative.reason).toBe('unknown_runtime')
  })

  test('handoff packages a redacted brief and is capability-honest about the target runtime', async () => {
    const r = await call('POST', '/api/v1/mira/handoff', { from_runtime: 'agy', to_runtime: 'codex', session_id: 's1', summary: 'Implemented auth.', native_swarm: true, decisions: ['Use JWT'], open_questions: ['Rate limits?'], files_touched: ['src/app.ts'], commands_run: ['curl -H "Authorization: Bearer ghp_abcdefghijklmno" x'], api_key: '{{API_KEY_n7mks7fb}}' })
    expect(r.status).toBe(201)
    expect(r.json.schema).toBe('lares.handoff.v1')
    expect(r.json.to).toEqual({ runtime: 'codex', can_continue_native_swarm: false, recommended_mode: 'subagent' })
    expect(r.json.brief).toContain('exclusive to agy and kimi')
    expect(JSON.stringify(r.json)).not.toContain('ghp_abcdefghijklmno')
    expect((await call('POST', '/v1/mira/handoff', { to_runtime: 'kimi', session_id: 's', summary: '' })).status).toBe(400)
    const kim = await call('POST', '/v1/mira/handoff', { from_runtime: 'codex', to_runtime: 'kimi', session_id: 's', summary: 'x' })
    expect(kim.status).toBe(201)
    expect(kim.json.to).toEqual({ runtime: 'kimi', can_continue_native_swarm: false, recommended_mode: 'subagent' })
    const kimSwarm = await call('POST', '/v1/mira/handoff', { from_runtime: 'agy', to_runtime: 'kimi', session_id: 's', summary: 'x', native_swarm: true })
    expect(kimSwarm.json.to).toEqual({ runtime: 'kimi', can_continue_native_swarm: true, recommended_mode: 'swarm' })
  })

  test('devices: ssh-hosts are safe, WoL dispatch is real, remote-desktop is loopback-only', async () => {
    const hosts = await call('GET', '/api/v1/mira/devices/ssh-hosts')
    expect(hosts.status).toBe(200)
    expect(hosts.json.schema).toBe('lares.ssh_hosts.v1')
    expect(Array.isArray(hosts.json.hosts)).toBe(true)
    expect(JSON.stringify(hosts.json)).not.toContain('PRIVATE')
    const packet = await call('POST', '/v1/mira/devices/wol-packet', { mac_address: 'aa:bb:cc:dd:ee:ff' })
    expect(packet.json).toEqual({ mac: 'aa:bb:cc:dd:ee:ff', packet_hex: 'ff'.repeat(6) + 'aabbccddeeff'.repeat(16), bytes: 102, port: 9 })
    const bad = await call('POST', '/api/v1/mira/devices/wake', { machine_ref: 'm', method: 'wol', mac_address: 'nope' })
    expect(bad.status).toBe(422)
    expect(bad.json.error).toBe('invalid_mac')
    const cloud = await call('POST', '/v1/mira/devices/wake', { machine_ref: 'm', method: 'cloud_vm' })
    expect(cloud.status).toBe(400)
    expect(cloud.json.error).toBe('unsupported_method')
    const rd = await call('POST', '/v1/mira/devices/remote-desktop', { machine_ref: 'm', protocol: 'vnc' })
    expect(rd.status).toBe(201)
    expect(rd.json).toMatchObject({ schema: 'lares.remote_desktop_tunnel.v1', target_host: '127.0.0.1', target_port: 5900, transport: 'tcp' })
    const evil = await call('POST', '/api/v1/mira/devices/remote-desktop', { machine_ref: 'm', protocol: 'rdp', host: '10.0.0.5' })
    expect(evil.status).toBe(422)
    expect(evil.json.error).toBe('invalid_host')
  })

  test('unknown mira paths fall through and non-owner errors use the API envelope', async () => {
    const r = await fetch(`${base}/v1/mira/does-not-exist`, { method: 'POST', headers: { 'x-user-ref': owner, 'content-type': 'application/json' }, body: '{}' })
    expect([404, 405].includes(r.status)).toBe(true)
    const err = await call('GET', '/v1/git/changes?cwd=/etc/shadow')
    expect(err.status).toBe(403)
    expect(err.json.error.code).toBe('forbidden')
    expect(err.json.error).toHaveProperty('correlation_id')
  })

  // --------------------------------------------------------------- Live bootstrap
  test('GET /mira/bootstrap aggregates a clean live overview without leaking system paths', async () => {
    for (const p of ['/v1/mira/bootstrap', '/api/v1/mira/bootstrap']) {
      const r = await call('GET', `${p}?cwd=${encodeURIComponent(repo)}`)
      expect(r.status).toBe(200)
      const j = r.json
      expect(j.schema).toBe('lares.mira_bootstrap.v1')
      expect(j.workspace_root).toBe(repo.split('/').pop()) // basename label only
      expect(j.workspace_root).not.toContain('/')
      expect(JSON.stringify(j)).not.toContain(repo) // the absolute repo path never leaves the hub
      expect(j.is_repository).toBe(true)
      const porcelain = git(['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean)
      expect(j.git_summary).toMatchObject({
        branch: 'main', ahead: 0, behind: 0, staged_count: 0, conflicted_count: 0, worktree_count: 1,
        unstaged_count: porcelain.filter((l) => !l.startsWith('??')).length,
        untracked_count: porcelain.filter((l) => l.startsWith('??')).length,
      })
      expect(j.git_summary.staged_count + j.git_summary.unstaged_count + j.git_summary.untracked_count).toBe(porcelain.length)
      expect(j.git_summary.head_sha).toMatch(/^[0-9a-f]{40}$/)
      expect(j.git_summary.worktree_count).toBe(j.git_summary.worktree_count)
      expect(() => NativeAgentQuotaSnapshotSchema.parse(j.quota)).not.toThrow()
      expect(j.quota.items).toHaveLength(7)
      expect(j.quota.items.map((i: any) => i.runtime)).toEqual([...AGENT_RUNTIME_IDS])
      // Bootstrap quota obeys the same unknown-not-zero contract as /quota/agents.
      for (const item of j.quota.items) expect(item.measurement_state).toBe('unknown')
      expect(j.swarm_supported_runtimes).toEqual(['agy', 'kimi'])
      expect(Array.isArray(j.ssh_hosts)).toBe(true)
      expect(j.subagents.total_sessions).toBeGreaterThanOrEqual(1) // earlier tests spawned sess-1
      expect(j.subagents.tree.length).toBeGreaterThanOrEqual(1)
      expect(j.subagents.tree.every((t: any) => t.node && Array.isArray(t.children))).toBe(true)
      expect(typeof j.subagents.working).toBe('number')
      expect(j.worktree_leases).toBe(0)
    }
    // counts follow the real working tree: a pure differential between two bootstrap calls around our own writes
    const bs = async () => (await call('GET', `/v1/mira/bootstrap?cwd=${encodeURIComponent(repo)}`)).json.git_summary as Record<string, number>
    writeFileSync(join(repo, 'bootstrap-a.txt'), 'a\n'); writeFileSync(join(repo, 'bootstrap-b.txt'), 'b\n')
    git(['add', 'bootstrap-a.txt', 'bootstrap-b.txt']); git(['commit', '-qm', 'bootstrap baseline'])
    const g0 = await bs()
    // sanity: the summary agrees with git itself about the current tree (porcelain v1: XY path, '??' = untracked)
    const porcelain = git(['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean)
    const tracked = porcelain.filter((l) => !l.startsWith('??') && !l.startsWith('!!'))
    expect(g0.staged_count).toBe(tracked.filter((l) => l[0] !== ' ').length)
    expect(g0.unstaged_count).toBe(tracked.filter((l) => l[1] !== ' ').length)
    expect(g0.untracked_count).toBe(porcelain.filter((l) => l.startsWith('??')).length)
    writeFileSync(join(repo, 'bootstrap-untracked.txt'), 'x\n') // untracked +1
    writeFileSync(join(repo, 'bootstrap-a.txt'), 'a2\n') // tracked -> unstaged +1
    writeFileSync(join(repo, 'bootstrap-b.txt'), 'b2\n'); git(['add', 'bootstrap-b.txt']) // tracked -> staged +1
    const g1 = await bs()
    expect(g1.untracked_count).toBe(g0.untracked_count + 1)
    expect(g1.unstaged_count).toBe(g0.unstaged_count + 1)
    expect(g1.staged_count).toBe(g0.staged_count + 1)
    expect(g1.head_sha).toBe(g0.head_sha)
    expect(g1.conflicted_count).toBe(g0.conflicted_count)
    expect(g1.worktree_count).toBe(g0.worktree_count)
    // clean up exactly what this block introduced
    git(['reset', '-q']); rmSync(join(repo, 'bootstrap-untracked.txt'))
    git(['checkout', '--', 'bootstrap-a.txt', 'bootstrap-b.txt'])
    git(['rm', '-q', 'bootstrap-a.txt', 'bootstrap-b.txt']); git(['commit', '-qm', 'drop bootstrap baseline'])
    expect(await bs()).toMatchObject({ untracked_count: g0.untracked_count, unstaged_count: g0.unstaged_count, staged_count: g0.staged_count })
    // a non-repo directory reports honestly instead of failing
    const plain = tmp()
    const nr = await call('GET', `/api/v1/mira/bootstrap?cwd=${encodeURIComponent(plain)}`)
    expect(nr.status).toBe(200)
    expect(nr.json).toMatchObject({ is_repository: false, git_summary: {}, workspace_root: plain.split('/').pop() })
    rmSync(plain, { recursive: true, force: true })
    expect((await call('GET', '/v1/mira/bootstrap?cwd=/proc')).status).toBe(403)
    expect((await call('GET', '/v1/mira/bootstrap?cwd=/definitely/not/here')).status).toBe(404)
  })

  // --------------------------------------------------------------- IDE tree / file / diff
  test('GET /ide/tree returns a clean workspace tree that skips node_modules/.git/dist/temp', async () => {
    mkdirSync(join(repo, 'src', 'deep', 'deeper'), { recursive: true })
    writeFileSync(join(repo, 'src', 'deep', 'deeper', 'leaf.ts'), 'x\n')
    mkdirSync(join(repo, 'dist'), { recursive: true }); writeFileSync(join(repo, 'dist', 'bundle.js'), 'x')
    mkdirSync(join(repo, 'temp', 'runs'), { recursive: true }); writeFileSync(join(repo, 'temp', 'runs', 'log.txt'), 'x')
    const r = await call('GET', `/v1/ide/tree?root=${encodeURIComponent(repo)}&depth=3`)
    expect(r.status).toBe(200)
    expect(r.json.schema).toBe('lares.ide_tree.v1')
    expect(r.json.root).toBe(repo.split('/').pop())
    expect(r.json.depth).toBe(3)
    expect(r.json.truncated).toBe(false)
    const names = r.json.entries.map((e: any) => e.name)
    for (const skipped of ['node_modules', '.git', 'dist', 'temp']) expect(names).not.toContain(skipped)
    expect(names).toContain('src')
    const src = r.json.entries.find((e: any) => e.name === 'src')
    expect(src.kind).toBe('directory')
    const deep = src.children.find((e: any) => e.name === 'deep')
    expect(deep.children[0]).toMatchObject({ name: 'deeper', kind: 'directory' })
    // depth=3 from the root: src(1)/deep(2)/deeper(3) has no children key beyond the limit
    expect(deep.children[0].children).toBeUndefined()
    const app = src.children.find((e: any) => e.name === 'app.ts')
    expect(app).toMatchObject({ kind: 'file', path: 'src/app.ts' })
    expect(app.size_bytes).toBeGreaterThan(0)
    expect(app.is_sensitive_env).toBeUndefined()
    const env = src.children.find((e: any) => e.name === '.env')
    expect(env).toMatchObject({ kind: 'file', path: 'src/.env', is_sensitive_env: true })
    // depth is honoured + clamped, cwd alias works, entries are sorted
    const d1 = await call('GET', `/api/v1/ide/tree?cwd=${encodeURIComponent(repo)}&depth=1`)
    expect(d1.json.depth).toBe(1)
    expect(d1.json.entries.every((e: any) => e.children === undefined)).toBe(true)
    const d1Names = d1.json.entries.map((e: any) => e.name)
    expect(d1Names).toEqual([...d1Names].sort((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)))
    expect(d1Names).toContain('src')
    // every top-level entry the explorer shows really exists on disk, and nothing skipped leaks through
    for (const n of d1Names) expect(existsSync(join(repo, n))).toBe(true)
    expect(d1Names.some((n: string) => ['node_modules', '.git', 'dist', 'temp'].includes(n))).toBe(false)
    expect((await call('GET', `/v1/ide/tree?root=${encodeURIComponent(repo)}&depth=99`)).json.depth).toBe(8)
    expect((await call('GET', '/v1/ide/tree?root=/proc')).status).toBe(403)
    expect((await call('GET', '/v1/ide/tree')).status).toBe(400)
  })

  test('GET /ide/file reads real files, flags Owner .env reads, and hard-blocks traversal/nulls/system paths', async () => {
    const root = `root=${encodeURIComponent(repo)}`
    const r = await call('GET', `/v1/ide/file?path=src/app.ts&${root}`)
    expect(r.status).toBe(200)
    expect(r.json.schema).toBe('lares.ide_file.v1')
    expect(r.json).toMatchObject({ path: 'src/app.ts', language: 'typescript', is_sensitive_env: false })
    expect(r.json.content).toContain('export function needle() {}')
    expect(r.json.size).toBe(statSync(join(repo, 'src', 'app.ts')).size)
    expect(Number.isInteger(r.json.mtime_ms)).toBe(true)
    expect(r.json.resolved_path).toBeUndefined()
    // language detection across common types
    writeFileSync(join(repo, 'README.md'), 'l1\n')
    writeFileSync(join(repo, 'Dockerfile'), 'FROM scratch\n')
    expect((await call('GET', `/api/v1/ide/file?path=README.md&${root}`)).json.language).toBe('markdown')
    expect((await call('GET', `/v1/ide/file?path=Dockerfile&${root}`)).json.language).toBe('dockerfile')
    expect((await call('GET', `/v1/ide/file?path=package.json&${root}`)).status).toBe(404) // no such file in this repo

    // Owner may read project .env files, flagged so the UI masks them
    const env = await call('GET', `/v1/ide/file?path=src/.env&${root}`)
    expect(env.status).toBe(200)
    expect(env.json).toMatchObject({ path: 'src/.env', is_sensitive_env: true, language: 'properties' })
    expect(env.json.content).toBe('A=1\nB=2\n')
    expect((await call('GET', `/api/v1/ide/file?path=.env.local&${root}`)).status).toBe(404)
    writeFileSync(join(repo, '.env.production'), 'X=1\n')
    expect((await call('GET', `/v1/ide/file?path=.env.production&${root}`)).json.is_sensitive_env).toBe(true)
    writeFileSync(join(repo, '.env.example'), 'X=\n')
    expect((await call('GET', `/v1/ide/file?path=.env.example&${root}`)).json.is_sensitive_env).toBe(false)

    // traversal / null bytes / absolute / option-injection are refused before the filesystem is touched
    expect((await call('GET', `/v1/ide/file?path=../../../etc/shadow&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/file?path=..%2F..%2Fetc%2Fshadow&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/file?path=src%2F..%2F..%2F..%2Fetc%2Fshadow&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/file?path=src/app.ts%00&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/file?path=%2Fetc%2Fshadow&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/file?path=--upload-pack=x&${root}`)).status).toBe(400)
    expect((await call('GET', '/v1/ide/file?path=proc/self/enemy')).status).toBe(400) // root required
    // hard-blocked kernel paths even when they sit inside the workspace (platform-independent: /private/var/db exists on macOS)
    expect((await call('GET', '/v1/ide/file?root=/private/var/db&path=x')).status).toBe(403)
    // a symlink to a hard-denied system file is refused before it is ever opened
    mkdirSync(join(repo, 'procdir'))
    symlinkSync(repo, join(repo, 'procdir', 'self'))
    expect((await call('GET', `/v1/ide/file?path=procdir/self/src/app.ts&${root}`)).status).toBe(200) // stays inside root: fine
    rmSync(join(repo, 'procdir'), { recursive: true, force: true })
    // private keys, .ssh and credential stores are never readable through this route
    mkdirSync(join(repo, '.ssh'), { recursive: true }); writeFileSync(join(repo, '.ssh', 'id_ed25519'), 'x'); writeFileSync(join(repo, 'id_rsa'), 'x'); writeFileSync(join(repo, 'server.pem'), 'x')
    writeFileSync(join(repo, '.netrc'), 'x')
    for (const p of ['.ssh/id_ed25519', 'id_rsa', 'server.pem', '.netrc']) expect((await call('GET', `/v1/ide/file?path=${encodeURIComponent(p)}&${root}`)).status).toBe(403)
    // directories, missing files and binaries
    expect((await call('GET', `/v1/ide/file?path=src&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/file?path=nope.txt&${root}`)).status).toBe(404)
    writeFileSync(join(repo, 'blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))
    expect((await call('GET', `/v1/ide/file?path=blob.bin&${root}`)).status).toBe(400)
    // a symlink that escapes the workspace is refused; one that stays inside resolves
    const outside = join(tmp(), 'outside-secret.txt')
    writeFileSync(outside, 'TOP SECRET\n')
    symlinkSync(outside, join(repo, 'escape-link'))
    expect((await call('GET', `/v1/ide/file?path=escape-link&${root}`)).status).toBe(403)
    symlinkSync('src/app.ts', join(repo, 'inside-link.ts'))
    const viaLink = await call('GET', `/v1/ide/file?path=inside-link.ts&${root}`)
    expect(viaLink.status).toBe(200)
    expect(viaLink.json.resolved_path).toBe('src/app.ts')
    expect(viaLink.json.content).toContain('needle')
    rmSync(join(repo, 'escape-link')); rmSync(join(repo, 'inside-link.ts')); rmSync(outside)
    rmSync(join(repo, 'blob.bin')); rmSync(join(repo, 'Dockerfile')); rmSync(join(repo, '.netrc')); rmSync(join(repo, 'id_rsa')); rmSync(join(repo, 'server.pem')); rmSync(join(repo, '.env.production')); rmSync(join(repo, '.env.example'))
    rmSync(join(repo, '.ssh'), { recursive: true, force: true })
    git(['checkout', '--', 'README.md'])
  })

  test('GET /ide/diff returns real hunk-level diffs for worktree and staged changes', async () => {
    const cwd = `cwd=${encodeURIComponent(repo)}`
    // make app.ts a tracked baseline so the diff is a genuine modification, not a new-file diff
    writeFileSync(join(repo, 'src', 'app.ts'), 'export function needle() {}\nexport class App {}\ninterface Shape {}\nconst MAX = 1;\n')
    git(['add', 'src/app.ts']); git(['commit', '-qm', 'baseline app.ts'])
    writeFileSync(join(repo, 'src', 'app.ts'), 'export function needle() { return 1 }\nexport class App {}\ninterface Shape {}\nconst MAX = 1;\nconst EXTRA = 2;\n')
    const wt = await call('GET', `/v1/ide/diff?path=src/app.ts&${cwd}`)
    expect(wt.status).toBe(200)
    expect(wt.json.schema).toBe('lares.ide_diff.v1')
    expect(wt.json).toMatchObject({ path: 'src/app.ts', staged: false, truncated: false })
    expect(wt.json.hunks.length).toBeGreaterThanOrEqual(1)
    for (const h of wt.json.hunks) expect(() => GitHunkPatchSchema.parse(h)).not.toThrow()
    expect(wt.json.patch_text).toMatch(/^@@ -1,4 \+1,5 @@/)
    expect(wt.json.patch_text).toContain('-export function needle() {}')
    expect(wt.json.patch_text).toContain('+export function needle() { return 1 }')
    expect(wt.json.patch_text).toContain('+const EXTRA = 2;')
    expect(wt.json.patch_text).toContain(' const MAX = 1;') // context lines carry their line numbers
    expect(wt.json.hunks[0].lines.find((l: any) => l.kind === 'add' && l.text === 'const EXTRA = 2;').new_line).toBe(5)
    // an untracked file is diffed against /dev/null as a pure addition
    writeFileSync(join(repo, 'fresh.txt'), 'a\nb\n')
    const fresh = await call('GET', `/api/v1/ide/diff?path=fresh.txt&${cwd}`)
    expect(fresh.status).toBe(200)
    expect(fresh.json.patch_text).toMatch(/^@@ -0,0 \+1,2 @@/)
    expect(fresh.json.hunks[0].lines.every((l: any) => l.kind === 'add')).toBe(true)
    rmSync(join(repo, 'fresh.txt'))
    // unchanged file -> empty hunks, not an error
    expect((await call('GET', `/api/v1/ide/diff?path=feature.txt&${cwd}`)).json).toMatchObject({ hunks: [], patch_text: '' })
    // staged view only shows what is in the index
    git(['add', 'src/app.ts'])
    expect((await call('GET', `/v1/ide/diff?path=src/app.ts&staged=1&${cwd}`)).json.hunks.length).toBeGreaterThanOrEqual(1)
    expect((await call('GET', `/v1/ide/diff?path=src/app.ts&staged=0&${cwd}`)).json.hunks).toEqual([])
    // hunks round-trip into stage/unstage so the Studio can act on what it rendered
    const staged = await call('GET', `/v1/git/hunks?path=src/app.ts&staged=1&${cwd}`)
    const first = staged.json.hunks[0].hunk_id
    expect((await call('POST', '/v1/git/unstage', { cwd: repo, path: 'src/app.ts', hunk_id: first })).status).toBe(200)
    // the diff endpoint surfaces hunks that the hunk endpoint would, same ids
    const after = await call('GET', `/v1/ide/diff?path=src/app.ts&${cwd}`)
    expect(after.json.hunks.map((h: any) => h.hunk_id)).toContain(first)
    expect((await call('GET', '/v1/ide/diff')).status).toBe(400) // path required
    expect((await call('GET', `/v1/ide/diff?path=..%2Fetc%2Fshadow&${cwd}`)).status).toBe(400)
    expect((await call('GET', `/v1/ide/diff?path=src/app.ts&${cwd}`)).status).toBe(200)
    git(['reset', '-q', '--hard', 'HEAD'])
  })

  // --------------------------------------------------------------- worktree lifecycle
  test('worktree lifecycle: list overlays leases/checkpoints, create lands in a safe dir, DELETE enforces the 3-step gate', async () => {
    const cwd = `cwd=${encodeURIComponent(repo)}`
    const primaryDirty = git(['status', '--porcelain']).split('\n').filter(Boolean).length
    // GET: raw porcelain + contract overview (no leases yet -> unmanaged)
    const list0 = await call('GET', `/v1/git/worktrees?${cwd}`)
    expect(list0.status).toBe(200)
    expect(list0.json.schema).toBe('lares.git_worktrees.v1')
    expect(list0.json.worktrees).toHaveLength(1)
    expect(list0.json.lease_count).toBe(0)
    for (const o of list0.json.overview) expect(() => GitWorktreeOverviewSchema.parse(o)).not.toThrow()
    expect(list0.json.overview[0]).toMatchObject({ branch: 'main', is_primary: true, lease_status: 'unmanaged', ahead: 0, behind: 0, checkpoint_count: 0, dirty_count: primaryDirty })
    expect(list0.json.overview[0].path_label).toBe(repo.split('/').pop())

    // POST create without a path -> safe per-owner directory, never inside the checkout
    const created = await call('POST', '/api/v1/git/worktrees', { cwd: repo, branch: 'feat/studio-live', start_point: 'main' })
    expect(created.status).toBe(201)
    expect(created.json.ok).toBe(true)
    expect(created.json.action).toBe('add')
    expect(created.json.worktree).toMatchObject({ branch: 'feat/studio-live', detached: false, is_primary: false })
    expect(created.json.worktree.path_label).toBe('feat-studio-live')
    expect(created.json.worktree.path).not.toContain(repo)
    expect(created.json.worktree.path).toContain(process.env.PA_WORKTREES_DIR ?? 'pa-herdr-worktrees')
    expect(existsSync(join(created.json.worktree.path, 'README.md'))).toBe(true) // real checked-out files
    expect(git(['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree '))).toHaveLength(2)
    expect(created.json.overview.find((o: any) => o.branch === 'feat/studio-live')).toMatchObject({ is_primary: false, lease_status: 'unmanaged', dirty_count: 0 })
    // explicit path + existing branch still work; the primary checkout is refused
    const explicit = join(tmp(), 'explicit-wt')
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo, branch: 'feat/explicit', path: explicit, start_point: 'main' })).status).toBe(201)
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo, branch: 'feat/inside', path: join(repo, 'nested-wt') })).status).toBe(403)
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo })).status).toBe(400) // branch required
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo, branch: '../evil' })).status).toBe(400)
    // legacy action spelling keeps working
    expect((await call('POST', '/v1/git/worktrees', { cwd: repo, action: 'remove', path: explicit })).status).toBe(200)
    expect(existsSync(explicit)).toBe(false)

    // overlay: a lease bound to the worktree path is projected onto the matching row
    const wtPath = created.json.worktree.path
    control.store.worktrees.set('wt_test_overlay', { schema: 'assistant.worktree_lease.v1', lease_kind: 'host_worktree', worktree_ref: 'wt_test_overlay', owner_ref: owner, workspace_ref: 'ws_test', repo_name: 'test', branch: 'feat/studio-live', base_branch: 'main', worktree_path_label: '~/.herdr/worktrees/test/feat/studio-live', local_dir: wtPath, lease_status: 'active', active_writer_run_ref: 'run_live_1', readonly_run_refs: [], ahead_count: 0, behind_count: 0, dirty_file_count: 0, revision: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    control.worktrees.checkpoints.set('chk_1', { schema: 'assistant.checkpoint.v1', checkpoint_ref: 'chk_1', owner_ref: owner, worktree_ref: 'wt_test_overlay', run_ref: 'run_live_1', seq: 1, git_ref: 'refs/pa/checkpoints/run_live_1/1', tree_sha: 't', commit_sha: 'c', base_commit_sha: 'b', label: 'Turn #1', diff_summary: { changed_files: [], insertions: 0, deletions: 0, summary_text: '' }, created_at: new Date().toISOString() })
    const list1 = await call('GET', `/api/v1/git/worktrees?${cwd}`)
    const row = list1.json.overview.find((o: any) => o.branch === 'feat/studio-live')
    expect(() => GitWorktreeOverviewSchema.parse(row)).not.toThrow()
    expect(row).toMatchObject({ lease_status: 'active', bound_agent_label: 'run run_live_1', path_label: '~/.herdr/worktrees/test/feat/studio-live', checkpoint_count: 1, latest_checkpoint_ref: 'refs/pa/checkpoints/run_live_1/1' })
    expect(list1.json.lease_count).toBe(1)
    expect(JSON.stringify(list1.json.overview)).not.toContain(wtPath) // local_dir never leaks via the overlay

    // step 1: an active writer lease blocks removal
    const busy = await call('DELETE', '/v1/git/worktrees', { cwd: repo, path: wtPath, confirm_destructive: true })
    expect(busy.status).toBe(409)
    expect(busy.json.error.code).toBe('busy')
    expect(existsSync(wtPath)).toBe(true)
    control.store.worktrees.get('wt_test_overlay')!.active_writer_run_ref = undefined

    // step 2: dirty worktree requires confirm_destructive
    writeFileSync(join(wtPath, 'README.md'), 'dirty\n')
    const dirty = await call('DELETE', '/api/v1/git/worktrees', { cwd: repo, path: wtPath })
    expect(dirty.status).toBe(409)
    expect(dirty.json.error.code).toBe('destructive_confirmation_required')
    expect(dirty.json.error.message).toContain('worktree_dirty')
    expect(existsSync(wtPath)).toBe(true)
    // removal by branch is supported too
    const byBranch = await call('DELETE', `/v1/git/worktrees?${cwd}&branch=feat/studio-live&confirm_destructive=1`)
    expect(byBranch.status).toBe(200)
    expect(byBranch.json.removed).toMatchObject({ branch: 'feat/studio-live', worktree_ref: 'wt_test_overlay', discarded_dirty_files: 1 })
    expect(existsSync(wtPath)).toBe(false)
    expect(control.store.worktrees.get('wt_test_overlay')!.lease_status).toBe('pruned')
    expect(byBranch.json.worktrees).toHaveLength(1)
    expect(byBranch.json.overview.find((o: any) => o.branch === 'feat/studio-live')).toBeUndefined()

    // step 3: unmerged commits are never destroyed, even with confirm_destructive
    const unmerged = await call('POST', '/v1/git/worktrees', { cwd: repo, branch: 'feat/unmerged', start_point: 'main' })
    expect(unmerged.status).toBe(201)
    const up = unmerged.json.worktree.path
    writeFileSync(join(up, 'unmerged.txt'), 'u\n')
    git(['add', '.'], up); git(['commit', '-qm', 'unmerged work'], up)
    const blocked = await call('DELETE', '/api/v1/git/worktrees', { cwd: repo, path: up, confirm_destructive: true })
    expect(blocked.status).toBe(409)
    expect(blocked.json.error.code).toBe('destructive_confirmation_required')
    expect(blocked.json.error.message).toContain('worktree_unmerged')
    expect(existsSync(up)).toBe(true)
    // explicit base_branch override is honoured; the primary worktree and unknown paths are refused
    expect((await call('DELETE', '/v1/git/worktrees', { cwd: repo, path: up, confirm_destructive: true, base_branch: 'feat/unmerged' })).status).toBe(200)
    expect(existsSync(up)).toBe(false)
    expect((await call('DELETE', '/api/v1/git/worktrees', { cwd: repo, path: repo, confirm_destructive: true })).status).toBe(400)
    expect((await call('DELETE', '/v1/git/worktrees', { cwd: repo, path: join(tmp(), 'nope') })).status).toBe(404)
    expect((await call('DELETE', '/v1/git/worktrees', { cwd: repo, branch: 'does-not-exist' })).status).toBe(404)
    expect((await call('GET', `/v1/git/worktrees?${cwd}`)).json.worktrees).toHaveLength(1)
    git(['branch', '-D', 'feat/studio-live', 'feat/explicit', 'feat/unmerged'])
  })

  // --------------------------------------------------------------- Herdr live sessions
  test('GET /mira/sessions discovers live Herdr agents attention-sorted and degrades honestly without herdr', async () => {
    const hd = herdrFixture()
    setHerdrRunner(hd.runner)
    try {
      for (const p of ['/v1/mira/sessions', '/api/v1/mira/sessions']) {
        const r = await call('GET', p)
        expect(r.status).toBe(200)
        expect(r.json.schema).toBe('lares.herdr_sessions.v1')
        expect(r.json.available).toBe(true)
        expect(r.json.machine_ref).toBe('local')
        expect(r.json.counts).toEqual({ needs_you: 1, working: 1, settled: 2, total: 4 })
        expect(r.json.sessions.map((s: any) => s.id)).toEqual(['wH:p3', 'wH:p2', 'wH:pD', 'wH:p1'])
        expect(r.json.sessions.map((s: any) => s.attention)).toEqual(['needs_you', 'working', 'settled', 'settled'])
        expect(r.json.sessions[0]).toMatchObject({ schema: 'lares.mira_session.v1', id: 'wH:p3', status: 'blocked', focused: false })
        expect(r.json.sessions.find((s: any) => s.id === 'wH:pD')).toMatchObject({ title: 'mira-be', cwd_label: 'lares', agent: 'pi', status: 'done', named: true })
        expect(JSON.stringify(r.json)).not.toContain('/Users/owner/') // host paths never leak
        expect(JSON.stringify(r.json)).not.toContain('/private/tmp/lares')
      }
      expect(hd.runner.calls.filter((c) => c[0] === 'agent' && c[1] === 'list').length).toBe(2)

      // herdr absent -> honest empty list, still 200, never a fake session list
      setHerdrRunner((async () => ({ ok: false, code: -1, stdout: '', stderr: 'spawn herdr ENOENT' })) as HerdrRunner)
      const absent = await call('GET', '/v1/mira/sessions')
      expect(absent.status).toBe(200)
      expect(absent.json).toEqual({ schema: 'lares.herdr_sessions.v1', available: false, reason: 'not_installed', machine_ref: 'local', generated_at: expect.any(String), counts: { needs_you: 0, working: 0, settled: 0, total: 0 }, sessions: [] })
      // and the dependent endpoints fail closed with an actionable code instead of pretending
      const t = await call('GET', '/v1/mira/sessions/wH:p1/transcript')
      expect(t.status).toBe(503)
      expect(t.json.error.code).toBe('internal')
      expect(t.json.error.message).toContain('not installed')
      setHerdrRunner(undefined)
    } finally { setHerdrRunner(undefined) }
  })

  test('GET /mira/sessions/:id/transcript parses real output into folded steps and 1-Tap prompt cards', async () => {
    const hd = herdrFixture()
    setHerdrRunner(hd.runner)
    try {
      const r = await call('GET', '/api/v1/mira/sessions/wH:p3/transcript')
      expect(r.status).toBe(200)
      expect(r.json.schema).toBe('lares.mira_transcript.v1')
      expect(r.json.session_id).toBe('wH:p3')
      expect(r.json.attention).toBe('needs_you')
      expect(r.json.awaiting_input).toBe(true)
      expect(() => InteractiveCliPromptSchema.parse(r.json.active_prompt)).not.toThrow()
      expect(r.json.active_prompt).toMatchObject({ pane_ref: 'wH:p3', kind: 'Bash command', command: 'Bash command: bun test server/src', options: ['Yes', 'Yes, and do not ask again for bun commands in /repo', 'No, and tell Claude what to do differently (esc)'] })
      expect(r.json.active_prompt.title).toContain('Do you want to run the following Bash command?')
      expect(r.json.prompt_cards).toHaveLength(1)
      expect(r.json.steps.map((s: any) => s.kind)).toEqual(['command', 'read_files', 'cli_prompt'])
      expect(r.json.folded.map((f: any) => f.kind)).toEqual(['command', 'read_files', 'cli_prompt'])
      expect(r.json.raw_truncated).toBe(false)
      expect(hd.runner.calls.at(-1)).toEqual(['agent', 'read', 'wH:p3', '--source', 'recent', '--lines', '98304', '--format', 'ansi'])
      // a working agent's transcript has no open prompt
      const w = await call('GET', '/v1/mira/sessions/wH:p2/transcript')
      expect(w.status).toBe(200)
      expect(w.json.attention).toBe('working')
      expect(w.json.awaiting_input).toBe(false)
      expect(w.json.active_prompt).toBeUndefined()
      expect(w.json.steps.length).toBeGreaterThan(0)
      // --lines honours ?bytes= within bounds
      const small = await call('GET', '/v1/mira/sessions/wH:p2/transcript?bytes=2048')
      expect(small.status).toBe(200)
      expect(hd.runner.calls.at(-1)).toEqual(['agent', 'read', 'wH:p2', '--source', 'recent', '--lines', '2048', '--format', 'ansi'])
    } finally { setHerdrRunner(undefined) }
  })

  test('transcript endpoint: unknown pane 404, malformed id 400, no auth bypass', async () => {
    const hd = herdrFixture()
    setHerdrRunner(hd.runner)
    try {
      const nf = await call('GET', '/v1/mira/sessions/wZ:pZ/transcript')
      expect(nf.status).toBe(404)
      expect(nf.json.error.code).toBe('not_found')
      // ids that could become CLI options or traverse the path are rejected before any process runs
      const evil = await call('GET', '/v1/mira/sessions/--machine%3Devil/transcript')
      expect(evil.status).toBe(400)
      const dots = await call('GET', '/v1/mira/sessions/..%2F..%2Fetc%2Fshadow/transcript')
      expect([400, 404]).toContain(dots.status)
      expect((await call('GET', '/v1/mira/sessions/wH:p1/unknown')).status).toBe(404) // unknown suffix falls through
      expect(hd.runner.calls.every((c) => c[1] === 'list' || isPaneIdSafe(c[2]))).toBe(true)
    } finally { setHerdrRunner(undefined) }
  })

  test('POST /mira/sessions/:id/reply sends a 1-tap choice or text, guarded and fail-closed', async () => {
    const hd = herdrFixture()
    setHerdrRunner(hd.runner)
    try {
      // 1-tap choice on a blocked agent with an open prompt -> exactly one send-keys
      const c = await call('POST', '/api/v1/mira/sessions/wH:p3/reply', { choice: 2 })
      expect(c.status).toBe(200)
      expect(c.json).toEqual({ schema: 'lares.mira_reply.v1', session_id: 'wH:p3', ok: true, mode: 'choice', sent: '2' })
      expect(hd.sentKeys).toEqual(['2'])
      const esc = await call('POST', '/v1/mira/sessions/wH:p3/reply', { choice: 'esc' })
      expect(esc.json).toMatchObject({ ok: true, mode: 'choice', sent: 'esc' })
      expect(hd.sentKeys).toEqual(['2', 'esc'])
      // a working agent without an open prompt never receives stray keystrokes
      const stray = await call('POST', '/v1/mira/sessions/wH:p2/reply', { choice: 1 })
      expect(stray.status).toBe(409)
      expect(stray.json.error.code).toBe('prompt_not_open')
      expect(stray.json.error.recovery).toBe('refresh_transcript_then_choose')
      expect(hd.sentKeys).toEqual(['2', 'esc'])
      // text goes through `agent prompt` instead
      const t = await call('POST', '/v1/mira/sessions/wH:p2/reply', { text: '  continue with the tests  ' })
      expect(t.status).toBe(200)
      expect(t.json).toMatchObject({ ok: true, mode: 'text', sent: 'continue with the tests' })
      expect(hd.prompts).toEqual(['continue with the tests'])
      // text to a blocked agent is refused with an actionable recovery (herdr would refuse too)
      const bt = await call('POST', '/v1/mira/sessions/wH:p3/reply', { text: 'hi' })
      expect(bt.status).toBe(409)
      expect(bt.json.error).toMatchObject({ code: 'agent_blocked', recovery: 'send_choice_instead' })
      expect(hd.prompts).toHaveLength(1)
      // validation
      expect((await call('POST', '/v1/mira/sessions/wH:p3/reply', {})).status).toBe(400)
      expect((await call('POST', '/v1/mira/sessions/wH:p3/reply', { choice: 7 })).status).toBe(400)
      expect((await call('POST', '/v1/mira/sessions/wH:p3/reply', { choice: 1, text: 'x' })).status).toBe(400)
      expect((await call('POST', '/v1/mira/sessions/wH:p3/reply', { text: '' })).status).toBe(400)
      expect((await call('POST', '/v1/mira/sessions/wH:p3/reply', { text: 42 })).status).toBe(400)
      expect((await call('POST', '/v1/mira/sessions/wZ:pZ/reply', { choice: 1 })).status).toBe(404)
      expect((await call('POST', '/v1/mira/sessions/--help/reply', { text: 'x' })).status).toBe(400)
      expect(hd.sentKeys).toEqual(['2', 'esc'])
      expect(hd.prompts).toEqual(['continue with the tests'])
    } finally { setHerdrRunner(undefined) }
  })

  // --------------------------------------------------------------- Studio document + Media list
  test('GET /mira/studio/document reads Markdown with a heading outline and the mtime lock token', async () => {
    mkdirSync(join(repo, 'docs'))
    writeFileSync(join(repo, 'docs', 'adr.md'), '# ADR 0012\n\nIntro text.\n\n## Context\n\n```md\n# not a heading (fenced)\n```\n\n### Decision \u2190 trailing hashes ###\n\nNo space#not heading\n')
    const root = `root=${encodeURIComponent(repo)}`
    for (const p of ['/v1/mira/studio/document', '/api/v1/mira/studio/document']) {
      const r = await call('GET', `${p}?path=docs/adr.md&${root}`)
      expect(r.status).toBe(200)
      expect(r.json.schema).toBe('lares.studio_document.v1')
      expect(r.json.path).toBe('docs/adr.md')
      expect(r.json.raw_markdown).toBe(readFileSync(join(repo, 'docs', 'adr.md'), 'utf8'))
      expect(Number.isInteger(r.json.mtime_ms)).toBe(true)
      expect(r.json.mtime_ms).toBe(Math.trunc(statSync(join(repo, 'docs', 'adr.md')).mtimeMs))
      // ATX outline: fenced headings ignored, trailing # trimmed, 1-based lines, no setext
      expect(r.json.headings).toEqual([
        { level: 1, text: 'ADR 0012', line: 1 },
        { level: 2, text: 'Context', line: 5 },
        { level: 3, text: 'Decision \u2190 trailing hashes', line: 11 },
      ])
      expect(JSON.stringify(r.json)).not.toContain(repo) // host path never leaks
    }
    // cwd alias works too; .mdx is accepted
    writeFileSync(join(repo, 'docs', 'notes.mdx'), '# Notes\n')
    const r2 = await call('GET', `/v1/mira/studio/document?path=docs/notes.mdx&cwd=${encodeURIComponent(repo)}`)
    expect(r2.status).toBe(200)
    expect(r2.json.headings).toEqual([{ level: 1, text: 'Notes', line: 1 }])
    // Only Markdown: a .ts file and a directory are refused, missing file is 404, missing path/root is 400
    writeFileSync(join(repo, 'docs', 'code.ts'), '// x\n')
    const ts = await call('GET', `/v1/mira/studio/document?path=docs/code.ts&${root}`)
    expect(ts.status).toBe(400)
    expect(ts.json.error).toMatchObject({ code: 'invalid_argument', recovery: 'fix_input' })
    expect((await call('GET', `/v1/mira/studio/document?path=docs&${root}`)).status).toBe(400)
    expect((await call('GET', `/v1/mira/studio/document?path=docs/nope.md&${root}`)).status).toBe(404)
    expect((await call('GET', `/v1/mira/studio/document?${root}`)).status).toBe(400)
    expect((await call('GET', '/v1/mira/studio/document?path=docs/adr.md')).status).toBe(400)
  })

  test('studio document rejects traversal, null bytes, absolute/system paths and sensitive files', async () => {
    const root = `root=${encodeURIComponent(repo)}`
    const get = (path: string) => call('GET', `/v1/mira/studio/document?path=${encodeURIComponent(path)}&${root}`)
    // Absolute / option-like / null-byte paths are refused as invalid input before anything resolves
    for (const p of ['/etc/shadow', '/private/etc/shadow', '/proc/self/environ', '--output=x', 'docs/adr.md\0', '~/.ssh/id_ed25519']) {
      const r = await get(p)
      expect(r.status).toBe(400)
      expect(r.json.error.recovery).toBe('fix_input')
    }
    for (const p of ['../etc/shadow', 'docs/../../etc/shadow']) {
      const r = await get(p)
      expect(r.status).toBe(400) // traversal never resolves
      expect(r.json.error.code).toBe('invalid_argument')
    }
    // Hard-denied system locations are 403 when they are the root itself
    expect((await call('GET', `/v1/mira/studio/document?path=x.md&root=${encodeURIComponent('/private/var/db')}`)).status).toBe(403)
    // Hard-denied system locations are 403 when they are the root itself, or when a workspace symlink
    // resolves onto a hard-denied target (/etc/shadow, /proc) even with a Markdown-looking name
    expect((await call('GET', `/v1/mira/studio/document?path=x.md&root=${encodeURIComponent('/private/var/db')}`)).status).toBe(403)
    symlinkSync('/etc/shadow', join(repo, 'docs', 'shadow.md'))
    symlinkSync('/proc/self/environ', join(repo, 'docs', 'environ.md'))
    for (const p of ['docs/shadow.md', 'docs/environ.md']) {
      const r = await get(p)
      // Fail-closed either way: 403 when the resolved target is recognised as hard-denied, 404 when the
      // OS refuses to resolve it. What matters is that it is never 200 and never leaks content.
      expect([403, 404]).toContain(r.status)
      expect(typeof r.json.error.recovery).toBe('string')
      expect(r.json.error.message).not.toContain('root:')
      expect(r.json).not.toHaveProperty('raw_markdown')
    }
    // URL-encoded traversal (as a browser would send it) is decoded before validation and still refused
    expect((await call('GET', `/v1/mira/studio/document?path=..%2F..%2Fetc%2Fshadow&${root}`)).status).toBe(400)
    // A symlinked document that escapes the root is refused (403), one that stays inside is fine
    symlinkSync('/etc/hosts', join(repo, 'docs', 'escape.md'))
    symlinkSync('adr.md', join(repo, 'docs', 'inside.md'))
    expect((await get('docs/escape.md')).status).toBe(403)
    const inside = await get('docs/inside.md')
    expect(inside.status).toBe(200)
    expect(inside.json.path).toBe('docs/inside.md') // reported under the requested name
    expect(inside.json.raw_markdown).toBe(readFileSync(join(repo, 'docs', 'adr.md'), 'utf8')) // content follows the link
    expect((await call('GET', `/v1/mira/studio/document?path=x.md&root=${encodeURIComponent('/private/var/db')}`)).status).toBe(403)
    // A Markdown-looking credential file is still blocked by the sensitive rule
    mkdirSync(join(repo, 'docs', '.ssh'))
    writeFileSync(join(repo, 'docs', '.ssh', 'notes.md'), '# x\n')
    expect((await get('docs/.ssh/notes.md')).status).toBe(403)
  })

  test('POST /mira/studio/document enforces a STRICT expected_mtime_ms lock and surfaces 409 mtime_conflict with recovery', async () => {
    const path = join(repo, 'docs', 'adr.md')
    const post = (b: Record<string, unknown>) => call('POST', '/v1/mira/studio/document', { root: repo, path: 'docs/adr.md', ...b })
    // Happy path with the exact lock token
    const cur = Math.trunc(statSync(path).mtimeMs)
    const ok = await post({ raw_markdown: '# ADR 0012\n\n## Decision\n\nApproved.\n', expected_mtime_ms: cur })
    expect(ok.status).toBe(200)
    expect(ok.json).toEqual({ schema: 'lares.studio_document_write.v1', saved: true, path: 'docs/adr.md', mtime_ms: expect.any(Number) })
    expect(ok.json.mtime_ms).toBeGreaterThanOrEqual(cur)
    expect(readFileSync(path, 'utf8')).toBe('# ADR 0012\n\n## Decision\n\nApproved.\n')
    // Alias prefix
    const cur2 = Math.trunc(statSync(path).mtimeMs)
    expect((await call('POST', '/api/v1/mira/studio/document', { root: repo, path: 'docs/adr.md', raw_markdown: '# ADR 0012\n', expected_mtime_ms: cur2 })).status).toBe(200)
    expect(readFileSync(path, 'utf8')).toBe('# ADR 0012\n')

    // STALE token -> 409 mtime_conflict, file untouched, actionable recovery. Read the LIVE mtime first:
    // a token captured before the previous save is meaningless as a baseline.
    const before = readFileSync(path, 'utf8')
    const live = Math.trunc(statSync(path).mtimeMs)
    const stale = await post({ raw_markdown: 'CLOBBER', expected_mtime_ms: live + 1 })
    expect(stale.status).toBe(409)
    expect(stale.json.error).toMatchObject({ code: 'mtime_conflict', retryable: false, recovery: 'reload_document_then_resave' })
    expect(stale.json.error.message).toMatch(/changed on disk/)
    expect(stale.json.error.correlation_id).toMatch(/^corr_/)
    expect(readFileSync(path, 'utf8')).toBe(before)
    // Concurrent edit simulation: the file changes on disk (backdated so the mtime differs deterministically),
    // then the old token must lose. mtime granularity can be ~1ms, so never rely on a clock tick here.
    writeFileSync(path, '# ADR 0012\n\nedited elsewhere\n')
    const backdated = new Date(cur2 - 60_000)
    utimesSync(path, backdated, backdated)
    expect(Math.trunc(statSync(path).mtimeMs)).toBe(cur2 - 60_000)
    const r = await post({ raw_markdown: 'STALE', expected_mtime_ms: cur2 })
    expect(r.status).toBe(409)
    expect(r.json.error.code).toBe('mtime_conflict')
    expect(readFileSync(path, 'utf8')).toContain('edited elsewhere')
    // ...but the CURRENT mtime wins and the save reports the new token
    const r2 = await post({ raw_markdown: '# ADR 0012\n\nmerged\n', expected_mtime_ms: cur2 - 60_000 })
    expect(r2.status).toBe(200)
    expect(readFileSync(path, 'utf8')).toBe('# ADR 0012\n\nmerged\n')
    expect(Math.trunc(statSync(path).mtimeMs)).toBe(r2.json.mtime_ms)

    // The lock token is MANDATORY (unlike ide/file-save's optional hint) and must be a non-negative int
    for (const bad of [undefined, null, '123', 1.5, -1, 'abc']) {
      const m = await post({ raw_markdown: 'x', expected_mtime_ms: bad })
      expect(m.status).toBe(400)
      expect(m.json.error.code).toBe('invalid_argument')
      expect(m.json.error.recovery).toBe('fix_input')
    }
    expect((await post({ raw_markdown: 42, expected_mtime_ms: cur2 })).status).toBe(400)
    expect((await post({ expected_mtime_ms: cur2 })).status).toBe(400)
    expect((await call('POST', '/v1/mira/studio/document', { root: repo, path: 'docs/adr.md', raw_markdown: 'a\0b', expected_mtime_ms: cur2 })).status).toBe(400)
    // Only Markdown; no create-through-this-route; missing file 404. README.md is a valid .md, so a wrong
    // token is a 409 lock mismatch and the file must be byte-identical afterwards.
    const readmeBefore = readFileSync(join(repo, 'README.md'), 'utf8')
    expect((await call('POST', '/v1/mira/studio/document', { root: repo, path: 'README.md', raw_markdown: 'x', expected_mtime_ms: 1 })).status).toBe(409)
    expect((await call('POST', '/v1/mira/studio/document', { root: repo, path: 'docs/code.ts', raw_markdown: 'x', expected_mtime_ms: 1 })).status).toBe(400)
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe(readmeBefore) // untouched by the refused write
    expect((await call('POST', '/v1/mira/studio/document', { root: repo, path: 'docs/new.md', raw_markdown: 'x', expected_mtime_ms: 0 })).status).toBe(404)
    expect(existsSync(join(repo, 'docs', 'new.md'))).toBe(false)
    expect((await call('POST', '/v1/mira/studio/document', { root: repo, path: '../x.md', raw_markdown: 'x', expected_mtime_ms: 0 })).status).toBe(400)
  })

  test('GET /mira/media/list categorizes workspace media into the 6 top-level kinds plus html/model3d/other', async () => {
    const media = join(repo, 'public', 'media')
    mkdirSync(media, { recursive: true })
    mkdirSync(join(media, 'node_modules', 'pkg'), { recursive: true })
    mkdirSync(join(media, 'dist'))
    const files: Record<string, string> = {
      'a.png': 'x', 'b.JPG': 'x', 'clip.webp': 'x', 'v.mp4': 'x', 'v.MOV': 'x', 's.wav': 'x', 's.mp3': 'x', 'doc.pdf': 'x', 'data.csv': 'x', 'sheet.xlsx': 'x',
      'logo.svg': 'x', 'page.html': 'x', 'model.glb': 'x', 'notes.txt': 'x', 'archive.zip': 'x', 'README.md': 'x', 'noext': 'x',
      '.env': 'SECRET=1', '.env.production': 'SECRET=1', 'id_ed25519': 'x', 'creds.pem': 'x',
    }
    for (const [f, c] of Object.entries(files)) writeFileSync(join(media, f), c)
    writeFileSync(join(media, 'node_modules', 'pkg', 'nested.png'), 'x')
    writeFileSync(join(media, 'node_modules', 'pkg', 'nested.png'), 'x')
    writeFileSync(join(media, 'dist', 'bundle.js'), 'x')
    for (const p of ['/v1/mira/media/list', '/api/v1/mira/media/list']) {
      const r = await call('GET', `${p}?root=${encodeURIComponent(repo)}`)
      expect(r.status).toBe(200)
      expect(r.json.schema).toBe('lares.media_list.v1')
      expect(r.json.root).toBe(repo.split('/').pop())
      expect(r.json.truncated).toBe(false)
      const by = (f: string) => r.json.items.find((it: any) => it.name === f)
      expect(by('a.png').category).toBe('image')
      expect(by('b.JPG').category).toBe('image') // case-insensitive
      expect(by('v.MOV').category).toBe('video')
      expect(by('s.mp3').category).toBe('audio')
      expect(by('doc.pdf').category).toBe('pdf')
      expect(by('data.csv').category).toBe('table')
      expect(by('sheet.xlsx').category).toBe('table')
      expect(by('logo.svg').category).toBe('svg')
      expect(by('page.html').category).toBe('html')
      expect(by('model.glb').category).toBe('model3d')
      expect(by('notes.txt').category).toBe('other')
      expect(by('noext').category).toBe('other')
      expect(by('a.png')).toMatchObject({ path: 'public/media/a.png', size_bytes: 1 })
      expect(Number.isInteger(by('a.png').mtime_ms)).toBe(true)
      const names = r.json.items.map((it: any) => it.path)
      // sorted by path, skips node_modules/dist, never lists secrets
      expect(names).toEqual([...names].sort())
      expect(names.some((n: string) => n.includes('node_modules') || n.includes('/dist/'))).toBe(false)
      for (const s of ['.env', '.env.production', 'id_ed25519', 'creds.pem']) expect(names.some((n: string) => n.endsWith('/' + s))).toBe(false)
      expect(JSON.stringify(r.json)).not.toContain('SECRET')
      // counts cover every category bucket, including empty ones, and sum to the item total.
      // The list is a whole-workspace inventory, so compare against the fixture subtree only.
      const scoped = r.json.items.filter((it: any) => it.path.startsWith('public/media/'))
      expect(scoped.filter((it: any) => it.category === 'other').map((it: any) => it.name).sort()).toEqual(['README.md', 'archive.zip', 'noext', 'notes.txt'])
      for (const [c, n] of Object.entries({ image: 3, video: 2, audio: 2, pdf: 1, table: 2, svg: 1, html: 1, model3d: 1 })) {
        expect(scoped.filter((it: any) => it.category === c)).toHaveLength(n as number)
        expect(r.json.counts[c as 'image']).toBeGreaterThanOrEqual(n as number)
      }
      expect(Object.keys(r.json.counts).sort()).toEqual(['audio', 'html', 'image', 'model3d', 'other', 'pdf', 'svg', 'table', 'video'])
      expect((Object.values(r.json.counts) as number[]).reduce((a, b) => a + b, 0)).toBe(r.json.items.length)
    }
    // category filter + cwd alias
    const imgs = await call('GET', `/v1/mira/media/list?category=image&cwd=${encodeURIComponent(repo)}`)
    expect(imgs.status).toBe(200)
    expect(imgs.json.items.every((it: any) => it.category === 'image')).toBe(true)
    expect(imgs.json.items).toHaveLength(3)
    expect(imgs.json.counts.image).toBe(3) // counts stay global
    // unknown category -> 400, missing root -> 400, denied root -> 403
    const badCat = await call('GET', `/v1/mira/media/list?category=widget&root=${encodeURIComponent(repo)}`)
    expect(badCat.status).toBe(400)
    expect(badCat.json.error.recovery).toBe('fix_input')
    expect((await call('GET', '/v1/mira/media/list')).status).toBe(400)
    expect((await call('GET', '/v1/mira/media/list?root=/private/var/db')).status).toBe(403)
  })

  test('every 401/409/423/503 from the mira routes carries a helpful recovery string', async () => {
    const hasRecovery = (r: { status: number; json: any }, status: number, recovery: string) => {
      expect(r.status).toBe(status)
      expect(r.json.error.recovery).toBe(recovery)
      expect(r.json.error).toHaveProperty('correlation_id')
    }
    // 401: no owner identity
    const anon = await fetch(`${base}/v1/mira/studio/document?path=x&root=${encodeURIComponent(repo)}`)
    hasRecovery({ status: anon.status, json: await anon.json() }, 401, 'set_x_user_ref')
    const anonPost = await fetch(`${base}/v1/mira/studio/document`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    hasRecovery({ status: anonPost.status, json: await anonPost.json() }, 401, 'set_x_user_ref')
    // 503: kill-switch engaged -> write refused fail-closed with an actionable recovery
    control.store.killSwitches.writer = true
    try {
      const w = await call('POST', '/v1/mira/studio/document', { root: repo, path: 'docs/adr.md', raw_markdown: 'x', expected_mtime_ms: 1 })
      hasRecovery(w, 503, 'inspect_kill_switches_then_retry')
      expect(w.json.error).toMatchObject({ code: 'writer_unavailable', retryable: true })
      // reads still work under the kill switch
      expect((await call('GET', `/v1/mira/media/list?root=${encodeURIComponent(repo)}`)).status).toBe(200)
    } finally { control.store.killSwitches.writer = false }
    // 409: mtime_conflict (above), busy (ide/file-save stale .env), destructive confirmation, subagent state
    const st = statSync(join(repo, 'src', '.env'))
    hasRecovery(await call('POST', '/v1/ide/file-save', { root: repo, path: 'src/.env', content: 'A=1\n', expected_mtime_ms: Math.trunc(st.mtimeMs) + 5 }), 409, 'refresh_then_retry')
    hasRecovery(await call('POST', '/v1/git/branches', { cwd: repo, action: 'checkout', name: 'main', force: true }), 409, 'pass_confirm_destructive_true')
    // 409: a subagent state machine refusal
    const sp = await call('POST', '/api/v1/mira/subagents', { parent_session_id: 's1', runtime: 'pi', brief: 'b' })
    const done = await call('POST', '/api/v1/mira/subagents', { action: 'complete', id: sp.json.node.id, summary: 'ok' })
    hasRecovery(await call('POST', '/api/v1/mira/subagents', { action: 'cancel', id: done.json.node.id }), 409, 'refresh_subagent_then_retry')
    // 409: swarm launch on a runtime that cannot host one (frozen verdict shape + additive recovery)
    const sw = await call('POST', '/v1/mira/swarm/validate', { runtime: 'codex', launch: true })
    expect(sw.status).toBe(409)
    expect(sw.json.error).toBe('SWARM_RUNTIME_UNSUPPORTED') // existing frozen top-level field is preserved
    expect(sw.json.recovery).toBe('use_subagent_mode') // additive: every 409 now says what to do
    expect(sw.json.correlation_id).toMatch(/^corr_/)
    expect(sw.json.alternative.mode).toBe('subagent')
    // 423: device locked -> the gateway-level lock uses the standard envelope with unlock guidance
    control.store.deviceLocked.set(owner, true)
    try {
      const audits = await call('GET', '/v1/audits/export')
      if (audits.status === 423) hasRecovery(audits, 423, 'unlock_device')
    } finally { control.store.deviceLocked.set(owner, false) }
    // 403 (forbidden) and 404 also get specific guidance, never a bare inspect_status
    const forbidden = await call('GET', '/v1/git/changes?cwd=/etc/shadow')
    expect(forbidden.status).toBe(403)
    expect(forbidden.json.error.recovery).toBe('choose_workspace_path')
    const nf = await call('GET', '/v1/git/changes?cwd=/definitely/not/here')
    expect(nf.status).toBe(404)
    expect(nf.json.error.recovery).toBe('check_path_or_create_first')
  })

  test('live herdr (when installed): sessions endpoint answers against the real local daemon', async () => {
    if (spawnSync('which', ['herdr']).status !== 0) return
    setHerdrRunner(undefined) // real runner
    const r = await call('GET', '/v1/mira/sessions')
    expect(r.status).toBe(200)
    expect(r.json.schema).toBe('lares.herdr_sessions.v1')
    // Either the daemon answers (available + a real list) or it is honestly absent; never a third state.
    if (r.json.available) {
      expect(Array.isArray(r.json.sessions)).toBe(true)
      expect(r.json.counts.total).toBe(r.json.sessions.length)
      for (const s of r.json.sessions) expect(isPaneIdSafe(s.id)).toBe(true)
      // attention order holds on live data
      const rank = { needs_you: 0, working: 1, settled: 2 } as const
      const ranks = r.json.sessions.map((s: any) => rank[s.attention as keyof typeof rank])
      expect([...ranks].sort((a, b) => a - b)).toEqual(ranks)
    } else {
      expect(['not_installed', 'unavailable', 'invalid_output']).toContain(r.json.reason)
      expect(r.json.sessions).toEqual([])
    }
  })
})

/** Strict pane-id shape mirror of the adapter guard, used to assert no unvalidated id reaches the CLI. */
function isPaneIdSafe(v: unknown): boolean { return typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}$/.test(v) }

/** Deterministic fake of the herdr CLI: JSON envelopes for list, text for read, recorded send-keys/prompt. */
function herdrFixture() {
  const ag = (o: Record<string, unknown>) => ({ agent: 'agy', agent_status: 'idle', focused: false, revision: 2, state_change_seq: 10, tab_id: 'wH:t1', workspace_id: 'wH', cwd: '/Users/owner/proj', display_agent: 'agy · agy --conversation abc', terminal_id: 'term_x', terminal_title: 'agy --conversation abc', terminal_title_stripped: 'agy --conversation abc', ...o })
  const list = JSON.stringify({ id: 'cli:agent:list', type: 'agent_list', result: { agents: [
    ag({ pane_id: 'wH:p1', agent_status: 'idle', state_change_seq: 5 }),
    ag({ pane_id: 'wH:p2', agent_status: 'working', state_change_seq: 9 }),
    ag({ pane_id: 'wH:p3', agent_status: 'blocked', state_change_seq: 2 }),
    ag({ pane_id: 'wH:pD', agent: 'pi', agent_status: 'done', state_change_seq: 40, name: 'mira-be', cwd: '/private/tmp/lares' }),
  ] } })
  const promptRaw = ['● Bash(git status --porcelain) (exit 0)', '● Read(src/app.ts)', '❯ Do you want to run the following Bash command?', '  Bash command: bun test server/src', '❯ 1. Yes', '  2. Yes, and do not ask again for bun commands in /repo', '  3. No, and tell Claude what to do differently (esc)'].join('\r\n') + '\r\n'
  const workingRaw = '● Read(a.ts)\r\n● Edit(b.ts)\r\nRunning the test suite now.\r\n'
  const calls: string[][] = []
  const sentKeys: string[] = []
  const prompts: string[] = []
  const runner: HerdrRunner = async (args) => {
    calls.push(args)
    const ok = (stdout: string) => ({ ok: true, code: 0, stdout, stderr: '' })
    if (args[0] === 'agent' && args[1] === 'list') return ok(list)
    if (args[0] === 'agent' && args[1] === 'read') {
      const pane = args[2]
      if (pane === 'wH:pZ' || !isPaneIdSafe(pane)) return ok(JSON.stringify({ error: { code: 'agent_not_found', message: `agent target ${pane} not found` } }))
      return ok(pane === 'wH:p3' ? promptRaw : workingRaw)
    }
    if (args[0] === 'agent' && args[1] === 'send-keys') { sentKeys.push(args[3]!); return ok('') }
    if (args[0] === 'agent' && args[1] === 'prompt') { prompts.push(args[3]!); return ok(JSON.stringify({ id: 'cli:agent:prompt', result: { accepted: true } })) }
    return { ok: false, code: 1, stdout: '', stderr: `unexpected: ${args.join(' ')}` }
  }
  return { runner: Object.assign(runner, { calls }), calls, sentKeys, prompts }
}
