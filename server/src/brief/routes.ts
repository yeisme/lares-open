import type { ControlPlane } from '../core.js';

/** /v1/briefs — assistant.brief.v1 submit / show / launch / cancel / reconcile / report / merge / bypass. */
export async function dispatchBriefRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  if (!url.pathname.startsWith('/v1/briefs')) return undefined;
  const method = request.method.toUpperCase();
  const body = async () => (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (url.pathname === '/v1/briefs') {
    if (method === 'GET') return Response.json({ briefs: control.listBriefs(owner) });
    if (method === 'POST') {
      const input = await body();
      return Response.json(control.submitBrief(owner, input as Parameters<ControlPlane['submitBrief']>[1]), { status: 201 });
    }
    return undefined;
  }
  const m = url.pathname.match(/^\/v1\/briefs\/(brf_[A-Za-z0-9]+)(?:\/(launch|cancel|reconcile|report|merge|bypass))?$/);
  if (!m) return undefined;
  const ref = m[1]!;
  const action = m[2];
  if (!action && method === 'GET') return Response.json(control.getBrief(owner, ref));
  if (!action || method !== 'POST') return undefined;
  switch (action) {
    case 'launch': return Response.json(await control.launchBrief(owner, ref));
    case 'cancel': return Response.json(await control.cancelBrief(owner, ref));
    case 'reconcile': return Response.json(await control.reconcileBrief(owner, ref));
    case 'report': return Response.json(control.reportBrief(owner, ref, (await body()).checks));
    case 'merge': return Response.json(control.requestBriefMerge(owner, ref), { status: 202 });
    case 'bypass': return Response.json(control.requestBriefBypass(owner, ref, (await body()).ttl_s), { status: 202 });
  }
  return undefined;
}
