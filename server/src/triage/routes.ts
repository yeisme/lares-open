import { TriageCreateSchema, TriageStateSchema, TriageTransitionSchema } from '../../../packages/contracts/src/dag-triage.js';
import type { ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import type { AssistantDb } from '../db/client.js';
import { ControlPlaneApiError } from '../errors.js';
import { jsonWithCors } from '../http/responses.js';
import { createIntake, listIntakes, transitionIntake } from './intakes.js';

const transition = /^\/v1\/triage\/([^/]+)\/transition$/;
export function isTriageRoute(path: string) { return path === '/v1/triage' || transition.test(path); }

export async function dispatchTriageRoutes(request: Request, url: URL, actor: ResolvedActorContext, db: AssistantDb, assertWritable: () => void) {
  const collection = url.pathname === '/v1/triage';
  if (collection && request.method === 'GET') {
    const state = TriageStateSchema.optional().safeParse(url.searchParams.get('state') ?? undefined);
    if (!state.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid intake state.');
    return jsonWithCors({ intakes: await listIntakes(db, actor, state.data) });
  }
  if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported triage method.');
  assertWritable();
  if (actor.device_locked) throw new ControlPlaneApiError(423, 'device_locked', 'Unlock the device before changing an intake.');
  if (!['owner', 'admin', 'operator'].includes(actor.role)) throw new ControlPlaneApiError(403, 'forbidden', 'insufficient_role');
  const raw: unknown = await request.json().catch(() => null);
  if (collection) {
    const input = TriageCreateSchema.safeParse(raw);
    if (!input.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected an intake title.');
    return jsonWithCors(await createIntake(db, actor, input.data.title), { status: 201 });
  }
  const input = TriageTransitionSchema.safeParse(raw);
  if (!input.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid triage transition input.');
  const ref = transition.exec(url.pathname)![1]!;
  return jsonWithCors(await transitionIntake(db, actor, ref, input.data));
}
