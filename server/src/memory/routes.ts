import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { isMemoryScopeKind, memoryFor } from './memory-service.js';

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const raw: unknown = await request.json().catch(() => ({}));
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/**
 * Three-Tier Persistent Memory & Procedural SKILL.md HTTP routes (owner-scoped).
 */
export async function dispatchMemoryRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/memory' && !p.startsWith('/v1/memory/')) return undefined;
  const m = request.method;
  if (m === 'OPTIONS') return undefined;

  const svc = memoryFor(control);

  // ---- Layer 1 & 2 Entries ----
  if (m === 'GET' && p === '/v1/memory/entries') {
    const scope = url.searchParams.get('scope') ?? undefined;
    const botRef = url.searchParams.get('bot_ref') ?? undefined;
    const q = url.searchParams.get('q') ?? undefined;
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw !== null && limitRaw !== '' ? Number(limitRaw) : undefined;
    const items = svc.listEntries(owner, {
      ...(scope ? { scope } : {}),
      ...(botRef !== undefined ? { botRef } : {}),
      ...(q ? { q } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    });
    return json({ items, total: items.length });
  }

  if (m === 'POST' && p === '/v1/memory/entries') {
    control.assertWritable();
    const input = await readBody(request);
    const scopeRaw = input.scope_kind ?? input.scope ?? 'episodic';
    if (!isMemoryScopeKind(scopeRaw)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Invalid scope_kind: ${String(scopeRaw)}`);
    }
    const created = svc.createEntry(owner, {
      scope_kind: scopeRaw,
      bot_ref: typeof input.bot_ref === 'string' ? input.bot_ref : input.bot_ref === null ? null : undefined,
      title: typeof input.title === 'string' ? input.title : undefined,
      content: typeof input.content === 'string' ? input.content : '',
      tags: Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === 'string') : undefined,
      source_ref: typeof input.source_ref === 'string' ? input.source_ref : null,
      locked: typeof input.locked === 'boolean' ? input.locked : undefined,
    });
    await svc.settle();
    return json(created, 201);
  }

  const entryMatch = p.match(/^\/v1\/memory\/entries\/([^/]+)$/);
  if (entryMatch) {
    const entryRef = decodeURIComponent(entryMatch[1]!);
    if (m === 'GET') {
      return json(svc.getEntry(owner, entryRef));
    }
    if (m === 'PATCH') {
      control.assertWritable();
      const input = await readBody(request);
      const ifMatch = request.headers.get('if-match')?.replace(/"/g, '');
      const expectedRevision =
        typeof input.expected_revision === 'number'
          ? input.expected_revision
          : ifMatch !== undefined && ifMatch !== ''
            ? Number(ifMatch)
            : undefined;
      const updated = svc.updateEntry(
        owner,
        entryRef,
        {
          ...(input.scope_kind !== undefined ? { scope_kind: input.scope_kind as never } : {}),
          ...(input.bot_ref !== undefined ? { bot_ref: input.bot_ref as string | null } : {}),
          ...(input.title !== undefined ? { title: input.title as string } : {}),
          ...(input.content !== undefined ? { content: input.content as string } : {}),
          ...(Array.isArray(input.tags)
            ? { tags: input.tags.filter((t): t is string => typeof t === 'string') }
            : {}),
          ...(input.source_ref !== undefined ? { source_ref: input.source_ref as string | null } : {}),
          ...(typeof input.locked === 'boolean' ? { locked: input.locked } : {}),
        },
        Number.isFinite(expectedRevision) ? expectedRevision : undefined,
      );
      await svc.settle();
      return json(updated);
    }
    if (m === 'DELETE') {
      control.assertWritable();
      const res = svc.deleteEntry(owner, entryRef);
      await svc.settle();
      return json(res);
    }
  }

  // ---- Layer 3 Procedural Skills ----
  if (m === 'GET' && p === '/v1/memory/skills') {
    const botRef = url.searchParams.get('bot_ref') ?? undefined;
    const items = svc.listSkills(owner, botRef);
    const drafts = svc.listSkillDrafts(owner, botRef);
    return json({ items, drafts, total: items.length });
  }

  if (m === 'POST' && p === '/v1/memory/skills') {
    control.assertWritable();
    const input = await readBody(request);
    const botRef =
      typeof input.bot_ref === 'string'
        ? input.bot_ref
        : typeof input.botRef === 'string'
          ? input.botRef
          : null;
    const skillMarkdown =
      typeof input.skill_markdown === 'string'
        ? input.skill_markdown
        : typeof input.content === 'string'
          ? input.content
          : '';
    const created = svc.createOrImportSkill(owner, {
      botRef,
      title: typeof input.title === 'string' ? input.title : undefined,
      trigger_hint: typeof input.trigger_hint === 'string' ? input.trigger_hint : undefined,
      skill_markdown: skillMarkdown,
      source:
        input.source === 'agent_made' ||
        input.source === 'imported' ||
        input.source === 'local' ||
        input.source === 'yeisme'
          ? input.source
          : 'imported',
    });
    await svc.settle();
    return json(created, 201);
  }

  if (m === 'POST' && p === '/v1/memory/skills/propose') {
    control.assertWritable();
    const input = await readBody(request);
    const botRef =
      typeof input.bot_ref === 'string'
        ? input.bot_ref
        : typeof input.botRef === 'string'
          ? input.botRef
          : null;
    const skillMarkdown =
      typeof input.skill_markdown === 'string'
        ? input.skill_markdown
        : typeof input.content === 'string'
          ? input.content
          : '';
    const draft = svc.proposeSkillFromRun(owner, {
      botRef,
      title: typeof input.title === 'string' ? input.title : '',
      trigger_hint: typeof input.trigger_hint === 'string' ? input.trigger_hint : undefined,
      skill_markdown: skillMarkdown,
      source_run_ref: typeof input.source_run_ref === 'string' ? input.source_run_ref : null,
      tags: Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === 'string') : undefined,
    });
    await svc.settle();
    return json(draft, 201);
  }

  const approveMatch = p.match(/^\/v1\/memory\/skills\/([^/]+)\/approve$/);
  if (m === 'POST' && approveMatch) {
    control.assertWritable();
    const ref = decodeURIComponent(approveMatch[1]!);
    const skill = svc.approveSkillDraft(owner, ref);
    await svc.settle();
    return json({ ...skill, approved_entry_ref: ref });
  }

  const skillMatch = p.match(/^\/v1\/memory\/skills\/([^/]+)$/);
  if (skillMatch) {
    const skillRef = decodeURIComponent(skillMatch[1]!);
    if (m === 'PATCH') {
      control.assertWritable();
      const input = await readBody(request);
      const updated = svc.updateSkill(owner, skillRef, {
        ...(input.state === 'enabled' || input.state === 'disabled' ? { state: input.state } : {}),
        ...(typeof input.title === 'string' ? { title: input.title } : {}),
        ...(typeof input.trigger_hint === 'string' ? { trigger_hint: input.trigger_hint } : {}),
        ...(typeof input.skill_markdown === 'string' ? { skill_markdown: input.skill_markdown } : {}),
        ...(input.bot_ref !== undefined ? { bot_ref: input.bot_ref as string | null } : {}),
      });
      await svc.settle();
      return json(updated);
    }
    if (m === 'DELETE') {
      control.assertWritable();
      const res = svc.deleteSkill(owner, skillRef);
      await svc.settle();
      return json(res);
    }
  }

  throw new ControlPlaneApiError(404, 'not_found', 'Unknown memory route.');
}
