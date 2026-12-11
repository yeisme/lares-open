import { BLUEPRINT_PERMISSIONS, FORBIDDEN_MANIFEST_KEYS, MODEL_TIERS, SOUL_ARCHETYPES, SPACE_ARCHETYPES, STATION_PROPS, TONES, type BlueprintManifest, type OrgPackManifest } from './market-seed.js';
import { hasSecret, invalid, isObj, oneOf, sha256 } from './util.js';

export const MAX_APPEARANCE_BYTES = 16 * 1024;
const REF_RE = /^[A-Za-z0-9_.:/-]{1,80}$/;

function scanForbidden(value: unknown, path = '$', depth = 0): void {
  if (depth > 8) throw invalid('Manifest nesting too deep', { path });
  if (Array.isArray(value)) return value.forEach((v, i) => scanForbidden(v, `${path}[${i}]`, depth + 1));
  if (!isObj(value)) return;
  for (const [k, v] of Object.entries(value)) {
    if ((FORBIDDEN_MANIFEST_KEYS as readonly string[]).includes(k.toLowerCase())) throw invalid('Executable fields are not allowed in declarative manifests.', { reason: 'executable_field', path: `${path}.${k}` });
    scanForbidden(v, `${path}.${k}`, depth + 1);
  }
}

export function validateAppearance(appearance: unknown): Record<string, unknown> {
  if (appearance === undefined) return {};
  if (!isObj(appearance)) throw invalid('appearance must be an object', { field: 'appearance' });
  if (Buffer.byteLength(JSON.stringify(appearance)) > MAX_APPEARANCE_BYTES) throw invalid('appearance exceeds 16KB', { reason: 'appearance_too_large' });
  if (appearance.station_prop !== undefined) oneOf(appearance.station_prop, STATION_PROPS, 'appearance.station_prop');
  if (Array.isArray(appearance.accessories) && appearance.accessories.length > 3) throw invalid('at most 3 accessories', { field: 'appearance.accessories' });
  return appearance;
}

function strList(v: unknown, f: string, max = 24): string[] {
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !REF_RE.test(x))) throw invalid(`${f} must be a list of refs`, { field: f });
  return v as string[];
}
function perms(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 12) throw invalid('permissions must be a list', { field: 'permissions' });
  return v.map((p) => oneOf(p, BLUEPRINT_PERMISSIONS, 'permissions'));
}
function checkEnvelope(m: unknown, kind: string): Record<string, unknown> {
  if (!isObj(m)) throw invalid('Manifest must be an object');
  scanForbidden(m);
  if (hasSecret(m)) throw invalid('Manifest contains secret-like strings.', { reason: 'secret_detected' });
  if (m.schema !== 'assistant.marketplace.v1') throw invalid('Unsupported manifest schema', { field: 'schema' });
  if (m.kind !== kind) throw invalid('Manifest kind mismatch', { field: 'kind' });
  if (isObj(m.appearance)) validateAppearance(m.appearance);
  return m;
}
function checkDigest(m: Record<string, unknown>): void {
  const { manifest_digest, ...body } = m;
  if (typeof manifest_digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(manifest_digest)) throw invalid('manifest_digest required (sha256:<hex>)', { reason: 'digest_required' });
  const actual = sha256(body);
  if (actual !== manifest_digest) throw invalid('manifest_digest mismatch', { reason: 'digest_mismatch', expected: actual });
}
function exact(m: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(m)) if (!keys.includes(k)) throw invalid(`Unknown manifest field: ${k}`, { field: k });
}

/** Fail-closed declarative blueprint validation (matches client contracts parseBlueprint). */
export function validateBlueprint(raw: unknown): BlueprintManifest {
  const m = checkEnvelope(raw, 'bot_blueprint');
  exact(m, ['schema', 'kind', 'blueprint_id', 'name', 'role_title', 'summary', 'archetype', 'tone', 'station_prop', 'space_archetypes', 'model_tier', 'appearance', 'skill_refs', 'mcp_tool_scopes', 'connector_refs', 'permissions', 'manifest_digest']);
  if (typeof m.blueprint_id !== 'string' || !REF_RE.test(m.blueprint_id)) throw invalid('blueprint_id invalid', { field: 'blueprint_id' });
  for (const f of ['name', 'role_title'] as const) if (typeof m[f] !== 'string' || !(m[f] as string) || (m[f] as string).length > 40) throw invalid(`${f} required (<=40)`, { field: f });
  if (m.summary !== undefined && (typeof m.summary !== 'string' || m.summary.length > 240)) throw invalid('summary <= 240', { field: 'summary' });
  const out: BlueprintManifest = {
    schema: 'assistant.marketplace.v1', kind: 'bot_blueprint', blueprint_id: m.blueprint_id, name: m.name as string, role_title: m.role_title as string, summary: (m.summary as string) ?? '',
    archetype: oneOf(m.archetype, SOUL_ARCHETYPES, 'archetype'), tone: oneOf(m.tone, TONES, 'tone'), station_prop: oneOf(m.station_prop, STATION_PROPS, 'station_prop'),
    space_archetypes: (() => { if (!Array.isArray(m.space_archetypes) || !m.space_archetypes.length || m.space_archetypes.length > 3) throw invalid('space_archetypes', { field: 'space_archetypes' }); return m.space_archetypes.map((s) => oneOf(s, SPACE_ARCHETYPES, 'space_archetypes')); })(),
    model_tier: oneOf(m.model_tier, MODEL_TIERS, 'model_tier'),
    ...(m.appearance !== undefined ? { appearance: m.appearance as Record<string, unknown> } : {}),
    skill_refs: strList(m.skill_refs, 'skill_refs'), mcp_tool_scopes: strList(m.mcp_tool_scopes, 'mcp_tool_scopes'), connector_refs: strList(m.connector_refs, 'connector_refs'),
    permissions: perms(m.permissions), manifest_digest: m.manifest_digest as string,
  };
  checkDigest(m);
  return out;
}

export function validateOrgPack(raw: unknown, known: (ref: string) => unknown): OrgPackManifest {
  const m = checkEnvelope(raw, 'org_pack');
  exact(m, ['schema', 'kind', 'pack_id', 'name', 'summary', 'archetype', 'blueprint_refs', 'group_names', 'permissions', 'manifest_digest']);
  if (typeof m.pack_id !== 'string' || !REF_RE.test(m.pack_id)) throw invalid('pack_id invalid', { field: 'pack_id' });
  if (typeof m.name !== 'string' || !m.name || m.name.length > 40) throw invalid('name required (<=40)', { field: 'name' });
  const refs = strList(m.blueprint_refs, 'blueprint_refs', 12);
  if (!refs.length || refs.some((r) => !known(r))) throw invalid('blueprint_refs must reference known blueprints', { field: 'blueprint_refs' });
  if (!Array.isArray(m.group_names) || m.group_names.length > 8 || m.group_names.some((g) => typeof g !== 'string' || !g || g.length > 40)) throw invalid('group_names invalid', { field: 'group_names' });
  const out: OrgPackManifest = {
    schema: 'assistant.marketplace.v1', kind: 'org_pack', pack_id: m.pack_id, name: m.name, summary: typeof m.summary === 'string' ? m.summary.slice(0, 240) : '',
    archetype: oneOf(m.archetype, SPACE_ARCHETYPES, 'archetype'), blueprint_refs: refs, group_names: m.group_names as string[], permissions: perms(m.permissions), manifest_digest: m.manifest_digest as string,
  };
  checkDigest(m);
  return out;
}

/** Sandbox interview: pure function, no repository access, no writes. */
export function tryout(bp: BlueprintManifest, flavorMotto: string, prompt: string) {
  return {
    schema: 'assistant.market_tryout.v1',
    sandbox: true,
    side_effects: 0,
    write_permissions: [] as string[],
    blueprint_id: bp.blueprint_id,
    interview: [{ role: 'candidate', text: `我是${bp.name}（${bp.role_title}）。${flavorMotto || bp.summary}${prompt ? ` 关于「${prompt.slice(0, 60)}」，我会先确认目标与验收标准，再给出方案。` : ''}` }],
    style_preview: { archetype: bp.archetype, tone: bp.tone, station_prop: bp.station_prop },
    skeleton_animation: { state: 'discussing', clip: `${bp.station_prop}.idle_loop`, reduced_motion_fallback: 'static_pose' },
    tool_plan: bp.connector_refs.map((c) => ({ connector_ref: c, mode: 'read_only', writes: false })),
    offer_defaults: { daily_budget_units: bp.model_tier === 'deep_reasoning' ? 60 : bp.model_tier === 'balanced_work' ? 40 : 20, autonomy_ceiling: 1 },
  };
}
