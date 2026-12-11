import { computeDigest, type ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  ASSET_PREVIEW_OWNER_QUOTA,
  ASSET_PREVIEW_SLOT_SCHEMA,
  AssetPreviewSlotValidationError,
  filterPageSlotData,
  isAssetPreviewSlotCandidate,
  PageSlotValidationError,
  validateAssetPreviewSlot,
  validatePageSlot,
  type AssetPreviewSlot,
  type PageSlot,
  type PluginItem,
  type PluginManifest,
} from './index.js';

const MAX_CONTENT_CHARS = 256 * 1024;
const TIERS = ['declarative', 'mcp', 'worker_sandbox', 'ui_sandbox'];
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const redactDiagnostic = (value: string | null | undefined): string | null => {
  if (!value) return null;
  return value.replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]').slice(0, 240);
};

function mapError(err: unknown): never {
  if (err instanceof ControlPlaneApiError) throw err;
  const code = err instanceof Error ? err.message : 'plugin_error';
  if (code === 'plugin_not_found') throw new ControlPlaneApiError(404, 'not_found', 'Plugin not found.');
  if (code === 'revision_conflict') throw new ControlPlaneApiError(409, 'revision_conflict', 'Plugin changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
  const isSlotError = code.startsWith('page_slot_') || code.startsWith('asset_preview_slot_');
  throw new ControlPlaneApiError(400, code.startsWith('plugin_') || isSlotError ? code : 'invalid_argument', `Plugin request rejected: ${code}.`);
}

/** 对外投影：不回传 content，只回传元数据。 */
export function pluginView(p: PluginItem) {
  return {
    schema: 'lares.plugin.v1' as const,
    id: p.id,
    name: p.name ?? p.id,
    version: p.version ?? '0.1.0',
    tier: p.tier,
    state: p.state,
    revision: p.revision,
    digest_sha256: p.digest_sha256 ?? null,
    storage: p.storage ?? null,
    signature_status: p.signature_status ?? 'unsigned',
    permissions: p.permissions ?? [],
    network_allowlist: p.network_allowlist ?? [],
    ui_slots: p.ui_slots ?? [],
    entry: p.entry ?? null,
    fault_detail: redactDiagnostic(p.fault_detail),
    installed_at: p.installed_at,
  };
}

export function listPlugins(control: ControlPlane, owner: string, q: { state?: string | null; tier?: string | null } = {}) {
  const plugins = control.office.plugins.listPlugins(owner)
    .filter((p) => (!q.state || p.state === q.state) && (!q.tier || p.tier === q.tier))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(pluginView);
  return { plugins, diagnostics: plugins.filter((plugin) => ['disabled', 'faulted', 'invalid'].includes(plugin.state)).map((plugin) => ({ id: plugin.id, state: plugin.state, reason: redactDiagnostic(plugin.fault_detail) ?? (plugin.state === 'disabled' ? 'Plugin is disabled.' : plugin.state === 'invalid' ? 'Plugin manifest or stored digest is invalid.' : 'Plugin is faulted.') })) };
}

export function getPlugin(control: ControlPlane, owner: string, id: string) {
  try { return { plugin: pluginView(control.office.plugins.get(owner, id)) }; } catch (e) { mapError(e); }
}

function assertPluginWritable(control: ControlPlane, owner: string): void {
  control.assertWritable();
  if (control.store.deviceLocked.get(owner)) {
    throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before changing plugins.', false, 'unlock_device');
  }
}

export async function installPlugin(control: ControlPlane, owner: string, raw: Record<string, unknown>, expectedRevision?: number) {
  assertPluginWritable(control, owner);
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!ID.test(id)) throw new ControlPlaneApiError(400, 'invalid_argument', 'id must be a lowercase slug.');
  if (!TIERS.includes(String(raw.tier))) throw new ControlPlaneApiError(400, 'invalid_argument', `tier must be one of ${TIERS.join(', ')}.`);
  if (typeof raw.content === 'string' && raw.content.length > MAX_CONTENT_CHARS) throw new ControlPlaneApiError(400, 'invalid_argument', 'content is too large.');
  if (raw.content !== undefined && typeof raw.content !== 'string') throw new ControlPlaneApiError(400, 'invalid_argument', 'content must be a string.');
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : undefined);
  const manifest: PluginManifest = {
    id,
    tier: raw.tier as PluginManifest['tier'],
    ...(typeof raw.name === 'string' ? { name: raw.name.slice(0, 80) } : {}),
    ...(typeof raw.version === 'string' ? { version: raw.version.slice(0, 32) } : {}),
    ...(typeof raw.digest_sha256 === 'string' ? { digest_sha256: raw.digest_sha256 } : {}),
    ...(typeof raw.content === 'string' ? { content: raw.content } : {}),
    ...(typeof raw.signature_status === 'string' ? { signature_status: raw.signature_status } : {}),
    ...(typeof raw.entry === 'string' ? { entry: raw.entry.slice(0, 200) } : {}),
    ...(strs(raw.permissions) ? { permissions: strs(raw.permissions)! } : {}),
    ...(strs(raw.network_allowlist) ? { network_allowlist: strs(raw.network_allowlist)! } : {}),
    ...(Array.isArray(raw.ui_slots) ? { ui_slots: raw.ui_slots.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object').slice(0, 40) } : {}),
  };
  const prior = control.office.plugins.snapshotPlugin(owner, id);
  let item: PluginItem;
  try {
    item = await control.office.plugins.installPlugin(owner, manifest, expectedRevision);
  } catch (e) { mapError(e); }
  try {
    await control.office.persistence.settle();
  } catch (e) {
    control.office.plugins.restorePlugin(owner, id, prior, item.revision);
    if (e instanceof ControlPlaneApiError) throw e;
    throw new ControlPlaneApiError(503, 'persistence_failed', 'Failed to persist plugin installation.', true);
  }
  control.store.onMutation();
  return { plugin: pluginView(item), digest_verified: Boolean(manifest.digest_sha256 && manifest.content !== undefined) };
}

export async function transitionPlugin(control: ControlPlane, owner: string, id: string, action: 'enable' | 'disable' | 'kill' | 'rollback', expectedRevision?: number) {
  assertPluginWritable(control, owner);
  const host = control.office.plugins;
  const prior = host.snapshotPlugin(owner, id);
  let item: PluginItem;
  try {
    item = action === 'enable' ? host.enablePlugin(owner, id, expectedRevision)
      : action === 'disable' ? host.disablePlugin(owner, id, expectedRevision)
      : action === 'kill' ? host.killSwitchPlugin(owner, id, expectedRevision)
      : host.rollbackPlugin(owner, id, expectedRevision);
  } catch (e) { mapError(e); }
  try {
    await control.office.persistence.settle();
  } catch (e) {
    host.restorePlugin(owner, id, prior, item.revision);
    if (e instanceof ControlPlaneApiError) throw e;
    throw new ControlPlaneApiError(503, 'persistence_failed', `Failed to persist plugin ${action}.`, true);
  }
  control.store.onMutation();
  return { plugin: pluginView(item) };
}

export async function uninstallPlugin(control: ControlPlane, owner: string, id: string, expectedRevision?: number, idempotencyKey?: string) {
  assertPluginWritable(control, owner);
  const scope = idempotencyKey ? owner + ':plugin:uninstall:' + id + ':' + idempotencyKey : undefined;
  const digest = computeDigest(id + '|' + (expectedRevision ?? ''));
  if (scope) {
    const prior = control.store.mutationIdempotency.get(scope);
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different plugin uninstall request.');
      return structuredClone(prior.result) as { plugin: ReturnType<typeof pluginView>; uninstalled: true; id: string; revision: number; replayed: true };
    }
  }
  const host = control.office.plugins;
  const prior = host.snapshotPlugin(owner, id);
  if (!prior) throw new ControlPlaneApiError(404, 'not_found', 'Plugin not found.');
  let item: PluginItem;
  try { item = host.uninstallPlugin(owner, id, expectedRevision); } catch (e) { mapError(e); }
  try { await control.office.persistence.settle(); } catch (e) { host.restorePlugin(owner, id, prior); throw new ControlPlaneApiError(503, 'persistence_failed', 'Failed to persist plugin uninstall.', true); }
  control.store.onMutation();
  const result = { plugin: pluginView(item), uninstalled: true as const, id, revision: item.revision };
  if (scope) {
    control.store.mutationIdempotency.set(scope, { digest, result });
    control.store.onMutation();
  }
  return result;
}

export function pluginPermissions(control: ControlPlane, owner: string, id: string) {
  const p = getPlugin(control, owner, id)!.plugin;
  return { plugin_id: id, permissions: p.permissions, network_allowlist: p.network_allowlist, tier: p.tier, signature_status: p.signature_status, sandboxed: p.tier === 'worker_sandbox' || p.tier === 'ui_sandbox' };
}

/** 仅已启用插件的 UI 插槽；前端据此决定挂载点。 */
export function listUiSlots(control: ControlPlane, owner: string) {
  const slots = control.office.plugins.listPlugins(owner)
    .filter((p) => p.state === 'enabled')
    .flatMap((p) => (p.ui_slots ?? []).map((slot) => ({ plugin_id: p.id, plugin_name: p.name ?? p.id, tier: p.tier, slot })));
  return { slots };
}

export function listPageSlots(control: ControlPlane, owner: string) {
  const all = control.office.plugins.listPlugins(owner);
  const enabled = all.filter((p) => p.state === 'enabled');
  const diagnostics = all.filter((plugin) => ['disabled', 'faulted', 'invalid'].includes(plugin.state)).map((plugin) => ({ id: plugin.id, state: plugin.state, reason: redactDiagnostic(plugin.fault_detail) ?? (plugin.state === 'disabled' ? 'Plugin is disabled.' : plugin.state === 'invalid' ? 'Plugin manifest or stored digest is invalid.' : 'Plugin is faulted.') }));
  const slots: Array<PageSlot & { slot_ref: string; plugin_id: string; tier: PluginItem['tier']; state: 'enabled' }> = [];
  const pages = new Set<string>();
  const refs = new Set<string>();
  for (const plugin of enabled) {
    for (const raw of plugin.ui_slots ?? []) {
      if (isAssetPreviewSlotCandidate(raw)) continue;
      if (!('page_id' in raw) && !('slot_ref' in raw)) continue;
      let slot: PageSlot;
      try { slot = validatePageSlot(raw, plugin); } catch (error) {
        const code = error instanceof PageSlotValidationError ? error.code : 'invalid_argument';
        throw new ControlPlaneApiError(400, code, `Page slot rejected: ${code}.`);
      }
      if (pages.has(slot.page_id) || refs.has(slot.slot_ref)) throw new ControlPlaneApiError(400, 'page_slot_duplicate', 'Page slot identifiers must be unique.');
      pages.add(slot.page_id); refs.add(slot.slot_ref);
      const pluginPermissions = new Set(plugin.permissions ?? []);
      const permissions = slot.permissions.filter((permission) => (permission === 'todo.read' ? pluginPermissions.has('todo.read') || pluginPermissions.has('read:todos') : pluginPermissions.has(permission)));
      const projected = filterPageSlotData({ ...slot, permissions }, permissions);
      const digest = plugin.digest_sha256 ?? plugin.storage?.content_digest_sha256 ?? null;
      slots.push({ ...projected, slot_ref: slot.slot_ref, plugin_id: plugin.id, tier: plugin.tier, state: 'enabled', digest_sha256: digest });
    }
  }
  if (slots.length > 32) throw new ControlPlaneApiError(400, 'page_slot_quota_exceeded', 'page_slot_quota_exceeded');
  return { schema: 'lares.page_slots.v1' as const, revision: Math.max(0, ...enabled.map((p) => p.revision)), slots, diagnostics };
}

export function listAssetPreviewSlots(control: ControlPlane, owner: string) {
  const enabled = control.office.plugins.listPlugins(owner).filter((p) => p.state === 'enabled');
  const slots: AssetPreviewSlot[] = [];
  const refs = new Set<string>();
  for (const plugin of enabled) {
    if (plugin.signature_status === 'invalid') continue;
    const topDigest = plugin.digest_sha256?.toLowerCase();
    const storageDigest = plugin.storage?.content_digest_sha256?.toLowerCase();
    if (topDigest && storageDigest && topDigest !== storageDigest) continue;
    for (const raw of plugin.ui_slots ?? []) {
      if (!isAssetPreviewSlotCandidate(raw)) continue;
      let slot: AssetPreviewSlot;
      try {
        slot = validateAssetPreviewSlot(raw, plugin);
      } catch (error) {
        const code = error instanceof AssetPreviewSlotValidationError ? error.code : 'invalid_argument';
        throw new ControlPlaneApiError(400, code, `Asset preview slot rejected: ${code}.`);
      }
      if (refs.has(slot.slot_ref)) {
        throw new ControlPlaneApiError(400, 'asset_preview_slot_duplicate', 'Asset preview slot identifiers must be unique.');
      }
      refs.add(slot.slot_ref);
      slots.push({ ...slot, state: 'enabled' });
    }
  }
  if (slots.length > ASSET_PREVIEW_OWNER_QUOTA) {
    throw new ControlPlaneApiError(400, 'asset_preview_slot_quota_exceeded', 'asset_preview_slot_quota_exceeded');
  }
  slots.sort((a, b) => a.slot_ref.localeCompare(b.slot_ref));
  return {
    schema: ASSET_PREVIEW_SLOT_SCHEMA,
    revision: Math.max(0, ...enabled.map((p) => p.revision)),
    items: slots,
    total: slots.length,
    slots,
  };
}
