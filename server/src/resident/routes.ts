import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { residentFor } from './service.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

const BOT_ROUTE = /^\/v1\/bots\/([^/]+)\/(resident\/run|resident|archive|restore)$/;

/** 常驻 Bot、收件箱、通知、Bot 生命周期、Team 概览/推荐路由。 */
export async function dispatchResidentRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  const m = request.method;
  const q = url.searchParams;
  const svc = residentFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };
  const limit = () => (q.get('limit') ? Number(q.get('limit')) : undefined);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);

  if (m === 'GET' && p === '/v1/inbox') {
    return json(svc.inbox(owner, { state: q.get('state') ?? undefined, kind: q.get('kind') ?? undefined, limit: limit() }));
  }
  if (m === 'POST' && p === '/v1/inbox/read') {
    const b = await body();
    const result = await svc.markInbox(owner, { item_ids: strings(b.item_ids), all: b.all === true, read: b.read !== false });
    return json(result);
  }
  if (m === 'GET' && p === '/v1/notices') {
    return json(svc.listNotices(owner, { unread_only: q.get('unread_only') === 'true' || q.get('unread_only') === '1', limit: limit() }));
  }
  if (m === 'POST' && p === '/v1/notices/read') {
    const b = await body();
    const result = svc.markNotices(owner, { ids: strings(b.ids), all: b.all === true, read: b.read !== false });
    return json(result);
  }
  if (m === 'GET' && p === '/v1/bot-lifecycle') {
    return json(svc.listBots(owner, { lifecycle: q.get('lifecycle') ?? undefined, sort: q.get('sort') ?? undefined }));
  }
  if (m === 'GET' && p === '/v1/teams/overview') {
    const min = q.get('min_success_rate');
    return json(svc.teamOverview(owner, {
      state: q.get('state') ?? undefined,
      lifecycle: q.get('lifecycle') ?? undefined,
      role: q.get('role') ?? undefined,
      min_success_rate: min !== null && min !== '' ? Number(min) : undefined,
      sort: q.get('sort') ?? undefined,
    }));
  }
  if (m === 'GET' && p === '/v1/teams/recommend') {
    return json(svc.recommendMembers(owner, {
      team_ref: q.get('team_ref') ?? undefined,
      role: q.get('role') ?? undefined,
      query: q.get('q') ?? undefined,
      limit: limit(),
    }));
  }

  const match = BOT_ROUTE.exec(p);
  if (!match) return undefined;
  const botRef = decodeURIComponent(match[1]!);
  const sub = match[2];
  if (sub === 'resident' && m === 'PUT') {
    const bot = svc.setResident(owner, botRef, await body());
    return json({ ...bot, ...svc.vitals(bot) });
  }
  if (sub === 'resident' && m === 'DELETE') {
    const bot = svc.setResident(owner, botRef, null);
    return json({ ...bot, ...svc.vitals(bot) });
  }
  if (sub === 'resident/run' && m === 'POST') {
    const runRef = await svc.runNow(owner, botRef);
    return json({ run_ref: runRef }, 202);
  }
  if (sub === 'archive' && m === 'POST') {
    const r = svc.archiveBot(owner, botRef);
    return json(r);
  }
  if (sub === 'restore' && m === 'POST') {
    const r = svc.restoreBot(owner, botRef);
    return json(r);
  }
  throw new ControlPlaneApiError(405, 'method_not_allowed', `${m} ${p} is not supported.`);
}
