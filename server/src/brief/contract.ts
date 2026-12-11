import { createHash } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';
import type { WorktreeMode } from '../runtime/worktree.js';

/**
 * assistant.brief.v1 (design §3.1): Markdown + YAML front matter. The six sections are the contract
 * handed to an executor; acceptance commands are re-run by the control plane, so only allowlisted
 * prefixes are accepted and they are spawned as argv (never through a shell).
 */
export const BRIEF_SCHEMA = 'assistant.brief.v1';
export const BRIEF_SECTIONS = ['目标', '文件清单', '参照模式', '验收命令', '禁止清单', '交付格式'] as const;
export type BriefSection = (typeof BRIEF_SECTIONS)[number];
export const BRIEF_COMMAND_ALLOWLIST: readonly (readonly string[])[] = [['bun'], ['task'], ['go', 'test'], ['cargo', 'test'], ['openspec', 'validate']];
const MAX_BRIEF_CHARS = 64_000;
const MAX_COMMANDS = 5;

export type BriefFrontMatter = {
  schema: typeof BRIEF_SCHEMA;
  brief_ref?: string;
  title: string;
  bot_ref?: string;
  runtime_ref?: string;
  repo?: string;
  base: string;
  lease_mode: Extract<WorktreeMode, 'isolated_worktree' | 'inherit_readonly'>;
  budget_minor?: number;
  approval_tier: number;
  goal_ref?: string;
};

export type AcceptanceCommand = { command: string; argv: string[] };

export type ParsedBrief = {
  front: BriefFrontMatter;
  sections: Record<BriefSection, string>;
  file_globs: string[];
  checks: AcceptanceCommand[];
  /** sha256 of the normalized brief (front matter minus control-plane fields + sections) */
  digest_sha256: string;
  normalized: string;
};

const fail = (code: string, message: string, details?: Record<string, unknown>): never => {
  throw new ControlPlaneApiError(400, code, message, false, 'fix_brief', undefined, details);
};

/** Flat `key: value` YAML subset; nested values, anchors and multi-line scalars are rejected. */
function parseFrontMatter(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const text = line.replace(/\s+#.*$/, '').trimEnd();
    if (!text.trim()) continue;
    const m = text.match(/^([a-z_][a-z0-9_]*):\s*(.*)$/);
    if (!m) fail('brief_front_matter_invalid', `Unsupported front matter line: ${text.slice(0, 80)}`);
    let value = m![2]!.trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[m![1]!] = value;
  }
  return out;
}

/** Split a command into argv honouring single/double quotes; unquoted shell operators are rejected. */
export function splitCommand(command: string): string[] {
  const argv: string[] = [];
  let cur = '';
  let quote: '"' | "'" | undefined;
  let has = false;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (has) argv.push(cur); cur = ''; has = false; continue; }
    if (';|&<>`$\\'.includes(ch)) fail('brief_command_not_allowed', 'Acceptance commands cannot use shell operators.', { command });
    cur += ch;
    has = true;
  }
  if (quote) fail('brief_command_not_allowed', 'Unterminated quote in acceptance command.', { command });
  if (has) argv.push(cur);
  return argv;
}

function parseCommands(section: string): AcceptanceCommand[] {
  const lines = section.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const commands = lines.map((l) => {
    const fenced = l.match(/`([^`]+)`/);
    return (fenced ? fenced[1]! : l.replace(/^(?:[-*]|\d+[.)])\s+/, '')).trim();
  }).filter(Boolean);
  if (commands.length < 1 || commands.length > MAX_COMMANDS) {
    fail('brief_commands_invalid', `验收命令 needs 1–${MAX_COMMANDS} commands.`, { count: commands.length });
  }
  return commands.map((command) => {
    const argv = splitCommand(command);
    const allowed = BRIEF_COMMAND_ALLOWLIST.some((prefix) => prefix.every((p, i) => argv[i] === p));
    if (!allowed) fail('brief_command_not_allowed', 'Acceptance command prefix is not allowlisted.', { command, allowlist: BRIEF_COMMAND_ALLOWLIST.map((p) => p.join(' ')) });
    return { command: command.replace(/\s+/g, ' '), argv };
  });
}

const CONTROL_FIELDS = new Set(['brief_ref', 'digest_sha256', 'bypass']);

export function parseBrief(markdown: unknown): ParsedBrief {
  if (typeof markdown !== 'string' || !markdown.trim()) fail('brief_invalid', 'Brief markdown is required.');
  const text = (markdown as string).replace(/\r\n?/g, '\n');
  if (text.length > MAX_BRIEF_CHARS) fail('brief_too_large', `Brief exceeds ${MAX_BRIEF_CHARS} characters.`);
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!fm) fail('brief_front_matter_invalid', 'Brief must start with YAML front matter.');
  const meta = parseFrontMatter(fm![1]!);
  if (meta.schema !== BRIEF_SCHEMA) fail('brief_front_matter_invalid', `schema must be ${BRIEF_SCHEMA}.`);
  const body = text.slice(fm![0].length);

  const sections = {} as Record<BriefSection, string>;
  const chunks = body.split(/^##\s+/m).slice(1);
  for (const chunk of chunks) {
    const nl = chunk.indexOf('\n');
    const heading = (nl < 0 ? chunk : chunk.slice(0, nl)).replace(/\s+#.*$/, '').trim();
    const name = BRIEF_SECTIONS.find((s) => heading === s || heading.startsWith(`${s} `));
    if (name) sections[name] = (nl < 0 ? '' : chunk.slice(nl + 1)).trim();
  }
  const missing = BRIEF_SECTIONS.filter((s) => !sections[s]);
  if (missing.length) {
    throw new ControlPlaneApiError(400, 'brief_section_missing', `Brief is missing required sections: ${missing.join(', ')}.`, false, 'fix_brief', undefined, { missing });
  }

  const title = (meta.title ?? '').trim();
  if (!title) fail('brief_front_matter_invalid', 'title is required.');
  const leaseMode = (meta.lease_mode ?? 'isolated_worktree') as BriefFrontMatter['lease_mode'];
  if (leaseMode !== 'isolated_worktree' && leaseMode !== 'inherit_readonly') fail('brief_front_matter_invalid', 'lease_mode must be isolated_worktree or inherit_readonly.');
  const tier = meta.approval_tier === undefined ? 1 : Number(meta.approval_tier);
  if (!Number.isInteger(tier) || tier < 0 || tier > 3) fail('brief_front_matter_invalid', 'approval_tier must be 0–3.');
  const budget = meta.budget_minor === undefined || meta.budget_minor === 'null' ? undefined : Number(meta.budget_minor);
  if (budget !== undefined && (!Number.isInteger(budget) || budget < 0 || budget > 1_000_000)) fail('brief_front_matter_invalid', 'budget_minor must be a non-negative integer.');
  const base = (meta.base ?? 'develop').trim();
  if (!/^[a-zA-Z0-9._/-]{1,120}$/.test(base) || base.includes('..')) fail('brief_front_matter_invalid', 'base must be a valid branch name.');
  const opt = (k: string) => (meta[k] && meta[k] !== 'null' && meta[k] !== 'auto' ? meta[k]!.slice(0, 120) : undefined);

  const front: BriefFrontMatter = {
    schema: BRIEF_SCHEMA,
    ...(opt('brief_ref') ? { brief_ref: opt('brief_ref') } : {}),
    title: title.slice(0, 200),
    ...(opt('bot_ref') ? { bot_ref: opt('bot_ref') } : {}),
    ...(opt('runtime_ref') ? { runtime_ref: opt('runtime_ref') } : {}),
    ...(opt('repo') ? { repo: opt('repo') } : {}),
    base,
    lease_mode: leaseMode,
    ...(budget !== undefined ? { budget_minor: budget } : {}),
    approval_tier: tier,
    ...(opt('goal_ref') ? { goal_ref: opt('goal_ref') } : {}),
  };
  const checks = parseCommands(sections['验收命令']);
  const file_globs = sections['文件清单'].split('\n').map((l) => l.replace(/^(?:[-*]|\d+[.)])\s+/, '').replace(/`/g, '').trim()).filter((l) => l && !l.startsWith('#'));

  // Normalized form: sorted non-control front matter + sections in canonical order, whitespace-trimmed.
  const normFront = Object.keys(meta).filter((k) => !CONTROL_FIELDS.has(k)).sort().map((k) => `${k}: ${meta[k]}`).join('\n');
  const normalized = [normFront, ...BRIEF_SECTIONS.map((s) => `## ${s}\n${sections[s].split('\n').map((l) => l.trimEnd()).join('\n')}`)].join('\n\n');
  const digest_sha256 = createHash('sha256').update(normalized).digest('hex');
  return { front, sections, file_globs, checks, digest_sha256, normalized };
}

/** Minimal glob → RegExp for 文件清单 scope checks (`**`, `*`, `?`). */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export const inScope = (path: string, globs: string[]) => globs.some((g) => globToRegExp(g).test(path.replace(/^\$WT\//, '').replace(/^\.\//, '')));
