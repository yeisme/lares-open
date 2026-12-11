import { executeGrowthAction } from '../commerce/growth-actions.js';
import { trialStatus } from './trial.js';
import { PACKS_API } from '../../../packages/contracts/src/packs.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { hiringFor } from '../hiring/service.js';
import { errorResponse, jsonWithCors } from '../http/responses.js';
import { memoryFor } from '../memory/memory-service.js';
import { routinesFor } from '../routines/service.js';
import { exportSanitizedPack, importPack, listPacks } from './service.js';

const methodNotAllowed = (method: string, pathname: string) =>
  new ControlPlaneApiError(405, 'method_not_allowed', `${method} ${pathname} is not supported.`);

async function readJsonPayload(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw.trim()) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a valid LaresPack JSON object.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (!('schema' in obj) && obj.pack && typeof obj.pack === 'object' && !Array.isArray(obj.pack)) {
    return obj.pack;
  }
  return obj;
}

/**
 * Owner-scoped HTTP route dispatcher for Lares Packs:
 * - `GET /v1/packs`
 * - `POST /v1/packs/import`
 * - `GET /v1/packs/export`
 */
export async function dispatchPackRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== PACKS_API.list && !p.startsWith(`${PACKS_API.list}/`)) return undefined;

  try {
    const m = request.method;
    const trial = /^\/v1\/packs\/([A-Za-z0-9_-]+)\/trial$/.exec(p);
    if (trial) {
      const id = trial[1]!;
      if (m === 'GET') return Response.json(trialStatus(control, owner, id));
      if (m !== 'POST') throw methodNotAllowed(m, p);
      const input = request.body ? await readJsonPayload(request) : {};
      return Response.json(await executeGrowthAction(control, owner, 'pack.trial', { ...input as object, pack_id: id }, request.headers.get('idempotency-key') ?? undefined));
    }

    if (p === PACKS_API.list) {
      if (m !== 'GET') throw methodNotAllowed(m, p);
      return jsonWithCors(listPacks(owner, control));
    }

    if (p === PACKS_API.import) {
      if (m !== 'POST') throw methodNotAllowed(m, p);
      const payload = await readJsonPayload(request);
      const result = importPack(owner, payload, control);
      await Promise.all([
        memoryFor(control).settle(),
        routinesFor(control).settle(),
        hiringFor(control).persistence.settle(),
      ]);
      const importedCount = result.roles_imported + result.skills_imported + result.routines_imported;
      return jsonWithCors(result, { status: importedCount > 0 ? 201 : 200 });
    }

    if (p === PACKS_API.export) {
      if (m !== 'GET') throw methodNotAllowed(m, p);
      return jsonWithCors(exportSanitizedPack(owner, control));
    }

    return undefined;
  } catch (err) {
    if (err instanceof ControlPlaneApiError) {
      return errorResponse(err);
    }
    throw err;
  }
}
