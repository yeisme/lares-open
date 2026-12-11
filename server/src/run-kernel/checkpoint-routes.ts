import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { CORS_HEADERS } from '../http/responses.js';
import { LoopAndBudgetGuard } from '../runtime/loop-guard.js';
import { recoveryCursor, type RunCheckpoint, type RunCheckpointStore } from './checkpoint.js';

export type CheckpointRouteContext = {
  store: RunCheckpointStore;
  findGuard?: (owner: string, run: string) => LoopAndBudgetGuard | undefined;
  /** Pass the control plane when composing with the existing worktree checkpoint route. */
  control?: Pick<ControlPlane, 'listRunCheckpoints'>;
};
const bad = (message: string) => new ControlPlaneApiError(400, 'invalid_argument', message);
const missing = () => new ControlPlaneApiError(404, 'not_found', 'Run checkpoint not found.');

function metadata(c: RunCheckpoint) {
  return { checkpoint_ref: c.checkpoint_ref, run_ref: c.run_ref, step: c.step, created_at: c.created_at,
    token_usage: c.token_usage, forked_from: c.forked_from };
}

/** Owner is supplied by the authenticated dispatcher. Recovering a cursor never replays tool effects. */
export async function dispatchCheckpointRoutes(request: Request, url: URL, owner: string, ctx: CheckpointRouteContext): Promise<Response | undefined> {
  const match = /^[/]v1[/]runs[/]([^/]+)[/](checkpoints|resume|fork|guard-status)$/.exec(url.pathname);
  if (!match) return undefined;
  const action = match[2];
  // The outer dispatcher validates the run and handles snapshot writes plus the optional Git hook.
  if (action === 'checkpoints' && request.method !== 'GET') return undefined;
  if (request.method !== (action === 'checkpoints' || action === 'guard-status' ? 'GET' : 'POST')) {
    throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported checkpoint method.');
  }
  let run: string;
  try { run = decodeURIComponent(match[1]); } catch { throw bad('Invalid run identifier.'); }
  if (!owner.trim()) throw new ControlPlaneApiError(401, 'unauthorized', 'An authenticated owner is required.');
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { ...CORS_HEADERS, 'cache-control': 'no-store' } });
  if (action === 'checkpoints') {
    const step_checkpoints = (await ctx.store.list(owner, run)).map(metadata);
    let legacy;
    try { legacy = ctx.control?.listRunCheckpoints(owner, run); } catch (error) {
      if (!step_checkpoints.length || !(error instanceof ControlPlaneApiError) || error.status !== 404) throw error;
    }
    if (!legacy && !step_checkpoints.length) throw missing();
    return json({ ...(legacy ?? { run_ref: run, worktree_ref: null, checkpoints: [] }), step_checkpoints });
  }
  if (action === 'fork') {
    const input = await request.json().catch(() => { throw bad('Expected a JSON object with checkpoint_ref.'); });
    if (typeof input?.checkpoint_ref !== 'string' || !input.checkpoint_ref.trim()) throw bad('checkpoint_ref is required.');
    const key = request.headers.get('idempotency-key')?.trim();
    if (key === '') throw bad('Idempotency-Key cannot be empty.');
    const child = await ctx.store.forkFromCheckpoint(owner, run, input.checkpoint_ref, key ?? undefined);
    if (!child) throw missing();
    return json({ run_ref: child.run_ref, ...recoveryCursor(child), checkpoint: metadata(child) }, 201);
  }
  const live = ctx.findGuard?.(owner, run);
  if (action === 'guard-status' && live) return json({ run_ref: run, ...live.status() });
  const cursor = await ctx.store.resumeFromLatest(owner, run);
  if (!cursor) throw missing();
  const saved = cursor.checkpoint.guard_state;
  const guard = live?.status() ?? (saved && LoopAndBudgetGuard.restore(saved).status());
  if (action === 'guard-status') return json({ run_ref: run, ...(guard ?? { status: 'unknown' }) });
  return json({ ...cursor, guard_status: guard ?? { status: 'unknown' } }, cursor.reconcile_required ? 409 : 200);
}
