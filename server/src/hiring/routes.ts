import { HIRING_ORG_ENV_FLAG } from '../../../packages/contracts/src/hiring.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { errorResponse, jsonWithCors } from '../http/responses.js';
import { listRoleTemplates } from './roles.js';
import { hiringFor, type HiringOrgContext } from './service.js';

const CANDIDATE_ROUTE = /^\/v1\/hiring\/candidates\/([^/]+)(?:\/(trial|hire|reject))?$/;
const ORG_BOT_ROUTE = /^\/v1\/org\/bots\/([^/]+)\/(reporting|performance|status)$/;
const ORG_PLAN_ACTION_ROUTE = /^\/v1\/org\/chief-of-staff\/plans\/([^/]+)\/(approve|reject)$/;
const BYOA_PROBE_ROUTE = /^\/v1\/byoa\/adapters\/([^/]+)\/probe$/;

export function isHiringOrgEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[HIRING_ORG_ENV_FLAG]?.trim().toLowerCase();
  return raw !== 'false' && raw !== '0';
}

export function assertHiringOrgEnabled(env: NodeJS.ProcessEnv = process.env): void {
  if (!isHiringOrgEnabled(env)) {
    throw new ControlPlaneApiError(
      503,
      'feature_disabled',
      `Hiring & Org Governance is disabled (set ${HIRING_ORG_ENV_FLAG}=true to enable).`,
    );
  }
}

export interface DispatchHiringRouteOptions {
  env?: NodeJS.ProcessEnv;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

const methodNotAllowed = (method: string, pathname: string) =>
  new ControlPlaneApiError(405, 'method_not_allowed', `${method} ${pathname} is not supported.`);

function resolveContext(target: ControlPlane | HiringOrgContext): HiringOrgContext {
  if ('hiring' in target && 'org' in target && 'byoa' in target) {
    return target;
  }
  return hiringFor(target);
}

/**
 * Owner-scoped HTTP route dispatcher for all `HIRING_API` endpoints:
 * - `/v1/hiring/roles`
 * - `/v1/hiring/candidates`, `/v1/hiring/candidates/:ref`, `/:ref/trial`, `/:ref/hire`, `/:ref/reject`
 * - `/v1/org/chart`, `/v1/org/bots/:ref/reporting`, `/:ref/performance`, `/:ref/status`
 * - `/v1/org/chief-of-staff/plan`, `/v1/org/chief-of-staff/plans/:ref/approve|reject`
 * - `/v1/byoa/adapters`, `/v1/byoa/adapters/:ref/probe`
 *
 * Gated by `LARES_HIRING_ORG_ENABLED` (returns 503 when disabled).
 */
export async function dispatchHiringRoutes(
  request: Request,
  url: URL,
  owner: string,
  target: ControlPlane | HiringOrgContext,
  opts: DispatchHiringRouteOptions = {},
): Promise<Response | undefined> {
  const p = url.pathname;
  const isHiringPath = p === '/v1/hiring' || p.startsWith('/v1/hiring/');
  const isOrgPath = p === '/v1/org' || p.startsWith('/v1/org/');
  const isByoaPath = p === '/v1/byoa' || p.startsWith('/v1/byoa/');
  if (!isHiringPath && !isOrgPath && !isByoaPath) return undefined;

  try {
    assertHiringOrgEnabled(opts.env ?? process.env);
    const ctx = resolveContext(target);
    const m = request.method;

    // ---------------------------------------------------------------- Roles
    if (p === '/v1/hiring/roles') {
      if (m !== 'GET') throw methodNotAllowed(m, p);
      const sourceParam = url.searchParams.get('source');
      const source = sourceParam === 'builtin' || sourceParam === 'community' ? sourceParam : undefined;
      const tag = url.searchParams.get('tag') ?? undefined;
      return jsonWithCors(listRoleTemplates({ source, tag }));
    }

    // ---------------------------------------------------------------- Candidates
    if (p === '/v1/hiring/candidates') {
      if (m === 'GET') {
        return jsonWithCors(ctx.hiring.listCandidates(owner));
      }
      if (m === 'POST') {
        const body = await readJsonObject(request);
        const idemKey = request.headers.get('idempotency-key') ?? undefined;
        const { candidate, replayed } = ctx.hiring.createCandidate(owner, body, idemKey);
        return jsonWithCors(candidate, {
          status: replayed ? 200 : 201,
          headers: replayed ? { 'idempotent-replayed': 'true' } : undefined,
        });
      }
      throw methodNotAllowed(m, p);
    }

    const candMatch = CANDIDATE_ROUTE.exec(p);
    if (candMatch) {
      const ref = decodeURIComponent(candMatch[1]!);
      const sub = candMatch[2];
      if (!sub) {
        if (m === 'GET') return jsonWithCors(ctx.hiring.getCandidate(owner, ref));
        throw methodNotAllowed(m, p);
      }
      if (m !== 'POST') throw methodNotAllowed(m, p);
      if (sub === 'trial') {
        const body = await readJsonObject(request);
        return jsonWithCors(await ctx.hiring.runTrial(owner, ref, body));
      }
      if (sub === 'hire') {
        const body = await readJsonObject(request);
        return jsonWithCors(ctx.hiring.hireCandidate(owner, ref, body));
      }
      if (sub === 'reject') {
        return jsonWithCors(ctx.hiring.rejectCandidate(owner, ref));
      }
    }

    // ---------------------------------------------------------------- Org Governance
    if (p === '/v1/org/chart') {
      if (m !== 'GET') throw methodNotAllowed(m, p);
      return jsonWithCors(ctx.org.getOrgChart(owner));
    }

    const orgBotMatch = ORG_BOT_ROUTE.exec(p);
    if (orgBotMatch) {
      const ref = decodeURIComponent(orgBotMatch[1]!);
      const sub = orgBotMatch[2]!;
      if (sub === 'reporting') {
        if (m !== 'PATCH') throw methodNotAllowed(m, p);
        const body = await readJsonObject(request);
        return jsonWithCors(ctx.org.updateReporting(owner, ref, body));
      }
      if (sub === 'performance') {
        if (m !== 'GET') throw methodNotAllowed(m, p);
        const window_start = url.searchParams.get('window_start') ?? undefined;
        const window_end = url.searchParams.get('window_end') ?? undefined;
        return jsonWithCors(ctx.org.getBotPerformance(owner, ref, { window_start, window_end }));
      }
      if (sub === 'status') {
        if (m !== 'PATCH') throw methodNotAllowed(m, p);
        const body = await readJsonObject(request);
        return jsonWithCors(ctx.hiring.updateEmployeeStatus(owner, ref, body));
      }
    }

    if (p === '/v1/org/chief-of-staff/plan') {
      if (m !== 'POST') throw methodNotAllowed(m, p);
      const body = await readJsonObject(request);
      return jsonWithCors(ctx.org.createChiefOfStaffPlan(owner, body), { status: 201 });
    }

    const planMatch = ORG_PLAN_ACTION_ROUTE.exec(p);
    if (planMatch) {
      if (m !== 'POST') throw methodNotAllowed(m, p);
      const ref = decodeURIComponent(planMatch[1]!);
      const action = planMatch[2]!;
      if (action === 'approve') {
        const body = await readJsonObject(request);
        const digest = typeof body.approval_digest === 'string' ? body.approval_digest : undefined;
        return jsonWithCors(ctx.org.approveChiefOfStaffPlan(owner, ref, digest));
      }
      if (action === 'reject') {
        return jsonWithCors(ctx.org.rejectChiefOfStaffPlan(owner, ref));
      }
    }

    // ---------------------------------------------------------------- BYOA Adapters
    if (p === '/v1/byoa/adapters') {
      if (m !== 'GET') throw methodNotAllowed(m, p);
      return jsonWithCors(ctx.byoa.listAdapters());
    }

    const probeMatch = BYOA_PROBE_ROUTE.exec(p);
    if (probeMatch) {
      if (m !== 'POST') throw methodNotAllowed(m, p);
      const ref = decodeURIComponent(probeMatch[1]!);
      return jsonWithCors(await ctx.byoa.probe(ref));
    }

    return undefined;
  } catch (err) {
    if (err instanceof ControlPlaneApiError) {
      return errorResponse(err);
    }
    throw err;
  }
}
