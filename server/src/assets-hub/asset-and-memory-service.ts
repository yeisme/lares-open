import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, like, sql } from 'drizzle-orm';
import { ASSET_REF_RE, formatLaresAssetUri, parseLaresAssetUri } from '../../../packages/contracts/src/asset-uri.js';
import { stripSecrets, stripSecretText } from '../import/secrets.js';
import { isSensitivePathDenied } from '../../../packages/contracts/src/assets-hub.js';
import { canonicalJson } from '../../../packages/contracts/src/social-workos.js';
import { projectGovernanceVersion, assetKindOf, assetAccessLevels, type GovernanceGrant, type GovernanceGrantInput, type GovernanceVersion, type MemoryProposal } from '../../../packages/contracts/src/asset-registry.js';
import type { ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import type { AssistantDb } from '../db/client.js';
import { ensureAssetGovernanceTables } from '../db/migrate.js';
import { assetAclGrants, assetVersions, assistantState, memoryProposals } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import type { Store } from '../goals/store.js';

export type AssetActor = Pick<ResolvedActorContext, 'owner_ref' | 'workspace_ref' | 'user_ref' | 'actor_kind' | 'caller_depth' | 'caller_source' | 'device_locked' | 'role'>;
export const assetActor = new AsyncLocalStorage<AssetActor>();
const now = () => new Date().toISOString();
export function denied(): never { throw new ControlPlaneApiError(403, 'permission_denied', 'Asset access denied.'); }
export function missing(): never { throw new ControlPlaneApiError(404, 'not_found', 'Asset or version not found.'); }
export function unlocked(actor: AssetActor) {
  if (actor.device_locked) throw new ControlPlaneApiError(423, 'device_locked', 'Unlock the device to access this asset.');
}
export function isHuman(actor?: AssetActor) {
  return actor?.actor_kind === 'human' && actor.caller_depth === 0 && actor.caller_source === 'session';
}
export function manager(actor: AssetActor) {
  if (!isHuman(actor) || !['admin', 'owner'].includes(actor.role)) denied();
  unlocked(actor);
}
export function assetAddress(value: unknown) {
  const parsed = parseLaresAssetUri(typeof value === 'string' && ASSET_REF_RE.test(value) ? 'lares://asset/' + value : value);
  if (!parsed.ok) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid asset URI.');
  return parsed.value;
}
export function privateWorkspace(owner: string) {
  if (owner.startsWith('/workspace/')) return owner.slice('/workspace/'.length);
  if (owner === (process.env.PA_OWNER_REF?.trim() || (process.env.PA_AUTH_MODE === 'session' ? 'owner' : 'yeisme'))) return 'ws_personal';
  return 'ws_dev_' + createHash('sha256').update(owner).digest('hex');
}
type Tx = Parameters<Parameters<AssistantDb['transaction']>[0]>[0];
export type DbWrite = (tx: Tx) => Promise<unknown>;
type StoredVersion = GovernanceVersion & { owner_ref: string; workspace_ref: string };
type StoredProposal = MemoryProposal & { payload_json: Record<string, unknown> };
export class PendingMemoryWrite extends ControlPlaneApiError {
  constructor(readonly proposal: MemoryProposal) {
    super(202, 'pending_memory_proposal', 'Memory write needs human approval.', false, 'review_proposal', undefined, { proposal_ref: proposal.proposal_ref });
  }
}
const services = new WeakMap<object, AssetAndMemoryService>();
export function assetAndMemoryFor(store: Store) {
  let service = services.get(store);
  if (!service) {
    service = new AssetAndMemoryService(store);
    services.set(store, service);
    services.set(store.pluginItems, service);
  }
  return service;
}

/** Office construction receives the host-owned plugin map before it receives a ControlPlane. */
export function officeAssetService(hostKey?: object) { return hostKey && services.get(hostKey) || new AssetAndMemoryService(); }

export class AssetAndMemoryService {
  private readonly history = new Map<string, StoredVersion[]>();
  private readonly grants = new Map<string, GovernanceGrant[]>();
  private readonly proposals = new Map<string, StoredProposal>();
  private readonly modes = new Map<string, boolean>();
  private db?: AssistantDb;
  private pending = Promise.resolve();
  private failure?: unknown;
  private batch?: DbWrite[];
  private restoring?: StoredVersion;
  private applied?: Array<() => void>;
  constructor(private readonly store?: Store) {}

  private key(owner: string, uri: string, ws = this.workspace(owner)) { return JSON.stringify([ws, owner, uri]); }
  workspace(owner: string) {
    const a = assetActor.getStore();
    return a?.owner_ref === owner ? a.workspace_ref : privateWorkspace(owner);
  }
  private modeKey(owner: string, ws: string) { return 'memory-approval:' + JSON.stringify([ws, owner]); }
  hasHistory(owner: string, ref: string) { return !!this.history.get(this.key(owner, formatLaresAssetUri(ref)))?.length; }
  private healthy() { if (this.failure) throw new ControlPlaneApiError(503, 'governance_unavailable', 'Asset persistence requires reconciliation.'); }
  write(op: DbWrite) {
    this.healthy();
    if (this.batch) { this.batch.push(op); return; }
    if (this.db) {
      const db = this.db;
      this.pending = this.pending.then(async () => { this.healthy(); await db.transaction(op); })
        .catch(err => { this.failure ??= err; });
    }
  }
  private atomic<T>(fn: () => T): T {
    if (this.batch) return fn();
    const ops: DbWrite[] = [];
    this.batch = ops;
    try {
      const result = fn();
      this.batch = undefined;
      this.write(async tx => { for (const op of ops) await op(tx); });
      return result;
    } finally { this.batch = undefined; }
  }
  async settle() { await this.pending; this.healthy(); }
  async attach(db: AssistantDb) {
    if (this.db === db) return;
    await ensureAssetGovernanceTables(db);
    this.db = db;
    for (const row of await db.select().from(assetVersions).orderBy(asc(assetVersions.version_number))) {
      this.addHistory({ ...row, kind: row.kind as GovernanceVersion['kind'], created_at: new Date(row.created_at).toISOString() });
    }
    for (const row of await db.select().from(assetAclGrants)) this.cacheGrant(row.owner_ref, { ...row, revoked_at: row.revoked_at && new Date(row.revoked_at).toISOString() });
    for (const row of await db.select().from(memoryProposals)) this.proposals.set(row.proposal_ref, decodeProposal(row));
    for (const row of await db.select().from(assistantState).where(like(assistantState.key, 'memory-approval:%'))) this.modes.set(row.key, row.state === true);
  }
  mode(owner: string) {
    this.healthy();
    const workspace_ref = this.workspace(owner);
    return { workspace_ref, owner_ref: owner, enabled: this.modes.get(this.modeKey(owner, workspace_ref)) ?? false };
  }
  setMode(a: AssetActor, enabled: boolean) {
    manager(a);
    const key = this.modeKey(a.owner_ref, a.workspace_ref);
    this.write(tx => tx.insert(assistantState).values({ key, ownerRef: a.owner_ref, state: enabled })
      .onConflictDoUpdate({ target: assistantState.key, set: { state: enabled, updatedAt: new Date() } }));
    this.modes.set(key, enabled);
    return { workspace_ref: a.workspace_ref, owner_ref: a.owner_ref, enabled };
  }

  /** Read authoritative grants and history together, including revocations from another host.
   * Serialize writes to the same URI across PostgreSQL connections. */
  async withAsset<T>(a: AssetActor, uri: string, mutate: boolean, action: () => T): Promise<T> {
    await this.settle();
    if (!this.db) return action();
    const key = this.key(a.owner_ref, uri, a.workspace_ref);
    return this.db.transaction(async tx => {
      // Row locks cannot protect an absent ACL or a not-yet-created version.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const grants = await tx.select().from(assetAclGrants).where(and(eq(assetAclGrants.workspace_ref, a.workspace_ref),
        eq(assetAclGrants.owner_ref, a.owner_ref), eq(assetAclGrants.asset_uri, uri)));
      this.grants.set(key, grants.map(g => ({ ...g, revoked_at: g.revoked_at && new Date(g.revoked_at).toISOString() })));
      const versions = await tx.select().from(assetVersions).where(and(eq(assetVersions.workspace_ref, a.workspace_ref),
        eq(assetVersions.owner_ref, a.owner_ref), eq(assetVersions.asset_uri, uri))).orderBy(asc(assetVersions.version_number));
      this.history.set(key, versions.map(v => ({ ...v, kind: v.kind as GovernanceVersion['kind'], created_at: new Date(v.created_at).toISOString() })));
      if (!mutate) return action();
      return this.inTransaction(tx, action);
    });
  }
  afterCommit(action: () => void) {
    if (this.applied) this.applied.push(action);
    else action();
  }
  private async inTransaction<T>(tx: Tx, action: () => T) {
    const writes: DbWrite[] = [];
    this.batch = writes;
    let result: T;
    try { result = action(); } finally { this.batch = undefined; }
    try { for (const op of writes) await op(tx); }
    catch (error) { this.failure = error; throw error; }
    return result;
  }

  private addHistory(v: StoredVersion) {
    const key = this.key(v.owner_ref, v.asset_uri, v.workspace_ref);
    const rows = this.history.get(key) ?? [];
    rows.push(v);
    this.history.set(key, rows);
  }
  private cacheGrant(owner: string, grant: GovernanceGrant) {
    const key = this.key(owner, grant.asset_uri, grant.workspace_ref);
    const rows = this.grants.get(key) ?? [];
    this.grants.set(key, [...rows.filter(g => g.subject_kind !== grant.subject_kind || g.subject_ref !== grant.subject_ref), grant]);
  }
  private putGrant(owner: string, grant: GovernanceGrant) {
    this.write(tx => tx.insert(assetAclGrants).values({ ...grant, owner_ref: owner }).onConflictDoUpdate({
      target: [assetAclGrants.workspace_ref, assetAclGrants.owner_ref, assetAclGrants.asset_uri, assetAclGrants.subject_kind, assetAclGrants.subject_ref],
      set: { access_level: grant.access_level, revoked_at: grant.revoked_at, granted_by: grant.granted_by },
    }));
    this.cacheGrant(owner, grant);
  }
  /** Internal producer boundary. Only creation can bootstrap the creator's ACL. */
  publish(owner: string, ref: string, title: string, content: Record<string, unknown>, sensitive = true, options: { force?: boolean; receipt?: string; persist?: DbWrite } = {}) {
    this.healthy();
    const address = assetAddress(ref);
    const uri = formatLaresAssetUri(address.ref);
    const restored = this.restoring;
    if (restored?.asset_uri === uri && restored.owner_ref === owner) {
      title = restored.title;
      content = restored.content_json;
      sensitive = restored.sensitive;
      options = { ...options, force: true };
    }
    const history = this.history.get(this.key(owner, uri)) ?? [];
    const data = JSON.parse(JSON.stringify(content)) as Record<string, unknown>;
    const digest = 'sha256:' + createHash('sha256').update(canonicalJson(data)).digest('hex');
    const previous = history.at(-1);
    if (!options.force && previous?.content_digest === digest && previous.title === title && previous.sensitive === sensitive) return structuredClone(previous);
    const caller = assetActor.getStore();
    const a = caller?.owner_ref === owner ? caller : undefined;
    const creator = a?.user_ref ?? (owner.startsWith('/workspace/') ? 'system' : owner);
    const v: StoredVersion = {
      workspace_ref: this.workspace(owner), owner_ref: owner, asset_uri: uri, version_id: 'ver_' + randomUUID(),
      version_number: (previous?.version_number ?? 0) + 1, kind: assetKindOf(address.ref),
      title, content_digest: digest, content_json: data, sensitive, created_at: now(), created_by: creator,
      approval_receipt_ref: options.receipt || null,
    };
    this.atomic(() => {
      if (options.persist) this.write(options.persist);
      this.write(tx => tx.insert(assetVersions).values(v));
      this.addHistory(v);
      if (!previous) this.putGrant(owner, { workspace_ref: v.workspace_ref, asset_uri: uri, subject_kind: a?.actor_kind === 'bot_actor' ? 'bot' : 'user',
        subject_ref: creator, access_level: 'admin', granted_by: creator, revoked_at: null });
    });
    return structuredClone(v);
  }
  private checkAccess(a: AssetActor, uri: string, level: GovernanceGrant['access_level']): boolean {
    const key = this.key(a.owner_ref, uri, a.workspace_ref);
    return Boolean(this.grants.get(key)?.some(g => {
      if (g.revoked_at || assetAccessLevels.indexOf(g.access_level) < assetAccessLevels.indexOf(level)) return false;
      if (g.subject_kind === 'workspace') return g.subject_ref === a.workspace_ref;
      if (g.subject_kind === 'team') {
        const team = this.store?.agentTeams.get(g.subject_ref);
        return team?.owner_ref === a.owner_ref && team.members.some(m => m.kind === 'bot' && a.actor_kind === 'bot_actor' && m.member_ref === a.user_ref);
      }
      return g.subject_kind === (a.actor_kind === 'human' ? 'user' : 'bot') && g.subject_ref === a.user_ref;
    }));
  }
  private require(a: AssetActor, uri: string, level: GovernanceGrant['access_level']) {
    this.healthy();
    if (!this.checkAccess(a, uri, level)) denied();
    return this.history.get(this.key(a.owner_ref, uri, a.workspace_ref)) ?? [];
  }
  hasAclEntries(owner: string, workspace: string, uri: string): boolean {
    const list = this.grants.get(this.key(owner, uri, workspace));
    return Boolean(list && list.length > 0);
  }
  canReadUri(a: AssetActor, uri: string): boolean {
    if (this.failure) return false;
    return this.checkAccess(a, uri, 'read');
  }
  listAccessibleAssetDigests(a: AssetActor, allowedUris?: ReadonlySet<string>): Array<{ uri: string; kind: string; title: string }> {
    if (this.failure) return [];
    const out: Array<{ uri: string; kind: string; title: string }> = [];
    for (const rows of this.history.values()) {
      const latest = rows.at(-1);
      if (!latest || latest.owner_ref !== a.owner_ref || latest.workspace_ref !== a.workspace_ref) continue;
      if (latest.content_json.deleted === true || latest.content_json.state === 'forgotten') continue;
      if (allowedUris && !allowedUris.has(latest.asset_uri)) continue;
      if (!this.checkAccess(a, latest.asset_uri, 'read')) continue;
      if (latest.sensitive && a.device_locked) continue;
      if (['artifact', 'workspace_file'].includes(latest.kind) && (isSensitivePathDenied(latest.title) || latest.content_json.sensitive_path_blocked === true)) {
        continue;
      }
      out.push({
        uri: latest.asset_uri,
        kind: latest.kind,
        title: stripSecretText(latest.title).text.slice(0, 80),
      });
    }
    return out;
  }
  listPendingProposalDigests(owner: string, workspace = this.workspace(owner)) {
    if (this.failure) return [];
    return [...this.proposals.values()]
      .filter(p => p.owner_ref === owner && p.workspace_ref === workspace && p.status === 'pending_memory_proposal')
      .map(p => ({
        proposal_ref: p.proposal_ref,
        memory_key: p.memory_key,
        bot_ref: p.bot_ref,
        status: p.status,
      }));
  }
  private visible(a: AssetActor, v: StoredVersion): GovernanceVersion {
    if (v.sensitive) unlocked(a);
    const { workspace_ref, owner_ref, ...view } = v;
    if (['artifact', 'workspace_file'].includes(v.kind) && (isSensitivePathDenied(v.title) || v.content_json.sensitive_path_blocked === true)) {
      throw new ControlPlaneApiError(403, 'sensitive_path_blocked', 'Asset matches the sensitive path denylist.');
    }
    return projectGovernanceVersion({ ...view, title: stripSecretText(view.title).text,
      created_by: stripSecretText(view.created_by).text, content_json: stripSecrets(view.content_json).clean as Record<string, unknown> });
  }
  resolve(a: AssetActor, raw: string) {
    const address = assetAddress(raw);
    const rows = this.require(a, formatLaresAssetUri(address.ref), 'read');
    const v = address.version_id ? rows.find(r => r.version_id === address.version_id) : rows.at(-1);
    if (rows.at(-1)?.sensitive) unlocked(a);
    if (!v || v.content_json.deleted === true || v.content_json.state === 'forgotten') missing();
    return this.visible(a, v);
  }
  checkWrite(a: AssetActor, uri: string) { this.require(a, uri, 'write'); }
  versions(a: AssetActor, uri: string) {
    const rows = this.require(a, uri, 'read');
    if (rows.at(-1)?.sensitive) unlocked(a);
    return rows.map(v => this.visible(a, v));
  }
  rollback(a: AssetActor, uri: string, version: string, restore: (v: GovernanceVersion) => void) {
    if (a.role === 'viewer' || !isHuman(a)) denied();
    unlocked(a);
    const rows = this.require(a, uri, 'write');
    const v = rows.find(r => r.version_id === version);
    if (!v) missing();
    return this.atomic(() => {
      const before = rows.length;
      this.restoring = v;
      try { restore(structuredClone(v)); } finally { this.restoring = undefined; }
      const head = rows.length > before ? rows.at(-1)! : this.publish(a.owner_ref, uri, v.title, v.content_json, v.sensitive, { force: true });
      return this.visible(a, head);
    });
  }
  acl(a: AssetActor, uri: string) {
    this.require(a, uri, 'admin');
    return structuredClone(this.grants.get(this.key(a.owner_ref, uri, a.workspace_ref)) ?? []);
  }
  changeAcl(a: AssetActor, uri: string, input: GovernanceGrantInput, revoke: boolean) {
    if (!isHuman(a) || a.role === 'viewer') denied();
    unlocked(a);
    const grants = this.acl(a, uri);
    if (input.subject_kind === 'workspace' && input.subject_ref !== a.workspace_ref) denied();
    const old = grants.find(g => g.subject_ref === input.subject_ref && g.subject_kind === input.subject_kind);
    if (revoke && !old) missing();
    const grant = { ...input, workspace_ref: a.workspace_ref, asset_uri: uri, granted_by: a.user_ref,
      ...(revoke && old ? { access_level: old.access_level, granted_by: old.granted_by } : {}), revoked_at: revoke ? now() : null };
    this.putGrant(a.owner_ref, grant);
    return grant;
  }
  intercept(owner: string, key: string, before: string | null, proposed: string, bot: string | null, payload: Record<string, unknown>) {
    const mode = this.mode(owner);
    const a = assetActor.getStore();
    if (!mode.enabled || isHuman(a)) return;
    const row: StoredProposal = {
      workspace_ref: mode.workspace_ref, owner_ref: owner, proposal_ref: 'mp_' + randomUUID(), bot_ref: bot, memory_key: key, before_content: before, proposed_content: proposed,
      diff_summary: { before, proposed }, source_actor: a?.user_ref ?? bot ?? 'untrusted',
      status: 'pending_memory_proposal', approval_required: true, decided_by: null, decided_at: null,
      created_at: now(), payload_json: structuredClone(payload),
    };
    this.write(tx => tx.insert(memoryProposals).values(row));
    this.proposals.set(row.proposal_ref, row);
    throw new PendingMemoryWrite(publicProposal(row));
  }
  listProposals(a: AssetActor) {
    manager(a);
    return [...this.proposals.values()].filter(p => p.owner_ref === a.owner_ref && p.workspace_ref === a.workspace_ref).map(publicProposal);
  }
  async readProposals(a: AssetActor) {
    manager(a);
    await this.settle();
    if (!this.db) return this.listProposals(a);
    const rows = await this.db.select().from(memoryProposals).where(and(eq(memoryProposals.workspace_ref, a.workspace_ref), eq(memoryProposals.owner_ref, a.owner_ref))).orderBy(asc(memoryProposals.created_at));
    return rows.map(row => publicProposal(decodeProposal(row)));
  }
  async refreshMode(a: AssetActor) {
    await this.settle();
    if (!this.db) return;
    const key = this.modeKey(a.owner_ref, a.workspace_ref);
    const [row] = await this.db.select({ enabled: assistantState.state }).from(assistantState).where(eq(assistantState.key, key));
    this.modes.set(key, row?.enabled === true);
  }
  async decide(a: AssetActor, ref: string, approve: boolean, commit: (payload: Record<string, unknown>, ref: string) => void) {
    manager(a);
    await this.settle();
    const status = approve ? 'approved' : 'rejected';
    const effects: Array<() => void> = [];
    const decide = (row?: StoredProposal) => {
      if (!row || row.owner_ref !== a.owner_ref || row.workspace_ref !== a.workspace_ref) missing();
      if (row.status === status) return publicProposal(row);
      if (row.status !== 'pending_memory_proposal') throw new ControlPlaneApiError(409, 'already_decided', 'Proposal has already been decided.');
      const decision = { status, decided_at: now(), decided_by: a.user_ref } as const;
      this.applied = effects;
      try {
        if (approve) commit(row.payload_json, ref);
        this.write(tx => tx.update(memoryProposals).set(decision).where(eq(memoryProposals.proposal_ref, ref)));
      } finally { this.applied = undefined; }
      const decided = { ...row, ...decision };
      effects.push(() => {
        this.proposals.set(ref, decided);
        this.store?.emit('memory.proposal.' + status, ref, { owner_ref: a.owner_ref }, { proposal_ref: ref, decided_by: a.user_ref });
      });
      return publicProposal(decided);
    };
    let result: MemoryProposal;
    if (this.db) {
      result = await this.db.transaction(async tx => {
        const [row] = await tx.select().from(memoryProposals).where(and(eq(memoryProposals.proposal_ref, ref),
          eq(memoryProposals.workspace_ref, a.workspace_ref), eq(memoryProposals.owner_ref, a.owner_ref))).for('update');
        return this.inTransaction(tx, () => decide(row && decodeProposal(row)));
      });
    } else result = decide(this.proposals.get(ref));
    for (const apply of effects) apply();
    return result;
  }
}
function decodeProposal(row: typeof memoryProposals.$inferSelect): StoredProposal {
  return { ...row, created_at: new Date(row.created_at).toISOString(), decided_at: row.decided_at && new Date(row.decided_at).toISOString(),
    payload_json: row.payload_json as StoredProposal['payload_json'] };
}
function publicProposal({ payload_json, ...row }: StoredProposal): MemoryProposal { return structuredClone(row); }
export function handleMemoryApprovalCommand(service: AssetAndMemoryService, actor: AssetActor, command: string) {
  const match = /^\/memory\s+approval\s+(on|off)$/i.exec(command.trim());
  return match ? service.setMode(actor, match[1]!.toLowerCase() === 'on') : undefined;
}
