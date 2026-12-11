import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import type { AssistantDb } from '../db/client.js';
import { resourceAcls } from '../db/schema.js';
import type { Store } from '../goals/store.js';
import { forbidden } from './workspace.js';

const roleRank = { viewer: 0, member: 1, operator: 2, admin: 3, owner: 4 };
const permissionRank = { read: 0, use: 1, edit: 2, admin: 3 };
type ResourceKind = typeof resourceAcls.$inferSelect.resource_kind;
const kinds: Record<string, ResourceKind> = {
  bots: 'bot_ref', 'agent-teams': 'team_ref', teams: 'team_ref', connectors: 'connector_ref',
  assets: 'asset_ref', artifacts: 'asset_ref',
};

// These handlers already partition their data by owner. Global controls, executor
// tunnels and multipurpose RPC endpoints require the personal desktop owner.
const sharedRoutes = [
  /^\/v1\/goals(?:\/[^/]+)?$/,
  /^\/v1\/bots(?:\/[^/]+(?:\/continuity)?)?$/,
  /^\/v1\/agent-teams(?:\/[^/]+(?:\/(?:messages|status))?)?$/,
  /^\/v1\/teams\/[^/]+\/(?:swarm-view|swarm-board\/post)$/,
  /^\/v1\/swarm\/situational-brief$/,
  /^\/v1\/connectors(?:\/[^/]+(?:\/(?:messages|deliveries))?)?$/,
  /^\/v1\/artifacts\/[^/]+(?:\/content)?$/,
  /^\/v1\/runs\/[^/]+\/(?:resume|checkpoints)(?:\/[^/]+(?:\/(?:resume|fork))?)?$/,
];

export async function authorizeWorkspaceRequest(request: Request, path: string, actor: ResolvedActorContext, db: AssistantDb, store: Store) {
  const reading = request.method === 'GET' || request.method === 'HEAD';
  const use = request.method === 'POST' && (
    /^\/v1\/agent-teams\/[^/]+\/messages$/.test(path) ||
    /^\/v1\/teams\/[^/]+\/swarm-board\/post$/.test(path)
  );
  const permission = reading ? 'read' : use ? 'use' : 'edit';
  if (roleRank[actor.role] < permissionRank[permission]) forbidden('insufficient_role');

  const personalOwner = actor.workspace_ref === 'ws_personal' && actor.role === 'owner'
    && actor.actor_kind === 'human' && actor.caller_depth === 0 && actor.caller_source === 'session';
  const governanceRead = reading && ['/v1/audit', '/v1/audit/export', '/v1/budgets/reservations', '/v1/usage'].includes(path);
  const reconcile = request.method === 'POST' && /^\/v1\/budgets\/reservations\/[^/]+\/reconcile$/.test(path);
  const workspaceAudit = (governanceRead || reconcile) && roleRank[actor.role] >= roleRank.admin;
  if (!personalOwner && !workspaceAudit && !sharedRoutes.some(route => route.test(path))) forbidden('workspace_route_forbidden');

  const [, , collection, encodedRef] = path.split('/');
  const kind = kinds[collection];
  let ref: string | undefined;
  try { ref = encodedRef && decodeURIComponent(encodedRef); }
  catch { forbidden('invalid_resource_ref'); }
  if (kind && ref) {
    const resource = kind === 'bot_ref' ? store.bots.get(ref) : kind === 'team_ref' ? store.agentTeams.get(ref)
      : kind === 'asset_ref' ? store.artifacts.get(ref) : undefined;
    if (resource && resource.owner_ref !== actor.owner_ref) forbidden('workspace_mismatch');
  }

  const acls = await db.select().from(resourceAcls).where(eq(resourceAcls.workspace_ref, actor.workspace_ref));
  if (!acls.length) return;
  // Legacy aggregate reads, RPC calls and mutation snapshots may include several resources.
  // Unless the response is known to contain only the named resource, check the whole projection.
  const narrowRead = reading && ref && /^\/v1\/(?:artifacts\/[^/]+\/content|agent-teams\/[^/]+\/messages|connectors\/[^/]+\/messages)$/.test(path);
  const effective = new Map<string, number>();
  for (const acl of acls) {
    if (narrowRead && (acl.resource_kind !== kind || acl.resource_ref !== ref)) continue;
    const key = JSON.stringify([acl.resource_kind, acl.resource_ref]);
    const matches = acl.principal_kind === 'role' ? acl.principal_ref === actor.role
      : acl.principal_kind === (actor.actor_kind === 'human' ? 'user' : 'bot')
        && acl.principal_ref === actor.user_ref;
    effective.set(key, Math.max(effective.get(key) ?? -1, matches ? permissionRank[acl.permission] : -1));
  }
  if ([...effective.values()].some(rank => rank < permissionRank[permission])) forbidden('acl_denied');
}

const devWorkspace = (owner: string) => 'ws_dev_' + createHash('sha256').update(owner).digest('hex');
export function memoryWorkspace(owner: string) {
  if (owner.startsWith('/workspace/')) return owner.slice('/workspace/'.length);
  const desktop = process.env.PA_OWNER_REF?.trim() || (process.env.PA_AUTH_MODE === 'session' ? 'owner' : 'yeisme');
  return owner === desktop ? 'ws_personal' : devWorkspace(owner);
}

/** W17 owners are storage partitions: team partitions encode the workspace,
 * personal partitions retain the pre-RBAC user ref. */
export async function workspaceForOwner(db: Pick<AssistantDb, 'execute'>, owner: string): Promise<string> {
  if (owner.startsWith('/workspace/')) return owner.slice('/workspace/'.length);
  const [ws] = await db.execute(sql`SELECT workspace_ref FROM workspaces WHERE mode = 'personal' AND owner_user_ref = ${owner}`);
  return ws ? String(ws.workspace_ref) : devWorkspace(owner);
}
