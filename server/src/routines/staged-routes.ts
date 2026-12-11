import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { stagedFor } from './orchestrator.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });
const decode = (s: string | undefined) => decodeURIComponent(s ?? '');

const TEAM_LIST = /^\/v1\/agent-teams\/([^/]+)\/staged-runs$/;
const STAGED = /^\/v1\/staged-runs\/([^/]+)(?:\/(cancel)|\/stages\/([^/]+)\/(gate|retry))?$/;

/**
 * Staged playbook run endpoints (lares.staged_run.v1). Lists are `{ items, total }`.
 * GET /v1/agent-teams/:ref/staged-runs, GET /v1/staged-runs/:ref, POST /v1/staged-runs/:ref/cancel,
 * POST /v1/staged-runs/:ref/stages/:stage/(gate|retry).
 */
export async function dispatchStagedRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  const m = request.method;
  const team = TEAM_LIST.exec(p);
  const one = team ? null : STAGED.exec(p);
  if (!team && !one) return undefined;
  const svc = stagedFor(control);
  svc.assertEnabled();
  const notAllowed = () => new ControlPlaneApiError(405, 'method_not_allowed', `${m} ${p} is not supported.`);
  const body = async (): Promise<Record<string, unknown>> => {
    const raw = await request.text();
    if (!raw.trim()) return {};
    let v: unknown;
    try { v = JSON.parse(raw); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.'); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
    return v as Record<string, unknown>;
  };
  if (team) {
    if (m !== 'GET') throw notAllowed();
    return json(svc.list(owner, decode(team[1])));
  }
  const ref = decode(one![1]);
  if (!one![2] && !one![3]) {
    if (m !== 'GET') throw notAllowed();
    return json(svc.get(owner, ref));
  }
  if (m !== 'POST') throw notAllowed();
  if (one![2] === 'cancel') return json(await svc.cancel(owner, ref));
  const stage = decode(one![3]);
  if (one![4] === 'gate') return json(await svc.gate(owner, ref, stage, await body()));
  return json(await svc.retry(owner, ref, stage, request.headers.get('idempotency-key') ?? undefined));
}
