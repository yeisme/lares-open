import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { budgetsFor } from './budgets.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });
const BUDGET = /^\/v1\/budgets\/([^/]+)\/([^/]+?)(?:\/(resume))?$/;

/**
 * Run budgets (lares.run_budget.v1).
 *   GET    /v1/budgets/:kind/:ref         -> RunBudgetStatus | 404 not_found (no budget set)
 *   PUT    /v1/budgets/:kind/:ref         RunBudgetInput (absent keeps, null clears a dimension) -> RunBudgetStatus
 *   DELETE /v1/budgets/:kind/:ref         -> { scope, deleted }   (idempotent)
 *   POST   /v1/budgets/:kind/:ref/resume  -> RunBudgetStatus
 * `:kind` is `bot` or `team`.
 */
export async function dispatchBudgetRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const m = BUDGET.exec(url.pathname);
  if (!m) return undefined;
  const kind = decodeURIComponent(m[1]!);
  const ref = decodeURIComponent(m[2]!);
  const sub = m[3];
  const svc = budgetsFor(control);
  const notAllowed = () => new ControlPlaneApiError(405, 'method_not_allowed', `${request.method} ${url.pathname} is not supported.`);
  const body = async (): Promise<Record<string, unknown>> => {
    const raw = await request.text();
    if (!raw.trim()) return {};
    let v: unknown;
    try { v = JSON.parse(raw); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.'); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
    return v as Record<string, unknown>;
  };
  if (sub === 'resume') {
    if (request.method !== 'POST') throw notAllowed();
    return json(svc.resume(owner, kind, ref));
  }
  if (request.method === 'GET') return json(svc.get(owner, kind, ref));
  if (request.method === 'PUT') return json(svc.put(owner, kind, ref, await body()));
  if (request.method === 'DELETE') return json(svc.remove(owner, kind, ref));
  throw notAllowed();
}
