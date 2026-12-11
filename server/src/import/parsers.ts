/**
 * Pure, tolerant parsers: unknown JSON in, normalized items out. No I/O, no clock reads (callers pass `now`).
 *
 * Hermes and OpenClaw keep an agent identity (SOUL.md / AGENTS.md), `skills/<name>/SKILL.md` and
 * `cron/jobs.json` in a home directory; a client may send those as parsed JSON or as a `files` map.
 * agentes.chat is read through its documented migration bundle (`agenteschat.bundle`, version 1) by mapping
 * field names only; no code from that project is used.
 */
import { readSchedule } from './schedule.js';
import { MAX_ITEMS, type ImportSource, type ParseResult, type ParsedItem } from './types.js';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown, max = 4000): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const firstStr = (o: Rec, keys: string[], max?: number) => { for (const k of keys) { const s = str(o[k], max); if (s) return s; } return undefined; };

/** Array, `{list|items|jobs|entries: [...]}`, or a name-keyed map → entries with a fallback name. */
function entries(v: unknown, wrapperKeys: string[] = ['list', 'items', 'jobs', 'entries']): Array<{ key?: string; value: unknown }> {
  if (Array.isArray(v)) return v.map((value) => ({ value }));
  const o = rec(v);
  for (const k of wrapperKeys) {
    if (Array.isArray(o[k])) return (o[k] as unknown[]).map((value) => ({ value }));
    if (o[k] && typeof o[k] === 'object') return entries(o[k], []);
  }
  return Object.entries(o).filter(([, value]) => value && typeof value === 'object').map(([key, value]) => ({ key, value }));
}

function asJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return undefined; }
}

function frontmatter(md: string): { name?: string; description?: string; body: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { body: md };
  const out: { name?: string; description?: string; body: string } = { body: m[2] ?? '' };
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^(name|description):\s*(.*)$/);
    if (kv) (out as Rec)[kv[1]!] = kv[2]!.trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

const firstSentence = (s: string, max = 280) => {
  const one = s.replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  const cut = one.search(/[.!?。！？]\s|[。！？]/);
  return (cut > 8 && cut < max ? one.slice(0, cut + 1) : one.slice(0, max)).trim();
};

function botItem(name: string, role: string | undefined, extraNotes: string[]): ParsedItem {
  const notes = [...extraNotes];
  const full = role ?? '';
  if (full.length > 300) notes.push('role text was cut to 300 characters');
  return { kind: 'bot', name: name.slice(0, 80), notes, bot: { role_summary: full ? firstSentence(full, 300) : '' } };
}

function skillItem(name: string, description: string | undefined, notes: string[] = []): ParsedItem {
  return { kind: 'skill', name: name.slice(0, 80), notes: [...notes, 'only the name and description are registered; the SKILL.md body is not stored'], skill: { description: (description ?? '').slice(0, 400) } };
}

function routineItem(name: string, prompt: string | undefined, scheduleRaw: unknown, now: Date, notes: string[] = []): ParsedItem {
  const item: ParsedItem = { kind: 'routine', name: name.slice(0, 120), notes: [...notes] };
  if (!prompt) { item.unsupported = true; item.notes.push('routine has no prompt'); return item; }
  const sched = readSchedule(scheduleRaw, now);
  if (sched.unsupported) { item.unsupported = true; item.notes.push(sched.unsupported); return item; }
  if (sched.note) item.notes.push(sched.note);
  item.notes.push('becomes a todo with a due time; it never runs by itself');
  item.routine = { prompt: prompt.slice(0, 3000), schedule_label: sched.label, ...(sched.next_at ? { next_at: sched.next_at } : {}) };
  return item;
}

function finish(items: ParsedItem[], gaps: string[]): ParseResult {
  if (items.length > MAX_ITEMS) gaps.push(`only the first ${MAX_ITEMS} items are previewed`);
  return { items: items.slice(0, MAX_ITEMS), gaps };
}

/** Hermes (`~/.hermes`-shaped) and OpenClaw (`~/.openclaw`-shaped) share one tolerant reader. */
function parseLocalFramework(payload: unknown, source: 'hermes' | 'openclaw', now: Date): ParseResult {
  const p = rec(payload);
  const files = rec(p.files);
  const items: ParsedItem[] = [];
  const gaps: string[] = [];
  const label = source === 'hermes' ? 'Hermes' : 'OpenClaw';

  // Bots
  const botSrc = p.agents ?? p.bots ?? p.profiles;
  let bots = 0;
  for (const { key, value } of entries(botSrc)) {
    const o = rec(value);
    const name = firstStr(o, ['display_name', 'name', 'id'], 80) ?? str(key, 80);
    if (!name) continue;
    const role = firstStr(o, ['role_summary', 'role', 'description', 'persona', 'soul', 'instructions', 'identity'], 2000);
    const notes: string[] = [];
    if (o.model !== undefined || o.runtime !== undefined) notes.push('model and runtime settings are not imported; the bot uses this app\'s runtime');
    if (o.workspace !== undefined) notes.push('workspace paths are not imported');
    items.push(botItem(name, role, notes));
    bots += 1;
  }
  if (bots === 0) {
    const soul = str(p.soul, 4000) ?? str(files['SOUL.md'], 4000) ?? str(files['AGENTS.md'], 4000);
    const name = str(p.name, 80) ?? (soul ? label : undefined);
    if (name) items.push(botItem(name, soul, []));
  }

  // Skills
  const seenSkills = new Set<string>();
  const addSkill = (it: ParsedItem) => { const k = it.name.toLowerCase(); if (!seenSkills.has(k)) { seenSkills.add(k); items.push(it); } };
  for (const { key, value } of entries(p.skills)) {
    if (typeof value === 'string') { const n = str(value, 80); if (n) addSkill(skillItem(n, undefined)); continue; }
    const o = rec(value);
    const md = firstStr(o, ['markdown', 'content', 'body'], 20000);
    const fm = md ? frontmatter(md) : undefined;
    const name = firstStr(o, ['name', 'id', 'key'], 80) ?? fm?.name ?? str(key, 80);
    if (!name) continue;
    const desc = str(o.description, 400) ?? fm?.description ?? (fm ? firstSentence(fm.body, 200) : undefined);
    addSkill(skillItem(name, desc));
  }
  for (const [path, content] of Object.entries(files)) {
    const m = path.match(/(?:^|\/)skills\/([^/]+)\/SKILL\.md$/i);
    if (!m || typeof content !== 'string') continue;
    const fm = frontmatter(content);
    addSkill(skillItem(fm.name ?? m[1]!, fm.description ?? firstSentence(fm.body, 200)));
  }
  if (Array.isArray(p.skills) && p.skills.length === 0) gaps.push('no skills found');

  // Routines
  const cronSrc = p.cron ?? p.cron_jobs ?? p.jobs ?? p.routines ?? p.schedules ?? asJson(files['cron/jobs.json']);
  for (const { key, value } of entries(cronSrc)) {
    const o = rec(value);
    const payloadObj = rec(o.payload);
    const name = firstStr(o, ['name', 'title', 'id'], 120) ?? str(key, 120) ?? 'Imported routine';
    const prompt = firstStr(o, ['prompt', 'message', 'task', 'instructions', 'text'], 3000) ?? firstStr(payloadObj, ['message', 'text', 'prompt'], 3000);
    const sched = o.schedule ?? o.cron ?? o.cron_expr ?? o.expr ?? o.every ?? o.interval ?? o.at ?? o.trigger;
    const notes: string[] = [];
    if (o.enabled === false || o.active === false) notes.push('was disabled in the source');
    items.push(routineItem(name, prompt, sched, now, notes));
  }

  if (p.channels !== undefined || p.platforms !== undefined) gaps.push('messaging channels and platform links are not imported (connect them from the connectors page)');
  if (p.memory !== undefined || files['MEMORY.md'] !== undefined) gaps.push('memory files are not imported');
  return finish(items, gaps);
}

export function parseHermes(payload: unknown, now: Date): ParseResult { return parseLocalFramework(payload, 'hermes', now); }
export function parseOpenClaw(payload: unknown, now: Date): ParseResult { return parseLocalFramework(payload, 'openclaw', now); }

/** agentes.chat migration bundle: agents[], skills[{key, markdown}], channels[], routines[{trigger}], notes[]. */
export function parseAgentesChat(payload: unknown, now: Date): ParseResult {
  const p = rec(payload);
  const items: ParsedItem[] = [];
  const gaps: string[] = [];
  if (p.format !== 'agenteschat.bundle') gaps.push('payload has no format "agenteschat.bundle"; fields were read as written');
  const agentNames = new Map<string, string>();
  for (const { value } of entries(p.agents)) {
    const o = rec(value);
    const name = firstStr(o, ['name', 'handle', 'key'], 80);
    if (!name) continue;
    for (const k of ['key', 'handle', 'name']) { const v = str(o[k]); if (v) agentNames.set(v, name); }
    const notes: string[] = [];
    if (o.model) notes.push('model is not imported');
    if (o.appearance) notes.push('appearance is not imported');
    if (Array.isArray(o.skills) && o.skills.length) notes.push(`uses ${o.skills.length} skill(s); grant them from the bot's tools page after import`);
    items.push(botItem(name, firstStr(o, ['role', 'instructions'], 2000), notes));
  }
  for (const { value } of entries(p.skills)) {
    const o = rec(value);
    const md = str(o.markdown, 20000);
    const fm = md ? frontmatter(md) : undefined;
    const name = fm?.name ?? firstStr(o, ['name', 'key'], 80);
    if (!name) continue;
    items.push(skillItem(name, fm?.description ?? str(o.description, 400) ?? (fm ? firstSentence(fm.body, 200) : undefined)));
  }
  for (const { value } of entries(p.routines)) {
    const o = rec(value);
    const name = firstStr(o, ['name', 'key'], 120) ?? 'Imported routine';
    const agent = str(o.agent);
    const notes: string[] = agent ? [`ran as ${agentNames.get(agent) ?? agent}; the todo is not assigned to a bot`] : [];
    items.push(routineItem(name, str(o.prompt, 3000), o.trigger ?? o.schedule, now, notes));
  }
  for (const [k, label] of [['channels', 'channels'], ['notes', 'memory notes'], ['todo', 'follow-up to-dos']] as const) {
    const n = Array.isArray(p[k]) ? (p[k] as unknown[]).length : 0;
    if (n) gaps.push(`${n} ${label} have no counterpart and are not imported`);
  }
  return finish(items, gaps);
}

export function parseSource(source: ImportSource, payload: unknown, now: Date): ParseResult {
  if (source === 'hermes') return parseHermes(payload, now);
  if (source === 'openclaw') return parseOpenClaw(payload, now);
  return parseAgentesChat(payload, now);
}
