import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { createLink, deleteLink, listLinks, patchLink } from '../connectors/links.js';
import { getPlugin, installPlugin, listPageSlots, listPlugins, listUiSlots, pluginPermissions, transitionPlugin, uninstallPlugin } from '../plugins/routes.js';
import { bindSkill, getSkillAsset, listSkillAssets, listSkillVersions, setSkillTags } from '../skills/assets.js';
import { importSkill } from '../skills/import.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });
const dec = decodeURIComponent;
const revOf = (v: unknown) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(String(v).replace(/"/g, ''));
  if (!Number.isInteger(n) || n < 0) throw new ControlPlaneApiError(400, 'invalid_argument', 'expected_revision must be a non-negative integer.');
  return n;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export const EXTENSION_ACTIONS = [
  'plugin.list', 'plugin.get', 'plugin.install', 'plugin.enable', 'plugin.disable', 'plugin.kill',
  'skill.asset.list', 'skill.asset.get', 'skill.asset.tag', 'skill.asset.import', 'skill.asset.bind', 'skill.asset.unbind',
  'connector.link.list', 'connector.link.set', 'connector.link.remove',
] as const;

/** MCP 与 HTTP 共用的动作入口。 */
export async function runExtensionAction(control: ControlPlane, owner: string, action: string, p: Record<string, unknown>): Promise<unknown> {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (action) {
    case 'plugin.list': return listPlugins(control, owner, { state: str(p.state) || null, tier: str(p.tier) || null });
    case 'plugin.get': return getPlugin(control, owner, str(p.id));
    case 'plugin.install': return await installPlugin(control, owner, obj(p.manifest ?? p), revOf(p.expected_revision));
    case 'plugin.enable': return await transitionPlugin(control, owner, str(p.id), 'enable', revOf(p.expected_revision));
    case 'plugin.disable': return await transitionPlugin(control, owner, str(p.id), 'disable', revOf(p.expected_revision));
    case 'plugin.kill': return await transitionPlugin(control, owner, str(p.id), 'kill', revOf(p.expected_revision));
    case 'skill.asset.list': return listSkillAssets(control, owner, { tag: str(p.tag) || null, source: str(p.source) || null, q: str(p.q) || null });
    case 'skill.asset.get': return getSkillAsset(control, owner, str(p.skill_ref));
    case 'skill.asset.tag': return setSkillTags(control, owner, str(p.skill_ref), p.tags);
    case 'skill.asset.import': return importSkill(control, owner, p);
    case 'skill.asset.bind': return bindSkill(control, owner, str(p.skill_ref), p, true);
    case 'skill.asset.unbind': return bindSkill(control, owner, str(p.skill_ref), p, false);
    case 'connector.link.list': return listLinks(control, owner, { connector_ref: str(p.connector_ref) || null, target_ref: str(p.target_ref) || null });
    case 'connector.link.set': return createLink(control, owner, p);
    case 'connector.link.remove': return deleteLink(control, owner, str(p.link_id));
    default: throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown extension action ${action}.`);
  }
}

export async function dispatchExtensionRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  const m = request.method;
  const q = url.searchParams;
  if (!p.startsWith('/v1/plugins') && !p.startsWith('/v1/plugin-ui-slots') && !p.startsWith('/v1/page-slots') && !p.startsWith('/v1/skill-assets') && !p.startsWith('/v1/connector-links')) return undefined;
  const body = async () => obj(await request.json().catch(() => ({})));
  const ifMatch = request.headers.get('If-Match');
  const rev = (b: Record<string, unknown>) => revOf(b.expected_revision) ?? revOf(ifMatch);

  // ---- plugins ----
  if (p === '/v1/plugin-ui-slots' && m === 'GET') return json(listUiSlots(control, owner));
  if (p === '/v1/page-slots' && m === 'GET') return json(listPageSlots(control, owner));
  if (p === '/v1/plugins' && m === 'GET') return json(listPlugins(control, owner, { state: q.get('state'), tier: q.get('tier') }));
  if (p === '/v1/plugins' && m === 'POST') { const b = await body(); const out = await installPlugin(control, owner, b, rev(b)); return json(out, 201); }
  const pl = p.match(/^\/v1\/plugins\/([^/]+)(?:\/(install|enable|disable|kill|rollback|permissions))?$/);
  if (pl) {
    const id = dec(pl[1]!);
    const sub = pl[2];
    if (!sub && m === 'GET') return json(getPlugin(control, owner, id));
    if (!sub && m === 'DELETE') {
      const out = await uninstallPlugin(control, owner, id, rev(await body()), request.headers.get('idempotency-key') ?? undefined);
      return json(out);
    }
    if (sub === 'permissions' && m === 'GET') return json(pluginPermissions(control, owner, id));
    if (sub === 'install' && m === 'POST') { const b = await body(); const out = await installPlugin(control, owner, { ...b, id }, rev(b)); return json(out, 201); }
    if ((sub === 'enable' || sub === 'disable' || sub === 'kill' || sub === 'rollback') && m === 'POST') {
      const out = await transitionPlugin(control, owner, id, sub, rev(await body()));
      return json(out);
    }
    return undefined;
  }

  // ---- skill assets ----
  if (p === '/v1/skill-assets' && m === 'GET') return json(listSkillAssets(control, owner, { tag: q.get('tag'), source: q.get('source'), q: q.get('q') }));
  if (p === '/v1/skill-assets/import' && m === 'POST') return json(importSkill(control, owner, await body()), 201);
  const sk = p.match(/^\/v1\/skill-assets\/([^/]+)(?:\/(tags|versions|bind|unbind))?$/);
  if (sk) {
    const ref = dec(sk[1]!);
    const sub = sk[2];
    if (!sub && m === 'GET') return json(getSkillAsset(control, owner, ref));
    if (sub === 'versions' && m === 'GET') return json(listSkillVersions(control, owner, ref));
    if (sub === 'tags' && m === 'PUT') return json(setSkillTags(control, owner, ref, (await body()).tags));
    if ((sub === 'bind' || sub === 'unbind') && m === 'POST') return json(bindSkill(control, owner, ref, await body(), sub === 'bind'));
    return undefined;
  }

  // ---- connector links ----
  if (p === '/v1/connector-links' && m === 'GET') return json(listLinks(control, owner, { connector_ref: q.get('connector_ref'), target_ref: q.get('target_ref') }));
  if (p === '/v1/connector-links' && m === 'POST') { const out = createLink(control, owner, await body()); return json(out, out.replaced ? 200 : 201); }
  const cl = p.match(/^\/v1\/connector-links\/(.+)$/);
  if (cl) {
    const id = dec(cl[1]!);
    if (m === 'PATCH') return json(patchLink(control, owner, id, await body()));
    if (m === 'DELETE') return json(deleteLink(control, owner, id));
  }
  return undefined;
}
