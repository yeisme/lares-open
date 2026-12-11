import { createHash } from 'node:crypto';
import { assetAndMemoryFor } from '../assets-hub/asset-and-memory-service.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import type { SkillItem } from '../tooling/index.js';

export type SkillVersion = { version: string; imported_at: string; source: string; note?: string; digest_sha256?: string };
export type SkillFile = { path: string; size: number };
export type SkillAssetMeta = {
  skill_ref: string;
  owner_ref?: string;
  tags: string[];
  versions: SkillVersion[];
  files: SkillFile[];
  team_bindings: string[];
  origin?: { kind: 'url' | 'path'; location: string };
  updated_at: string;
};

const MAX_TAGS = 8;
const MAX_TAG_LEN = 24;
const MAX_VERSIONS = 30;
const MAX_FILES = 200;
const bad = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const notFound = (m: string) => new ControlPlaneApiError(404, 'not_found', m);

const nowIso = () => new Date().toISOString();

export function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) throw bad('tags must be an array of strings.');
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') throw bad('tags must be strings.');
    const t = raw.trim().replace(/^#/, '').toLowerCase();
    if (!t) continue;
    if (t.length > MAX_TAG_LEN || /[\s,]/.test(t)) throw bad(`Invalid tag "${raw}": max ${MAX_TAG_LEN} chars, no whitespace or commas.`);
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > MAX_TAGS) throw bad(`At most ${MAX_TAGS} tags.`);
  return out;
}

function metaFor(control: ControlPlane, ref: string): SkillAssetMeta {
  let meta = control.store.skillAssets.get(ref);
  if (!meta) {
    meta = { skill_ref: ref, tags: [], versions: [], files: [], team_bindings: [], updated_at: nowIso() };
    control.store.skillAssets.set(ref, meta);
  }
  return meta;
}

const visibleTo = (control: ControlPlane, owner: string, ref: string) => {
  const o = control.store.skillAssets.get(ref)?.owner_ref;
  return !o || o === owner;
};

function skillOrThrow(control: ControlPlane, owner: string, ref: string): SkillItem {
  const skill = control.office.tooling.listSkills().skills.find((s) => s.skill_ref === ref);
  if (!skill || !visibleTo(control, owner, ref)) throw notFound('Skill not found.');
  return skill;
}

function boundBots(control: ControlPlane, owner: string, ref: string): string[] {
  const out: string[] = [];
  for (const bot of control.store.bots.values()) {
    if (bot.owner_ref !== owner) continue;
    if (control.office.tooling.getBotToolPolicy(owner, bot.bot_ref).policy.skills.includes(ref)) out.push(bot.bot_ref);
  }
  return out;
}

function project(control: ControlPlane, owner: string, skill: SkillItem) {
  const meta = control.store.skillAssets.get(skill.skill_ref);
  return {
    ...skill,
    tags: meta?.tags ?? [],
    version_count: meta?.versions.length ?? 0,
    file_count: meta?.files.length ?? 0,
    total_bytes: meta?.files.reduce((n, f) => n + f.size, 0) ?? 0,
    bound_bots: boundBots(control, owner, skill.skill_ref),
    bound_teams: meta?.team_bindings.filter((t) => control.store.agentTeams.get(t)?.owner_ref === owner) ?? [],
  };
}

export function listSkillAssets(control: ControlPlane, owner: string, q: { tag?: string | null; source?: string | null; q?: string | null } = {}) {
  const tag = q.tag?.trim().replace(/^#/, '').toLowerCase();
  const text = q.q?.trim().toLowerCase();
  const skills = control.office.tooling
    .listSkills()
    .skills.filter((s) => visibleTo(control, owner, s.skill_ref)).map((s) => project(control, owner, s))
    .filter((s) => (!tag || s.tags.includes(tag)) && (!q.source || s.source === q.source))
    .filter((s) => !text || `${s.skill_ref} ${s.display_name} ${s.description}`.toLowerCase().includes(text));
  const tagCounts: Record<string, number> = {};
  for (const s of skills) for (const t of s.tags) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
  return { skills, tag_counts: tagCounts };
}

export function getSkillAsset(control: ControlPlane, owner: string, ref: string) {
  const skill = skillOrThrow(control, owner, ref);
  const meta = control.store.skillAssets.get(ref);
  return { skill: project(control, owner, skill), versions: meta?.versions ?? [], files: meta?.files ?? [], origin: meta?.origin ?? null };
}

export function setSkillTags(control: ControlPlane, owner: string, ref: string, tags: unknown) {
  control.assertWritable();
  skillOrThrow(control, owner, ref);
  const meta = metaFor(control, ref);
  meta.tags = normalizeTags(tags);
  meta.updated_at = nowIso();
  control.store.emit('skill.tags_set', ref, { skill_ref: ref, owner_ref: owner }, { tags: meta.tags });
  control.store.onMutation();
  return recordSkillAsset(control, owner, ref);
}

export function listSkillVersions(control: ControlPlane, owner: string, ref: string) {
  const skill = skillOrThrow(control, owner, ref);
  return { skill_ref: ref, current: skill.version ?? null, versions: control.store.skillAssets.get(ref)?.versions ?? [] };
}

/** 绑定到 Bot 就是把技能加进它的工具策略；绑定到 Team 则同时授予所有成员，并记下团队绑定。 */
export function bindSkill(control: ControlPlane, owner: string, ref: string, target: { bot_ref?: unknown; team_ref?: unknown }, bind: boolean) {
  control.assertWritable();
  const skill = skillOrThrow(control, owner, ref);
  if (bind && skill.state === 'invalid') throw new ControlPlaneApiError(409, 'invalid_state', 'Invalid skills cannot be bound.', false, 'fix_skill_manifest');
  const botRef = typeof target.bot_ref === 'string' && target.bot_ref ? target.bot_ref : undefined;
  const teamRef = typeof target.team_ref === 'string' && target.team_ref ? target.team_ref : undefined;
  if ((botRef ? 1 : 0) + (teamRef ? 1 : 0) !== 1) throw bad('Provide exactly one of bot_ref or team_ref.');
  let bots: string[];
  if (botRef) {
    if (control.store.bots.get(botRef)?.owner_ref !== owner) throw notFound('Bot not found.');
    bots = [botRef];
  } else {
    const team = control.store.agentTeams.get(teamRef!);
    if (!team || team.owner_ref !== owner) throw notFound('Team not found.');
    bots = team.members.filter((m) => m.kind === 'bot' && control.store.bots.has(m.member_ref)).map((m) => m.member_ref);
    const meta = metaFor(control, ref);
    meta.team_bindings = bind ? [...new Set([...meta.team_bindings, teamRef!])] : meta.team_bindings.filter((t) => t !== teamRef);
    meta.updated_at = nowIso();
  }
  const tooling = control.office.tooling;
  for (const b of bots) {
    const policy = tooling.getBotToolPolicy(owner, b).policy;
    const has = policy.skills.includes(ref);
    if (bind === has) continue;
    const skills = bind ? [...policy.skills, ref] : policy.skills.filter((s) => s !== ref);
    tooling.patchBotToolPolicy(owner, b, { skills }, 'user', policy.revision);
  }
  control.store.emit(bind ? 'skill.bound' : 'skill.unbound', ref, { skill_ref: ref, owner_ref: owner }, { bot_refs: bots, ...(teamRef ? { team_ref: teamRef } : {}) });
  control.store.onMutation();
  return recordSkillAsset(control, owner, ref);
}

export function recordSkillAsset(control: ControlPlane, owner: string, ref: string) {
  const detail = getSkillAsset(control, owner, ref);
  const uri = 'skl_' + createHash('sha256').update(ref).digest('hex');
  assetAndMemoryFor(control.store).publish(owner, uri, detail.skill.display_name, detail);
  return detail;
}
