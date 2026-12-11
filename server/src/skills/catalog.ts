import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SkillCatalogEntry } from '../../../packages/contracts/src/bot-builder.js';
import { ControlPlaneApiError } from '../errors.js';
import { stripSecretText } from '../import/secrets.js';
import { DEFAULT_OFFICE_SKILLS } from '../office-persistence.js';

const builtinSkills: SkillCatalogEntry[] = DEFAULT_OFFICE_SKILLS.map((skill) => ({
  skill_id: skill.skill_ref, name: skill.display_name, description: skill.description,
  source: 'builtin', tags: [], excerpt: skill.description,
}));

// A quoted or shell-escaped path may contain spaces. Drop the rest of that line
// rather than exposing suffixes. Match home roots even inside URLs and flags.
const hostPath = /(?:file:\/\/|\/(?:Users|home|private|Volumes|var|tmp|etc|usr|root|opt|mnt|srv|Library|Applications)(?=\/|\s|$)|[A-Z]:[\\/]|\\\\|~\/|(?:^|[\s"'\x60=:(\[>])\/(?=[^\s/]))/i;
export function safeCatalogText(value: string, limit: number): string {
  const clean = stripSecretText(value).text.split(/\r\n?|\n/).map((line) => {
    const match = hostPath.exec(line);
    if (match) return line.slice(0, match.index) + ' [redacted path]';
    // Percent-encoded file URLs can appear inside Markdown links.
    if (/%[\da-f]{2}/i.test(line)) {
      try { if (hostPath.test(decodeURIComponent(line))) return '[redacted path]'; }
      catch { return '[redacted path]'; }
    }
    return line;
  }).join('\n').trim();
  return Array.from(clean).slice(0, limit).join('');
}

const unavailable = () => new ControlPlaneApiError(503, 'catalog_unavailable', 'The skill directory could not be read.');
const missing = (err: unknown) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((err as NodeJS.ErrnoException).code ?? '');
async function scanRoot(root: string, source: 'repo' | 'user'): Promise<SkillCatalogEntry[]> {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (err) { if (missing(err)) return []; throw unavailable(); }
  const canonicalRoot = await realpath(root).catch(() => { throw unavailable(); });
  const result: SkillCatalogEntry[] = [];
  for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!entry.isDirectory() || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(entry.name)) continue;
    const path = join(canonicalRoot, entry.name, 'SKILL.md');
    let file;
    try {
      if (await realpath(path) !== path) continue;
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 256 * 1024) continue;
      const raw = await file.readFile('utf8');
      const header = /^\uFEFF?---[^\S\r\n]*\r?\n([\s\S]*?)\r?\n---[^\S\r\n]*(?:\r?\n|$)/.exec(raw);
      if (!header) continue;
      let meta;
      try { meta = Bun.YAML.parse(header[1]!) as Record<string, unknown> | null; }
      catch { continue; }
      if (typeof meta?.name !== 'string' || typeof meta.description !== 'string') continue;
      const tags = Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string') : [];
      const needsPrefix = source === 'user' || builtinSkills.some((s) => s.skill_id === entry.name);
      result.push({
        skill_id: needsPrefix ? source + ':' + entry.name : entry.name, source,
        name: safeCatalogText(meta.name, 100), description: safeCatalogText(meta.description, 1000),
        tags: tags.slice(0, 16).map((t) => safeCatalogText(t, 60)),
        excerpt: safeCatalogText(raw.slice(header[0].length), 600),
      });
    } catch (err) { if (!missing(err)) throw unavailable(); }
    finally { await file?.close(); }
  }
  return result;
}

export async function listSkillCatalog(options: {
  owner?: string; repoRoot?: string; userRoot?: string; q?: string | null; source?: string | null;
} = {}): Promise<SkillCatalogEntry[]> {
  const { source, q } = options;
  if (source && !['builtin', 'repo', 'user'].includes(source)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid skill source.');
  }
  // User-installed skills belong to the host owner, including in multi-owner proxy mode.
  const hostOwner = process.env.PA_OWNER_REF?.trim() || (process.env.PA_AUTH_MODE === 'session' ? 'owner' : 'yeisme');
  const includeUser = options.owner === undefined || options.owner === hostOwner;
  const [repo, user] = await Promise.all([
    !source || source === 'repo' ? scanRoot(options.repoRoot ?? resolve(import.meta.dir, '../../../.agents/skills'), 'repo') : [],
    includeUser && (!source || source === 'user') ? scanRoot(options.userRoot ?? join(homedir(), '.agents', 'skills'), 'user') : [],
  ]);
  const needle = q?.trim().toLowerCase();
  return [...(!source || source === 'builtin' ? builtinSkills : []), ...repo, ...user].filter((skill) =>
    !needle || [skill.skill_id, skill.name, skill.description, ...skill.tags, skill.excerpt].join(' ').toLowerCase().includes(needle));
}
