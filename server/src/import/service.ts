import { createHash } from 'node:crypto';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { parseSource } from './parsers.js';
import { stripSecrets } from './secrets.js';
import { IMPORT_SOURCES, MAX_PAYLOAD_BYTES, PREVIEW_TTL_MS, type ImportAction, type ImportKind, type ImportSource, type ParsedItem } from './types.js';

export interface PreviewItem { item_id: string; kind: ImportKind; name: string; action: ImportAction; notes: string[] }
export interface PreviewView { preview_id: string; source: ImportSource; expires_at: string; dropped_secrets: number; items: PreviewItem[] }
export interface ApplyResult {
  applied: Array<{ item_id: string; kind: ImportKind; ref: string }>;
  skipped: Array<{ item_id: string; reason: string }>;
}

interface StoredPreview { id: string; owner: string; source: ImportSource; expires: number; dropped: number; items: Array<{ item_id: string; parsed: ParsedItem }> }

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'item';
const MAX_PREVIEWS_PER_OWNER = 20;

/**
 * Import preview/apply for one control plane. Previews hold only sanitized, normalized items in memory
 * (never the raw payload) for 15 minutes; nothing is written to user data until `apply`.
 */
export class ImportService {
  /** Injectable for tests. */
  nowFn: () => number = () => Date.now();
  ttlMs = PREVIEW_TTL_MS;
  private readonly previews = new Map<string, StoredPreview>();

  constructor(private readonly control: ControlPlane) {}

  private sweep() {
    const t = this.nowFn();
    for (const [id, p] of this.previews) if (p.expires <= t - 60 * 60 * 1000) this.previews.delete(id);
  }

  private classify(owner: string, parsed: ParsedItem): ImportAction {
    if (parsed.unsupported) return 'unsupported';
    const lower = parsed.name.toLowerCase();
    if (parsed.kind === 'bot') {
      return [...this.control.store.bots.values()].some((b) => b.owner_ref === owner && b.display_name.toLowerCase() === lower) ? 'skip_exists' : 'create';
    }
    if (parsed.kind === 'skill') {
      const ref = `skill_imported_${slug(parsed.name)}`;
      return this.control.office.tooling.listSkills().skills.some((s) => s.skill_ref === ref) ? 'skip_exists' : 'create';
    }
    const todos = (this.control.todos.list(owner) as Array<{ title: string }>);
    return todos.some((t) => t.title.toLowerCase() === lower) ? 'skip_exists' : 'create';
  }

  preview(owner: string, source: unknown, payload: unknown): PreviewView {
    if (typeof source !== 'string' || !(IMPORT_SOURCES as readonly string[]).includes(source)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `source must be one of ${IMPORT_SOURCES.join(', ')}.`);
    }
    if (payload === undefined || payload === null || typeof payload !== 'object') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'payload must be a JSON object or array.');
    }
    this.sweep();
    const src = source as ImportSource;
    const { clean, dropped } = stripSecrets(payload);
    const parsed = parseSource(src, clean, new Date(this.nowFn()));
    const items = parsed.items.map((p, i) => ({ item_id: `item_${i + 1}`, parsed: p }));
    if (items.length && parsed.gaps.length) items[0]!.parsed.notes.push(...parsed.gaps);
    if (dropped > 0 && items.length) items[0]!.parsed.notes.push(`${dropped} credential-like value(s) were removed before anything was kept`);
    const owned = [...this.previews.values()].filter((p) => p.owner === owner).sort((a, b) => a.expires - b.expires);
    while (owned.length >= MAX_PREVIEWS_PER_OWNER) this.previews.delete(owned.shift()!.id);
    const stored: StoredPreview = { id: `imp_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, owner, source: src, expires: this.nowFn() + this.ttlMs, dropped, items };
    this.previews.set(stored.id, stored);
    return {
      preview_id: stored.id,
      source: src,
      expires_at: new Date(stored.expires).toISOString(),
      dropped_secrets: dropped,
      items: items.map((it) => ({ item_id: it.item_id, kind: it.parsed.kind, name: it.parsed.name, action: this.classify(owner, it.parsed), notes: it.parsed.notes })),
    };
  }

  apply(owner: string, input: { preview_id?: unknown; item_ids?: unknown }, idempotencyKey: string | undefined): { result: ApplyResult; replayed: boolean } {
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Import apply requires an Idempotency-Key.');
    const previewId = typeof input.preview_id === 'string' ? input.preview_id : '';
    if (!previewId) throw new ControlPlaneApiError(400, 'invalid_argument', 'preview_id is required.');
    if (input.item_ids !== undefined && (!Array.isArray(input.item_ids) || input.item_ids.some((x) => typeof x !== 'string'))) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'item_ids must be an array of strings.');
    }
    const picked = input.item_ids ? [...new Set(input.item_ids as string[])].sort() : undefined;
    const scope = `${owner}:import:apply:${idempotencyKey}`;
    const digest = createHash('sha256').update(`${previewId}|${picked?.join(',') ?? '*'}`).digest('hex').slice(0, 24);
    const prior = this.control.store.mutationIdempotency.get(scope);
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different import.');
      return { result: prior.result as ApplyResult, replayed: true };
    }
    const pv = this.previews.get(previewId);
    if (!pv || pv.owner !== owner) throw new ControlPlaneApiError(404, 'preview_not_found', 'Import preview not found.');
    if (pv.expires <= this.nowFn()) throw new ControlPlaneApiError(410, 'preview_expired', 'Import preview expired; preview again.', false, 'repreview');

    const result: ApplyResult = { applied: [], skipped: [] };
    const chosen = pv.items.filter((it) => !picked || picked.includes(it.item_id));
    for (const id of picked ?? []) if (!pv.items.some((it) => it.item_id === id)) result.skipped.push({ item_id: id, reason: 'unknown_item' });
    for (const { item_id, parsed } of chosen) {
      const action = this.classify(owner, parsed);
      if (action !== 'create') { result.skipped.push({ item_id, reason: action === 'skip_exists' ? 'exists' : 'unsupported' }); continue; }
      try {
        result.applied.push({ item_id, kind: parsed.kind, ref: this.create(owner, pv, item_id, parsed) });
      } catch (err) {
        result.skipped.push({ item_id, reason: err instanceof ControlPlaneApiError ? err.code : 'failed' });
      }
    }
    this.control.store.mutationIdempotency.set(scope, { digest, result });
    return { result, replayed: false };
  }

  private create(owner: string, pv: StoredPreview, itemId: string, p: ParsedItem): string {
    const key = `import:${pv.id}:${itemId}`;
    if (p.kind === 'bot') {
      return this.control.createBot(owner, { display_name: p.name, job: 'custom', role_summary: p.bot?.role_summary ?? '' }, key).bot.bot_ref;
    }
    if (p.kind === 'skill') {
      const ref = `skill_imported_${slug(p.name)}`;
      // Imported skills arrive disabled: the owner turns them on after reading them.
      this.control.office.tooling.seedSkills([{ skill_ref: ref, name: slug(p.name).replaceAll('_', '-'), display_name: p.name, description: p.skill?.description ?? '', source: 'imported', state: 'disabled', detail: `Imported from ${pv.source}` }]);
      return ref;
    }
    // Routine -> todo. A Goal has no stored interval and the scheduler would act on it; a todo with a due time
    // keeps the schedule visible and never runs anything by itself.
    const r = p.routine!;
    const body = `Imported routine (${pv.source}). Schedule: ${r.schedule_label}.\n\n${r.prompt}`;
    const out = this.control.todos.create(owner, { title: p.name, body, kind: 'task', priority: 'p2', ...(r.next_at ? { due_at: r.next_at } : {}) }, key);
    return (out.todo as { todo_ref: string }).todo_ref;
  }
}

const services = new WeakMap<object, ImportService>();
export function importService(control: ControlPlane): ImportService {
  let s = services.get(control);
  if (!s) { s = new ImportService(control); services.set(control, s); }
  return s;
}
export { MAX_PAYLOAD_BYTES };
