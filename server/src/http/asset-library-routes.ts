import { assetRecordSchema } from '../../../packages/contracts/src/assets-hub.js';
import { ASSET_VERSION_ID_RE, formatLaresAssetUri, LARES_ASSET_URI_SCHEMA, type ResolvedAssetView } from '../../../packages/contracts/src/asset-uri.js';
import { governanceGrantInputSchema, type GovernanceVersion } from '../../../packages/contracts/src/asset-registry.js';
import { AssetRegistry } from '../assets-hub/registry.js';
import type { AssetHubPersistenceStore } from '../assets-hub/store.js';
import { assetUriResolverFor } from '../assets-hub/uri-resolver.js';
import { assetActor, assetAddress, assetAndMemoryFor, denied, isHuman, manager, PendingMemoryWrite, privateWorkspace, unlocked, type AssetActor } from '../assets-hub/asset-and-memory-service.js';
import { dispatchOfficePlatformRoutes } from '../office-bridge.js';
import { OfficeMemoryFacade } from '../memory/office-memory.js';
import type { MemoryItem } from '../tooling/index.js';
import { memoryFor } from '../memory/memory-service.js';
import { dispatchMemoryRoutes } from '../memory/routes.js';
import { writePromptTemplate } from '../prompts/templates.js';
import type { ControlPlane } from '../core.js';
import { assetLibraryM2Enabled, assetLibraryM3Enabled } from '../core.js';
import type { StewardPatrolService } from '../assets-hub/steward.js';
import { ControlPlaneApiError } from '../errors.js';
import { jsonWithCors } from './responses.js';

const ASSET_LIBRARY_ENABLED = () => {
  const value = process.env.LARES_ASSET_LIBRARY_V2?.trim().toLowerCase();
  return value !== '0' && value !== 'false';
};

async function readJson(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.'); }
}

export async function dispatchAssetLibraryRoutes(request: Request, url: URL, owner: string, control: ControlPlane, steward?: StewardPatrolService, actor?: AssetActor): Promise<Response | undefined> {
  if (url.pathname !== '/v1/assets/resolve' && governedAssetRoute(url.pathname)) return dispatchGovernance(request, url, owner, control, actor);
  if (url.pathname === '/v1/asset-boards' || url.pathname.startsWith('/v1/asset-boards/')) {
    if (!assetLibraryM3Enabled('boards')) throw new ControlPlaneApiError(404, 'not_found', 'Asset library boards are disabled.');
    const service = control.assetBoards;
    const locked = control.store.deviceLocked.get(owner) ?? false;
    if (request.method === 'GET' && url.pathname === '/v1/asset-boards') return jsonWithCors(await service.list(owner));
    if (request.method === 'POST' && url.pathname === '/v1/asset-boards') {
      const detail = await service.create(owner, await readJson(request), request.headers.get('idempotency-key') ?? undefined, locked, () => control.assertWritable());
      return jsonWithCors(detail, { status: 201, headers: { etag: service.etag(detail) } });
    }
    const match = url.pathname.match(/^\/v1\/asset-boards\/([^/]+)(\/items)?$/);
    if (!match) throw new ControlPlaneApiError(404, 'not_found', 'Asset board not found.');
    const boardRef = decodeURIComponent(match[1]!);
    if (request.method === 'GET' && !match[2]) {
      const detail = await service.get(owner, boardRef);
      return jsonWithCors(detail, { headers: { etag: service.etag(detail) } });
    }
    if (request.method === 'PATCH' && match[2]) {
      const detail = await service.patchItems(owner, boardRef, await readJson(request), request.headers.get('if-match'), request.headers.get('idempotency-key') ?? undefined, locked, () => control.assertWritable());
      return jsonWithCors(detail, { headers: { etag: service.etag(detail) } });
    }
    if (request.method === 'PATCH' && !match[2]) {
      const detail = await service.patch(owner, boardRef, await readJson(request), request.headers.get('if-match'), request.headers.get('idempotency-key') ?? undefined, locked, () => control.assertWritable());
      return jsonWithCors(detail, { headers: { etag: service.etag(detail) } });
    }
    throw new ControlPlaneApiError(404, 'not_found', 'Asset board route not found.');
  }
  if (!url.pathname.startsWith('/v1/artifacts/')) return undefined;
  if (url.pathname === '/v1/artifacts/duplicate-groups/proposals' && request.method === 'POST') {
    if (!assetLibraryM2Enabled('dedupe')) throw new ControlPlaneApiError(404, 'not_found', 'Asset library dedupe is disabled.');
    if (!steward) throw new ControlPlaneApiError(503, 'asset_hub_unavailable', 'Asset Hub steward is unavailable.');
    const result = control.assetLibrary.duplicateProposal(owner, await readJson(request), request.headers.get('idempotency-key') ?? undefined, control.store.deviceLocked.get(owner) ?? false, () => control.assertWritable(), steward);
    return jsonWithCors(result, { status: 201 });
  }
  if (url.pathname === '/v1/artifacts/batch' && request.method === 'POST') {
    if (!ASSET_LIBRARY_ENABLED()) throw new ControlPlaneApiError(404, 'not_found', 'Asset library v2 is disabled.');
    if (request.headers.has('if-match')) throw new ControlPlaneApiError(400, 'invalid_argument', 'Batch mutations use per-operation preconditions.', false, 'fix_input', undefined, { hint: 'use ops[].expected_revision or ops[].expect' });
    const raw = await readJson(request);
    const intent = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).intent : undefined;
    const ops = raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as Record<string, unknown>).ops) ? (raw as Record<string, unknown>).ops as Array<Record<string, unknown>> : [];
    const writesPile = intent === 'pile' || intent === 'unpile' || ops.some((op) => { const set = op.set; return set && typeof set === 'object' && !Array.isArray(set) && Object.keys(set as object).some((key) => key === 'pile_ref' || key === 'pile_cover' || key === 'pile_order'); });
    if (writesPile && !assetLibraryM2Enabled('piles')) throw new ControlPlaneApiError(404, 'not_found', 'Asset library piles are disabled.');
    const result = control.assetLibrary.batch(owner, raw, request.headers.get('idempotency-key') ?? undefined, control.store.deviceLocked.get(owner) ?? false, () => control.assertWritable());
    for (const item of result.results) {
      const artifact = item.outcome === 'applied' && control.store.artifacts.get(item.artifact_ref);
      if (artifact) control.artifacts.snapshotVersion(artifact);
    }
    await assetAndMemoryFor(control.store).settle();
    return jsonWithCors(result);
  }
  if (url.pathname === '/v1/artifacts/derived' && request.method === 'POST') {
    if (!ASSET_LIBRARY_ENABLED()) throw new ControlPlaneApiError(404, 'not_found', 'Asset library v2 is disabled.');
    const result = control.assetLibrary.derived(owner, await readJson(request), request.headers.get('idempotency-key') ?? undefined, control.store.deviceLocked.get(owner) ?? false, () => control.assertWritable());
    return jsonWithCors(result);
  }
  const match = url.pathname.match(/^\/v1\/artifacts\/([^/]+)\/tag-suggestions$/);
  if (match && request.method === 'GET') {
    if (!ASSET_LIBRARY_ENABLED()) throw new ControlPlaneApiError(404, 'not_found', 'Asset library v2 is disabled.');
    const limit = Number(url.searchParams.get('limit') ?? '6');
    return jsonWithCors(control.assetLibrary.tagSuggestions(owner, decodeURIComponent(match[1]!), limit, control.store.deviceLocked.get(owner) ?? false));
  }
  return undefined;
}

const governanceAssetPath = /^\/v1\/assets\/([^/]+)\/(versions|rollback|acl)$/;
const governanceMemoryPath = /^\/v1\/memory\/(approval-mode|proposals(?:\/([^/]+)\/(approve|reject))?)$/;
const memoryEntryPath = /^\/v1\/memory\/entries(?:\/([^/]+))?$/;
const officeMemoryPath = /^\/v1\/(?:office\/)?memories(?:\/([^/]+)(?:\/forget)?)?$/;

/** Routes with their own resource policy after the server authenticates the workspace member. */
export function governedAssetRoute(path: string) {
  return path === '/v1/assets/resolve' || governanceAssetPath.test(path) || governanceMemoryPath.test(path)
    || memoryEntryPath.test(path) || officeMemoryPath.test(path) || /^\/v1\/memory\/skills(?:\/|$)/.test(path);
}

function requestActor(request: Request, owner: string, control: ControlPlane, resolved?: AssetActor): AssetActor {
  if (resolved) return resolved;
  if (owner.startsWith('/workspace/')) denied();
  // Isolated legacy hosts have one authenticated owner per private partition. Provenance hints can only reduce trust.
  const depth = Number(request.headers.get('x-caller-depth') ?? '0');
  return { owner_ref: owner, user_ref: owner, workspace_ref: privateWorkspace(owner), role: 'owner',
    actor_kind: (request.headers.get('x-actor-kind') ?? 'human') === 'human' ? 'human' : 'bot_actor',
    caller_depth: Number.isSafeInteger(depth) && depth >= 0 ? depth : 1,
    caller_source: (request.headers.get('x-caller-source') ?? 'session') === 'session' ? 'session' : 'herdr_plugin',
    device_locked: control.store.deviceLocked.get(owner) === true };
}

export function governedRegistry(control: ControlPlane, persistence: AssetHubPersistenceStore) {
  return new AssetRegistry(persistence, assetAndMemoryFor(control.store));
}

function restoreVersion(control: ControlPlane, owner: string, v: GovernanceVersion) {
  const data = v.content_json;
  const ref = assetAddress(v.asset_uri).ref;
  const memory = memoryFor(control);
  if (v.kind === 'artifact' && data.schema === 'assistant.artifact.v1') {
    control.artifacts.restoreSnapshot(owner, ref, data);
  } else if (v.kind === 'workspace_file' && data.schema === 'lares.asset_record.v1') {
    const record = assetRecordSchema.parse(data);
    assetUriResolverFor(control).getRegistry()?.upsert({ ...record, owner_ref: owner });
  } else if (v.kind === 'memory' && typeof data.entry_ref === 'string') {
    const current = memory.getEntry(owner, ref);
    memory.commitProposal(owner, { entry: { ...data, revision: current.revision + 1 }, revision: current.revision }, '');
  } else if (v.kind === 'memory' && data.schema === 'assistant.memory.v1' && control.office.memory instanceof OfficeMemoryFacade) {
    const rev = control.office.memory.getMemory(owner, ref).revision;
    control.office.memory.commitProposal(owner, { ...data, revision: rev + 1 } as MemoryItem, rev, '');
  } else if (v.kind === 'skill' && typeof data.skill_markdown === 'string') {
    memory.updateSkill(owner, String(data.skill_ref), data);
  } else if (v.kind === 'blueprint' && control.store.promptTemplates.get(ref)?.owner_ref === owner) {
    writePromptTemplate(control, owner, data, ref);
  } else if (v.kind === 'prompt_app' && data.schema === 'assistant.prompt_app.v1') {
    const apps = control.office.promptApps;
    apps.patchPromptApp(owner, ref, data, apps.getPromptApp(owner, ref).revision);
  }
}

function objectBody(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a JSON object.');
  return raw as Record<string, unknown>;
}

async function dispatchGovernance(request: Request, url: URL, owner: string, control: ControlPlane, resolved?: AssetActor) {
  const path = url.pathname;
  const method = request.method;
  const a = requestActor(request, owner, control, resolved);
  const service = assetAndMemoryFor(control.store);
  return assetActor.run(a, async () => {
    await service.settle();
    if (method !== 'GET' && path !== '/v1/assets/resolve') control.assertWritable();
    const memory = memoryFor(control);
    if (!governanceAssetPath.test(path)) await service.refreshMode(a);
    const mode = governanceMemoryPath.exec(path);
    if (mode) {
      manager(a);
      if (mode[1] === 'approval-mode') {
        if (method === 'GET') return jsonWithCors(service.mode(owner));
        if (method === 'PUT') {
          const body = objectBody(await readJson(request));
          if (body.workspace_ref !== undefined && body.workspace_ref !== a.workspace_ref) denied();
          if (typeof body.enabled !== 'boolean') throw new ControlPlaneApiError(400, 'invalid_argument', 'enabled must be boolean.');
          const result = service.setMode(a, body.enabled);
          await service.settle();
          return jsonWithCors(result);
        }
      } else if (method === 'GET' && !mode[2]) {
        return jsonWithCors({ items: await service.readProposals(a) });
      } else if (method === 'POST' && mode[2]) {
        const result = await service.decide(a, mode[2], mode[3] === 'approve', (payload, receipt) => {
          if (payload.office && control.office.memory instanceof OfficeMemoryFacade) {
            control.office.memory.commitProposal(owner, payload.office as MemoryItem, payload.revision, receipt);
          } else memory.commitProposal(owner, payload, receipt);
        });
        await memory.settle();
        return jsonWithCors(result);
      }
    }
    const asset = governanceAssetPath.exec(path);
    if (asset) {
      let raw: string;
      try { raw = decodeURIComponent(asset[1]!); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid URI encoding.'); }
      const address = assetAddress(raw);
      if (address.version_id || address.anchor) throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected an unpinned asset URI.');
      const uri = formatLaresAssetUri(address.ref);
      if (asset[2] === 'versions' && method === 'GET') return jsonWithCors({ items: await service.withAsset(a, uri, false, () => service.versions(a, uri)) });
      if (asset[2] === 'rollback' && method === 'POST') {
        const body = objectBody(await readJson(request));
        if (typeof body.version_id !== 'string' || !ASSET_VERSION_ID_RE.test(body.version_id)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid version_id.');
        const version = body.version_id;
        const head = await service.withAsset(a, uri, true, () => service.rollback(a, uri, version, v => restoreVersion(control, owner, v)));
        await memory.settle();
        return jsonWithCors(head);
      }
      if (asset[2] === 'acl') {
        if (method === 'GET') return jsonWithCors({ items: await service.withAsset(a, uri, false, () => service.acl(a, uri)) });
        if (method === 'POST' || method === 'DELETE') {
          const body = objectBody(await readJson(request));
          const parsed = governanceGrantInputSchema.safeParse(method === 'DELETE' ? { ...body, access_level: 'read' } : body);
          if (!parsed.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid ACL grant.');
          const result = await service.withAsset(a, uri, true, () => service.changeAcl(a, uri, parsed.data, method === 'DELETE'));
          await service.settle();
          return jsonWithCors(result);
        }
      }
    }
    const entry = memoryEntryPath.exec(path) ?? officeMemoryPath.exec(path);
    if (entry || path.startsWith('/v1/memory/skills')) {
      if (resolved && (a.user_ref !== owner || a.role !== 'owner' || !isHuman(a))) {
        if (method === 'GET' || path.includes('/skills')) manager(a);
        else {
          unlocked(a);
          if (a.role === 'viewer') denied();
          if (entry?.[1]) {
            const uri = formatLaresAssetUri(assetAddress(entry[1]).ref);
            await service.withAsset(a, uri, false, () => service.checkWrite(a, uri));
          }
        }
      }
      // An authenticated integration may label its input as less trusted. A body cannot promote the authenticated actor.
      let source = a;
      if (method !== 'GET' && request.body) {
        const raw = await request.clone().json().catch(() => ({}));
        if (raw?.workspace_ref !== undefined && raw.workspace_ref !== a.workspace_ref) denied();
        if (raw?.source_actor && raw.source_actor !== 'user' && raw.source_actor !== 'owner') source = { ...a, caller_source: 'herdr_plugin' };
      }
      try {
        const res = await assetActor.run(source, () => path.startsWith('/v1/memory/')
          ? dispatchMemoryRoutes(request, url, owner, control)
          : dispatchOfficePlatformRoutes(request, url, owner, control, control.office));
        await service.settle();
        return res;
      } catch (err) {
        if (!(err instanceof PendingMemoryWrite)) throw err;
        await service.settle();
        return jsonWithCors(err.proposal, { status: 202 });
      }
    }
    throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported asset governance method.');
  });
}


export async function resolveGovernedAsset(request: Request, owner: string, control: ControlPlane, resolved: AssetActor | undefined, raw: Record<string, unknown>) {
  const a = requestActor(request, owner, control, resolved);
  if (raw.workspace_ref !== undefined && raw.workspace_ref !== a.workspace_ref) denied();
  const service = assetAndMemoryFor(control.store);
  await service.settle();
  const address = assetAddress(raw.uri);
  return service.withAsset(a, formatLaresAssetUri(address.ref), false, () => service.resolve(a, address.uri));
}

export async function resolveGovernedBatch(request: Request, owner: string, control: ControlPlane, resolved: AssetActor | undefined, uris: readonly string[], bodyWorkspace?: unknown) {
  const a = requestActor(request, owner, control, resolved);
  if (bodyWorkspace !== undefined && bodyWorkspace !== a.workspace_ref) denied();
  const service = assetAndMemoryFor(control.store);
  await service.settle();
  const items = await Promise.all(uris.map(async (raw): Promise<ResolvedAssetView> => {
    try {
      const address = assetAddress(raw);
      const snapshot = await service.withAsset(a, formatLaresAssetUri(address.ref), false, () => service.resolve(a, raw));
      if (!address.version_id && /^(art|ast)_/.test(address.ref)) {
        const view = assetUriResolverFor(control).resolveOne(owner, raw, a.device_locked);
        if (view.status !== 'not_found') {
          return view;
        }
      }
      return { schema: LARES_ASSET_URI_SCHEMA, uri: address.uri, kind: address.kind, ref: address.ref,
        title: snapshot.title, status: 'resolved', version_id: snapshot.version_id, asset_kind: snapshot.kind };
    } catch (err) {
      if (!(err instanceof ControlPlaneApiError)) throw err;
      const invalid = err.status === 400;
      const locked = err.status === 423;
      const hidden = !resolved && err.status === 403;
      return { schema: LARES_ASSET_URI_SCHEMA, uri: invalid ? '[redacted_invalid_uri]' : assetAddress(raw).uri,
        status: invalid ? 'invalid' : locked ? 'locked' : hidden || err.status === 404 ? 'not_found' : 'denied',
        error_code: invalid ? 'invalid_argument' : locked ? 'device_locked' : hidden || err.status === 404 ? 'not_found' : 'permission_denied' };
    }
  }));
  return { schema: LARES_ASSET_URI_SCHEMA, items, total: items.length, device_locked: a.device_locked };
}
