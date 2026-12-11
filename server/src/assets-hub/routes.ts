import {
  ASSET_HUB_API,
  DESKTOP_ONBOARDING_SCHEMA,
  desktopOnboardingStateSchema,
  isAssetDomain,
  isAssetHealthState,
  isCleanupProposalStatus,
  opaqueWorkspaceGrantSchema,
  runtimeProbeResultSchema,
  subscriptionCategorySchema,
  subscriptionStatusSchema,
  type AssetDomain,
  type AssetHealthState,
  type CleanupProposalStatus,
  type DesktopOnboardingState,
} from '../../../packages/contracts/src/assets-hub.js';
import { ControlPlaneApiError } from '../errors.js';
import { errorResponse, jsonWithCors } from '../http/responses.js';
import type { AssetCollectorManager } from './collectors.js';
import type { AssetRegistry, SubscriptionStore } from './registry.js';
import type { StewardPatrolService } from './steward.js';

/**
 * Master kill switch: `LARES_ASSET_HUB_ENABLED=false` (or `0`) disables all Asset Hub routes with 503.
 */
export const assetHubEnabled = (): boolean => {
  const v = process.env.LARES_ASSET_HUB_ENABLED?.trim().toLowerCase();
  return v !== 'false' && v !== '0';
};

export interface AssetHubRuntime {
  registry: AssetRegistry;
  subscriptions: SubscriptionStore;
  collectors: AssetCollectorManager;
  steward: StewardPatrolService;
  onboardingByOwner?: Map<string, DesktopOnboardingState>;
  isEnabled?: () => boolean;
  isDeviceLocked?: (owner: string) => boolean;
}

const SUBSCRIPTION_ITEM_RE = /^\/v1\/assets\/subscriptions\/([^/]+)$/;
const BRIEF_ITEM_RE = /^\/v1\/steward\/briefs\/([^/]+)$/;
const PROPOSAL_ITEM_RE = /^\/v1\/steward\/proposals\/([^/]+)$/;
const PROPOSAL_DECISION_RE = /^\/v1\/steward\/proposals\/([^/]+)\/decision$/;

export { ASSET_HUB_API };

function isAssetHubPath(pathname: string): boolean {
  return (
    pathname === '/v1/assets/summary' ||
    pathname === '/v1/assets/records' ||
    pathname === '/v1/assets/collectors' ||
    pathname === '/v1/assets/sync' ||
    pathname === '/v1/assets/subscriptions' ||
    SUBSCRIPTION_ITEM_RE.test(pathname) ||
    pathname === '/v1/steward/briefs' ||
    BRIEF_ITEM_RE.test(pathname) ||
    pathname === '/v1/steward/proposals' ||
    PROPOSAL_ITEM_RE.test(pathname) ||
    PROPOSAL_DECISION_RE.test(pathname) ||
    pathname === '/v1/onboarding/assets' ||
    pathname === '/v1/onboarding/assets/bootstrap'
  );
}

function methodNotAllowed(method: string, pathname: string): ControlPlaneApiError {
  return new ControlPlaneApiError(405, 'method_not_allowed', `${method} ${pathname} is not supported.`);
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

function parseOptionalInt(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new ControlPlaneApiError(400, 'invalid_argument', `Expected non-negative integer, got: ${raw}`);
  }
  return n;
}

function getOrInitOnboardingState(runtime: AssetHubRuntime, owner: string): DesktopOnboardingState {
  if (!runtime.onboardingByOwner) {
    runtime.onboardingByOwner = new Map();
  }
  let state = runtime.onboardingByOwner.get(owner);
  if (!state) {
    state = desktopOnboardingStateSchema.parse({
      schema: DESKTOP_ONBOARDING_SCHEMA,
      host_environment: 'web_browser',
      device_locked: false,
      completed: false,
      skipped: false,
      runtime_probes: [],
      workspace_grants: [],
      starter_team_initialized: false,
      updated_at: new Date().toISOString(),
    });
    runtime.onboardingByOwner.set(owner, state);
  }
  return state;
}

/**
 * Owner-scoped HTTP route dispatcher for all `ASSET_HUB_API` endpoints.
 * Returns `undefined` when the pathname does not belong to Asset Hub.
 */
export async function dispatchAssetHubRoutes(
  request: Request,
  url: URL,
  owner: string,
  runtime: AssetHubRuntime,
): Promise<Response | undefined> {
  const pathname = url.pathname;
  if (!isAssetHubPath(pathname)) return undefined;

  try {
    const enabled = runtime.isEnabled ? runtime.isEnabled() : assetHubEnabled();
    if (!enabled) {
      throw new ControlPlaneApiError(
        503,
        'asset_hub_disabled',
        'Personal Asset Hub is disabled on this control plane (LARES_ASSET_HUB_ENABLED=false).',
        false,
        'enable_asset_hub',
      );
    }

    const method = request.method.toUpperCase();

    // ---- Assets ----
    if (pathname === '/v1/assets/summary') {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      const summary = runtime.registry.getSummary(owner, {
        pendingProposalsCount: runtime.steward.countPendingProposals(owner),
      });
      return jsonWithCors(summary);
    }

    if (pathname === '/v1/assets/records') {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      const domainParam = url.searchParams.get('domain');
      const healthParam = url.searchParams.get('health_state');
      let domainFilter: AssetDomain | undefined;
      if (domainParam) {
        if (!isAssetDomain(domainParam)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid domain filter: ${domainParam}`);
        }
        domainFilter = domainParam;
      }
      let healthFilter: AssetHealthState | undefined;
      if (healthParam) {
        if (!isAssetHealthState(healthParam)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid health_state filter: ${healthParam}`);
        }
        healthFilter = healthParam;
      }
      const list = runtime.registry.listRecords(owner, {
        domain: domainFilter,
        health_state: healthFilter,
        collector_id: url.searchParams.get('collector_id') ?? undefined,
        q: url.searchParams.get('q') ?? undefined,
        limit: parseOptionalInt(url.searchParams.get('limit')),
        offset: parseOptionalInt(url.searchParams.get('offset')),
      });
      return jsonWithCors(list);
    }

    if (pathname === '/v1/assets/collectors') {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      return jsonWithCors(runtime.collectors.listCollectors(owner));
    }

    if (pathname === '/v1/assets/sync') {
      if (method !== 'POST') throw methodNotAllowed(method, pathname);
      const body = await readJsonObject(request);
      let domain: AssetDomain | undefined;
      if (body.domain !== undefined) {
        if (!isAssetDomain(body.domain)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid domain: ${String(body.domain)}`);
        }
        domain = body.domain;
      }
      let collectorIds: string[] | undefined;
      if (body.collector_ids !== undefined) {
        if (!Array.isArray(body.collector_ids) || body.collector_ids.some((id) => typeof id !== 'string')) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'collector_ids must be an array of strings.');
        }
        collectorIds = body.collector_ids;
      }
      const synced = await runtime.collectors.sync(owner, {
        domain,
        collector_ids: collectorIds,
      });
      return jsonWithCors(synced);
    }

    // ---- Subscriptions ----
    if (pathname === '/v1/assets/subscriptions') {
      if (method === 'GET') {
        const statusParam = url.searchParams.get('status');
        const categoryParam = url.searchParams.get('category');
        const statusParsed = statusParam ? subscriptionStatusSchema.safeParse(statusParam) : undefined;
        if (statusParsed && !statusParsed.success) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid status filter: ${statusParam}`);
        }
        const categoryParsed = categoryParam ? subscriptionCategorySchema.safeParse(categoryParam) : undefined;
        if (categoryParsed && !categoryParsed.success) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid category filter: ${categoryParam}`);
        }
        const list = runtime.subscriptions.list(owner, {
          status: statusParsed?.success ? statusParsed.data : undefined,
          category: categoryParsed?.success ? categoryParsed.data : undefined,
          limit: parseOptionalInt(url.searchParams.get('limit')),
          offset: parseOptionalInt(url.searchParams.get('offset')),
        });
        return jsonWithCors(list);
      }
      if (method === 'POST') {
        const body = await readJsonObject(request);
        const created = runtime.subscriptions.create(owner, body);
        return jsonWithCors(created, { status: 201 });
      }
      throw methodNotAllowed(method, pathname);
    }

    const subMatch = SUBSCRIPTION_ITEM_RE.exec(pathname);
    if (subMatch) {
      const ref = decodeURIComponent(subMatch[1]!);
      if (method === 'GET') return jsonWithCors(runtime.subscriptions.get(owner, ref));
      if (method === 'PATCH') {
        const body = await readJsonObject(request);
        return jsonWithCors(runtime.subscriptions.patch(owner, ref, body));
      }
      if (method === 'DELETE') return jsonWithCors(runtime.subscriptions.delete(owner, ref));
      throw methodNotAllowed(method, pathname);
    }

    // ---- Steward Briefs & Proposals ----
    if (pathname === '/v1/steward/briefs') {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      const list = runtime.steward.listBriefs(owner, {
        limit: parseOptionalInt(url.searchParams.get('limit')),
        offset: parseOptionalInt(url.searchParams.get('offset')),
      });
      return jsonWithCors(list);
    }

    const briefMatch = BRIEF_ITEM_RE.exec(pathname);
    if (briefMatch) {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      const ref = decodeURIComponent(briefMatch[1]!);
      return jsonWithCors(runtime.steward.getBrief(owner, ref));
    }

    if (pathname === '/v1/steward/proposals') {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      const statusParam = url.searchParams.get('status');
      let statusFilter: CleanupProposalStatus | undefined;
      if (statusParam) {
        if (!isCleanupProposalStatus(statusParam)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid proposal status filter: ${statusParam}`);
        }
        statusFilter = statusParam;
      }
      const list = runtime.steward.listProposals(owner, {
        status: statusFilter,
        limit: parseOptionalInt(url.searchParams.get('limit')),
        offset: parseOptionalInt(url.searchParams.get('offset')),
      });
      return jsonWithCors(list);
    }

    const decisionMatch = PROPOSAL_DECISION_RE.exec(pathname);
    if (decisionMatch) {
      if (method !== 'POST') throw methodNotAllowed(method, pathname);
      const ref = decodeURIComponent(decisionMatch[1]!);
      const body = await readJsonObject(request);
      if (runtime.isDeviceLocked?.(owner)) {
        throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before deciding cleanup proposals.', false, 'unlock_device');
      }
      const decided = await runtime.steward.decideProposal(owner, ref, body, owner);
      return jsonWithCors(decided);
    }

    const proposalMatch = PROPOSAL_ITEM_RE.exec(pathname);
    if (proposalMatch) {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      const ref = decodeURIComponent(proposalMatch[1]!);
      return jsonWithCors(runtime.steward.getProposal(owner, ref));
    }

    // ---- Desktop Asset Onboarding ----
    if (pathname === '/v1/onboarding/assets') {
      if (method !== 'GET') throw methodNotAllowed(method, pathname);
      return jsonWithCors(getOrInitOnboardingState(runtime, owner));
    }

    if (pathname === '/v1/onboarding/assets/bootstrap') {
      if (method !== 'POST') throw methodNotAllowed(method, pathname);
      const body = await readJsonObject(request);
      const current = getOrInitOnboardingState(runtime, owner);
      const nowIso = new Date().toISOString();

      const deviceLocked =
        typeof body.device_locked === 'boolean' ? body.device_locked : current.device_locked;

      // Fail-closed HTTP 423 if attempting to grant/scan local workspace while locked
      if (deviceLocked && Array.isArray(body.workspace_grants) && body.workspace_grants.length > 0) {
        throw new ControlPlaneApiError(
          423,
          'device_locked',
          'Desktop host is locked; local workspace authorization and scanning are denied.',
        );
      }

      let grants = current.workspace_grants;
      if (body.workspace_grants !== undefined) {
        if (!Array.isArray(body.workspace_grants)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'workspace_grants must be an array.');
        }
        grants = body.workspace_grants.map((g) => {
          const parsed = opaqueWorkspaceGrantSchema.safeParse(g);
          if (!parsed.success) {
            throw new ControlPlaneApiError(
              400,
              'invalid_argument',
              parsed.error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`).join('; '),
            );
          }
          return parsed.data;
        });
      }

      let probes = current.runtime_probes;
      if (body.runtime_probes !== undefined) {
        if (!Array.isArray(body.runtime_probes)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'runtime_probes must be an array.');
        }
        probes = body.runtime_probes.map((p) => {
          const parsed = runtimeProbeResultSchema.safeParse(p);
          if (!parsed.success) {
            throw new ControlPlaneApiError(
              400,
              'invalid_argument',
              parsed.error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`).join('; '),
            );
          }
          return parsed.data;
        });
      }

      let initialBriefRef = current.initial_brief_ref;
      if (body.run_initial_patrol === true && !deviceLocked) {
        const brief = await runtime.steward.runPatrol(owner, { cadence: 'onboarding', nowIso });
        initialBriefRef = brief.brief_ref;
      }

      const nextParsed = desktopOnboardingStateSchema.safeParse({
        schema: DESKTOP_ONBOARDING_SCHEMA,
        host_environment: body.host_environment ?? current.host_environment,
        device_locked: deviceLocked,
        completed: typeof body.completed === 'boolean' ? body.completed : current.completed,
        skipped: typeof body.skipped === 'boolean' ? body.skipped : current.skipped,
        runtime_probes: probes,
        workspace_grants: grants,
        starter_team_initialized:
          typeof body.starter_team_initialized === 'boolean'
            ? body.starter_team_initialized
            : current.starter_team_initialized,
        ...(typeof body.starter_team_ref === 'string'
          ? { starter_team_ref: body.starter_team_ref }
          : current.starter_team_ref
            ? { starter_team_ref: current.starter_team_ref }
            : {}),
        ...(typeof body.steward_routine_ref === 'string'
          ? { steward_routine_ref: body.steward_routine_ref }
          : current.steward_routine_ref
            ? { steward_routine_ref: current.steward_routine_ref }
            : {}),
        ...(initialBriefRef ? { initial_brief_ref: initialBriefRef } : {}),
        updated_at: nowIso,
      });

      if (!nextParsed.success) {
        throw new ControlPlaneApiError(
          400,
          'invalid_argument',
          nextParsed.error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`).join('; '),
        );
      }

      runtime.onboardingByOwner!.set(owner, nextParsed.data);
      return jsonWithCors(nextParsed.data);
    }

    return undefined;
  } catch (err) {
    if (err instanceof ControlPlaneApiError) {
      return errorResponse(err);
    }
    throw err;
  }
}
