/**
 * Mira Studio v7 HTTP routes (server/src/routes/mira-v7-routes.ts).
 *
 * Serves the frozen contracts under BOTH the canonical `/v1/...` prefix and the
 * `/api/v1/...` alias the web client uses:
 *
 *   GET  /quota/agents                      7-agent pure native quota (NativeAgentQuotaSnapshot)
 *   GET  /git/changes | /graph | /branches | /stashes | /worktrees | /hunks | /merge-tree-info
 *   POST /git/stage | /unstage | /commit | /sync | /merge-tree | /branches | /stashes | /checkout | /worktrees
 *   GET  /ide/search | /quick-open | /outline     POST /ide/file-save
 *   GET  /mira/studio/document                Markdown read + ATX heading outline (mtime is the lock token)
 *   POST /mira/studio/document                strict expected_mtime_ms optimistic lock; 409 mtime_conflict
 *   GET  /mira/media/list                     workspace media by category (image/video/audio/pdf/table/svg/html/model3d/other)
 *   POST /mira/btw | /subagents | /swarm/validate | /handoff | /rewind     GET /mira/subagents
 *   GET  /mira/devices/ssh-hosts            POST /mira/devices/wake | /mira/devices/remote-desktop
 *   GET  /mira/sessions                      live local Herdr agents, attention-sorted
 *   GET  /mira/sessions/:id/transcript       folded steps + 1-Tap prompt cards (herdr-transcript-parser)
 *   POST /mira/sessions/:id/reply            1-tap choice (send-keys) or text (agent prompt)
 *
 * Git/IDE operations execute REAL git/ripgrep through LocalGitFsBackend (same rules as
 * lares-node) when the request names a local `cwd`/`root`; there is no mock fallback.
 * Mutations require a writable control plane. Destructive git actions demand
 * `confirm_destructive: true` and are rejected with a structured error otherwise.
 */
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { GitDangerousActionConfirmSchema, GitWorktreeOverviewSchema, type GitDangerousActionConfirm, type GitWorktreeOverview } from '../../../packages/contracts/src/git-management.js';
import { InlineFileWriteRequestSchema, WorkspaceSearchQuerySchema } from '../../../packages/contracts/src/ide-workbench.js';
import { BtwEphemeralRequestSchema, RemoteMachineWakeRequestSchema, type NativeAgentQuotaSnapshot } from '../../../packages/contracts/src/mira-orchestration.js';
import { LocalGitFsBackend, GitBackendError, isOwnerEnvRel, languageOf, rootLabel } from './local-git-fs-backend.js';
import type { StudioDocument } from './local-git-fs-backend.js';
import { MediaCategorySchema } from '../../../packages/contracts/src/richtext-and-media.js';
import type { WorktreeLease, CheckpointItem } from '../runtime/worktree.js';
import { discoverSessions, readTranscript, replyToSession, HerdrAdapterError, isPaneId, defaultHerdrRunner, type HerdrRunner, type MiraReplyRequest } from '../fleet/herdr-live-adapter.js';
import { projectNativeAgentQuota, quotaIntervalMs } from '../fleet/quota.js';
import { parseSshConfig, connectableHosts } from '../fleet/ssh-config-parser.js';
import { buildWolMagicPacket, dispatchWake, formatMacAddress, parseMacAddress } from '../fleet/device-wake.js';
import { validateRemoteDesktopTunnel } from '../fleet/remote-desktop-tunnel.js';
import { runBtw, promoteToSubagent, snapshotContext, normalizeBtwQuestion, fallbackBtwAnswer, type BtwContextSnapshot } from '../runtime/btw-ephemeral.js';
import { subagentManager, SubagentManager, MAX_SUBAGENT_DEPTH, SUBAGENT_RUNTIMES } from '../runtime/subagent-manager.js';
import { launchNativeSwarm, validateSwarmRuntime } from '../runtime/exclusive-swarm-bridge.js';
import { packageHandoff, rewindToFork, redactHandoffSecrets, type HandoffSource } from '../runtime/handoff-and-rewind.js';

const PREFIXES = ['/v1/', '/api/v1/'] as const
/** Frozen contract categories plus the `other` bucket every uncategorised file falls into. */
const MEDIA_CATEGORIES: readonly string[] = [...MediaCategorySchema.options, 'other']

/** Strips a known API prefix; undefined when the path is not a Mira route. */
function miraPath(pathname: string): string | undefined {
  for (const p of PREFIXES) if (pathname.startsWith(p)) {
    const rest = pathname.slice(p.length)
    if (/^(quota\/agents|git\/|ide\/|mira\/)/.test(rest)) return rest
  }
  return undefined
}

export const MIRA_ROUTE_PREFIXES = PREFIXES as readonly string[]

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } })
/** 400 for malformed input; `fix_input` tells the caller the request (not the server) must change. */
const bad = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m, false, 'fix_input')

async function body(req: Request): Promise<Record<string, unknown>> {
  const v: unknown = await req.json().catch(() => ({}))
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}
function str(v: unknown, name: string): string
function str(v: unknown, name: string, required: false): string | undefined
function str(v: unknown, name: string, required = true): string | undefined {
  if (v === undefined || v === null || v === '') { if (required) throw bad(`${name} is required.`); return undefined }
  if (typeof v !== 'string') throw bad(`${name} must be a string.`)
  return v
}
/** Querystring/JSON boolean: true | 'true' | '1' | 1 (false for everything else). */
const bool = (v: unknown): boolean => v === true || v === 'true' || v === 1 || v === '1'
const int = (v: unknown, name: string, def: number): number => {
  if (v === undefined || v === null || v === '') return def
  const n = Number(v)
  if (!Number.isFinite(n)) throw bad(`${name} must be a number.`)
  return Math.trunc(n)
}

/** Maps backend errors to the API error envelope; never leaks git stderr for 4xx. */
function mapErr(e: unknown): ControlPlaneApiError {
  if (e instanceof ControlPlaneApiError) return e
  if (e instanceof GitBackendError) {
    const status = e.code === 'not_found' ? 404 : e.code === 'forbidden' ? 403 : e.code === 'busy' || e.code === 'mtime_conflict' ? 409 : e.code === 'destructive_confirmation_required' ? 409 : e.code === 'internal' ? 500 : 400
    const recovery = e.code === 'mtime_conflict' ? 'reload_document_then_resave'
      : e.code === 'busy' ? 'refresh_then_retry'
      : e.code === 'destructive_confirmation_required' ? 'pass_confirm_destructive_true'
      : e.code === 'forbidden' ? 'choose_workspace_path'
      : e.code === 'not_found' ? 'check_path_or_create_first'
      : e.code === 'internal' ? 'inspect_status'
      : 'fix_input'
    return new ControlPlaneApiError(status, e.code, e.message, false, recovery, undefined, e.stderr ? { stderr: e.stderr.slice(0, 500) } : undefined)
  }
  if (e instanceof HerdrAdapterError) {
    const status = e.code === 'not_found' ? 404 : e.code === 'prompt_not_open' || e.code === 'agent_blocked' ? 409 : e.code === 'send_failed' ? 502 : e.code === 'internal' ? 503 : 400
    return new ControlPlaneApiError(status, e.code, e.message, e.code === 'send_failed' || e.code === 'internal', e.code === 'prompt_not_open' ? 'refresh_transcript_then_choose' : e.code === 'agent_blocked' ? 'send_choice_instead' : 'inspect_status', undefined, e.herdr_code ? { herdr_code: e.herdr_code } : undefined)
  }
  if ((e as { code?: string })?.code === 'SUBAGENT_DEPTH_EXCEEDED') return new ControlPlaneApiError(400, 'SUBAGENT_DEPTH_EXCEEDED', (e as Error).message, false, 'reduce_depth', undefined, { max_depth: MAX_SUBAGENT_DEPTH })
  if ((e as { code?: string })?.code === 'SUBAGENT_LIMIT_REACHED') return new ControlPlaneApiError(429, 'SUBAGENT_LIMIT_REACHED', (e as Error).message, true, 'wait_for_slot')
  if ((e as { code?: string })?.code === 'SUBAGENT_NOT_FOUND') return new ControlPlaneApiError(404, 'SUBAGENT_NOT_FOUND', (e as Error).message)
  if ((e as { code?: string })?.code === 'SUBAGENT_STATE_INVALID') return new ControlPlaneApiError(409, 'SUBAGENT_STATE_INVALID', (e as Error).message, false, 'refresh_subagent_then_retry', undefined, { state: (e as { state?: string }).state })
  const msg = (e as Error)?.message ?? String(e)
  if (/requires confirm_destructive/.test(msg)) return new ControlPlaneApiError(409, 'destructive_confirmation_required', msg, false, 'pass_confirm_destructive_true')
  // Contract validation (zod) and other argument errors: tell the caller what to fix.
  const issues = (e as { issues?: unknown[] })?.issues
  return new ControlPlaneApiError(400, 'invalid_argument', msg, false, 'fix_input', undefined, Array.isArray(issues) ? { issues } : undefined)
}

/** Write guard that turns every failure into an actionable envelope (503 kill-switch already carries its own recovery). */
function assertWrite(control: ControlPlane) {
  try { control.assertWritable() } catch (e) {
    if (e instanceof ControlPlaneApiError && e.status === 503) throw new ControlPlaneApiError(e.status, e.code, e.message, true, 'inspect_kill_switches_then_retry', e.correlation_id, e.details)
    throw e
  }
}

let backendInstance: LocalGitFsBackend | undefined
const backend = () => (backendInstance ??= new LocalGitFsBackend())
let managerInstance: SubagentManager | undefined
const manager = () => (managerInstance ??= subagentManager())
/** Workspace root: `root` (preferred) or `cwd` query parameter. */
const rootOf = (url: URL): string => str(url.searchParams.get('root'), 'root', false) ?? str(url.searchParams.get('cwd'), 'cwd')

export async function dispatchMiraRoutes(request: Request, url: URL, owner: string, control: ControlPlane, server?: unknown): Promise<Response | undefined> {
  const rest = miraPath(url.pathname)
  if (!rest) return undefined
  const m = request.method.toUpperCase()
  const b = backend()
  try {
    // ------------------------------------------------------------------ quota
    if (m === 'GET' && rest === 'quota/agents') {
      return json(await agentQuota(control, owner))
    }

    // ------------------------------------------------------------- live bootstrap
    if (m === 'GET' && rest === 'mira/bootstrap') return json(await liveBootstrap(b, control, owner, str(url.searchParams.get('cwd') ?? url.searchParams.get('root'), 'cwd', false)))

    // ------------------------------------------------------------------ git (read)
    if (m === 'GET' && rest === 'git/changes') return json(b.changes(str(url.searchParams.get('cwd'), 'cwd', false)))
    if (m === 'GET' && rest === 'git/graph') return json({ nodes: b.graph(int(url.searchParams.get('limit'), 'limit', 200), str(url.searchParams.get('cwd'), 'cwd', false)) })
    if (m === 'GET' && rest === 'git/branches') return json({ branches: b.branches(str(url.searchParams.get('cwd'), 'cwd', false)) })
    if (m === 'GET' && rest === 'git/stashes') return json({ stashes: b.stashes(str(url.searchParams.get('cwd'), 'cwd', false)) })
    if (m === 'GET' && rest === 'git/worktrees') return json(worktreeOverview(b, control, owner, str(url.searchParams.get('cwd'), 'cwd', false)))
    if (m === 'GET' && rest === 'git/hunks') return json({ hunks: b.fileHunks(str(url.searchParams.get('path'), 'path'), bool(url.searchParams.get('staged')), str(url.searchParams.get('cwd'), 'cwd', false)) })
    if (m === 'GET' && rest === 'git/merge-tree') {
      const preview = b.mergeTree(str(url.searchParams.get('base'), 'base'), str(url.searchParams.get('head'), 'head'), str(url.searchParams.get('cwd'), 'cwd', false))
      return json(preview)
    }

    // ------------------------------------------------------------------ ide (read)
    if (m === 'GET' && rest === 'ide/search') {
      const q = WorkspaceSearchQuerySchema.parse({
        query: str(url.searchParams.get('query'), 'query', false) ?? '',
        regex: bool(url.searchParams.get('regex')),
        case_sensitive: bool(url.searchParams.get('case_sensitive')),
        ...(url.searchParams.get('include_glob') ? { include_glob: url.searchParams.get('include_glob')! } : {}),
        ...(url.searchParams.get('exclude_glob') ? { exclude_glob: url.searchParams.get('exclude_glob')! } : {}),
        max_results: int(url.searchParams.get('max_results'), 'max_results', 150),
      })
      const res = b.search(str(url.searchParams.get('root'), 'root', false) ?? str(url.searchParams.get('cwd'), 'cwd'), q.query, q.regex, q.include_glob, q.max_results)
      return json({ schema: 'lares.workspace_search.v1', query: q.query, ...res })
    }
    if (m === 'GET' && rest === 'ide/quick-open') return json({ entries: b.quickOpen(str(url.searchParams.get('root'), 'root', false) ?? str(url.searchParams.get('cwd'), 'cwd'), str(url.searchParams.get('query'), 'query', false) ?? '', int(url.searchParams.get('limit'), 'limit', 100)) })
    if (m === 'GET' && rest === 'ide/outline') return json({ outline: b.outline(str(url.searchParams.get('root'), 'root', false) ?? str(url.searchParams.get('cwd'), 'cwd'), str(url.searchParams.get('path'), 'path')) })
    if (m === 'GET' && rest === 'ide/tree') return json(b.tree(str(url.searchParams.get('root'), 'root', false) ?? str(url.searchParams.get('cwd'), 'cwd'), int(url.searchParams.get('depth'), 'depth', 3)))
    if (m === 'GET' && rest === 'ide/file') return json(b.readFile(str(url.searchParams.get('root'), 'root', false) ?? str(url.searchParams.get('cwd'), 'cwd'), str(url.searchParams.get('path'), 'path')))
    if (m === 'GET' && rest === 'ide/diff') return json(b.fileDiff(str(url.searchParams.get('path'), 'path'), bool(url.searchParams.get('staged')), str(url.searchParams.get('cwd'), 'cwd', false) ?? str(url.searchParams.get('root'), 'root', false)))

    // -------------------------------------------------------------- studio / media (read)
    if (m === 'GET' && rest === 'mira/studio/document') {
      const doc: StudioDocument = b.readStudioDocument(rootOf(url), str(url.searchParams.get('path'), 'path'))
      return json({ schema: 'lares.studio_document.v1', ...doc }, 200, { 'cache-control': 'no-store' })
    }
    if (m === 'GET' && rest === 'mira/media/list') {
      const category = str(url.searchParams.get('category'), 'category', false)
      if (category && !MEDIA_CATEGORIES.includes(category)) throw bad(`category must be one of ${MEDIA_CATEGORIES.join(', ')}.`)
      const all = b.listMedia(rootOf(url))
      const items = category ? all.items.filter((it) => it.category === category) : all.items
      return json({ ...all, items }, 200, { 'cache-control': 'no-store' })
    }

    // ------------------------------------------------------------------ mira (read)
    if (m === 'GET' && rest === 'mira/subagents') {
      const parent = str(url.searchParams.get('parent_session_id') ?? url.searchParams.get('session_id'), 'parent_session_id')
      if (url.searchParams.get('tree') === '1') return json({ schema: 'lares.subagent_tree.v1', parent_session_id: parent, max_depth: MAX_SUBAGENT_DEPTH, runtimes: SUBAGENT_RUNTIMES, tree: manager().tree(parent) })
      return json({ schema: 'lares.subagents.v1', parent_session_id: parent, max_depth: MAX_SUBAGENT_DEPTH, runtimes: SUBAGENT_RUNTIMES, items: manager().list(parent), load: manager().runtimeLoad() })
    }
    if (m === 'GET' && rest === 'mira/devices/ssh-hosts') {
      const parsed = parseSshConfig(sshConfigText(b))
      return json({ schema: 'lares.ssh_hosts.v1', hosts: connectableHosts(parsed), skipped_directives: parsed.skipped_directives, truncated: parsed.truncated })
    }

    // ------------------------------------------------------------------ Herdr live sessions
    const sessionId = sessionIdOf(rest, m, ['transcript'])
    if (m === 'GET' && rest === 'mira/sessions') return json(await discoverSessions(herdr()))
    if (m === 'GET' && sessionId) {
      const found = await sessionAttention(sessionId)
      if (!found) throw new HerdrAdapterError('not_found', `session not found: ${sessionId}`)
      return json(await readTranscript(herdr(), sessionId, found.attention, { bytes: int(url.searchParams.get('bytes'), 'bytes', 96 * 1024) }))
    }

    const replyId = sessionIdOf(rest, m, ['reply'])
    if (m === 'POST' && replyId) {
      assertWrite(control)
      const found = await sessionAttention(replyId)
      if (!found) throw new HerdrAdapterError('not_found', `session not found: ${replyId}`)
      // The choice guard reads the live transcript so a 1-tap reply only goes to an open prompt.
      const live = await readTranscript(herdr(), replyId, found.attention)
      const req = (await body(request)) as MiraReplyRequest
      const isEsc = req.choice === 'esc' || req.choice === 'escape'
      if (req.choice !== undefined && !isEsc && !Number.isInteger(Number(req.choice))) throw bad('choice must be 1, 2, 3 or esc')
      if (req.text !== undefined && typeof req.text !== 'string') throw bad('text must be a string')
      const r = await replyToSession(herdr(), replyId, { ...(req.choice !== undefined ? { choice: isEsc ? req.choice : Number(req.choice) as never } : {}), ...(typeof req.text === 'string' ? { text: req.text } : {}) }, { awaiting_input: live.awaiting_input, blocked: found.status === 'blocked' })
      return json(r, 200, { 'cache-control': 'no-store' })
    }

    // Everything below mutates state or the repository.
    if (m !== 'POST' && !(m === 'DELETE' && rest === 'git/worktrees')) return undefined

    // ------------------------------------------------------------------ worktree lifecycle
    if (rest === 'git/worktrees' && m === 'DELETE') {
      assertWrite(control)
      const input = { ...(await body(request).catch(() => ({}))), ...Object.fromEntries(url.searchParams) }
      return json(removeWorktree(b, control, owner, input, str(input.cwd, 'cwd', false)), 200, { 'cache-control': 'no-store' })
    }

    // ------------------------------------------------------------------ git (write)
    if (rest === 'git/stage') {
      assertWrite(control)
      const input = await body(request)
      const cwd = str(input.cwd, 'cwd', false)
      if (typeof input.hunk_id === 'string') b.stageHunk(str(input.path, 'path'), input.hunk_id, cwd)
      else b.stageFile(str(input.path, 'path'), cwd)
      return json({ staged: true, ...(await changesAfter(b, cwd)) }, 200, { 'cache-control': 'no-store' })
    }
    if (rest === 'git/unstage') {
      assertWrite(control)
      const input = await body(request)
      const cwd = str(input.cwd, 'cwd', false)
      if (typeof input.hunk_id === 'string') b.unstageHunk(str(input.path, 'path'), input.hunk_id, cwd)
      else b.unstageFile(str(input.path, 'path'), cwd)
      return json({ unstaged: true, ...(await changesAfter(b, cwd)) })
    }
    if (rest === 'git/commit') {
      assertWrite(control)
      const input = await body(request)
      const r = b.commit(str(input.message, 'message'), bool(input.amend), str(input.cwd, 'cwd', false))
      return json({ ...r, ...(await changesAfter(b, str(input.cwd, 'cwd', false))) }, 201)
    }
    if (rest === 'git/sync') {
      assertWrite(control)
      const input = await body(request)
      const action = str(input.action, 'action')
      const r = b.sync(action, bool(input.confirm_destructive), str(input.cwd, 'cwd', false))
      return json({ ...r, action, ...(await changesAfter(b, str(input.cwd, 'cwd', false))) })
    }
    if (rest === 'git/merge-tree') {
      const input = await body(request)
      return json(b.mergeTree(str(input.base_ref ?? input.base, 'base_ref'), str(input.head_ref ?? input.head, 'head_ref'), str(input.cwd, 'cwd', false)))
    }
    if (rest === 'git/branches') {
      assertWrite(control)
      const input = await body(request)
      const cwd = str(input.cwd, 'cwd', false)
      const action = str(input.action, 'action') as 'create' | 'checkout' | 'delete'
      if (action === 'create') b.createBranch(str(input.name, 'name'), str(input.start_point, 'start_point', false), bool(input.checkout), cwd)
      else if (action === 'checkout') { requireConfirmIfDestructive(input, bool(input.force), 'checkout --force discards local modifications'); b.checkoutBranch(str(input.name, 'name'), bool(input.force), cwd) }
      else if (action === 'delete') { requireConfirmIfDestructive(input, bool(input.force), 'deleting an unmerged branch loses commits'); b.deleteBranch(str(input.name, 'name'), bool(input.force), cwd) }
      else throw bad('action must be create, checkout or delete.')
      return json({ ok: true, action, branches: b.branches(cwd) })
    }
    if (rest === 'git/stashes') {
      assertWrite(control)
      const input = await body(request)
      const cwd = str(input.cwd, 'cwd', false)
      const action = str(input.action, 'action') as 'push' | 'pop' | 'apply' | 'drop'
      if (action === 'push') return json({ ok: true, action, stash: b.pushStash(str(input.message, 'message', false) ?? '', bool(input.include_untracked), cwd), stashes: b.stashes(cwd) }, 201)
      if (action === 'pop' || action === 'apply' || action === 'drop') { b.stashOp(action, str(input.ref, 'ref', false), cwd); return json({ ok: true, action, stashes: b.stashes(cwd) }) }
      throw bad('action must be push, pop, apply or drop.')
    }
    if (rest === 'git/worktrees') {
      assertWrite(control)
      const input = await body(request)
      const cwd = str(input.cwd, 'cwd', false)
      // Clean create is `{ branch, path?, start_point? }`; `{ path }` without a branch (or an explicit action) is the legacy remove form.
      const action = str(input.action, 'action', false) ?? (input.path !== undefined && input.branch === undefined && input.name === undefined ? 'remove' : 'add')
      if (action === 'add') {
        // Clean create: { branch, path?, start_point?, base_branch? } under a safe per-owner directory.
        const w = createWorktree(b, owner, input, cwd)
        return json({ ok: true, action, worktree: w, ...worktreeOverview(b, control, owner, cwd) }, 201, { 'cache-control': 'no-store' })
      }
      if (action === 'remove') { requireConfirmIfDestructive(input, bool(input.force), 'force-removing a dirty worktree discards uncommitted work'); b.worktreeRemove(str(input.path, 'path'), bool(input.force), cwd); return json({ ok: true, action, ...worktreeOverview(b, control, owner, cwd) }) }
      throw bad('action must be add or remove.')
    }

    // ------------------------------------------------------------------ ide (write)
    if (rest === 'ide/file-save') {
      assertWrite(control)
      const raw = await body(request)
      const req = InlineFileWriteRequestSchema.parse({ path: raw.path, content: raw.content, ...(raw.expected_mtime_ms !== undefined ? { expected_mtime_ms: raw.expected_mtime_ms } : {}) })
      const r = backend().saveFile(str(raw.root, 'root', false) ?? str(raw.cwd, 'cwd')!, req.path, req.content, req.expected_mtime_ms)
      return json({ schema: 'lares.inline_file_write.v1', ...r })
    }

    // -------------------------------------------------------------- studio (write)
    if (rest === 'mira/studio/document') {
      assertWrite(control)
      const raw = await body(request)
      if (typeof raw.path !== 'string' || !raw.path) throw bad('path is required.')
      if (typeof raw.raw_markdown !== 'string') throw bad('raw_markdown must be a string.')
      // STRICT optimistic lock: the lock token is mandatory, unlike ide/file-save's optional hint.
      if (raw.expected_mtime_ms === undefined || raw.expected_mtime_ms === null || !Number.isInteger(raw.expected_mtime_ms) || (raw.expected_mtime_ms as number) < 0) throw bad('expected_mtime_ms must be a non-negative integer (GET the document first).')
      const r = b.saveStudioDocument(str(raw.root, 'root', false) ?? str(raw.cwd, 'cwd'), raw.path, raw.raw_markdown, raw.expected_mtime_ms as number)
      return json({ schema: 'lares.studio_document_write.v1', saved: true, ...r }, 200, { 'cache-control': 'no-store' })
    }

    // ------------------------------------------------------------------ mira (write)
    if (rest === 'mira/btw') {
      const raw = await body(request)
      const req = BtwEphemeralRequestSchema.parse({ session_id: raw.session_id, question: normalizeBtwQuestion(raw.question), fast_model: raw.fast_model ?? 'auto_fast', include_context_snapshot: raw.include_context_snapshot ?? true })
      const snapshot = snapshotFromRequest(raw, req.session_id)
      const { response, mutated_main_context } = await runBtw(req, snapshot, { answer: (server as { btwAnswer?: typeof fallbackBtwAnswer } | undefined)?.btwAnswer ?? fallbackBtwAnswer })
      if (bool(raw.promote)) return json({ ...promoteToSubagent(response), response }, 201)
      return json({ ...response, mutated_main_context }, 201)
    }
    if (rest === 'mira/subagents') {
      assertWrite(control)
      const input = await body(request)
      const action = str(input.action, 'action', false) ?? 'spawn'
      const mg = manager()
      switch (action) {
        case 'spawn': return json({ schema: 'lares.subagent.v1', node: mg.spawn({
          parent_session_id: str(input.parent_session_id ?? input.session_id, 'parent_session_id'), owner, depth: int(input.depth, 'depth', 1), role: str(input.role, 'role', false) ?? 'worker',
          runtime: str(input.runtime, 'runtime'), model: str(input.model, 'model', false) ?? 'auto', brief: str(input.brief, 'brief'), workspace_mode: input.workspace_mode as never, worktree_branch: str(input.worktree_branch, 'worktree_branch', false), worktree_ref: str(input.worktree_ref, 'worktree_ref', false),
        }) }, 201)
        case 'steer': case 'message': return json({ schema: 'lares.subagent.v1', node: mg.steer({ id: str(input.id, 'id'), text: str(input.text, 'text') }) })
        case 'rerun': case 'model_swap': { const r = mg.rerunWithModel(str(input.id, 'id'), str(input.model, 'model'), str(input.reason, 'reason', false)); return json({ schema: 'lares.subagent.v1', previous: r.previous, node: r.next }, 201) }
        case 'cancel': return json({ schema: 'lares.subagent.v1', node: mg.cancel(str(input.id, 'id'), str(input.reason, 'reason', false) ?? 'cancelled') })
        case 'complete': return json({ schema: 'lares.subagent.v1', node: mg.complete(str(input.id, 'id'), { summary: str(input.summary, 'summary'), tokens_used: int(input.tokens_used, 'tokens_used', 0), tools_summary: Array.isArray(input.tools_summary) ? (input.tools_summary as string[]) : undefined, worktree_ref: str(input.worktree_ref, 'worktree_ref', false), owner }) })
        case 'fail': return json({ schema: 'lares.subagent.v1', node: mg.fail(str(input.id, 'id'), str(input.reason, 'reason')) })
        case 'needs_you': return json({ schema: 'lares.subagent.v1', node: mg.needsYou(str(input.id, 'id'), str(input.summary, 'summary')) })
        case 'resume': return json({ schema: 'lares.subagent.v1', node: mg.resume(str(input.id, 'id')) })
        default: throw bad(`unknown subagent action: ${action}`)
      }
    }
    if (rest === 'mira/swarm/validate') {
      const input = await body(request)
      const runtime = str(input.runtime, 'runtime')
      // validate = dry-run verdict only; launch = build the board when supported.
      if (input.launch === true) {
        assertWrite(control)
        const res = launchNativeSwarm({ runtime, title: str(input.title, 'title', false) ?? 'Swarm', members: Array.isArray(input.members) ? (input.members as never[]) : [{ name: 'lead', model: str(input.model, 'model', false) ?? 'auto', workspace_mode: 'inherit' }] })
        // A refused launch is a 409 verdict whose top-level shape is frozen; `recovery` is ADDED alongside
        // the existing `error`/`alternative` fields (additive, never a reshaped contract) so every 409
        // from these routes tells the caller what to do next.
        return res.ok ? json({ ...res, validation: validateSwarmRuntime(runtime) }, 201) : json({ ...res, recovery: 'use_subagent_mode', correlation_id: `corr_${crypto.randomUUID().replaceAll('-', '')}` }, 409)
      }
      return json(validateSwarmRuntime(runtime))
    }
    if (rest === 'mira/handoff') {
      assertWrite(control)
      const input = await body(request)
      const pkg = packageHandoff({
        runtime: str(input.from_runtime ?? input.runtime, 'from_runtime') as HandoffSource['runtime'], session_id: str(input.session_id, 'session_id'), model: str(input.model, 'model', false),
        cwd: str(input.cwd, 'cwd', false), branch: str(input.branch, 'branch', false), worktree_ref: str(input.worktree_ref, 'worktree_ref', false), checkpoint_ref: str(input.checkpoint_ref, 'checkpoint_ref', false),
        summary: redactHandoffSecrets(str(input.summary, 'summary')), decisions: arr(input.decisions), open_questions: arr(input.open_questions), files_touched: arr(input.files_touched), commands_run: arr(input.commands_run), diff_summary: str(input.diff_summary, 'diff_summary', false), native_swarm: bool(input.native_swarm),
      }, str(input.to_runtime, 'to_runtime') as HandoffSource['runtime'])
      return json(pkg, 201)
    }
    if (rest === 'mira/rewind') {
      assertWrite(control)
      const input = await body(request)
      const r = rewindToFork(control.worktrees, { owner, run_ref: str(input.run_ref, 'run_ref'), checkpoint_ref: str(input.checkpoint_ref, 'checkpoint_ref'), action: input.action === 'fork' ? 'fork' : 'rewind', fork: input.fork && typeof input.fork === 'object' ? (input.fork as never) : undefined })
      return json({ schema: 'lares.rewind.v1', ...r })
    }

    // ------------------------------------------------------------------ devices
    if (rest === 'mira/devices/wake') {
      const raw = await body(request)
      const req = RemoteMachineWakeRequestSchema.parse({ machine_ref: raw.machine_ref, method: raw.method ?? 'wol', ...(raw.mac_address ? { mac_address: raw.mac_address } : {}), ...(raw.via_relay_machine ? { via_relay_machine: raw.via_relay_machine } : {}), auto_attach_herdr: raw.auto_attach_herdr ?? true })
      const r = await dispatchWake(req)
      return json({ schema: 'lares.remote_wake.v1', ...r }, r.ok ? 200 : r.error === 'unsupported_method' ? 400 : 422)
    }
    if (rest === 'mira/devices/remote-desktop') {
      const raw = await body(request)
      const v = validateRemoteDesktopTunnel({ machine_ref: String(raw.machine_ref ?? ''), protocol: raw.protocol as never, ...(raw.host ? { host: String(raw.host) } : {}), ...(raw.port !== undefined ? { port: Number(raw.port) } : {}), ...(raw.local_port !== undefined ? { local_port: Number(raw.local_port) } : {}) })
      return v.ok ? json({ ok: true, ...v.descriptor }, 201) : json({ schema: 'lares.remote_desktop_tunnel.v1', ok: false, error: v.error, detail: v.detail }, 422)
    }
    if (rest === 'mira/devices/wol-packet') {
      const raw = await body(request)
      const mac = parseMacAddress(str(raw.mac_address, 'mac_address'))
      return json({ mac: formatMacAddress(mac), packet_hex: Buffer.from(buildWolMagicPacket(mac)).toString('hex'), bytes: 102, port: 9 })
    }
    return undefined
  } catch (e) {
    throw mapErr(e)
  }
}

async function changesAfter(b: LocalGitFsBackend, cwd: string | undefined) {
  try { return { changes: b.changes(cwd) } } catch { return {} }
}

// ====================================================================== live bootstrap

export type MiraBootstrapPayload = {
  schema: 'lares.mira_bootstrap.v1'
  generated_at: string
  workspace_root: string
  is_repository: boolean
  git_summary: { branch: string; head_sha: string; ahead: number; behind: number; staged_count: number; unstaged_count: number; untracked_count: number; conflicted_count: number; worktree_count: number } | Record<string, never>
  quota: NativeAgentQuotaSnapshot
  ssh_hosts: ReturnType<typeof connectableHosts>
  subagents: { total_sessions: number; working: number; tree: ReturnType<SubagentManager['tree']> }
  swarm_supported_runtimes: ['agy', 'kimi']
  worktree_leases: number
}

/** Realpath that also handles not-yet-existing paths (new worktree dirs) by resolving the nearest existing ancestor. */
const realPath = (p: string) => {
  const abs = resolve(p)
  let cur = abs, tail = ''
  while (!existsSync(cur)) { const parent = dirname(cur); if (parent === cur) return abs; tail = tail ? join(basename(cur), tail) : basename(cur); cur = parent }
  try { return tail ? join(realpathSync(cur), tail) : realpathSync(cur) } catch { return abs }
}

/** Owner leases bound to a real worktree directory, matched by realpath then by branch label. */
function leaseFor(control: ControlPlane, owner: string, worktreePath: string, branch: string | undefined): WorktreeLease | undefined {
  const target = realPath(worktreePath)
  const mine = [...control.worktrees.leases.values()].filter((l) => l.owner_ref === owner && l.lease_status !== 'pruned')
  return mine.find((l) => l.local_dir && realPath(l.local_dir) === target)
    ?? (branch ? mine.find((l) => l.branch === branch) : undefined)
}

function checkpointStats(control: ControlPlane, worktreeRef: string | undefined): { count: number; latest?: CheckpointItem } {
  if (!worktreeRef) return { count: 0 }
  const mine = [...control.worktrees.checkpoints.values()].filter((c) => c.worktree_ref === worktreeRef).sort((a, b) => a.seq - b.seq)
  return { count: mine.length, ...(mine.at(-1) ? { latest: mine.at(-1)! } : {}) }
}

/** `git worktree list --porcelain` overlaid with the owner's WorktreeLease / `refs/pa/checkpoints/*` metadata. */
function worktreeOverview(b: LocalGitFsBackend, control: ControlPlane, owner: string, cwd: string | undefined) {
  const worktrees = b.worktrees(cwd)
  const overview: GitWorktreeOverview[] = worktrees.map((w) => {
    const lease = leaseFor(control, owner, w.path, w.branch)
    const cps = checkpointStats(control, lease?.worktree_ref)
    const bound = lease?.active_writer_run_ref ? `run ${lease.active_writer_run_ref}` : lease?.readonly_run_refs.length ? `${lease.readonly_run_refs.length} reader(s)` : undefined
    return GitWorktreeOverviewSchema.parse({
      branch: w.branch ?? `(detached @ ${w.head?.slice(0, 7) ?? 'unknown'})`,
      path_label: lease?.worktree_path_label ?? rootLabel(w.path),
      is_primary: w.is_primary,
      lease_status: lease?.lease_status === 'provisioning' ? 'active' : lease?.lease_status ?? 'unmanaged',
      ...(bound ? { bound_agent_label: bound } : {}),
      ahead: lease?.ahead_count ?? 0, behind: lease?.behind_count ?? 0, dirty_count: lease?.dirty_file_count ?? b.worktreeDirtyCount(w.path),
      ...(cps.latest ? { latest_checkpoint_ref: cps.latest.git_ref } : {}),
      checkpoint_count: cps.count,
    })
  })
  return { schema: 'lares.git_worktrees.v1', worktrees, overview, lease_count: overview.filter((o) => o.lease_status !== 'unmanaged').length }
}

/** Default worktree parent: `PA_WORKTREES_DIR` or a per-owner temp dir; never inside the primary checkout. */
function safeWorktreeDir(owner: string, repoDir: string): string {
  const base = process.env.PA_WORKTREES_DIR ? resolve(process.env.PA_WORKTREES_DIR) : join(tmpdir(), 'pa-herdr-worktrees')
  const ownerSegment = owner.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'owner'
  const dir = join(base, ownerSegment, rootLabel(realPath(repoDir)))
  if (dir.startsWith(realPath(repoDir) + '/')) throw new GitBackendError('forbidden', 'worktree directory must live outside the primary checkout')
  return dir
}

/**
 * Creates a linked worktree. `path` is optional: by default it lands under the safe per-owner
 * directory as `<dir>/<branch>`. The branch is created from `start_point` (default HEAD) when it
 * does not exist yet; an existing branch is checked out as-is. Refuses primary-checkout paths.
 */
function createWorktree(b: LocalGitFsBackend, owner: string, input: Record<string, unknown>, cwd: string | undefined) {
  const repoDir = b.resolveRepo(cwd)
  const branch = str(input.branch ?? input.name, 'branch')
  if (branch.includes('..')) throw bad('branch must not contain ".."')
  const startPoint = str(input.start_point ?? input.base_branch ?? input.from, 'start_point', false)
  const explicit = str(input.path, 'path', false)
  const target = explicit ? resolve(explicit) : join(safeWorktreeDir(owner, repoDir), branch.replaceAll('/', '-'))
  // Compare realpath-normalised prefixes: macOS temp dirs live under /private, so a literal compare would miss.
  const realRepo = realPath(repoDir), realTarget = realPath(target)
  if (realTarget === realRepo || realTarget.startsWith(realRepo + '/')) throw new GitBackendError('forbidden', 'worktree path must be outside the primary checkout')
  if (existsSync(target) && readdirSync(target).length > 0) throw new GitBackendError('busy', `target directory is not empty: ${target}`)
  mkdirSync(dirname(target), { recursive: true })
  const w = b.worktreeAdd(target, branch, startPoint, repoDir)
  if (!w) throw new GitBackendError('internal', 'worktree was not recorded by git')
  return { ...w, path_label: rootLabel(target) }
}

/**
 * Removal with the 3-step cleanup gate: (1) an active writer lease blocks (`worktree_busy`),
 * (2) uncommitted files need `confirm_destructive: true` (`worktree_dirty`), (3) commits not on
 * the base branch are never destroyed (`worktree_unmerged`). Matches WorktreeManager.cleanupWorktree.
 */
function removeWorktree(b: LocalGitFsBackend, control: ControlPlane, owner: string, input: Record<string, unknown>, cwd: string | undefined) {
  const repoDir = b.resolveRepo(cwd)
  const list = b.worktrees(repoDir)
  const byPath = str(input.path, 'path', false)
  const byBranch = str(input.branch ?? input.name, 'branch', false)
  const target = byPath ? list.find((w) => realPath(w.path) === realPath(resolve(byPath))) : byBranch ? list.find((w) => w.branch === byBranch) : undefined
  if (!target) throw new GitBackendError('not_found', byPath ? 'worktree not found for path' : 'worktree not found for branch')
  if (target.is_primary) throw new GitBackendError('invalid_argument', 'the primary worktree cannot be removed')
  const lease = leaseFor(control, owner, target.path, target.branch)
  const confirmDestructive = bool(input.confirm_destructive)
  const force = bool(input.force) || confirmDestructive
  // Step 1 is unconditional: a live writer run owns the worktree and no confirmation can override it.
  if (lease?.active_writer_run_ref) throw new GitBackendError('busy', `worktree is leased to active writer run ${lease.active_writer_run_ref}`)
  // Step 2 reads the live tree (the lease's dirty_file_count is a cached projection and may be stale).
  const dirty = b.worktreeDirtyCount(target.path)
  if (lease) lease.dirty_file_count = dirty
  if (dirty > 0 && !confirmDestructive) throw new GitBackendError('destructive_confirmation_required', `worktree_dirty: ${dirty} uncommitted file(s); pass confirm_destructive: true to discard them`)
  const base = str(input.base_branch, 'base_branch', false) ?? lease?.base_branch ?? defaultBaseBranch(b, repoDir, target.branch!)
  const ahead = base ? b.worktreeAheadCount(target.path, base) : undefined
  if (ahead !== undefined && ahead > 0) throw new GitBackendError('destructive_confirmation_required', `worktree_unmerged: ${target.branch} is ${ahead} commit(s) ahead of ${base}; merge or push them before removal`)
  b.worktreeRemove(target.path, force, repoDir)
  if (lease) { lease.lease_status = 'pruned'; lease.dirty_file_count = 0; lease.revision += 1; lease.updated_at = new Date().toISOString() }
  return { removed: { path: target.path, branch: target.branch, ...(lease ? { worktree_ref: lease.worktree_ref } : {}), discarded_dirty_files: dirty }, ...worktreeOverview(b, control, owner, repoDir) }
}

/** Base used for the unmerged check: the branch's upstream, else the repository's default branch. */
function defaultBaseBranch(b: LocalGitFsBackend, repoDir: string, branch: string): string | undefined {
  const upstream = b.branches(repoDir).find((x) => x.name === branch)?.upstream
  if (upstream) return upstream
  const names = new Set(b.branches(repoDir).filter((x) => !x.is_remote).map((x) => x.name))
  for (const candidate of ['main', 'develop', 'master', 'trunk']) if (names.has(candidate) && candidate !== branch) return candidate
  return undefined
}

/**
 * Aggregated Live-Mode overview. Only the basename of the workspace is ever exposed, quota comes
 * from the hub's own 7-agent probe, SSH hosts from `~/.ssh/config`, subagents from the manager.
 */
async function liveBootstrap(b: LocalGitFsBackend, control: ControlPlane, owner: string, cwd: string | undefined): Promise<MiraBootstrapPayload> {
  const dir = b.resolveRepo(cwd)
  let gitSummary: MiraBootstrapPayload['git_summary'] | Record<string, never> = {}
  let worktreeCount = 0
  if (b.isRepo(dir)) {
    try {
      const c = b.changes(dir)
      worktreeCount = b.worktrees(dir).length
      gitSummary = {
        branch: c.branch, head_sha: c.head_sha, ahead: c.ahead, behind: c.behind,
        staged_count: c.staged.length, unstaged_count: c.unstaged.filter((x) => x.status !== '?').length, untracked_count: c.unstaged.filter((x) => x.status === '?').length,
        conflicted_count: c.conflicted.length, worktree_count: worktreeCount,
      }
    } catch (e) { if ((e as GitBackendError).code === 'forbidden') throw e; gitSummary = {} }
  }
  const mg = manager()
  const sessions = mg.sessions()
  const all = sessions.flatMap((s) => mg.list(s))
  return {
    schema: 'lares.mira_bootstrap.v1',
    generated_at: new Date().toISOString(),
    workspace_root: rootLabel(dir),
    is_repository: b.isRepo(dir),
    git_summary: gitSummary,
    quota: await agentQuota(control, owner),
    ssh_hosts: readSshHosts(b),
    subagents: { total_sessions: sessions.length, working: all.filter((n) => n.status === 'working').length, tree: sessions.flatMap((s) => mg.tree(s)) },
    swarm_supported_runtimes: ['agy', 'kimi'],
    worktree_leases: [...control.worktrees.leases.values()].filter((l) => l.owner_ref === owner && l.lease_status !== 'pruned').length,
  }
}

function sshConfigText(b: LocalGitFsBackend): string {
  try { return b.readOwnerConfig(`${process.env.HOME ?? ''}/.ssh/config`).content } catch (e) { if ((e as GitBackendError).code === 'forbidden') throw e; return '' }
}

// ====================================================================== Herdr live sessions

/** Extracts the session id from `/mira/sessions/:id/<suffix>`; the id must be a strict Herdr pane id. */
function sessionIdOf(rest: string, m: string, suffix: string[]): string | undefined {
  const match = /^mira\/sessions\/([^/]+)\/([^/]+)$/.exec(rest)
  if (!match || !suffix.includes(match[2]!)) return undefined
  return isPaneId(match[1]) ? match[1]! : ((): never => { throw bad('invalid session id') })()
}

let herdrRunner: HerdrRunner | undefined
/** Injectable Herdr runner (tests substitute a fake); defaults to the real local CLI. */
export function setHerdrRunner(r: HerdrRunner | undefined) { herdrRunner = r }
const herdr = (): HerdrRunner => herdrRunner ?? defaultHerdrRunner

/** Live attention bucket for a session, or undefined when Herdr does not know the pane. */
async function sessionAttention(sessionId: string): Promise<{ attention: 'needs_you' | 'working' | 'settled'; status: string } | undefined> {
  const d = await discoverSessions(herdr())
  if (!d.available) throw new HerdrAdapterError('internal', d.reason === 'not_installed' ? 'herdr is not installed' : 'herdr is unavailable')
  const s = d.sessions.find((x) => x.id === sessionId)
  return s ? { attention: s.attention, status: s.status } : undefined
}

function readSshHosts(b: LocalGitFsBackend) {
  return connectableHosts(parseSshConfig(sshConfigText(b)))
}

function arr(v: unknown): string[] | undefined { return Array.isArray(v) ? v.map((s) => String(s)) : undefined }

function requireConfirmIfDestructive(input: Record<string, unknown>, force: boolean, what: string) {
  if (force && !bool(input.confirm_destructive)) {
    // The contract's dangerous-action confirmation is accepted as an alternative spelling.
    if (input.confirm && typeof input.confirm === 'object') {
      const parsed = GitDangerousActionConfirmSchema.safeParse(input.confirm)
      if (parsed.success && parsed.data.confirmed_by_owner === true) return
    }
    throw new GitBackendError('destructive_confirmation_required', `${what}; retry with confirm_destructive: true`)
  }
}

function snapshotFromRequest(raw: Record<string, unknown>, sessionId: string): BtwContextSnapshot {
  const s = (raw.context_snapshot ?? raw.snapshot ?? {}) as Record<string, unknown>
  return snapshotContext({
    session_id: sessionId,
    transcript: Array.isArray(s.transcript) ? (s.transcript as never[]) : [],
    files_touched: arr(s.files_touched),
    cwd: typeof s.cwd === 'string' ? s.cwd : undefined,
    branch: typeof s.branch === 'string' ? s.branch : undefined,
    diff_summary: typeof s.diff_summary === 'string' ? s.diff_summary : undefined,
    tokens: s.tokens && typeof s.tokens === 'object' ? (s.tokens as never) : undefined,
  })
}

/**
 * 7-agent pure native quota (GET /quota/agents). Probes the hub process's own view of
 * the local agents — the same signals lares-node's `quota.agents` uses (CLI presence,
 * agent state dirs, the agents' own local usage records). Never prompts, never source
 * text, no external gateway. When a node link is connected the web client may prefer
 * the node's probe; this path guarantees the endpoint always answers honestly.
 */
async function agentQuota(_control: ControlPlane, _owner: string): Promise<NativeAgentQuotaSnapshot> {
  return projectNativeAgentQuota(localNativeQuotaRows(), { machineRef: 'local', generatedAt: new Date().toISOString() })
}

type LocalRuntimeSpec = { runtime: string; display_name: string; clis: string[]; dirs: string[]; supports_swarm: boolean }

const LOCAL_RUNTIMES: LocalRuntimeSpec[] = [
  { runtime: 'agy', display_name: 'Antigravity', clis: ['agy', 'antigravity'], dirs: ['.antigravity', '.agy'], supports_swarm: true },
  { runtime: 'kimi', display_name: 'Kimi Code', clis: ['kimi', 'kimi-code'], dirs: ['.kimi', '.kimi-code'], supports_swarm: true },
  { runtime: 'claude_code', display_name: 'Claude Code', clis: ['claude'], dirs: ['.claude'], supports_swarm: false },
  { runtime: 'codex', display_name: 'Codex', clis: ['codex'], dirs: ['.codex'], supports_swarm: false },
  { runtime: 'gemini', display_name: 'Gemini CLI', clis: ['gemini'], dirs: ['.gemini'], supports_swarm: false },
  { runtime: 'pi', display_name: 'Pi', clis: ['pi'], dirs: ['.pi'], supports_swarm: false },
  { runtime: 'ollama', display_name: 'Ollama', clis: ['ollama'], dirs: ['.ollama'], supports_swarm: false },
]

/** FNV-1a digest prefix; a hostname can contain a person's name so only a hash is shown. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

function cliInstalled(c: string): boolean {
  return spawnSync(c, ['--version'], { encoding: 'utf8', timeout: 2000 }).status === 0 || spawnSync('which', [c], { encoding: 'utf8' }).status === 0
}

type LocalWindow = { kind: string; used_pct: number; resets_at?: string }

/** Reads Claude Code's local OAuth usage snapshot (the only provider with a flat usage file); values are percentages. */
function readClaudeWindows(home: string): LocalWindow[] {
  try {
    const p = join(home, '.claude', 'usage.json')
    if (!existsSync(p)) return []
    const rec = JSON.parse(readFileSync(p, 'utf8')) as { five_hour?: { utilization?: number; resets_at?: unknown }; seven_day?: { utilization?: number; resets_at?: unknown } }
    const out: LocalWindow[] = []
    const push = (kind: string, l: { utilization?: number; resets_at?: unknown } | undefined) => {
      if (!l || typeof l.utilization !== 'number' || l.utilization < 0 || l.utilization > 100) return
      out.push({ kind, used_pct: l.utilization, ...(typeof l.resets_at === 'string' ? { resets_at: l.resets_at } : {}) })
    }
    push('burst_5h', rec.five_hour)
    push('weekly', rec.seven_day)
    return out
  } catch { return [] }
}

/**
 * Local runtime probe memoised for one fleet quota interval: which CLIs/state dirs exist is
 * environment-level state, so a bootstrap or quota poll must not re-spawn 14 `--version`
 * processes on every request. Claude's live usage windows are re-read on every call.
 */
let probeCache: { at: number; configured: boolean[] } | undefined
function configuredRuntimes(home: string): boolean[] {
  const ttl = quotaIntervalMs()
  if (probeCache && Date.now() - probeCache.at < ttl) return probeCache.configured
  const configured = LOCAL_RUNTIMES.map((r) => r.clis.some(cliInstalled) || r.dirs.some((d) => { try { return statSync(join(home, d)).isDirectory() } catch { return false } }))
  probeCache = { at: Date.now(), configured }
  return configured
}

function localNativeQuotaRows(): unknown[] {
  const home = process.env.HOME || homedir()
  const host = fnv1a(hostname())
  const configured = configuredRuntimes(home)
  return LOCAL_RUNTIMES.map((r, i) => {
    const isConfigured = configured[i]!
    const now = Date.now()
    const live = (r.runtime === 'claude_code' ? readClaudeWindows(home) : []).filter((w) => !w.resets_at || Date.parse(w.resets_at) > now)
    const w5 = live.find((w) => w.kind === 'burst_5h')
    const w7 = live.find((w) => w.kind === 'weekly')
    const primary = w5 && (!w7 || w5.used_pct >= w7.used_pct) ? w5 : w7
    return {
      runtime: r.runtime, display_name: r.display_name, machine_ref: 'local', account_label: `${r.runtime}@${host}`,
      status: !isConfigured ? 'unconfigured' : primary ? 'active' : 'idle', supports_swarm: r.supports_swarm,
      ...(w5 ? { window_5h_pct: w5.used_pct } : {}), ...(w7 ? { window_7d_pct: w7.used_pct } : {}), ...(primary?.resets_at ? { reset_at: primary.resets_at } : {}),
      tokens_used: 0, tokens_limit: 0, primary_window_label: r.runtime === 'ollama' ? 'local' : primary?.kind === 'weekly' ? '7d window' : '5h window',
      // Unknown-not-zero: omit the reading entirely when no live window exists so the projector
      // reports `measurement_state: 'unknown'` instead of a fabricated, "measured" 0%.
      ...(primary ? { primary_used_pct: primary.used_pct } : {}),
      secondary_summary: w5 && w7 ? '' : w5 ? '7d window not reported' : w7 ? '5h window not reported' : isConfigured ? 'No live window reported' : 'Not configured on this machine',
      today_tokens: 0, source: isConfigured ? 'local_runtime' : 'native_probe',
    }
  })
}

export type { GitDangerousActionConfirm }
