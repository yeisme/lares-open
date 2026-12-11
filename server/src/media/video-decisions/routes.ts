import {
  VIDEO_DECISIONS_API as api,
  VideoCutAnalyzeRequestSchema,
  VideoCutExecuteRequestSchema,
  VideoCutRulingRequestSchema,
} from '../../../../packages/contracts/src/gemini-decisions.js';
import type { ControlPlane } from '../../core.js';
import { ControlPlaneApiError } from '../../errors.js';
import { assertExtensionEnabled } from '../../extensions/capability-gate.js';
import { assertDecisionWrite, decisionMutation, readDecisionBody } from '../../decisions/routes.js';
import { analyzeVideo, applyHumanRulings, executeVideoPlan, getVideoPlan, reconcileVideoPlan } from './pipeline.js';
import { presets } from './presets.js';

export async function videoAction(
  control: ControlPlane,
  owner: string,
  action: string,
  raw: Record<string, unknown>,
  key?: string,
  ifMatch?: string,
  signal?: AbortSignal,
) {
  assertExtensionEnabled('vertical_media');
  if (action === 'presets') return presets;
  assertDecisionWrite(control, owner);
  const ref = typeof raw.plan_ref === 'string' ? raw.plan_ref : '';
  const version = ifMatch ?? (raw.if_match === undefined ? undefined : String(raw.if_match));
  return decisionMutation(control, owner, 'video.' + action, key, { ...raw, if_match: version }, async () => {
    if (action === 'analyze') {
      const valid = VideoCutAnalyzeRequestSchema.safeParse(raw);
      if (valid.success) return analyzeVideo(control, owner, valid.data, { signal });
    } else if (action === 'ruling') {
      const valid = VideoCutRulingRequestSchema.safeParse(raw);
      if (valid.success) return applyHumanRulings(control, owner, ref, valid.data, version);
    } else if (action === 'execute') {
      const valid = VideoCutExecuteRequestSchema.safeParse(raw);
      if (valid.success) {
        const current = getVideoPlan(control, owner, ref);
        if (version !== undefined && ![String(current.version), '"' + current.version + '"'].includes(version)) {
          throw new ControlPlaneApiError(409, 'stale_version', 'Review the current plan before execution.');
        }
        return executeVideoPlan(control, owner, ref, valid.data, key!);
      }
    }
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid video decision request.');
  });
}

export async function dispatchVideoDecisionRoutes(request: Request, url: URL, owner: string, control: ControlPlane) {
  const path = url.pathname;
  if (path !== api.list && !path.startsWith(api.list + '/')) return;
  assertExtensionEnabled('vertical_media');
  const sub = path.slice(api.list.length + 1).split('/');
  if (request.method === 'GET') {
    if (path === api.presets) return Response.json(presets);
    if (control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Unlock to view private video plans.');
    }
    if (path === api.list) {
      const items = [...control.store.videoCutPlans.values()].filter((p) => p.owner_ref === owner).sort((a, b) =>
        b.updated_at.localeCompare(a.updated_at)
      );
      return Response.json({ items, total: items.length });
    }
    if (sub.length === 1 && sub[0]) {
      const plan = getVideoPlan(control, owner, decodeURIComponent(sub[0]));
      return Response.json(plan, { headers: { etag: '"' + plan.version + '"' } });
    }
  }
  if (request.method === 'POST') {
    assertDecisionWrite(control, owner);
    const key = request.headers.get('idempotency-key') ?? undefined;
    const ref = decodeURIComponent(sub[0]);
    if (sub.length === 2 && sub[1] === 'reconcile') {
      return Response.json(await reconcileVideoPlan(control, owner, ref));
    }
    if (path === api.analyze || (sub.length === 2 && ['execute', 'ruling'].includes(sub[1]))) {
      const raw = await readDecisionBody(request);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected an object.');
      }
      return Response.json(
        await videoAction(
          control,
          owner,
          sub[1] ?? 'analyze',
          sub.length === 2 ? { ...raw, plan_ref: ref } : raw,
          key,
          request.headers.get('if-match') ?? undefined,
          request.signal,
        ),
      );
    }
  }
  throw new ControlPlaneApiError(404, 'not_found', 'Unknown video decision route.');
}
