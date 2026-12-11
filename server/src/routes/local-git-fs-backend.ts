/**
 * Local source-control + IDE backend for the Mira routes.
 *
 * The canonical executor of these operations is lares-node (node/internal/gitx + fsx).
 * When a node link is available the routes prefer it. This backend runs the SAME git
 * and ripgrep commands directly on the hub with identical safety rules so the
 * endpoints work cleanly against a real local repo even when no node is connected
 * (local-first, headless, or tests). It is NOT a mock: every result comes from real
 * git / filesystem output. Mutations that git refuses are surfaced, never faked.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type {
  GitBranchItem,
  GitChangesSnapshot,
  GitCommitGraphNode,
  GitFileChange,
  GitHunkPatch,
  GitMergeTreePreview,
  GitStashEntry,
} from '../../../packages/contracts/src/git-management.js'
import type { QuickOpenEntry, SymbolOutlineNode, WorkspaceSearchHit } from '../../../packages/contracts/src/ide-workbench.js'
import type { MediaCategory } from '../../../packages/contracts/src/richtext-and-media.js'

export type IdeTreeEntry = { name: string; path: string; kind: 'directory' | 'file'; size_bytes?: number; children?: IdeTreeEntry[]; is_sensitive_env?: boolean }
export type IdeFileRead = { schema: 'lares.ide_file.v1'; path: string; resolved_path?: string; content: string; language: string; size: number; mtime_ms: number; is_sensitive_env: boolean }
export type IdeFileDiff = { schema: 'lares.ide_diff.v1'; path: string; staged: boolean; hunks: GitHunkPatch[]; patch_text: string; truncated: boolean }
export type StudioHeading = { level: number; text: string; line: number }
export type StudioDocument = { path: string; raw_markdown: string; mtime_ms: number; headings: StudioHeading[] }
export type MediaListItem = { path: string; name: string; category: MediaCategory | 'other'; size_bytes: number; mtime_ms: number }

const MEDIA_CATEGORY_BY_EXT: Record<string, MediaCategory | 'other'> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', ico: 'image', avif: 'image', heic: 'image', tif: 'image', tiff: 'image',
  mp4: 'video', mov: 'video', webm: 'video', avi: 'video', mkv: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio', m4a: 'audio', aac: 'audio', opus: 'audio',
  pdf: 'pdf',
  csv: 'table', tsv: 'table', xlsx: 'table', xls: 'table', parquet: 'table',
  svg: 'svg',
  html: 'html', htm: 'html',
  glb: 'model3d', gltf: 'model3d', obj: 'model3d', fbx: 'model3d', stl: 'model3d', usdz: 'model3d',
}
/** Media workbench category for a file name: the 6 top-level kinds, `html`/`model3d`, else `other`. */
export const mediaCategoryOf = (name: string): MediaCategory | 'other' => {
  const lower = name.toLowerCase()
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
  return MEDIA_CATEGORY_BY_EXT[ext] ?? 'other'
}

/** ATX headings (`#`..`######`) outside fenced code blocks; the line number is 1-based. */
export const studioHeadings = (markdown: string): StudioHeading[] => {
  const out: StudioHeading[] = []
  let fence: string | undefined
  markdown.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (m) { if (!fence) fence = m[1][0]; else if (m[1][0] === fence) fence = undefined; return }
    if (fence) return
    const h = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) out.push({ level: h[1].length, text: h[2], line: i + 1 })
  })
  return out
}

/** Display label for a workspace root: its basename only, never an arbitrary system path. */
export const rootLabel = (abs: string): string => abs.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || abs

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', json5: 'json', md: 'markdown', mdx: 'markdown', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', env: 'properties',
  css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html', vue: 'vue', svelte: 'svelte', go: 'go', rs: 'rust', py: 'python', rb: 'ruby', php: 'php',
  java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', sql: 'sql', sh: 'shell', bash: 'shell', zsh: 'shell',
  ps1: 'powershell', dockerfile: 'dockerfile', makefile: 'makefile', proto: 'protobuf', graphql: 'graphql', gql: 'graphql', xml: 'xml', svg: 'xml', txt: 'plaintext',
  lock: 'plaintext', cfg: 'ini', conf: 'ini', log: 'plaintext', csv: 'plaintext', wasm: 'wasm', sum: 'plaintext', mod: 'go', gradle: 'groovy', pl: 'perl', lua: 'lua', r: 'r',
}
/** Editor language id from the file name; dotfiles such as `.env` / `Dockerfile` resolve by name. */
export const languageOf = (rel: string): string => {
  const base = rel.replace(/\\/g, '/').split('/').pop() ?? ''
  const lower = base.toLowerCase()
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile'
  if (lower === 'makefile') return 'makefile'
  if (lower === '.env' || lower.startsWith('.env.') || /(?:^|\.)env$/.test(lower)) return 'properties'
  const noExt = lower.replace(/\.(example|sample|template|local|development|production|test|dev|prod)$/i, '')
  const ext = (noExt.includes('.') ? noExt.slice(noExt.lastIndexOf('.') + 1) : '').toLowerCase()
  return LANGUAGE_BY_EXT[ext] ?? 'plaintext'
}

export type GitRun = { ok: boolean; code: number; stdout: string; stderr: string }

export class GitBackendError extends Error {
  constructor(public readonly code: 'invalid_argument' | 'not_found' | 'forbidden' | 'busy' | 'destructive_confirmation_required' | 'mtime_conflict' | 'internal', message: string, public readonly stderr?: string) {
    super(message)
    this.name = 'GitBackendError'
  }
}

export const isSensitiveRel = (rel: string): boolean => {
  const segs = rel.replace(/\\/g, '/').toLowerCase().split('/')
  const base = segs[segs.length - 1] ?? ''
  if (segs.some((s) => ['.ssh', '.gnupg', '.aws', '.kube'].includes(s))) return true
  // Same rule as lares-node security.IsSensitivePath: the object store and repo config never leave the host.
  if (segs.some((s, i) => s === '.git' && (segs[i + 1] === 'objects' || segs[i + 1] === 'config'))) return true
  if (base === '.env' || (base.startsWith('.env.') && !['.env.example', '.env.sample', '.env.template'].includes(base))) return true
  if (['.netrc', '.npmrc', '.pypirc', '.git-credentials', 'credentials.json', 'auth.json'].includes(base)) return true
  if (/\.(pem|key|p12|pfx|jks|kdbx)$/.test(base)) return true
  if (/^id_(rsa|ed25519|ecdsa|dsa)$/.test(base)) return true
  return false
}

/** True only for project `.env*` secrets: the one sensitive class an authenticated Owner may still read (masked in the UI). */
export const isOwnerEnvRel = (rel: string): boolean => {
  const base = rel.replace(/\\/g, '/').toLowerCase().split('/').pop() ?? ''
  return base === '.env' || (base.startsWith('.env.') && !['.env.example', '.env.sample', '.env.template'].includes(base))
}

export const HARD_DENIED_PREFIXES = ['/proc', '/sys', '/dev', '/run', '/boot', '/System/Library', '/private/var/db']
export const HARD_DENIED_FILES = ['/etc/shadow', '/etc/sudoers', '/etc/gshadow']
/** True for kernel/system paths and credential files that never resolve, on either the literal or the symlink-resolved path (macOS `/etc` -> `/private/etc`). */
export const isHardDeniedAbs = (p: string): boolean => p.includes('\0') || p.split('/').includes('..')
  || HARD_DENIED_PREFIXES.some((x) => p === x || p.startsWith(x + '/'))
  || HARD_DENIED_FILES.some((x) => p === x || p === x.replace(/^\/etc\//, '/private/etc/') || p === x.replace(/^\/etc\//, '/etc/'))

/** Options injection + traversal guard shared by every path/ref argument. */
const safeRef = (ref: string) => {
  if (!ref || ref.startsWith('-') || /[\0\n\r]/.test(ref) || ref.includes('..') || ref.endsWith('.lock')) throw new GitBackendError('invalid_argument', `invalid ref: ${ref}`)
  return ref
}
const safeRel = (p: string) => {
  if (!p || p.startsWith('-') || isAbsolute(p) || p.includes('\0') || p.startsWith('~/') || p === '~') throw new GitBackendError('invalid_argument', `invalid path: ${p}`)
  // Check the RAW segments: resolve() would silently normalise a leading ".." away.
  const rawSegs = p.replace(/\\/g, '/').split('/')
  if (rawSegs.some((s) => s === '..')) throw new GitBackendError('invalid_argument', `path escapes repository: ${p}`)
  const clean = rawSegs.filter((s) => s && s !== '.').join('/')
  if (!clean) throw new GitBackendError('invalid_argument', `invalid path: ${p}`)
  return clean
}

export class LocalGitFsBackend {
  constructor(private readonly opts: { cwd?: string; gitTimeoutMs?: number } = {}) {}

  /** Expands `~` and validates a repo directory; refuses hard-denied locations. */
  resolveRepo(cwd: string | undefined): string {
    const raw = (cwd ?? this.opts.cwd ?? process.cwd()).trim()
    const abs = raw === '~' ? homedir() : raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : resolve(raw)
    if (isHardDeniedAbs(abs)) throw new GitBackendError('forbidden', 'path is not accessible')
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new GitBackendError('not_found', `directory not found: ${abs}`)
    return abs
  }

  git(cwd: string, args: string[], input?: string): GitRun {
    const res = spawnSync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, input: input ?? undefined, encoding: 'utf8', timeout: this.opts.gitTimeoutMs ?? 120_000, maxBuffer: 64 << 20 })
    return { ok: res.status === 0, code: res.status ?? -1, stdout: res.stdout ?? '', stderr: (res.stderr ?? '').trim() }
  }

  private must(cwd: string, args: string[], input?: string): string {
    const r = this.git(cwd, args, input)
    if (!r.ok) throw new GitBackendError('internal', `git ${args[0]} failed: ${r.stderr || `exit ${r.code}`}`, r.stderr)
    return r.stdout
  }

  isRepo(cwd: string): boolean {
    return this.git(cwd, ['rev-parse', '--git-dir']).ok
  }

  // ---------------------------------------------------------------- changes

  /** Parses `git status --porcelain=v2 -z --branch --untracked-files=all`. */
  changes(cwd?: string): GitChangesSnapshot {
    const dir = this.resolveRepo(cwd)
    if (!this.isRepo(dir)) throw new GitBackendError('invalid_argument', `not a git repository: ${dir}`)
    const out = this.must(dir, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'])
    const toks = out.split('\0')
    const head = this.git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).stdout.trim()
    const branch = this.git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).stdout.trim() || (head ? 'HEAD' : '')
    const root = this.git(dir, ['rev-parse', '--show-toplevel']).stdout.trim() || dir
    const num = (staged: boolean) => {
      const m = new Map<string, { i: number; d: number }>()
      const r = this.git(dir, staged ? ['diff', '--numstat', '-z', '-M', '--cached'] : ['diff', '--numstat', '-z', '-M'])
      for (const rec of r.stdout.split('\0')) {
        const f = rec.split('\t')
        if (f.length < 3 || !/^-?\d+$/.test(f[0]!)) continue
        m.set(f[2]!, { i: Math.max(0, Number(f[0])), d: Math.max(0, Number(f[1])) })
      }
      return m
    }
    const nIdx = num(true), nWt = num(false)
    let ahead = 0, behind = 0
    const staged: GitFileChange[] = [], unstaged: GitFileChange[] = [], conflicted: GitFileChange[] = []
    const mk = (path: string, oldPath: string | undefined, status: GitFileChange['status'], isStaged: boolean, n: { i: number; d: number } | undefined): GitFileChange =>
      ({ path, ...(oldPath ? { old_path: oldPath } : {}), status, staged: isStaged, conflicted: false, insertions: n?.i ?? 0, deletions: n?.d ?? 0, hunks: [] })
    const statusOf = (x: string, y: string, renamed: boolean): GitFileChange['status'] => x === 'A' || y === 'A' ? 'A' : x === 'D' || y === 'D' ? 'D' : renamed ? 'R' : x === 'C' || y === 'C' ? 'C' : 'M'
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]!
      if (!t) continue
      if (t.startsWith('# branch.ab ')) {
        const f = t.slice('# branch.ab '.length).split(/\s+/)
        ahead = Number(f[0]?.replace('+', '')) || 0; behind = Number(f[1]?.replace('-', '')) || 0
        continue
      }
      if (t[0] === '#') continue
      if (t[0] === '?') { unstaged.push(mk(t.slice(2), undefined, '?', false, undefined)); continue }
      if (t[0] === 'u') {
        const f = t.split(' ')
        conflicted.push({ ...(mk(f[10] ?? '', undefined, 'U', true, undefined)), conflicted: true })
        continue
      }
      if (t[0] === '1' || t[0] === '2') {
        const f = t.split(' ')
        const x = f[1]![0]!, y = f[1]![1]!
        const path = t[0] === '2' ? f.slice(9).join(' ') : f.slice(8).join(' ')
        let oldPath: string | undefined
        if (t[0] === '2' && i + 1 < toks.length) { oldPath = toks[++i] }
        const st = statusOf(x, y, Boolean(oldPath))
        if (x !== '.') staged.push(mk(path, oldPath, st, true, nIdx.get(path) ?? nIdx.get(oldPath ?? '')))
        if (y !== '.') unstaged.push(mk(path, oldPath, st, false, nWt.get(path)))
      }
    }
    const sort = (l: GitFileChange[]) => l.sort((a, b) => a.path.localeCompare(b.path))
    sort(staged); sort(unstaged); sort(conflicted)
    return { schema: 'lares.git_changes.v1', repo_root_label: root, branch, head_sha: head, ahead, behind, staged, unstaged, conflicted }
  }

  // ---------------------------------------------------------------- hunks

  /** Parses a unified diff into contract hunks. */
  parseHunks(path: string, patch: string): GitHunkPatch[] {
    const hunks: GitHunkPatch[] = []
    let cur: GitHunkPatch | undefined
    const lines = patch.split('\n')
    for (let li = 0; li < lines.length; li++) {
      const l = lines[li]!
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l)
      if (m) {
        cur = { hunk_id: `${path}@${li}`, header: l, old_start: Number(m[1]), old_count: m[2] === undefined ? 1 : Number(m[2]), new_start: Number(m[3]), new_count: m[4] === undefined ? 1 : Number(m[4]), patch_text: '', lines: [] }
        hunks.push(cur)
        continue
      }
      if (!cur) continue
      if (l.startsWith('\\ No newline')) { cur.patch_text += l + '\n'; continue }
      if (l === '' && li === lines.length - 1) break
      const c = l[0]
      if (c !== ' ' && c !== '+' && c !== '-') continue
      cur.lines.push({ kind: c === ' ' ? 'context' : c === '+' ? 'add' : 'del', text: l.slice(1) })
      cur.patch_text += l + '\n'
    }
    for (const h of hunks) {
      let old = h.old_count === 0 ? h.old_start - 1 : h.old_start, nw = h.new_count === 0 ? h.new_start - 1 : h.new_start
      for (const l of h.lines) {
        if (l.kind === 'context') { l.old_line = old++; l.new_line = nw++ }
        else if (l.kind === 'add') l.new_line = nw++
        else l.old_line = old++
      }
    }
    return hunks
  }

  fileHunks(path: string, staged: boolean, cwd?: string): GitHunkPatch[] {
    const dir = this.resolveRepo(cwd)
    const rel = safeRel(path)
    const untracked = this.git(dir, ['ls-files', '--others', '--exclude-standard', '--', rel]).stdout.trim() !== ''
    const args = untracked && !staged ? ['diff', '--no-color', '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', rel] : ['diff', '--no-color', '--no-ext-diff', '--unified=3', ...(staged ? ['--cached'] : []), '--', rel]
    const r = this.git(dir, args)
    if (!r.ok && !untracked) throw new GitBackendError('internal', `git diff failed: ${r.stderr}`)
    return this.parseHunks(rel, r.stdout)
  }

  // ---------------------------------------------------------------- index mutations

  stageFile(path: string, cwd?: string): void { const rel = safeRel(path); this.must(this.resolveRepo(cwd), ['add', '--', rel]) }
  unstageFile(path: string, cwd?: string): void {
    const dir = this.resolveRepo(cwd)
    const rel = safeRel(path)
    if (!this.git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).ok) this.must(dir, ['rm', '--cached', '-q', '--', rel])
    else this.must(dir, ['restore', '--staged', '--', rel])
  }

  private applyHunks(path: string, hunkId: string, staged: boolean, reverse: boolean, cwd?: string): void {
    const dir = this.resolveRepo(cwd)
    const rel = safeRel(path)
    if (!hunkId) throw new GitBackendError('invalid_argument', 'hunk_id is required')
    const hunks = this.fileHunks(rel, staged, dir)
    let chosen = hunks.filter((h) => h.hunk_id === hunkId || h.header === hunkId)
    if (!chosen.length && reverse && staged) chosen = this.fileHunks(rel, false, dir).filter((h) => h.hunk_id === hunkId || h.header === hunkId)
    if (!chosen.length) throw new GitBackendError('not_found', `hunk not found: ${hunkId}`)
    const untracked = this.git(dir, ['ls-files', '--others', '--exclude-standard', '--', rel]).stdout.trim() !== ''
    const hdr = this.git(dir, untracked && !staged ? ['diff', '--no-color', '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', rel] : ['diff', '--no-color', '--no-ext-diff', '--unified=0', ...(staged ? ['--cached'] : []), '--', rel]).stdout
    const header = hdr.split('\n').slice(0, hdr.split('\n').findIndex((l) => l.startsWith('@@'))).join('\n') + '\n'
    const patch = header + chosen.map((h) => h.header + '\n' + h.patch_text).join('')
    this.must(dir, ['apply', '--cached', '--recount', '--whitespace=nowarn', ...(reverse ? ['--reverse'] : [])], patch)
  }
  stageHunk(path: string, hunkId: string, cwd?: string): void { this.applyHunks(path, hunkId, false, false, cwd) }
  unstageHunk(path: string, hunkId: string, cwd?: string): void { this.applyHunks(path, hunkId, true, true, cwd) }

  commit(message: string, amend: boolean, cwd?: string): { sha: string } {
    const dir = this.resolveRepo(cwd)
    const msg = String(message ?? '').trim()
    if (!msg) throw new GitBackendError('invalid_argument', 'commit message is required')
    if (amend && !this.git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).ok) throw new GitBackendError('invalid_argument', 'cannot amend: repository has no commits')
    this.must(dir, ['commit', '-q', '--no-verify', '-m', msg, ...(amend ? ['--amend'] : [])])
    return { sha: this.must(dir, ['rev-parse', 'HEAD']).trim() }
  }

  // ---------------------------------------------------------------- graph / branches / stashes

  graph(limit: number, cwd?: string): GitCommitGraphNode[] {
    const dir = this.resolveRepo(cwd)
    const n = Math.min(Math.max(Math.trunc(limit) || 200, 1), 2000)
    if (!this.git(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']).ok) return []
    const out = this.must(dir, ['log', '-n', String(n), '--date-order', '--format=%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s', '--'])
    const laneOf = new Map<string, number>()
    const free = (used: Map<string, number>) => { const taken = new Set(used.values()); let l = 0; while (taken.has(l)) l++; return l }
    const nodes: GitCommitGraphNode[] = []
    for (const line of out.split('\n')) {
      if (!line) continue
      const f = line.split('\x1f')
      if (f.length < 7) continue
      const parents = f[2]!.trim() ? f[2]!.trim().split(/\s+/) : []
      const refs = f[5]!.split(',').map((s) => s.trim()).filter((s) => s && s !== 'HEAD')
      let lane = laneOf.get(f[0]!)
      if (lane === undefined) lane = free(laneOf)
      laneOf.delete(f[0]!)
      parents.forEach((p, pi) => { if (!laneOf.has(p)) laneOf.set(p, pi === 0 ? lane : free(laneOf)) })
      nodes.push({ sha: f[0]!, short_sha: f[1]!, parents, lane, refs, subject: f[6] ?? '', author: f[3] ?? '', authored_at: f[4] ?? '' })
    }
    return nodes
  }

  branches(cwd?: string): GitBranchItem[] {
    const dir = this.resolveRepo(cwd)
    const out = this.must(dir, ['for-each-ref', '--format=%(refname:short)%1f%(refname)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(worktreepath)', 'refs/heads', 'refs/remotes'])
    const list: GitBranchItem[] = out.split('\n').filter(Boolean).map((l) => {
      const f = l.split('\x1f')
      const track = (f[4] ?? '').replace(/[[\]]/g, '').split(',').map((s) => s.trim())
      const ahead = Number(track.find((s) => s.startsWith('ahead'))?.split(/\s+/)[1]) || 0
      const behind = Number(track.find((s) => s.startsWith('behind'))?.split(/\s+/)[1]) || 0
      return { name: f[0]!, is_current: f[2] === '*', is_remote: (f[1] ?? '').startsWith('refs/remotes/'), ...(f[3] ? { upstream: f[3] } : {}), ahead, behind, ...(f[5] ? { worktree_path: f[5] } : {}) } satisfies GitBranchItem
    })
    const cur = this.git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).stdout.trim()
    if (cur && !list.some((b) => b.is_current)) list.push({ name: cur, is_current: true, is_remote: false, ahead: 0, behind: 0 })
    return list.sort((a, b) => Number(a.is_remote) - Number(b.is_remote) || a.name.localeCompare(b.name))
  }

  createBranch(name: string, startPoint: string | undefined, checkout: boolean, cwd?: string): void {
    const dir = this.resolveRepo(cwd)
    const n = safeRef(name)
    if (!this.git(dir, ['check-ref-format', '--branch', n]).ok) throw new GitBackendError('invalid_argument', `invalid branch name: ${n}`)
    this.must(dir, ['branch', n, ...(startPoint ? [safeRef(startPoint)] : [])])
    if (checkout) this.checkoutBranch(n, false, dir)
  }
  checkoutBranch(name: string, force: boolean, cwd?: string): void {
    this.must(this.resolveRepo(cwd), ['checkout', '-q', ...(force ? ['--force'] : []), safeRef(name)])
  }
  deleteBranch(name: string, force: boolean, cwd?: string): void {
    this.must(this.resolveRepo(cwd), ['branch', force ? '-D' : '-d', '--', safeRef(name)])
  }

  stashes(cwd?: string): GitStashEntry[] {
    const dir = this.resolveRepo(cwd)
    const r = this.git(dir, ['stash', 'list', '--format=%gd%x1f%gs%x1f%ci'])
    if (!r.ok) return []
    return r.stdout.split('\n').filter(Boolean).map((l) => {
      const f = l.split('\x1f')
      const msg = f[1] ?? ''
      const branch = msg.includes(': ') ? msg.slice(0, msg.indexOf(': ')).replace(/^(?:On|WIP on) /, '') : ''
      return { ref: f[0] ?? 'stash@{0}', branch, message: msg, ...(f[2] ? { created_at: f[2].trim() } : {}) } satisfies GitStashEntry
    })
  }
  pushStash(message: string, includeUntracked: boolean, cwd?: string): GitStashEntry {
    const dir = this.resolveRepo(cwd)
    this.must(dir, ['stash', 'push', '-q', ...(includeUntracked ? ['-u'] : []), ...(message ? ['-m', String(message).slice(0, 500)] : [])])
    const list = this.stashes(dir)
    if (!list[0]) throw new GitBackendError('internal', 'stash was not recorded')
    return list[0]
  }
  stashOp(op: 'apply' | 'pop' | 'drop', ref: string | undefined, cwd?: string): void {
    const dir = this.resolveRepo(cwd)
    if (ref && (ref.startsWith('-') || /[\0\n\r]/.test(ref))) throw new GitBackendError('invalid_argument', 'invalid stash ref')
    this.must(dir, ['stash', op, '-q', ...(ref ? [ref] : [])])
  }

  // ---------------------------------------------------------------- sync / merge-tree / worktrees

  sync(action: string, confirmDestructive: boolean, cwd?: string): { result: string } {
    const dir = this.resolveRepo(cwd)
    switch (action) {
      case 'fetch': this.must(dir, ['fetch', '--prune', '--quiet']); return { result: 'fetched' }
      case 'pull': this.must(dir, ['pull', '--ff-only', '--quiet']); return { result: 'pulled' }
      case 'push': this.must(dir, ['push', '--quiet']); return { result: 'pushed' }
      case 'force': case 'force_push':
        if (!confirmDestructive) throw new GitBackendError('destructive_confirmation_required', 'force push is destructive and requires confirm_destructive: true')
        this.must(dir, ['push', '--force-with-lease', '--quiet']); return { result: 'force_pushed' }
      default: throw new GitBackendError('invalid_argument', `unsupported sync action: ${action}`)
    }
  }

  mergeTree(baseRef: string, headRef: string, cwd?: string): GitMergeTreePreview {
    const dir = this.resolveRepo(cwd)
    const base = safeRef(baseRef), head = safeRef(headRef)
    const rev = (r: string) => { const o = this.git(dir, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]).stdout.trim(); if (!o) throw new GitBackendError('not_found', `ref not found: ${r}`); return o }
    const r = this.git(dir, ['merge-tree', '--write-tree', '--name-only', rev(base), rev(head)])
    if (r.code !== 0 && r.code !== 1) {
      // Legacy git (<2.38): three-way merge-tree prints "changed in both" blocks.
      const mb = this.must(dir, ['merge-base', base, head]).trim()
      const legacy = this.must(dir, ['merge-tree', mb, base, head])
      const files = [...new Set(legacy.split('\n').filter((l) => /^\s+(our|their|base)\s/.test(l)).map((l) => l.trim().split(/\s+/).pop()!))]
      return { base_branch: base, source_branch: head, clean: files.length === 0, conflict_files: files }
    }
    const lines = r.stdout.trim().split('\n')
    const conflictFiles: string[] = []
    for (const l of lines.slice(1)) { if (!l.trim()) break; conflictFiles.push(l.trim()) }
    return { base_branch: base, source_branch: head, clean: r.code === 0 && conflictFiles.length === 0, ...(lines[0] ? { tree_sha: lines[0].trim() } : {}), conflict_files: conflictFiles }
  }

  worktrees(cwd?: string): Array<{ path: string; branch?: string; head?: string; detached: boolean; locked: boolean; prunable: boolean; bare: boolean; is_primary: boolean }> {
    const dir = this.resolveRepo(cwd)
    const out = this.must(dir, ['worktree', 'list', '--porcelain'])
    const list: Array<{ path: string; branch?: string; head?: string; detached: boolean; locked: boolean; prunable: boolean; bare: boolean; is_primary: boolean }> = []
    let cur: (typeof list)[number] | undefined
    for (const l of out.split('\n')) {
      if (l.startsWith('worktree ')) { cur = { path: l.slice(9), detached: false, locked: false, prunable: false, bare: false, is_primary: false }; list.push(cur); continue }
      if (!cur) continue
      if (l === 'bare') cur.bare = true
      else if (l === 'detached') cur.detached = true
      else if (l === 'locked' || l.startsWith('locked ')) cur.locked = true
      else if (l === 'prunable') cur.prunable = true
      else if (l.startsWith('branch ')) cur.branch = l.slice(7).replace(/^refs\/heads\//, '')
      else if (l.startsWith('HEAD ')) cur.head = l.slice(5)
      else if (l === '') cur = undefined
    }
    list.forEach((w, i) => { w.is_primary = i === 0 })
    return list
  }
  worktreeAdd(path: string, branch: string, startPoint: string | undefined, cwd?: string) {
    const dir = this.resolveRepo(cwd)
    const abs = resolve(path)
    if (!isAbsolute(path)) throw new GitBackendError('invalid_argument', 'worktree path must be absolute')
    const b = safeRef(branch)
    const exists = this.git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).ok
    this.must(dir, ['worktree', 'add', '-q', ...(exists ? [] : ['-b', b]), abs, ...(startPoint ? [safeRef(startPoint)] : [])])
    // git reports symlink-resolved paths (macOS temp dirs live under /private).
    const real = (p: string) => { try { return realpathSync(p) } catch { return resolve(p) } }
    return this.worktrees(dir).find((w) => real(w.path) === real(abs))
  }
  worktreeRemove(path: string, force: boolean, cwd?: string): void {
    if (!isAbsolute(path)) throw new GitBackendError('invalid_argument', 'worktree path must be absolute')
    const r = this.git(this.resolveRepo(cwd), ['worktree', 'remove', ...(force ? ['--force'] : []), resolve(path)])
    // A refusal from git itself (locked, still dirty, in use) is an honest conflict, not an internal fault.
    if (!r.ok) throw new GitBackendError(/locked|dirty|contains modified|untracked|in use/i.test(r.stderr) ? 'busy' : 'internal', r.stderr || `git worktree remove failed`, r.stderr)
  }

  /** Uncommitted entries in a linked worktree (`git status --porcelain` line count); 0 when the directory is gone. */
  worktreeDirtyCount(path: string): number {
    if (!existsSync(path)) return 0
    const r = this.git(path, ['status', '--porcelain'])
    if (!r.ok) return 0
    return r.stdout.split('\n').filter(Boolean).length
  }

  /** Commits on the worktree branch that are not on `baseRef`; undefined when the base cannot be resolved. */
  worktreeAheadCount(path: string, baseRef: string): number | undefined {
    if (!this.git(path, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]).ok) return undefined
    const r = this.git(path, ['rev-list', '--count', `${baseRef}..HEAD`])
    return r.ok ? Number(r.stdout.trim()) || 0 : undefined
  }

  /** The branch a linked worktree has checked out, from `git worktree list --porcelain`. */
  worktreeBranch(path: string, cwd?: string): string | undefined {
    const real = (p: string) => { try { return realpathSync(p) } catch { return resolve(p) } }
    const target = real(path)
    return this.worktrees(cwd).find((w) => real(w.path) === target)?.branch
  }

  // ---------------------------------------------------------------- IDE tree / file / diff

  /** Directories the IDE tree never descends into (mirrors the web client's explorer expectations). */
  static readonly TREE_SKIP = new Set(['node_modules', '.git', 'dist', 'temp'])

  private walkTree(root: string, dir: string, rel: string, depth: number, cap: { left: number }, out: { truncated: boolean }): IdeTreeEntry[] {
    const entries: IdeTreeEntry[] = []
    let names: string[]
    try { names = readdirSync(dir) } catch { return entries }
    names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const name of names) {
      if (cap.left <= 0) { out.truncated = true; break }
      if (LocalGitFsBackend.TREE_SKIP.has(name)) continue
      const abs = join(dir, name)
      const relPath = rel ? `${rel}/${name}` : name
      let st
      try { st = statSync(abs) } catch { continue } // broken symlink / unreadable
      cap.left--
      if (st.isDirectory()) {
        entries.push({ name, path: relPath, kind: 'directory', ...(depth > 1 ? { children: this.walkTree(root, abs, relPath, depth - 1, cap, out) } : {}) })
      } else if (st.isFile()) {
        entries.push({ name, path: relPath, kind: 'file', size_bytes: st.size, ...(isOwnerEnvRel(relPath) ? { is_sensitive_env: true } : {}) })
      }
    }
    return entries
  }

  /** Clean workspace tree for the IDE explorer; `.env*` leaves are flagged so the UI can mask them. */
  tree(root: string, depth: number): { schema: 'lares.ide_tree.v1'; root: string; depth: number; entries: IdeTreeEntry[]; truncated: boolean } {
    const dir = this.resolveRepo(root)
    const d = Math.min(Math.max(Math.trunc(depth) || 3, 1), 8)
    const cap = { left: 5000 }, out = { truncated: false }
    const entries = this.walkTree(dir, dir, '', d, cap, out)
    return { schema: 'lares.ide_tree.v1', root: rootLabel(dir), depth: d, entries, truncated: out.truncated }
  }

  /**
   * Owner-scoped file read with lares-node `fsx.ResolveSafe` semantics: null bytes, `..` and
   * absolute paths are refused, symlinked targets must stay inside `root`, and hard-denied
   * system paths (`/etc/shadow`, `/proc`, ...) never resolve. Project `.env*` files ARE readable
   * by the authenticated Owner but come back flagged `is_sensitive_env: true` so the UI masks
   * them; private keys, `.ssh/` and credential stores stay blocked.
   */
  readFile(root: string, path: string): IdeFileRead {
    if (typeof path !== 'string' || path.includes('\0')) throw new GitBackendError('invalid_argument', 'path contains a null byte')
    const dir = this.resolveRepo(root)
    const rel = safeRel(path)
    if (isHardDeniedAbs(rel)) throw new GitBackendError('forbidden', 'path is not accessible')
    const realRoot = realpathSync(dir)
    const abs = resolve(realRoot, rel)
    if (isHardDeniedAbs(abs)) throw new GitBackendError('forbidden', 'path is not accessible')
    let realAbs: string
    try { realAbs = realpathSync(abs) } catch { throw new GitBackendError('not_found', 'file not found') }
    if (isHardDeniedAbs(realAbs)) throw new GitBackendError('forbidden', 'path is not accessible')
    const realRel = relative(realRoot, realAbs).split('\\').join('/')
    if (realRel === '..' || realRel.startsWith('../') || isAbsolute(realRel)) throw new GitBackendError('forbidden', 'symlink escapes root')
    const st = statSync(realAbs)
    if (st.isDirectory()) throw new GitBackendError('invalid_argument', 'target is a directory')
    if (st.size > 4 << 20) throw new GitBackendError('invalid_argument', 'file is too large to open')
    const isSensitiveEnv = isOwnerEnvRel(rel) || isOwnerEnvRel(realRel)
    if (!isSensitiveEnv && (isSensitiveRel(rel) || isSensitiveRel(realRel))) throw new GitBackendError('forbidden', 'reading sensitive file is blocked')
    const buf = readFileSync(realAbs)
    if (buf.subarray(0, 8000).includes(0)) throw new GitBackendError('invalid_argument', 'binary files cannot be opened as text')
    return { schema: 'lares.ide_file.v1', path: rel, ...(realRel !== rel ? { resolved_path: realRel } : {}), content: buf.toString('utf8'), language: languageOf(rel), size: st.size, mtime_ms: Math.trunc(st.mtimeMs), is_sensitive_env: isSensitiveEnv }
  }

  /** Hunk-level view of one changed file for the Git & Worktree Studio (`staged=1` reads the index diff). */
  fileDiff(path: string, staged: boolean, cwd?: string): IdeFileDiff {
    const rel = safeRel(path)
    const hunks = this.fileHunks(rel, staged, cwd)
    return { schema: 'lares.ide_diff.v1', path: rel, staged, hunks, patch_text: hunks.map((h) => h.header + '\n' + h.patch_text).join(''), truncated: false }
  }

  // ---------------------------------------------------------------- IDE search

  private walkFiles(root: string, cap: number): string[] {
    const out: string[] = []
    const skip = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.venv', '__pycache__', 'vendor', '.next', '.turbo'])
    const rec = (d: string) => {
      let ents: string[]
      try { ents = readdirSync(d) } catch { return }
      for (const name of ents) {
        const p = join(d, name)
        let st
        try { st = statSync(p) } catch { continue }
        if (st.isDirectory()) { if (!skip.has(name)) rec(p); continue }
        if (st.isFile()) { out.push(relative(root, p).split('\\').join('/')); if (out.length >= cap) return }
      }
    }
    rec(root)
    return out
  }

  search(root: string, query: string, regex: boolean, includeGlob: string | undefined, maxResults: number): { hits: WorkspaceSearchHit[]; engine: 'ripgrep' | 'go'; truncated: boolean } {
    const dir = this.resolveRepo(root)
    const q = String(query ?? '')
    if (!q.trim()) throw new GitBackendError('invalid_argument', 'query is required')
    if (q.includes('\0') || q.length > 500) throw new GitBackendError('invalid_argument', 'query is invalid')
    const max = Math.min(Math.max(Math.trunc(maxResults) || 150, 1), 500)
    let re: RegExp | undefined
    if (regex) { try { re = new RegExp(q) } catch (e) { throw new GitBackendError('invalid_argument', `invalid regex: ${(e as Error).message}`) } }
    if (this.rgAvailable) {
      const args = ['--json', '--no-messages', '--no-config', '--smart-case', '--max-filesize', '2M', '--max-count', String(Math.min(max, 200)), ...(regex ? [] : ['--fixed-strings']), ...['!.git/**', '!node_modules/**', '!dist/**', '!build/**', '!.venv/**'].flatMap((g) => ['--glob', g]), ...(includeGlob ? ['--glob', includeGlob] : []), '--regexp', q, '--', '.']
      const r = spawnSync('rg', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20 })
      if (r.status === 0 || r.status === 1) {
        const hits: WorkspaceSearchHit[] = []
        for (const line of (r.stdout ?? '').split('\n')) {
          if (!line) continue
          let ev: any
          try { ev = JSON.parse(line) } catch { continue }
          if (ev?.type !== 'match') continue
          const p = String(ev.data?.path?.text ?? '').replace(/^\.\//, '')
          if (!p || isSensitiveRel(p) || /\.(png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|woff2?|ttf|mp[34]|mov|sqlite|db)$/i.test(p)) continue
          const text = String(ev.data?.lines?.text ?? '').replace(/\n$/, '')
          const idx = text.toLowerCase().indexOf(q.toLowerCase())
          hits.push({ path: p, line: Number(ev.data?.line_number) || 1, column: idx >= 0 ? Array.from(text.slice(0, idx)).length + 1 : 1, preview: text.trim().slice(0, 240) })
          if (hits.length >= max) break
        }
        return { hits, engine: 'ripgrep', truncated: hits.length >= max }
      }
    }
    // Pure fallback (same semantics as node fsx.searchWithGo).
    const hits: WorkspaceSearchHit[] = []
    let truncated = false
    const globs = includeGlob ? [includeGlob] : []
    const matchGlob = (rel: string) => globs.length === 0 || globs.some((g) => { const gg = g.replace(/^\.\//, ''); return gg.includes('/') ? (gg.startsWith('**/') ? rel.endsWith(gg.slice(3)) || rel.split('/').pop() === gg.slice(3) : rel === gg) : rel.split('/').pop() === gg })
    for (const rel of this.walkFiles(dir, 20000)) {
      if (hits.length >= max) { truncated = true; break }
      if (isSensitiveRel(rel) || !matchGlob(rel)) continue
      let text: string
      try { const st = statSync(join(dir, rel)); if (st.size > 2 << 20) continue; text = readFileSync(join(dir, rel), 'utf8') } catch { continue }
      if (text.includes('\0')) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length && hits.length < max; i++) {
        const l = lines[i]!
        let col = -1
        if (re) { const m = re.exec(l); if (m) col = m.index }
        else col = l.toLowerCase().indexOf(q.toLowerCase())
        if (col < 0) continue
        hits.push({ path: rel, line: i + 1, column: col + 1, preview: l.trim().slice(0, 240) })
      }
    }
    return { hits, engine: 'go', truncated: truncated || hits.length >= max }
  }

  private rgAvailable: boolean | undefined
  private get rg(): boolean { return this.rgAvailable ?? (this.rgAvailable = spawnSync('rg', ['--version'], { encoding: 'utf8' }).status === 0) }

  quickOpen(root: string, query: string, limit: number): QuickOpenEntry[] {
    const dir = this.resolveRepo(root)
    const n = Math.min(Math.max(Math.trunc(limit) || 100, 1), 300)
    const q = query.trim().toLowerCase()
    const gitFiles = this.isRepo(dir) ? this.git(dir, ['ls-files', '--cached', '--others', '--exclude-standard']).stdout.split('\n').map((s) => s.trim()).filter(Boolean) : this.walkFiles(dir, 20000)
    const scored = gitFiles.map((rel) => { const base = rel.split('/').pop()!.toLowerCase(); const score = !q ? 10 : base === q ? 0 : base.startsWith(q) ? 1 : base.includes(q) ? 2 : rel.toLowerCase().includes(q) ? 3 : Infinity; return { rel, score } }).filter((x) => Number.isFinite(x.score))
      .sort((a, b) => a.score - b.score || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel)).slice(0, n)
    return scored.map((x) => { let size = 0; try { size = statSync(join(dir, x.rel)).size } catch {} return { path: x.rel, name: x.rel.split('/').pop()!, machine_ref: 'local', size_bytes: size, is_sensitive_config: isSensitiveRel(x.rel) } satisfies QuickOpenEntry })
  }

  /** Line-based symbol outline for ts/js/go/py/rs/md; secrets and binaries are refused. */
  outline(root: string, path: string): SymbolOutlineNode[] {
    const dir = this.resolveRepo(root)
    const rel = safeRel(path)
    if (isSensitiveRel(rel)) throw new GitBackendError('forbidden', 'outline of sensitive file is blocked')
    const abs = resolve(dir, rel)
    if (!abs.startsWith(resolve(dir))) throw new GitBackendError('forbidden', 'path escapes root')
    let st; try { st = statSync(abs) } catch { throw new GitBackendError('not_found', 'file not found') }
    if (st.isDirectory()) throw new GitBackendError('invalid_argument', 'target is a directory')
    if (st.size > 2 << 20) throw new GitBackendError('invalid_argument', 'file is too large for an outline')
    const text = readFileSync(abs, 'utf8')
    if (text.includes('\0')) throw new GitBackendError('invalid_argument', 'binary files have no outline')
    const ext = rel.toLowerCase().slice(rel.lastIndexOf('.'))
    const rules: Array<[SymbolOutlineNode['kind'], RegExp, number]> = ext === '.go' ? [
      ['struct', /^type\s+([A-Za-z_]\w*)\s+struct\b/, 1], ['interface', /^type\s+([A-Za-z_]\w*)\s+interface\b/, 1], ['type', /^type\s+([A-Za-z_]\w*)\s/, 1],
      ['method', /^func\s+\([^)]*\)\s*([A-Za-z_]\w*)\s*\(/, 1], ['function', /^func\s+([A-Za-z_]\w*)\s*\(/, 1], ['const', /^const\s+([A-Za-z_]\w*)\b/, 1],
    ] : ext === '.py' ? [['class', /^class\s+([A-Za-z_]\w*)/, 1], ['function', /^(?:async\s+)?def\s+([A-Za-z_]\w*)/, 1], ['const', /^([A-Z_][A-Z0-9_]*)\s*=/, 1]]
      : ext === '.rs' ? [['struct', /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, 1], ['interface', /^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/, 1], ['type', /^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/, 1], ['function', /^(?:pub(?:\([^)]*\))?\s+)?fn\s+([A-Za-z_]\w*)/, 1], ['const', /^(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Za-z_]\w*)/, 1]]
      : ext === '.md' ? [['heading', /^(#{1,6})\s+(.+?)\s*$/, 2]]
      : ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs'].includes(ext) ? [
        ['class', /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 1], ['interface', /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, 1], ['type', /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)/, 1],
        ['function', /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 1], ['const', /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, 1],
      ] : []
    const out: SymbolOutlineNode[] = []
    text.split('\n').forEach((raw, i) => {
      const l = raw.trim()
      if (!l || l.startsWith('//')) return
      for (const [kind, re, g] of rules) {
        const m = re.exec(l)
        if (!m) continue
        out.push({ name: m[g]!, kind, line: i + 1, depth: kind === 'heading' ? m[1]!.length - 1 : 0 })
        break
      }
    })
    return out
  }

  /**
   * Owner-scoped file save (contract InlineFileWriteRequest). Only project `.env*` and
   * `~/.ssh/config` may be written through this path, never private keys, and the target
   * must be inside `root` unless it is `~/.ssh/config`. Optimistic mtime is honoured.
   */
  saveFile(root: string, path: string, content: string, expectedMtimeMs: number | undefined): { saved: true; path: string; mtime_ms: number } {
    if (content.includes('\0')) throw new GitBackendError('invalid_argument', 'content contains a null byte')
    const dir = this.resolveRepo(root)
    const abs = isAbsolute(path) ? resolve(path) : resolve(dir, safeRel(path))
    if (isHardDeniedAbs(abs)) throw new GitBackendError('forbidden', 'path is not accessible')
    const rel = relative(dir, abs).split('\\').join('/')
    const base = abs.split('/').pop()!
    const inSsh = abs.startsWith(join(homedir(), '.ssh') + '/') || abs.startsWith(join(homedir(), '.ssh/config'))
    const isOwnerEnv = !rel.startsWith('..') && (base === '.env' || (base.startsWith('.env.') && !['.env.example', '.env.sample', '.env.template'].includes(base)))
    const isSshConfig = inSsh && (base === 'config' || /^config\.[A-Za-z0-9_-]+$/.test(base)) && existsSync(abs)
    if (!isOwnerEnv && !isSshConfig) throw new GitBackendError('forbidden', 'only project .env* files and ~/.ssh/config can be saved here')
    if (/\.(pem|key|p12|pfx)$/.test(base) || /^id_(rsa|ed25519|ecdsa|dsa)$/.test(base)) throw new GitBackendError('forbidden', 'private keys are never writable')
    try { const lst = statSync(abs); if (lst.isDirectory()) throw new GitBackendError('invalid_argument', 'target is a directory'); if (expectedMtimeMs && Math.trunc(lst.mtimeMs) !== expectedMtimeMs) throw new GitBackendError('busy', 'file changed on disk; reload before saving') } catch (e) { if (e instanceof GitBackendError) throw e; if (!isOwnerEnv) throw new GitBackendError('not_found', 'file not found') }
    // Atomic write: temp file in the same directory, then rename.
    const tmp = join(dirname(abs), `.${base}.lares-${process.pid}-${Date.now()}`)
    writeFileSync(tmp, content, { mode: 0o600 })
    renameSync(tmp, abs)
    return { saved: true, path: rel.startsWith('..') ? abs : rel, mtime_ms: Math.trunc(statSync(abs).mtimeMs) }
  }

  /**
   * Studio Markdown document read (`GET /mira/studio/document`). Same ResolveSafe chain as `readFile`
   * (null bytes, `..`, hard-denied system paths, symlink escape, sensitive files) restricted to
   * `.md`/`.mdx`, plus an ATX heading outline that ignores headings inside fenced code blocks.
   */
  readStudioDocument(root: string, path: string): StudioDocument {
    const f = this.readFile(root, path)
    if (!/\.(md|mdx)$/i.test(f.path)) throw new GitBackendError('invalid_argument', 'studio documents must be .md or .mdx files')
    return { path: f.path, raw_markdown: f.content, mtime_ms: f.mtime_ms, headings: studioHeadings(f.content) }
  }

  /**
   * Studio Markdown document write (`POST /mira/studio/document`) with a STRICT optimistic lock:
   * `expected_mtime_ms` is mandatory and must equal the file's current mtime, otherwise the write is
   * refused with `mtime_conflict` (409) so a stale editor never silently overwrites a newer save.
   * Only existing documents inside `root` are writable; nothing is created through this route.
   */
  saveStudioDocument(root: string, path: string, content: string, expectedMtimeMs: number): { path: string; mtime_ms: number } {
    if (content.includes('\0')) throw new GitBackendError('invalid_argument', 'content contains a null byte')
    if (!Number.isInteger(expectedMtimeMs) || expectedMtimeMs < 0) throw new GitBackendError('invalid_argument', 'expected_mtime_ms must be a non-negative integer')
    const dir = this.resolveRepo(root)
    const rel = safeRel(path)
    const abs = resolve(dir, rel)
    if (isHardDeniedAbs(abs)) throw new GitBackendError('forbidden', 'path is not accessible')
    // Re-read through the full safety chain (symlink escape, sensitive files, binary, extension).
    const current = this.readStudioDocument(root, rel)
    if (current.mtime_ms !== expectedMtimeMs) throw new GitBackendError('mtime_conflict', `document changed on disk (mtime ${current.mtime_ms}); reload before saving`)
    const base = abs.split('/').pop()!
    const tmp = join(dirname(abs), `.${base}.lares-${process.pid}-${Date.now()}`)
    writeFileSync(tmp, content, { mode: 0o600 })
    renameSync(tmp, abs)
    return { path: current.path, mtime_ms: Math.trunc(statSync(abs).mtimeMs) }
  }

  /** Workspace media inventory for the Media workbench; file NAMES and sizes only, contents are never read. */
  listMedia(root: string): { schema: 'lares.media_list.v1'; root: string; items: MediaListItem[]; counts: Record<MediaCategory | 'other', number>; truncated: boolean } {
    const dir = this.resolveRepo(root)
    const cap = { left: 5000 }, out = { truncated: false }
    const items: MediaListItem[] = []
    const walk = (d: string, rel: string): void => {
      let names: string[]
      try { names = readdirSync(d) } catch { return }
      for (const name of names) {
        if (cap.left <= 0) { out.truncated = true; return }
        if (LocalGitFsBackend.TREE_SKIP.has(name)) continue
        const abs = join(d, name)
        const relPath = rel ? `${rel}/${name}` : name
        let st
        try { st = statSync(abs) } catch { continue } // broken symlink / unreadable
        if (st.isDirectory()) { walk(abs, relPath); continue }
        if (!st.isFile()) continue
        cap.left--
        const category = mediaCategoryOf(name)
        if (isSensitiveRel(relPath) || isOwnerEnvRel(relPath)) continue
        items.push({ path: relPath, name, category, size_bytes: st.size, mtime_ms: Math.trunc(st.mtimeMs) })
      }
    }
    walk(dir, '')
    const counts = { image: 0, video: 0, audio: 0, pdf: 0, table: 0, svg: 0, html: 0, model3d: 0, other: 0 }
    for (const it of items) counts[it.category]++
    items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return { schema: 'lares.media_list.v1', root: rootLabel(dir), items, counts, truncated: out.truncated }
  }

  /** Reads `~/.ssh/config` (or a project `.env*`) for the owner; hard-denied and other secrets are refused. */
  readOwnerConfig(path: string): { path: string; content: string } {
    const abs = isAbsolute(path) ? resolve(path) : resolve(path)
    if (isHardDeniedAbs(abs)) throw new GitBackendError('forbidden', 'path is not accessible')
    const base = abs.split('/').pop()!
    const sshConfig = abs === join(homedir(), '.ssh', 'config')
    const isEnv = base === '.env' || (base.startsWith('.env.') && !['.env.example', '.env.sample', '.env.template'].includes(base))
    if (!sshConfig && !isEnv) throw new GitBackendError('forbidden', 'only project .env* files and ~/.ssh/config can be read here')
    if (!existsSync(abs)) throw new GitBackendError('not_found', 'file not found')
    const st = statSync(abs)
    if (st.isDirectory() || st.size > 256 << 10) throw new GitBackendError('invalid_argument', 'file is not readable')
    return { path: sshConfig ? '~/.ssh/config' : base, content: readFileSync(abs, 'utf8') }
  }
}
