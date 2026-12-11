import { AssetAndMemoryService, assetAndMemoryFor } from '../assets-hub/asset-and-memory-service.js';
import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { ControlPlane } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { ensureMemoryTables } from '../db/migrate.js';
import { assistantMemoryEntries, assistantSkills } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';

function skillAssetRef(ref: string) {
  return /^skill_[\w-]{3,80}$/.test(ref) ? ref.replace(/^skill_/, 'skl_') : 'skl_' + createHash('sha256').update(ref).digest('hex');
}

export const MEMORY_SCOPES = ['user_core', 'bot_core', 'episodic', 'skill_draft'] as const;
export type MemoryScopeKind = (typeof MEMORY_SCOPES)[number];

export interface MemoryEntry {
  entry_ref: string;
  owner_ref: string;
  scope_kind: MemoryScopeKind;
  bot_ref: string | null;
  title: string;
  content: string;
  tags: string[];
  source_ref: string | null;
  locked: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
  trigger_hint?: string;
}

export interface ActiveSkillEntry {
  skill_ref: string;
  owner_ref: string;
  bot_ref: string | null;
  name: string;
  display_name: string;
  title: string;
  description: string;
  trigger_hint: string;
  skill_markdown: string;
  source: 'agent_made' | 'imported' | 'local' | 'yeisme';
  state: 'enabled' | 'disabled' | 'invalid';
  used_by: string[];
  source_run_ref: string | null;
  source_entry_ref: string | null;
  revision: number;
  updated_at: string;
}

export interface CreateMemoryEntryInput {
  scope_kind?: MemoryScopeKind;
  bot_ref?: string | null;
  title?: string;
  content: string;
  tags?: string[];
  source_ref?: string | null;
  locked?: boolean;
}

export interface UpdateMemoryEntryInput {
  scope_kind?: MemoryScopeKind;
  bot_ref?: string | null;
  title?: string;
  content?: string;
  tags?: string[];
  source_ref?: string | null;
  locked?: boolean;
}

export interface ProposeSkillInput {
  botRef?: string | null;
  title: string;
  trigger_hint?: string;
  skill_markdown: string;
  source_run_ref?: string | null;
  tags?: string[];
}

export function isMemoryScopeKind(value: unknown): value is MemoryScopeKind {
  return typeof value === 'string' && (MEMORY_SCOPES as readonly string[]).includes(value);
}

function parseJsonValue<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  return new Date().toISOString();
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const t = item.trim().slice(0, 80);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 24) break;
  }
  return out;
}

function extractTriggerFromTags(tags: string[]): string {
  for (const tag of tags) {
    if (tag.startsWith('trigger:')) {
      const rest = tag.slice('trigger:'.length).trim();
      if (rest) return rest;
    }
  }
  return '';
}

export function parseSkillMarkdown(
  markdown: string,
  fallbackTitle = '',
  fallbackTrigger = '',
): { title: string; trigger_hint: string; body: string; raw: string } {
  const raw = markdown.trim();
  let title = fallbackTitle.trim();
  let triggerHint = fallbackTrigger.trim();
  let body = raw;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const frontmatter = fmMatch[1] ?? '';
    body = (fmMatch[2] ?? '').trim();
    for (const line of frontmatter.split(/\r?\n/)) {
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, '');
      if (!val) continue;
      if ((key === 'name' || key === 'title') && !title) {
        title = val;
      } else if ((key === 'description' || key === 'trigger_hint' || key === 'trigger' || key === 'triggers') && !triggerHint) {
        triggerHint = val;
      }
    }
  }

  if (!title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1?.[1]) title = h1[1].trim();
  }
  if (!title) title = 'Untitled Skill';

  return { title, trigger_hint: triggerHint, body, raw };
}

export function formatSkillMarkdown(title: string, triggerHint: string, skillMarkdown: string): string {
  const trimmed = skillMarkdown.trim();
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(trimmed)) {
    return trimmed;
  }
  const safeTitle = title.replace(/\r?\n/g, ' ').trim() || 'Untitled Skill';
  const safeTrigger = triggerHint.replace(/\r?\n/g, ' ').trim();
  const fmLines = ['---', `name: ${safeTitle}`];
  if (safeTrigger) fmLines.push(`description: ${safeTrigger}`);
  fmLines.push('---', '', trimmed);
  return fmLines.join('\n');
}

function slugifySkillName(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return ascii || 'custom-skill';
}

function tokenizeQuery(input: string): string[] {
  const normalized = input.toLowerCase().trim();
  if (!normalized) return [];
  const words = normalized
    .split(/[\s,，。；;、|/\\:：()[\]{}"'!?！？]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 || /[\u4e00-\u9fff]/.test(w));

  const bigrams: string[] = [];
  const cjkRuns = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      bigrams.push(run.slice(i, i + 2));
    }
  }

  return [...new Set([...words, ...bigrams])];
}

function scoreTextMatch(
  query: string,
  fields: { title?: string; content?: string; tags?: string[]; triggerHint?: string },
): number {
  const q = query.toLowerCase().trim();
  if (!q) return 0;

  const title = (fields.title ?? '').toLowerCase();
  const content = (fields.content ?? '').toLowerCase();
  const trigger = (fields.triggerHint ?? '').toLowerCase();
  const tagsJoined = (fields.tags ?? []).join(' ').toLowerCase();

  let score = 0;
  if (title.includes(q)) score += 12;
  if (trigger && trigger.includes(q)) score += 12;
  if (tagsJoined.includes(q)) score += 9;
  if (content.includes(q)) score += 7;

  // Also check if query contains a full trigger clause (e.g. prompt="帮我写本周周报", trigger="周报, weekly report")
  if (trigger) {
    const clauses = trigger
      .split(/[,，;|/\n]+/)
      .map((c) => c.trim())
      .filter((c) => c.length >= 2);
    for (const clause of clauses) {
      if (q.includes(clause)) score += 14;
    }
  }

  const tokens = tokenizeQuery(q);
  for (const tok of tokens) {
    if (title.includes(tok)) score += 4;
    if (trigger && trigger.includes(tok)) score += 4;
    if (tagsJoined.includes(tok)) score += 3;
    if (content.includes(tok)) score += 2;
  }

  if (trigger) {
    const triggerTokens = tokenizeQuery(trigger);
    for (const tok of triggerTokens) {
      if (q.includes(tok)) score += 3;
    }
  }

  return score;
}

/**
 * Three-Tier Editable Persistent Memory + Layer 3 SKILL.md Procedural Evolution Service.
 * - Layer 1: Core Memory (`user_core`, `bot_core`) — always injected into prompt context (bounded).
 * - Layer 2: Episodic Recall (`episodic`) — keyword/relevance ranked retrieval.
 * - Layer 3: Procedural Skills (`skill_draft` -> `assistant_skills`) — SKILL.md compatible evolution & injection.
 */
export class MemoryService {
  private entries = new Map<string, MemoryEntry>();
  private skills = new Map<string, ActiveSkillEntry>();


  readonly governance: AssetAndMemoryService;

  constructor(private readonly control?: ControlPlane) {
    this.governance = control ? assetAndMemoryFor(control.store) : new AssetAndMemoryService();
  }

  async settle(): Promise<void> {
    await this.governance.settle();
  }

  reset(): void {
    this.entries.clear();
    this.skills.clear();

  }

  async attach(db: AssistantDb): Promise<void> {
    await ensureMemoryTables(db);
    await this.governance.attach(db);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS assistant_skills (
        skill_ref text PRIMARY KEY,
        owner_ref text NOT NULL,
        state text NOT NULL DEFAULT 'enabled',
        revision integer NOT NULL DEFAULT 1,
        data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);


    const entryRows = await db.select().from(assistantMemoryEntries);
    for (const r of entryRows) {
      if (!isMemoryScopeKind(r.scopeKind)) continue;
      const tags = normalizeTags(parseJsonValue<unknown>(r.tagsJson, []));
      const triggerHint =
        r.scopeKind === 'skill_draft'
          ? parseSkillMarkdown(r.content, r.title, extractTriggerFromTags(tags)).trigger_hint
          : undefined;
      this.entries.set(r.entryRef, {
        entry_ref: r.entryRef,
        owner_ref: r.ownerRef,
        scope_kind: r.scopeKind,
        bot_ref: r.botRef ?? null,
        title: r.title,
        content: r.content,
        tags,
        source_ref: r.sourceRef ?? null,
        locked: r.locked === 1,
        revision: r.revision,
        created_at: toIso(r.createdAt),
        updated_at: toIso(r.updatedAt),
        ...(triggerHint ? { trigger_hint: triggerHint } : {}),
      });
    }

    const skillRows = await db.select().from(assistantSkills);
    for (const r of skillRows) {
      if (r.ownerRef === 'system') continue;
      const raw = parseJsonValue<Record<string, unknown>>(r.dataJson, {});
      const skillMarkdown =
        typeof raw.skill_markdown === 'string' && raw.skill_markdown.trim()
          ? raw.skill_markdown
          : formatSkillMarkdown(
              typeof raw.display_name === 'string' ? raw.display_name : typeof raw.name === 'string' ? raw.name : r.skillRef,
              typeof raw.trigger_hint === 'string' ? raw.trigger_hint : typeof raw.description === 'string' ? raw.description : '',
              typeof raw.description === 'string' ? raw.description : '',
            );
      const parsed = parseSkillMarkdown(
        skillMarkdown,
        typeof raw.title === 'string'
          ? raw.title
          : typeof raw.display_name === 'string'
            ? raw.display_name
            : typeof raw.name === 'string'
              ? raw.name
              : r.skillRef,
        typeof raw.trigger_hint === 'string'
          ? raw.trigger_hint
          : typeof raw.description === 'string'
            ? raw.description
            : '',
      );
      const item: ActiveSkillEntry = {
        skill_ref: r.skillRef,
        owner_ref: r.ownerRef,
        bot_ref: typeof raw.bot_ref === 'string' && raw.bot_ref.trim() ? raw.bot_ref.trim() : null,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : slugifySkillName(parsed.title),
        display_name: typeof raw.display_name === 'string' && raw.display_name.trim() ? raw.display_name : parsed.title,
        title: parsed.title,
        description: typeof raw.description === 'string' ? raw.description : parsed.trigger_hint,
        trigger_hint: parsed.trigger_hint,
        skill_markdown: skillMarkdown,
        source:
          raw.source === 'agent_made' || raw.source === 'imported' || raw.source === 'local' || raw.source === 'yeisme'
            ? raw.source
            : 'agent_made',
        state: r.state === 'disabled' || r.state === 'invalid' ? r.state : 'enabled',
        used_by: Array.isArray(raw.used_by) ? raw.used_by.filter((x): x is string => typeof x === 'string') : [],
        source_run_ref: typeof raw.source_run_ref === 'string' ? raw.source_run_ref : null,
        source_entry_ref: typeof raw.source_entry_ref === 'string' ? raw.source_entry_ref : null,
        revision: r.revision,
        updated_at: toIso(r.updatedAt),
      };
      this.skills.set(item.skill_ref, item);
    }
    // Older databases have live content but no governance rows. Bootstrap only assets
    // with no version history, so a revoked (or missing) ACL is never recreated.
    for (const entry of this.entries.values()) {
      if (!this.governance.hasHistory(entry.owner_ref, entry.entry_ref)) this.governance.publish(entry.owner_ref, entry.entry_ref, entry.title, { ...entry });
    }
    for (const skill of this.skills.values()) {
      const ref = skillAssetRef(skill.skill_ref);
      if (!this.governance.hasHistory(skill.owner_ref, ref)) this.governance.publish(skill.owner_ref, ref, skill.title, { ...skill });
    }
    if (this.control) {
      for (const artifact of this.control.store.artifacts.values()) {
        if (!this.governance.hasHistory(artifact.owner_ref, artifact.artifact_ref)) this.control.artifacts.snapshotVersion(artifact);
      }
      for (const { owner_ref, template } of this.control.store.promptTemplates.values()) {
        if (!this.governance.hasHistory(owner_ref, template.id)) this.governance.publish(owner_ref, template.id, template.name, { ...template });
      }
    }
    await this.settle();
  }

  private persistEntry(entry: MemoryEntry, receipt?: string): void {
    const createdAt = new Date(entry.created_at);
    const updatedAt = new Date(entry.updated_at);
    this.governance.publish(entry.owner_ref, entry.entry_ref, entry.title, { ...entry }, true, { receipt, persist: db =>
      db
        .insert(assistantMemoryEntries)
        .values({
          entryRef: entry.entry_ref,
          ownerRef: entry.owner_ref,
          scopeKind: entry.scope_kind,
          botRef: entry.bot_ref,
          title: entry.title,
          content: entry.content,
          tagsJson: entry.tags,
          sourceRef: entry.source_ref,
          locked: entry.locked ? 1 : 0,
          revision: entry.revision,
          createdAt,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [assistantMemoryEntries.entryRef],
          set: {
            scopeKind: sql`excluded.scope_kind`,
            botRef: sql`excluded.bot_ref`,
            title: sql`excluded.title`,
            content: sql`excluded.content`,
            tagsJson: sql`excluded.tags_json`,
            sourceRef: sql`excluded.source_ref`,
            locked: sql`excluded.locked`,
            revision: sql`excluded.revision`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
    });
  }

  private persistEntryDelete(entry: MemoryEntry): void {
    this.governance.publish(entry.owner_ref, entry.entry_ref, entry.title, { deleted: true }, true, {
      persist: db => db.delete(assistantMemoryEntries).where(eq(assistantMemoryEntries.entryRef, entry.entry_ref)),
    });
  }

  private persistSkill(skill: ActiveSkillEntry): void {

    const updatedAt = new Date(skill.updated_at);
    this.governance.publish(skill.owner_ref, skillAssetRef(skill.skill_ref), skill.title, { ...skill }, true, { persist: db =>
      db
        .insert(assistantSkills)
        .values({
          skillRef: skill.skill_ref,
          ownerRef: skill.owner_ref,
          state: skill.state,
          revision: skill.revision,
          dataJson: skill,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [assistantSkills.skillRef],
          set: {
            state: sql`excluded.state`,
            revision: sql`excluded.revision`,
            dataJson: sql`excluded.data_json`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
    });
  }

  private persistSkillDelete(skillRef: string): void {
    this.governance.write(db => db.delete(assistantSkills).where(eq(assistantSkills.skillRef, skillRef)));
  }

  // ---------- Layer 1 & General Entry CRUD ----------

  getEntry(owner: string, entryRef: string): MemoryEntry {
    const entry = this.entries.get(entryRef);
    if (!entry || entry.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Memory entry not found.');
    }
    return { ...entry, tags: [...entry.tags] };
  }

  listEntries(
    owner: string,
    filter: { scope?: string; botRef?: string | null; q?: string; limit?: number } = {},
  ): MemoryEntry[] {
    const scopeFilter = filter.scope?.trim();
    if (scopeFilter && scopeFilter !== 'all' && !isMemoryScopeKind(scopeFilter)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid memory scope: ${scopeFilter}`);
    }
    const botFilter = filter.botRef === undefined ? undefined : filter.botRef ? filter.botRef.trim() : null;
    const query = filter.q?.trim() ?? '';

    const matched: Array<{ entry: MemoryEntry; score: number }> = [];
    for (const entry of this.entries.values()) {
      if (entry.owner_ref !== owner) continue;
      if (scopeFilter && scopeFilter !== 'all' && entry.scope_kind !== scopeFilter) continue;
      if (botFilter !== undefined && botFilter !== null && botFilter !== '') {
        if (entry.scope_kind === 'bot_core' && entry.bot_ref !== botFilter) continue;
        if (
          (entry.scope_kind === 'episodic' || entry.scope_kind === 'skill_draft') &&
          entry.bot_ref !== null &&
          entry.bot_ref !== botFilter
        ) {
          continue;
        }
      }

      if (query) {
        const s = scoreTextMatch(query, {
          title: entry.title,
          content: entry.content,
          tags: entry.tags,
          triggerHint: entry.trigger_hint,
        });
        if (s <= 0) continue;
        const botBonus = botFilter && entry.bot_ref === botFilter ? 2 : 0;
        matched.push({ entry, score: s + botBonus });
      } else {
        matched.push({ entry, score: 0 });
      }
    }

    matched.sort((a, b) => {
      if (query && b.score !== a.score) return b.score - a.score;
      if (a.entry.locked !== b.entry.locked) return a.entry.locked ? -1 : 1;
      return b.entry.updated_at.localeCompare(a.entry.updated_at);
    });

    const limit =
      typeof filter.limit === 'number' && Number.isFinite(filter.limit)
        ? Math.max(1, Math.min(200, Math.floor(filter.limit)))
        : 100;

    return matched.slice(0, limit).map(({ entry }) => ({ ...entry, tags: [...entry.tags] }));
  }

  createEntry(owner: string, input: CreateMemoryEntryInput): MemoryEntry {
    const scope: MemoryScopeKind = input.scope_kind ?? 'episodic';
    if (!isMemoryScopeKind(scope)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid scope_kind: ${String(input.scope_kind)}`);
    }
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (!content) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'content is required.');
    }
    if (content.length > 20_000) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'content is too long.');
    }

    const rawTitle = typeof input.title === 'string' ? input.title.trim() : '';
    const title = (rawTitle || content.split(/\r?\n/)[0]!.slice(0, 80)).slice(0, 200);
    const botRef =
      scope === 'user_core'
        ? null
        : typeof input.bot_ref === 'string' && input.bot_ref.trim()
          ? input.bot_ref.trim()
          : null;
    const tags = normalizeTags(input.tags);
    const sourceRef =
      typeof input.source_ref === 'string' && input.source_ref.trim() ? input.source_ref.trim() : null;
    const locked = input.locked === true;
    const nowIso = new Date().toISOString();
    const triggerHint =
      scope === 'skill_draft'
        ? parseSkillMarkdown(content, title, extractTriggerFromTags(tags)).trigger_hint
        : undefined;

    const entry: MemoryEntry = {
      entry_ref: `mem_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      owner_ref: owner,
      scope_kind: scope,
      bot_ref: botRef,
      title,
      content,
      tags,
      source_ref: sourceRef,
      locked,
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
      ...(triggerHint ? { trigger_hint: triggerHint } : {}),
    };

    this.governance.intercept(owner, entry.entry_ref, null, entry.content, entry.bot_ref, { entry, revision: null });
    this.persistEntry(entry);
    this.entries.set(entry.entry_ref, entry);
    return { ...entry, tags: [...entry.tags] };
  }

  updateEntry(
    owner: string,
    entryRef: string,
    patch: UpdateMemoryEntryInput,
    expectedRevision?: number,
  ): MemoryEntry {
    const existing = this.entries.get(entryRef);
    if (!existing || existing.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Memory entry not found.');
    }
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Memory entry changed elsewhere; reload and retry.', true, 'reload');
    }

    const willUnlock = patch.locked === false;
    const mutatingBody =
      patch.title !== undefined ||
      patch.content !== undefined ||
      patch.scope_kind !== undefined ||
      patch.bot_ref !== undefined ||
      patch.tags !== undefined;
    if (existing.locked && mutatingBody && !willUnlock) {
      throw new ControlPlaneApiError(409, 'entry_locked', 'Memory entry is locked; unlock it before editing.');
    }

    let nextScope = existing.scope_kind;
    if (patch.scope_kind !== undefined) {
      if (!isMemoryScopeKind(patch.scope_kind)) {
        throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid scope_kind: ${String(patch.scope_kind)}`);
      }
      nextScope = patch.scope_kind;
    }

    let nextContent = existing.content;
    if (patch.content !== undefined) {
      if (typeof patch.content !== 'string' || !patch.content.trim()) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'content must be a non-empty string.');
      }
      nextContent = patch.content.trim().slice(0, 20_000);
    }

    let nextTitle = existing.title;
    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string' || !patch.title.trim()) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'title must be a non-empty string.');
      }
      nextTitle = patch.title.trim().slice(0, 200);
    }

    const nextBotRef =
      nextScope === 'user_core'
        ? null
        : patch.bot_ref !== undefined
          ? (typeof patch.bot_ref === 'string' && patch.bot_ref.trim() ? patch.bot_ref.trim() : null)
          : existing.bot_ref;
    const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags;
    const nextSourceRef =
      patch.source_ref !== undefined
        ? (typeof patch.source_ref === 'string' && patch.source_ref.trim() ? patch.source_ref.trim() : null)
        : existing.source_ref;
    const nextLocked = patch.locked !== undefined ? Boolean(patch.locked) : existing.locked;
    const triggerHint =
      nextScope === 'skill_draft'
        ? parseSkillMarkdown(nextContent, nextTitle, extractTriggerFromTags(nextTags)).trigger_hint
        : undefined;

    const updated: MemoryEntry = {
      ...existing,
      scope_kind: nextScope,
      bot_ref: nextBotRef,
      title: nextTitle,
      content: nextContent,
      tags: nextTags,
      source_ref: nextSourceRef,
      locked: nextLocked,
      revision: existing.revision + 1,
      updated_at: new Date().toISOString(),
      ...(triggerHint ? { trigger_hint: triggerHint } : {}),
    };

    this.governance.intercept(owner, entryRef, existing.content, updated.content, updated.bot_ref, { entry: updated, revision: existing.revision });
    this.persistEntry(updated);
    this.entries.set(entryRef, updated);
    return { ...updated, tags: [...updated.tags] };
  }

  commitProposal(owner: string, payload: Record<string, unknown>, receipt: string) {
    const entry = payload.entry as MemoryEntry;
    const current = this.entries.get(entry.entry_ref);
    if (entry.owner_ref !== owner || (current?.revision ?? null) !== payload.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'The reviewed memory has changed.');
    }
    if (payload.deleted) {
      this.governance.write(tx => tx.delete(assistantMemoryEntries).where(eq(assistantMemoryEntries.entryRef, entry.entry_ref)));
      this.governance.publish(owner, entry.entry_ref, entry.title, { deleted: true }, true, { receipt });
      this.governance.afterCommit(() => this.entries.delete(entry.entry_ref));
    } else {
      const next = { ...entry, updated_at: new Date().toISOString() };
      this.persistEntry(next, receipt);
      this.governance.afterCommit(() => this.entries.set(next.entry_ref, next));
    }
  }

  deleteEntry(owner: string, entryRef: string): { deleted: true; entry_ref: string } {
    const existing = this.entries.get(entryRef);
    if (!existing || existing.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Memory entry not found.');
    }
    if (existing.locked) {
      throw new ControlPlaneApiError(409, 'entry_locked', 'Memory entry is locked; unlock it before deleting.');
    }
    this.governance.intercept(owner, entryRef, existing.content, '', existing.bot_ref, { entry: existing, revision: existing.revision, deleted: true });
    this.entries.delete(entryRef);
    this.persistEntryDelete(existing);
    return { deleted: true, entry_ref: entryRef };
  }

  buildCorePromptContext(owner: string, botRef?: string | null, maxChars = 2400): string {
    const budget = Math.max(0, Math.floor(maxChars));
    if (budget === 0) return '';

    const userCore = this.listEntries(owner, { scope: 'user_core', limit: 50 });
    const botCore = botRef ? this.listEntries(owner, { scope: 'bot_core', botRef, limit: 50 }) : [];

    if (userCore.length === 0 && botCore.length === 0) return '';

    const formatLine = (e: MemoryEntry) => {
      const cleanTitle = e.title.replace(/\s+/g, ' ').trim();
      const cleanContent = e.content.replace(/\s+/g, ' ').trim();
      if (!cleanTitle || cleanContent.startsWith(cleanTitle)) {
        return `- ${cleanContent}`;
      }
      return `- ${cleanTitle}: ${cleanContent}`;
    };

    const buildSection = (heading: string, items: MemoryEntry[], charLimit: number): string => {
      if (items.length === 0 || charLimit <= heading.length + 2) return '';
      const lines: string[] = [heading];
      let used = heading.length;
      for (const item of items) {
        let line = formatLine(item);
        const needed = 1 + line.length;
        if (used + needed > charLimit) {
          const avail = charLimit - used - 2;
          if (avail > 16) {
            line = `${line.slice(0, avail - 1)}…`;
            lines.push(line);
          }
          break;
        }
        lines.push(line);
        used += needed;
      }
      return lines.length > 1 ? lines.join('\n') : '';
    };

    if (userCore.length > 0 && botCore.length > 0) {
      const half = Math.floor((budget - 2) / 2);
      const userBlock = buildSection('### USER MEMORY', userCore, half);
      const remaining = budget - userBlock.length - (userBlock ? 2 : 0);
      const botBlock = buildSection('### BOT MEMORY', botCore, remaining);
      return [userBlock, botBlock].filter(Boolean).join('\n\n').slice(0, budget);
    }

    if (userCore.length > 0) {
      return buildSection('### USER MEMORY', userCore, budget).slice(0, budget);
    }
    return buildSection('### BOT MEMORY', botCore, budget).slice(0, budget);
  }

  // ---------- Layer 2 Episodic Recall ----------

  searchEpisodic(
    owner: string,
    query: string,
    opts: { botRef?: string | null; limit?: number } = {},
  ): MemoryEntry[] {
    const limit = typeof opts.limit === 'number' && Number.isFinite(opts.limit) ? Math.max(1, Math.min(50, Math.floor(opts.limit))) : 8;
    return this.listEntries(owner, {
      scope: 'episodic',
      botRef: opts.botRef,
      q: query,
      limit,
    });
  }

  searchForTool(
    owner: string,
    query: string,
    opts: { botRef?: string | null; scope?: 'all' | 'user_core' | 'bot_core' | 'episodic'; limit?: number } = {},
  ): MemoryEntry[] {
    const limit = typeof opts.limit === 'number' && Number.isFinite(opts.limit) ? Math.max(1, Math.min(20, Math.floor(opts.limit))) : 8;
    const scope = opts.scope && opts.scope !== 'all' ? opts.scope : undefined;
    if (scope) {
      return this.listEntries(owner, { scope, botRef: opts.botRef, q: query, limit });
    }
    // Search across user_core, bot_core, and episodic (exclude skill_draft from conversational memory_search)
    const candidates = this.listEntries(owner, { botRef: opts.botRef, q: query, limit: 50 }).filter(
      (e) => e.scope_kind !== 'skill_draft',
    );
    return candidates.slice(0, limit);
  }

  // ---------- Layer 3 Procedural Skills (SKILL.md compatible) ----------

  listSkills(owner: string, botRef?: string | null): ActiveSkillEntry[] {
    const out: ActiveSkillEntry[] = [];
    for (const skill of this.skills.values()) {
      if (skill.owner_ref !== owner) continue;
      if (botRef && skill.bot_ref !== null && skill.bot_ref !== botRef && !skill.used_by.includes(botRef)) {
        continue;
      }
      out.push({ ...skill, used_by: [...skill.used_by] });
    }
    out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return out;
  }

  listSkillDrafts(owner: string, botRef?: string | null): MemoryEntry[] {
    return this.listEntries(owner, { scope: 'skill_draft', botRef, limit: 100 });
  }

  proposeSkillFromRun(owner: string, input: ProposeSkillInput): MemoryEntry {
    const rawMarkdown = typeof input.skill_markdown === 'string' ? input.skill_markdown.trim() : '';
    const parsed = parseSkillMarkdown(rawMarkdown, input.title ?? '', input.trigger_hint ?? '');
    const title = (input.title?.trim() || parsed.title).slice(0, 200);
    const triggerHint = (input.trigger_hint?.trim() || parsed.trigger_hint).slice(0, 300);
    if (!rawMarkdown) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'skill_markdown is required.');
    }
    const formattedMarkdown = formatSkillMarkdown(title, triggerHint, rawMarkdown);
    const tags = normalizeTags([
      ...(input.tags ?? []),
      ...(triggerHint ? [`trigger:${triggerHint}`] : []),
    ]);

    return this.createEntry(owner, {
      scope_kind: 'skill_draft',
      bot_ref: input.botRef ?? null,
      title,
      content: formattedMarkdown,
      tags,
      source_ref: input.source_run_ref ?? null,
    });
  }

  approveSkillDraft(owner: string, entryRef: string): ActiveSkillEntry {
    const draft = this.entries.get(entryRef);
    if (!draft || draft.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Skill draft not found.');
    }
    if (draft.scope_kind !== 'skill_draft') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Memory entry is not a skill_draft.');
    }

    const parsed = parseSkillMarkdown(draft.content, draft.title, draft.trigger_hint ?? extractTriggerFromTags(draft.tags));
    const nowIso = new Date().toISOString();
    const skill: ActiveSkillEntry = {
      skill_ref: `skill_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      owner_ref: owner,
      bot_ref: draft.bot_ref,
      name: slugifySkillName(parsed.title),
      display_name: parsed.title,
      title: parsed.title,
      description: parsed.trigger_hint || parsed.body.slice(0, 160),
      trigger_hint: parsed.trigger_hint,
      skill_markdown: formatSkillMarkdown(parsed.title, parsed.trigger_hint, draft.content),
      source: 'agent_made',
      state: 'enabled',
      used_by: draft.bot_ref ? [draft.bot_ref] : [],
      source_run_ref: draft.source_ref,
      source_entry_ref: draft.entry_ref,
      revision: 1,
      updated_at: nowIso,
    };

    this.skills.set(skill.skill_ref, skill);
    this.persistSkill(skill);

    // Promote cleanly out of pending drafts
    this.entries.delete(entryRef);
    this.persistEntryDelete(draft);

    return { ...skill, used_by: [...skill.used_by] };
  }

  createOrImportSkill(
    owner: string,
    input: {
      botRef?: string | null;
      title?: string;
      trigger_hint?: string;
      skill_markdown: string;
      source?: 'agent_made' | 'imported' | 'local' | 'yeisme';
    },
  ): ActiveSkillEntry {
    const rawMarkdown = typeof input.skill_markdown === 'string' ? input.skill_markdown.trim() : '';
    if (!rawMarkdown) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'skill_markdown is required.');
    }
    const parsed = parseSkillMarkdown(rawMarkdown, input.title ?? '', input.trigger_hint ?? '');
    const title = (input.title?.trim() || parsed.title).slice(0, 200);
    const triggerHint = (input.trigger_hint?.trim() || parsed.trigger_hint).slice(0, 300);
    const botRef = typeof input.botRef === 'string' && input.botRef.trim() ? input.botRef.trim() : null;
    const nowIso = new Date().toISOString();

    const skill: ActiveSkillEntry = {
      skill_ref: `skill_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      owner_ref: owner,
      bot_ref: botRef,
      name: slugifySkillName(title),
      display_name: title,
      title,
      description: triggerHint || parsed.body.slice(0, 160),
      trigger_hint: triggerHint,
      skill_markdown: formatSkillMarkdown(title, triggerHint, rawMarkdown),
      source: input.source ?? 'imported',
      state: 'enabled',
      used_by: botRef ? [botRef] : [],
      source_run_ref: null,
      source_entry_ref: null,
      revision: 1,
      updated_at: nowIso,
    };

    this.skills.set(skill.skill_ref, skill);
    this.persistSkill(skill);
    return { ...skill, used_by: [...skill.used_by] };
  }

  updateSkill(
    owner: string,
    skillRef: string,
    patch: { state?: 'enabled' | 'disabled'; title?: string; trigger_hint?: string; skill_markdown?: string; bot_ref?: string | null },
  ): ActiveSkillEntry {
    const existing = this.skills.get(skillRef);
    if (!existing || existing.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Skill not found.');
    }
    const nextState =
      patch.state === 'enabled' || patch.state === 'disabled' ? patch.state : existing.state;
    const nextTitle = typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 200) : existing.title;
    const nextTrigger =
      typeof patch.trigger_hint === 'string' ? patch.trigger_hint.trim().slice(0, 300) : existing.trigger_hint;
    const nextMarkdown =
      typeof patch.skill_markdown === 'string' && patch.skill_markdown.trim()
        ? formatSkillMarkdown(nextTitle, nextTrigger, patch.skill_markdown)
        : existing.skill_markdown;
    const nextBotRef =
      patch.bot_ref !== undefined
        ? (typeof patch.bot_ref === 'string' && patch.bot_ref.trim() ? patch.bot_ref.trim() : null)
        : existing.bot_ref;

    const updated: ActiveSkillEntry = {
      ...existing,
      bot_ref: nextBotRef,
      title: nextTitle,
      display_name: nextTitle,
      name: slugifySkillName(nextTitle),
      trigger_hint: nextTrigger,
      description: nextTrigger || existing.description,
      skill_markdown: nextMarkdown,
      state: nextState,
      used_by: nextBotRef ? [nextBotRef] : existing.used_by,
      revision: existing.revision + 1,
      updated_at: new Date().toISOString(),
    };

    this.skills.set(skillRef, updated);
    this.persistSkill(updated);
    return { ...updated, used_by: [...updated.used_by] };
  }

  deleteSkill(owner: string, skillRef: string): { deleted: true; skill_ref: string } {
    const existing = this.skills.get(skillRef);
    if (!existing || existing.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Skill not found.');
    }
    this.skills.delete(skillRef);
    this.persistSkillDelete(skillRef);
    return { deleted: true, skill_ref: skillRef };
  }

  matchSkills(owner: string, botRef: string | null | undefined, prompt: string): ActiveSkillEntry[] {
    const q = prompt.trim();
    if (!q) return [];
    const active = this.listSkills(owner, botRef).filter((s) => s.state === 'enabled');
    const scored: Array<{ skill: ActiveSkillEntry; score: number }> = [];

    for (const skill of active) {
      const score = scoreTextMatch(q, {
        title: skill.title,
        triggerHint: skill.trigger_hint || skill.description,
      });
      if (score > 0) {
        const botBonus = botRef && skill.bot_ref === botRef ? 2 : 0;
        scored.push({ skill, score: score + botBonus });
      }
    }

    scored.sort((a, b) => b.score - a.score || b.skill.updated_at.localeCompare(a.skill.updated_at));
    return scored.slice(0, 3).map((s) => s.skill);
  }

  injectMatchingSkills(owner: string, botRef: string | null | undefined, prompt: string, maxChars = 2400): string {
    const matched = this.matchSkills(owner, botRef, prompt);
    if (matched.length === 0) return '';

    const budget = Math.max(0, Math.floor(maxChars));
    if (budget === 0) return '';

    const header = '### ACTIVE SKILLS';
    const blocks: string[] = [header];
    let used = header.length;

    for (const skill of matched) {
      const parsed = parseSkillMarkdown(skill.skill_markdown, skill.title, skill.trigger_hint);
      const triggerSuffix = skill.trigger_hint ? ` (trigger: ${skill.trigger_hint})` : '';
      const entryText = `#### ${skill.title}${triggerSuffix}\n${parsed.body || skill.skill_markdown}`;
      if (used + 2 + entryText.length > budget) {
        const avail = budget - used - 4;
        if (avail > 32) {
          blocks.push(`${entryText.slice(0, avail - 1)}…`);
        }
        break;
      }
      blocks.push(entryText);
      used += 2 + entryText.length;
    }

    return blocks.length > 1 ? blocks.join('\n\n') : '';
  }
}

const memoryServices = new WeakMap<ControlPlane, MemoryService>();

export function memoryFor(control: ControlPlane): MemoryService {
  let svc = memoryServices.get(control);
  if (!svc) {
    svc = new MemoryService(control);
    memoryServices.set(control, svc);
  }
  return svc;
}

export async function attachMemoryDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await memoryFor(control).attach(db);
}
