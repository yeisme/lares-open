import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { recordSkillAsset, normalizeTags, type SkillFile, type SkillVersion } from './assets.js';

const bad = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?$)/i;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_LIKE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/;

export function validateImportLocation(kind: unknown, location: unknown): { kind: 'url' | 'path'; location: string } {
  if (kind !== 'url' && kind !== 'path') throw bad("source must be 'url' or 'path'.");
  if (typeof location !== 'string' || !location.trim() || location.length > 500) throw bad('location is required (max 500 chars).');
  const loc = location.trim();
  if (kind === 'url') {
    let u: URL;
    try { u = new URL(loc); } catch { throw bad('location is not a valid URL.'); }
    if (u.protocol !== 'https:') throw bad('Only https URLs can be imported.');
    if (u.username || u.password) throw bad('URLs with embedded credentials are not allowed.');
    if (PRIVATE_HOST.test(u.hostname)) throw bad('Private or local hosts are not allowed.');
    return { kind, location: u.toString() };
  }
  if (loc.startsWith('/') || loc.startsWith('~') || /^[a-zA-Z]:/.test(loc) || loc.split(/[\\/]/).includes('..')) {
    throw bad('Path must be relative and must not contain "..".');
  }
  return { kind, location: loc };
}

function parseFiles(input: unknown): SkillFile[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 200) throw bad('files must be an array of at most 200 entries.');
  return input.map((f) => {
    const path = (f as { path?: unknown })?.path;
    const size = (f as { size?: unknown })?.size;
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.split('/').includes('..')) throw bad('Invalid file path.');
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > 10_000_000) throw bad('Invalid file size.');
    return { path, size: Math.floor(size) };
  });
}

/** 导入只登记元数据（不取网络、不读磁盘）；导入的技能默认停用，需要用户显式启用。 */
export function importSkill(
  control: ControlPlane,
  owner: string,
  input: { source?: unknown; location?: unknown; name?: unknown; version?: unknown; description?: unknown; tags?: unknown; files?: unknown; digest_sha256?: unknown; note?: unknown },
) {
  control.assertWritable();
  const origin = validateImportLocation(input.source, input.location);
  const name = typeof input.name === 'string' ? input.name.trim().toLowerCase() : '';
  if (!SLUG.test(name)) throw bad('name must be a lowercase slug (a-z, 0-9, ., _, -; max 64).');
  const version = typeof input.version === 'string' && input.version ? input.version : '0.1.0';
  if (!SEMVER_LIKE.test(version)) throw bad('Invalid version.');
  const digest = typeof input.digest_sha256 === 'string' ? input.digest_sha256.toLowerCase() : undefined;
  if (digest !== undefined && !/^[0-9a-f]{64}$/.test(digest)) throw bad('digest_sha256 must be 64 hex chars.');
  const tags = input.tags === undefined ? [] : normalizeTags(input.tags);
  const files = parseFiles(input.files);
  const ref = `imported-${name}`;
  const existing = control.office.tooling.listSkills().skills.find((s) => s.skill_ref === ref);
  const prior = control.store.skillAssets.get(ref);
  if (prior?.owner_ref && prior.owner_ref !== owner) throw new ControlPlaneApiError(409, 'conflict', `Skill name "${name}" is already taken.`);
  if (prior?.versions.some((v) => v.version === version)) throw new ControlPlaneApiError(409, 'conflict', `Version ${version} is already imported.`);

  control.office.tooling.seedSkills([{
    skill_ref: ref,
    name,
    display_name: name,
    description: typeof input.description === 'string' ? input.description.slice(0, 300) : (existing?.description ?? ''),
    source: 'imported',
    version,
    state: existing?.state ?? 'disabled',
    detail: 'Registered by import; contents are not fetched or executed by the control plane.',
    revision: (existing?.revision ?? 0) + 1,
  }]);
  const at = new Date().toISOString();
  const entry: SkillVersion = { version, imported_at: at, source: origin.kind, ...(typeof input.note === 'string' ? { note: input.note.slice(0, 200) } : {}), ...(digest ? { digest_sha256: digest } : {}) };
  const meta = prior ?? { skill_ref: ref, owner_ref: owner, tags: [], versions: [], files: [], team_bindings: [], updated_at: at };
  meta.versions = [entry, ...meta.versions].slice(0, 30);
  meta.files = files;
  meta.origin = origin;
  meta.tags = [...new Set([...meta.tags, ...tags])].slice(0, 8);
  meta.updated_at = at;
  control.store.skillAssets.set(ref, meta);
  control.store.emit('skill.imported', ref, { skill_ref: ref, owner_ref: owner }, { source: origin.kind, version });
  control.store.onMutation();
  return recordSkillAsset(control, owner, ref);
}
