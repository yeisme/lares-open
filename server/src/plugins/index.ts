import { HookBus } from './hooks.js';
import { CredentialRefProxy } from './credential-proxy.js';
import {
  ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES,
  ASSET_PREVIEW_OWNER_QUOTA,
  ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MIN_BYTES,
  ASSET_PREVIEW_SLOT_SCHEMA,
  parseAssetPreviewSlot,
  type AssetPreviewSlot,
} from '../../../packages/contracts/src/asset-uri.js';
export * from './hooks.js';
export * from './credential-proxy.js';
export {
  ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES,
  ASSET_PREVIEW_OWNER_QUOTA,
  ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MIN_BYTES,
  ASSET_PREVIEW_SLOT_SCHEMA,
  type AssetPreviewSlot,
};
export type PluginTier = 'declarative' | 'mcp' | 'worker_sandbox' | 'ui_sandbox';
export type PluginState = 'installed' | 'enabled' | 'disabled' | 'killed' | 'rolled_back' | 'faulted' | 'invalid';
export interface PluginManifest { id: string; name?: string; version?: string; tier: PluginTier; digest_sha256?: string; content?: string | Uint8Array; signature_status?: string; network_allowlist?: string[]; permissions?: string[]; ui_slots?: Array<Record<string, unknown>>; entry?: string; }
export type PageSlotNavGroup = 'work' | 'hidden';
export type PageSlotKind = 'declarative' | 'sandbox';
export type PageSlotLayout = 'list' | 'board' | 'timeline' | 'metrics' | 'form' | 'doc' | 'custom';
export interface PageSlot {
  schema: 'lares.page_slot.v1';
  slot_ref: string;
  plugin_id: string;
  page_id: string;
  title: string;
  icon: string;
  nav_group: PageSlotNavGroup;
  kind: PageSlotKind;
  layout: PageSlotLayout;
  blocks?: Array<Record<string, unknown>>;
  entry_html?: string;
  height?: number;
  permissions: string[];
  tier: PluginTier;
  state: PluginState;
  digest_sha256?: string | null;
}

export const PAGE_SLOT_LAYOUTS = ['list', 'board', 'timeline', 'metrics', 'form', 'doc', 'custom'] as const;
export const PAGE_SLOT_BLOCK_TYPES = ['table', 'board', 'timeline', 'metrics', 'form', 'doc'] as const;
// Keep this allowlist aligned with the lucide icon names shipped by the web client.
export const PAGE_SLOT_ICON_ALLOWLIST = new Set([
  'activity', 'alarm-clock', 'archive', 'arrow-left', 'bar-chart-3', 'bell', 'book-open', 'calendar',
  'chart-column', 'check-square', 'clipboard-list', 'clock', 'database', 'file-text', 'flask-conical',
  'folder', 'gauge', 'globe-2', 'grid-2x2', 'hammer', 'inbox', 'kanban', 'layout-dashboard', 'list',
  'list-checks', 'map', 'message-square', 'package', 'plug', 'puzzle', 'rocket', 'scroll-text',
  'settings', 'shield-check', 'sliders-horizontal', 'sparkles', 'table-2', 'terminal', 'timer', 'wrench',
]);
// These are the permission words already used by plugin, connector, and page contracts.
export const PAGE_SLOT_PERMISSION_ALLOWLIST = new Set([
  'event.read', 'todo.read', 'read:todos', 'artifact.read', 'secrets.ref', 'network.allowlist', 'read_memory_scoped', 'read_files_scoped',
  'propose_writes', 'use_connector_readonly', 'join_group_chat', 'spend_budget_capped',
]);

/**
 * Single source of truth for page data filtering. Keys are data fields, values
 * are the permission required before that field can cross the page boundary.
 */
export const PAGE_SLOT_FIELD_PERMISSIONS = {
  event: 'event.read',
  events: 'event.read',
  event_id: 'event.read',
  event_ref: 'event.read',
  event_type: 'event.read',
  event_kind: 'event.read',
  event_payload: 'event.read',
  events_count: 'event.read',
  todo: 'todo.read',
  todos: 'todo.read',
  todo_id: 'todo.read',
  todo_ref: 'todo.read',
  todo_title: 'todo.read',
  todo_status: 'todo.read',
  todos_count: 'todo.read',
  artifact: 'artifact.read',
  artifacts: 'artifact.read',
  artifact_id: 'artifact.read',
  artifact_ref: 'artifact.read',
  artifact_kind: 'artifact.read',
  artifacts_count: 'artifact.read',
} as const satisfies Record<string, string>;

const PAGE_SLOT_PERMISSION_ALIASES: Record<string, readonly string[]> = {
  'todo.read': ['todo.read', 'read:todos'],
};

function hasPageSlotPermission(permissions: ReadonlySet<string>, required: string): boolean {
  return (PAGE_SLOT_PERMISSION_ALIASES[required] ?? [required]).some((permission) => permissions.has(permission));
}

/** Filter a page data payload without replacing denied values with null/empty values. */
export function filterPageSlotData<T>(value: T, permissions: readonly string[]): T {
  for (const permission of permissions) {
    if (!PAGE_SLOT_PERMISSION_ALLOWLIST.has(permission)) throw new PageSlotValidationError('invalid_argument', `unknown page slot permission: ${permission}`);
  }
  const allowed = new Set(permissions);
  const visit = (current: unknown): unknown => {
    if (Array.isArray(current)) return current.map(visit);
    if (!current || typeof current !== 'object') return current;
    const result: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(current)) {
      const required = PAGE_SLOT_FIELD_PERMISSIONS[key as keyof typeof PAGE_SLOT_FIELD_PERMISSIONS];
      if (required && !hasPageSlotPermission(allowed, required)) continue;
      result[key] = visit(field);
    }
    return result;
  };
  return visit(value) as T;
}

export class PageSlotValidationError extends Error {
  constructor(public readonly code: 'page_slot_duplicate' | 'page_slot_quota_exceeded' | 'page_slot_icon_not_allowed' | 'page_slot_inline_script_forbidden' | 'page_slot_layout_unknown' | 'invalid_argument', detail?: string) { super(code); this.name = 'PageSlotValidationError'; }
}

const textField = (raw: Record<string, unknown>, key: string): string => {
  const value = raw[key];
  if (typeof value !== 'string' || value.trim() === '') throw new PageSlotValidationError('invalid_argument', `${key} is required`);
  return value;
};

/** Validate and normalize one page declaration from a plugin manifest. */
export function validatePageSlot(raw: Record<string, unknown>, plugin: Pick<PluginManifest, 'id' | 'tier'> & { state?: PluginState }): PageSlot {
  const pageId = textField(raw, 'page_id');
  const title = textField(raw, 'title');
  const icon = textField(raw, 'icon');
  if (!PAGE_SLOT_ICON_ALLOWLIST.has(icon)) throw new PageSlotValidationError('page_slot_icon_not_allowed', `icon ${icon} is not allowed`);
  const navGroup = raw.nav_group ?? 'work';
  if (navGroup !== 'work' && navGroup !== 'hidden') throw new PageSlotValidationError('invalid_argument', 'nav_group must be work or hidden');
  const kind = raw.kind;
  if (kind !== 'declarative' && kind !== 'sandbox') throw new PageSlotValidationError('invalid_argument', 'kind must be declarative or sandbox');
  const layout = raw.layout;
  if (!PAGE_SLOT_LAYOUTS.includes(layout as PageSlotLayout)) throw new PageSlotValidationError('page_slot_layout_unknown', `layout ${String(layout)} is unknown`);
  const permissions = raw.permissions === undefined ? [] : raw.permissions;
  if (!Array.isArray(permissions) || permissions.some((permission) => typeof permission !== 'string' || !PAGE_SLOT_PERMISSION_ALLOWLIST.has(permission))) {
    throw new PageSlotValidationError('invalid_argument', 'unknown page slot permission');
  }
  const blocks = raw.blocks;
  if (kind === 'declarative') {
    if (!Array.isArray(blocks) || blocks.length === 0) throw new PageSlotValidationError('invalid_argument', 'declarative page slots require blocks');
    for (const block of blocks) {
      if (!block || typeof block !== 'object' || !PAGE_SLOT_BLOCK_TYPES.includes((block as Record<string, unknown>).type as never)) {
        throw new PageSlotValidationError('page_slot_layout_unknown', 'unknown declarative block type');
      }
    }
  } else {
    const entryHtml = raw.entry_html;
    if (typeof entryHtml !== 'string' || new TextEncoder().encode(entryHtml).byteLength > 256 * 1024 || /<script\s+[^>]*src\s*=|(?:href|src)\s*=\s*["'](?:https?:)?\/\//i.test(entryHtml)) {
      throw new PageSlotValidationError('page_slot_inline_script_forbidden', 'sandbox entry_html must be inline and local');
    }
  }
  const height = raw.height;
  if (height !== undefined && (!Number.isInteger(height) || Number(height) < 240 || Number(height) > 4096)) throw new PageSlotValidationError('invalid_argument', 'height must be an integer from 240 to 4096');
  const slotRef = `page:${plugin.id}:${pageId}`;
  if (raw.slot_ref !== undefined && raw.slot_ref !== slotRef) throw new PageSlotValidationError('page_slot_duplicate', 'slot_ref must match page:<plugin_id>:<page_id>');
  return {
    schema: 'lares.page_slot.v1', slot_ref: slotRef, plugin_id: plugin.id, page_id: pageId, title, icon,
    nav_group: navGroup, kind, layout: layout as PageSlotLayout, ...(Array.isArray(blocks) ? { blocks } : {}),
    ...(kind === 'sandbox' ? { entry_html: raw.entry_html as string } : {}), ...(height === undefined ? {} : { height: height as number }),
    permissions: [...permissions] as string[], tier: plugin.tier, state: plugin.state ?? 'enabled',
  };
}
export interface PluginStorageMetadata {
  storage_ref?: string;
  content_digest_sha256?: string;
  content_bytes?: number;
  content_encoding?: 'utf-8' | 'binary';
  content_verified?: boolean;
  slot_refs?: string[];
  updated_at?: string;
}
export interface PluginItem extends PluginManifest { owner: string; state: PluginState; revision: number; fault_detail?: string; installed_at: string; storage?: PluginStorageMetadata; }
export interface PluginAudit { event: string; owner: string; pluginId: string; revision?: number; detail?: string; at: string }
export interface PluginHostOptions { items?: Map<string, PluginItem>; audit?: (entry: PluginAudit) => void; digest?: (content: string | Uint8Array) => Promise<string> | string; hooks?: HookBus; credentials?: CredentialRefProxy; uninstall?: (owner: string, plugin: PluginItem, rollback: () => void) => void }

function clonePluginItem(item: PluginItem): PluginItem {
  return {
    ...item,
    content: undefined,
    ...(item.permissions ? { permissions: [...item.permissions] } : {}),
    ...(item.network_allowlist ? { network_allowlist: [...item.network_allowlist] } : {}),
    ...(item.ui_slots ? { ui_slots: item.ui_slots.map((slot) => ({ ...slot })) } : {}),
    ...(item.storage ? { storage: { ...item.storage, ...(item.storage.slot_refs ? { slot_refs: [...item.storage.slot_refs] } : {}) } } : {}),
  };
}

export type AssetPreviewSlotErrorCode =
  | 'asset_preview_slot_duplicate'
  | 'asset_preview_slot_quota_exceeded'
  | 'asset_preview_slot_tier_forbidden'
  | 'asset_preview_slot_inline_script_forbidden'
  | 'asset_preview_slot_permission_denied'
  | 'asset_preview_slot_max_bytes_invalid'
  | 'invalid_argument';

export class AssetPreviewSlotValidationError extends Error {
  constructor(public readonly code: AssetPreviewSlotErrorCode, public readonly detail?: string) {
    super(code);
    this.name = 'AssetPreviewSlotValidationError';
  }
}

const ASSET_PREVIEW_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ASSET_PREVIEW_REMOTE_URL_RE = /<script\b[^>]*\bsrc\s*=|\b(?:href|src)\s*=\s*["']?(?:https?:)?\/\//i;
const ASSET_PREVIEW_SAME_ORIGIN_RE = /\ballow-same-origin\b/i;
const ASSET_PREVIEW_SHA256_RE = /^(?:sha256:)?([0-9a-f]{64})$/i;

export function isAssetPreviewSlotCandidate(raw: Record<string, unknown>): boolean {
  return (
    'preview_id' in raw ||
    'viewer_id' in raw ||
    raw.slot_kind === 'asset_preview' ||
    (typeof raw.slot_ref === 'string' && raw.slot_ref.startsWith('asset_preview:'))
  );
}

/** Validate and normalize one `lares.asset_preview_slot.v1` declaration from a plugin manifest. */
export function validateAssetPreviewSlot(
  raw: Record<string, unknown>,
  plugin: Pick<PluginManifest, 'id' | 'tier' | 'permissions' | 'digest_sha256'> & {
    state?: PluginState;
    storage?: PluginStorageMetadata;
  },
): AssetPreviewSlot {
  if (plugin.tier !== 'ui_sandbox' || (raw.tier !== undefined && raw.tier !== 'ui_sandbox')) {
    throw new AssetPreviewSlotValidationError('asset_preview_slot_tier_forbidden', 'asset preview slots require tier ui_sandbox');
  }
  if (!ASSET_PREVIEW_ID_RE.test(plugin.id)) {
    throw new AssetPreviewSlotValidationError('invalid_argument', 'plugin.id must be a safe identifier');
  }
  const rawViewerId = raw.viewer_id ?? raw.preview_id;
  if (typeof rawViewerId !== 'string' || !ASSET_PREVIEW_ID_RE.test(rawViewerId.trim())) {
    throw new AssetPreviewSlotValidationError('invalid_argument', 'viewer_id must be a safe identifier');
  }
  const viewerId = rawViewerId.trim();
  const expectedSlotRef = `asset_preview:${plugin.id}:${viewerId}`;
  if (raw.slot_ref !== undefined && raw.slot_ref !== expectedSlotRef) {
    throw new AssetPreviewSlotValidationError(
      'asset_preview_slot_duplicate',
      `slot_ref must match ${expectedSlotRef}`,
    );
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title || title.length > 120) {
    throw new AssetPreviewSlotValidationError('invalid_argument', 'title is required (1..120 chars)');
  }

  const maxBytesRaw = raw.max_bytes === undefined ? ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES : raw.max_bytes;
  if (
    typeof maxBytesRaw !== 'number' ||
    !Number.isInteger(maxBytesRaw) ||
    maxBytesRaw < ASSET_PREVIEW_SLOT_MIN_BYTES ||
    maxBytesRaw > ASSET_PREVIEW_SLOT_MAX_BYTES
  ) {
    throw new AssetPreviewSlotValidationError(
      'asset_preview_slot_max_bytes_invalid',
      `max_bytes must be an integer between ${ASSET_PREVIEW_SLOT_MIN_BYTES} and ${ASSET_PREVIEW_SLOT_MAX_BYTES}`,
    );
  }

  const entryHtml = raw.entry_html;
  if (
    typeof entryHtml !== 'string' ||
    entryHtml.trim().length === 0 ||
    new TextEncoder().encode(entryHtml).byteLength > ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES ||
    ASSET_PREVIEW_REMOTE_URL_RE.test(entryHtml) ||
    ASSET_PREVIEW_SAME_ORIGIN_RE.test(entryHtml)
  ) {
    throw new AssetPreviewSlotValidationError(
      'asset_preview_slot_inline_script_forbidden',
      'asset preview entry_html must be inline local HTML <= 256KiB without remote scripts or allow-same-origin',
    );
  }

  const permissions = raw.permissions;
  if (
    !Array.isArray(permissions) ||
    permissions.length === 0 ||
    permissions.some((p) => typeof p !== 'string' || !PAGE_SLOT_PERMISSION_ALLOWLIST.has(p))
  ) {
    throw new AssetPreviewSlotValidationError('asset_preview_slot_permission_denied', 'invalid asset preview slot permissions');
  }
  if (!permissions.includes('artifact.read')) {
    throw new AssetPreviewSlotValidationError('asset_preview_slot_permission_denied', 'asset preview slot requires artifact.read permission');
  }
  const pluginPerms = new Set(plugin.permissions ?? []);
  for (const perm of permissions as string[]) {
    if (!pluginPerms.has(perm)) {
      throw new AssetPreviewSlotValidationError(
        'asset_preview_slot_permission_denied',
        `slot permission ${perm} is not granted to plugin ${plugin.id}`,
      );
    }
  }

  const mimeTypes = raw.mime_types === undefined ? [] : raw.mime_types;
  const extensions = raw.extensions === undefined ? [] : raw.extensions;
  if (!Array.isArray(mimeTypes) || mimeTypes.some((m) => typeof m !== 'string')) {
    throw new AssetPreviewSlotValidationError('invalid_argument', 'mime_types must be an array of strings');
  }
  if (!Array.isArray(extensions) || extensions.some((e) => typeof e !== 'string')) {
    throw new AssetPreviewSlotValidationError('invalid_argument', 'extensions must be an array of strings');
  }

  const rawDigest = plugin.digest_sha256 ?? plugin.storage?.content_digest_sha256 ?? null;
  let digestSha256: string | null = null;
  if (typeof rawDigest === 'string' && rawDigest.trim()) {
    const m = ASSET_PREVIEW_SHA256_RE.exec(rawDigest.trim());
    if (!m) {
      throw new AssetPreviewSlotValidationError('invalid_argument', 'digest_sha256 must be a valid SHA-256 hex digest');
    }
    digestSha256 = m[1]!.toLowerCase();
  }

  const candidate = {
    schema: ASSET_PREVIEW_SLOT_SCHEMA,
    slot_kind: 'asset_preview' as const,
    slot_ref: expectedSlotRef,
    plugin_id: plugin.id,
    viewer_id: viewerId,
    title,
    mime_types: (mimeTypes as string[]).map((m) => m.trim().toLowerCase()),
    extensions: (extensions as string[]).map((e) => e.trim().toLowerCase()),
    max_bytes: maxBytesRaw,
    entry_html: entryHtml,
    permissions: [...new Set(permissions as string[])],
    tier: 'ui_sandbox' as const,
    state: plugin.state ?? 'enabled',
    digest_sha256: digestSha256,
  };

  const parsed = parseAssetPreviewSlot(candidate);
  if (!parsed.ok) {
    throw new AssetPreviewSlotValidationError('invalid_argument', parsed.reason);
  }
  return parsed.value;
}

export function extractValidatedAssetPreviewSlotRefs(
  manifest: Pick<PluginManifest, 'id' | 'tier' | 'permissions' | 'digest_sha256' | 'ui_slots'> & {
    state?: PluginState;
    storage?: PluginStorageMetadata;
  },
): string[] {
  if (!manifest.ui_slots) return [];
  const previewSlots = manifest.ui_slots.filter((slot) => isAssetPreviewSlotCandidate(slot));
  if (previewSlots.length > ASSET_PREVIEW_OWNER_QUOTA) {
    throw new AssetPreviewSlotValidationError('asset_preview_slot_quota_exceeded');
  }
  const seenViewer = new Set<string>();
  const seenRef = new Set<string>();
  const refs: string[] = [];
  for (const raw of previewSlots) {
    const slot = validateAssetPreviewSlot(raw, manifest);
    if (seenViewer.has(slot.viewer_id) || seenRef.has(slot.slot_ref)) {
      throw new AssetPreviewSlotValidationError('asset_preview_slot_duplicate');
    }
    seenViewer.add(slot.viewer_id);
    seenRef.add(slot.slot_ref);
    refs.push(slot.slot_ref);
  }
  return refs;
}

function extractValidatedPageSlotRefs(manifest: Pick<PluginManifest, 'id' | 'tier' | 'ui_slots'> & { state?: PluginState }): string[] {
  if (!manifest.ui_slots) return [];
  const pageSlots = manifest.ui_slots.filter((slot) => !isAssetPreviewSlotCandidate(slot) && ('page_id' in slot || 'slot_ref' in slot));
  const seenPage = new Set<string>();
  const seenRef = new Set<string>();
  if (pageSlots.length > 8) throw new PageSlotValidationError('page_slot_quota_exceeded');
  const refs: string[] = [];
  for (const raw of pageSlots) {
    const slot = validatePageSlot(raw, manifest);
    if (seenPage.has(slot.page_id) || seenRef.has(slot.slot_ref)) throw new PageSlotValidationError('page_slot_duplicate');
    seenPage.add(slot.page_id);
    seenRef.add(slot.slot_ref);
    refs.push(slot.slot_ref);
  }
  return refs;
}

export class PluginHost {
  readonly plugins: Map<string, PluginItem>;
  readonly hooks: HookBus;
  readonly credentials: CredentialRefProxy;
  private persistHook?: (owner: string, item: PluginItem, rollback: () => void) => void;
  private uninstallPersistHook?: (owner: string, plugin: PluginItem, rollback: () => void) => void;
  private installChains = new Map<string, Promise<unknown>>();
  constructor(private readonly options: PluginHostOptions = {}) { this.plugins = options.items ?? new Map<string, PluginItem>(); this.hooks = options.hooks ?? new HookBus(); this.credentials = options.credentials ?? new CredentialRefProxy(); }
  setPersistHook(hook?: (owner: string, item: PluginItem, rollback: () => void) => void): void { this.persistHook = hook; }
  setUninstallPersistHook(hook?: (owner: string, plugin: PluginItem, rollback: () => void) => void): void { this.uninstallPersistHook = hook; }
  snapshotPlugin(owner: string, id: string): PluginItem | undefined {
    const existing = this.plugins.get(`${owner}:${id}`);
    return existing ? clonePluginItem(existing) : undefined;
  }
  restorePlugin(owner: string, id: string, prior: PluginItem | undefined, expectedRevision?: number): void {
    const key = `${owner}:${id}`;
    const current = this.plugins.get(key);
    if (expectedRevision !== undefined && current?.revision !== expectedRevision) return;
    if (prior) this.plugins.set(key, clonePluginItem(prior));
    else this.plugins.delete(key);
  }
  hydrateFromStorage(items: PluginItem[]): void {
    for (const raw of items) {
      const topDigest = raw.digest_sha256?.toLowerCase();
      const storageDigest = raw.storage?.content_digest_sha256?.toLowerCase();
      if (topDigest && storageDigest && topDigest !== storageDigest) {
        throw new Error('plugin_digest_mismatch');
      }
      const effectiveDigest = topDigest || storageDigest;
      const slotRefs = [...extractValidatedPageSlotRefs(raw), ...extractValidatedAssetPreviewSlotRefs(raw)];
      if (raw.storage?.slot_refs && raw.storage.slot_refs.length > 0) {
        const present = new Set(slotRefs);
        for (const requiredRef of raw.storage.slot_refs) {
          if (!present.has(requiredRef)) throw new Error('plugin_storage_integrity_error');
        }
      }
      const storage: PluginStorageMetadata | undefined = raw.storage || effectiveDigest || slotRefs.length > 0
        ? {
            ...(raw.storage ?? {}),
            ...(effectiveDigest ? { content_digest_sha256: effectiveDigest } : {}),
            ...(slotRefs.length > 0 ? { slot_refs: slotRefs } : {}),
          }
        : undefined;
      const hydrated: PluginItem = clonePluginItem({
        ...raw,
        content: undefined,
        ...(effectiveDigest ? { digest_sha256: effectiveDigest } : {}),
        ...(storage ? { storage } : {}),
      });
      this.plugins.set(`${hydrated.owner}:${hydrated.id}`, hydrated);
    }
  }
  private commitMutation(owner: string, key: string, prior: PluginItem | undefined, next: PluginItem): PluginItem {
    this.plugins.set(key, next);
    const rollback = () => {
      if (this.plugins.get(key) === next) {
        if (prior) this.plugins.set(key, prior);
        else this.plugins.delete(key);
      }
    };
    try {
      this.persistHook?.(owner, clonePluginItem(next), rollback);
    } catch (err) {
      rollback();
      throw err;
    }
    return clonePluginItem(next);
  }
  private audit(event: string, owner: string, pluginId: string, revision?: number, detail?: string) { this.options.audit?.({ event, owner, pluginId, revision, detail, at: new Date().toISOString() }); }
  async installPlugin(owner: string, manifest: PluginManifest, expectedRevision?: number): Promise<PluginItem> {
    await this.validateManifest(manifest);
    const slotRefs = [...extractValidatedPageSlotRefs(manifest), ...extractValidatedAssetPreviewSlotRefs(manifest)];
    let computedDigest: string | undefined;
    let contentBytes: number | undefined;
    let contentEncoding: 'utf-8' | 'binary' | undefined;
    if (manifest.content !== undefined) {
      computedDigest = (await (this.options.digest ? this.options.digest(manifest.content) : sha256(manifest.content))).toLowerCase();
      contentBytes = typeof manifest.content === 'string' ? new TextEncoder().encode(manifest.content).byteLength : manifest.content.byteLength;
      contentEncoding = typeof manifest.content === 'string' ? 'utf-8' : 'binary';
    }
    const effectiveDigest = manifest.digest_sha256?.toLowerCase() ?? computedDigest;
    const key = `${owner}:${manifest.id}`;
    const prevChain = this.installChains.get(key) ?? Promise.resolve();
    const run = prevChain.catch(() => undefined).then(() => {
      const prior = this.plugins.get(key);
      if (expectedRevision !== undefined) {
        const curRev = prior?.revision ?? 0;
        if (expectedRevision !== curRev) throw new Error('revision_conflict');
      }
      const now = new Date().toISOString();
      const storageRef = effectiveDigest
        ? `${manifest.content !== undefined ? 'plg_blob' : 'plg_meta'}:${owner}:${manifest.id}:${effectiveDigest.slice(0, 16)}`
        : slotRefs.length > 0
          ? `plg_slots:${owner}:${manifest.id}:r${(prior?.revision ?? 0) + 1}`
          : prior?.storage?.storage_ref;
      const storage: PluginStorageMetadata = {
        ...(storageRef ? { storage_ref: storageRef } : {}),
        ...(effectiveDigest ? { content_digest_sha256: effectiveDigest } : {}),
        ...(contentBytes !== undefined ? { content_bytes: contentBytes } : {}),
        ...(contentEncoding ? { content_encoding: contentEncoding } : {}),
        ...(manifest.content !== undefined ? { content_verified: Boolean(manifest.digest_sha256) } : effectiveDigest ? { content_verified: false } : {}),
        ...(slotRefs.length > 0 ? { slot_refs: slotRefs } : {}),
        updated_at: now,
      };
      const item: PluginItem = clonePluginItem({
        ...manifest,
        content: undefined,
        ...(effectiveDigest ? { digest_sha256: effectiveDigest } : {}),
        owner,
        state: 'installed',
        revision: (prior?.revision ?? 0) + 1,
        installed_at: prior?.installed_at ?? now,
        storage,
      });
      const committed = this.commitMutation(owner, key, prior, item);
      this.audit('plugin.installed', owner, manifest.id, item.revision);
      return committed;
    });
    this.installChains.set(key, run);
    try {
      return await run;
    } finally {
      if (this.installChains.get(key) === run) this.installChains.delete(key);
    }
  }
  enablePlugin(owner: string, id: string, expectedRevision?: number) { return this.mutate(owner, id, 'enabled', expectedRevision); }
  disablePlugin(owner: string, id: string, expectedRevision?: number) { return this.mutate(owner, id, 'disabled', expectedRevision); }
  killSwitchPlugin(owner: string, id: string, expectedRevision?: number) { return this.mutate(owner, id, 'killed', expectedRevision); }
  rollbackPlugin(owner: string, id: string, expectedRevision?: number) { return this.mutate(owner, id, 'rolled_back', expectedRevision); }
  uninstallPlugin(owner: string, id: string, expectedRevision?: number): PluginItem {
    const key = `${owner}:${id}`;
    const prior = this.get(owner, id);
    if (expectedRevision !== undefined && expectedRevision !== prior.revision) throw new Error('revision_conflict');
    this.plugins.delete(key);
    try {
      this.uninstallPersistHook?.(owner, clonePluginItem(prior), () => this.plugins.set(key, prior));
    } catch (err) {
      this.plugins.set(key, prior);
      throw err;
    }
    this.audit('plugin.uninstalled', owner, id, prior.revision + 1);
    return clonePluginItem({ ...prior, state: 'rolled_back', revision: prior.revision + 1 });
  }
  faultPlugin(owner: string, id: string, detail: string) {
    const key = `${owner}:${id}`;
    const prior = this.get(owner, id);
    const next: PluginItem = clonePluginItem({
      ...prior,
      state: 'faulted',
      fault_detail: detail,
      revision: prior.revision + 1,
      storage: { ...(prior.storage ?? {}), updated_at: new Date().toISOString() },
    });
    const committed = this.commitMutation(owner, key, prior, next);
    this.audit('plugin.faulted', owner, id, next.revision, detail);
    return committed;
  }
  listPlugins(owner: string) { return [...this.plugins.values()].filter((p) => p.owner === owner).map((p) => clonePluginItem(p)); }
  get(owner: string, id: string) { const item = this.plugins.get(`${owner}:${id}`); if (!item) throw new Error('plugin_not_found'); return item; }
  private mutate(owner: string, id: string, state: PluginState, expected?: number) {
    const key = `${owner}:${id}`;
    const prior = this.get(owner, id);
    if (expected !== undefined && expected !== prior.revision) throw new Error('revision_conflict');
    const next: PluginItem = clonePluginItem({
      ...prior,
      state,
      revision: prior.revision + 1,
      storage: { ...(prior.storage ?? {}), updated_at: new Date().toISOString() },
    });
    const committed = this.commitMutation(owner, key, prior, next);
    this.audit(`plugin.${state}`, owner, id, next.revision);
    return committed;
  }
  private async validateManifest(manifest: PluginManifest) {
    if (!manifest.id || /open[-_]?connector/i.test(manifest.id)) throw new Error('plugin_forbidden');
    if (manifest.signature_status === 'invalid') throw new Error('plugin_signature_invalid');
    if (manifest.ui_slots?.some((slot) => ['script', 'code', 'html'].some((key) => key in slot))) throw new Error('plugin_ui_inline_code_forbidden');
    if (manifest.network_allowlist?.some((d) => d.includes('*'))) throw new Error('plugin_network_allowlist_invalid');
    if (manifest.ui_slots) {
      extractValidatedPageSlotRefs(manifest);
      extractValidatedAssetPreviewSlotRefs(manifest);
    }
    if (manifest.digest_sha256 && manifest.content !== undefined) {
      const actual = await (this.options.digest ? this.options.digest(manifest.content) : sha256(manifest.content));
      if (actual.toLowerCase() !== manifest.digest_sha256.toLowerCase()) throw new Error('plugin_digest_mismatch');
    }
  }
}
export async function sha256(content: string | Uint8Array) { const digest = await crypto.subtle.digest('SHA-256', (typeof content === 'string' ? new TextEncoder().encode(content) : content) as BufferSource); return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
export interface CliEnvelope { ok: boolean; data?: unknown; error?: { code: string; message: string } }
export async function executePluginCliCommand(sub: string, positionals: string[], flags: Record<string, string | boolean | undefined>, _mode: string, host: PluginHost, owner: string): Promise<CliEnvelope> {
  try { const id = positionals[0]; const revision = flags['if-match'] === undefined ? undefined : Number(flags['if-match']);
    if (sub === 'list') return { ok: true, data: host.listPlugins(owner) };
    if (sub === 'install') { const manifest = flags.manifest ? JSON.parse(String(flags.manifest)) : undefined; if (!manifest) throw new Error('manifest_required'); if (id && !manifest.id) manifest.id = id; return { ok: true, data: await host.installPlugin(owner, manifest, revision) }; }
    if (!id) throw new Error('plugin_id_required');
    if (sub === 'enable') return { ok: true, data: host.enablePlugin(owner, id, revision) };
    if (sub === 'disable') return { ok: true, data: host.disablePlugin(owner, id, revision) };
    if (sub === 'kill') return { ok: true, data: host.killSwitchPlugin(owner, id, revision) };
    throw new Error('unknown_plugin_command');
  } catch (error) { const message = error instanceof Error ? error.message : 'plugin_error'; return { ok: false, error: { code: message, message } }; }
}
export default PluginHost;
