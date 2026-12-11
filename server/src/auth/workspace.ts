import { createHash } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import type { AssistantDb } from '../db/client.js';
import { actorIdentities, workspaceMembers, workspaces } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';

export function forbidden(reason: string): never {
  throw new ControlPlaneApiError(403, 'forbidden', reason, false, 'inspect_workspace_access', undefined, { reason });
}

export function workspaceSelector(request: Request, bodyWorkspace?: unknown): string | undefined {
  const url = new URL(request.url);
  const pathRef = /^\/v1\/workspaces\/([^/]+)/.exec(url.pathname)?.[1];
  const refs = [...url.searchParams.getAll('workspace_ref')];
  if (pathRef) {
    try { refs.push(decodeURIComponent(pathRef)); }
    catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid workspace path.'); }
  }
  if (bodyWorkspace !== undefined) {
    if (typeof bodyWorkspace !== 'string') forbidden('workspace_mismatch');
    refs.push(bodyWorkspace);
  }
  const header = request.headers.get('x-workspace-ref');
  if (header !== null) refs.push(header);
  if (refs.some(ref => !ref || ref !== refs[0])) forbidden('workspace_mismatch');
  return refs[0];
}

export function workspaceOwner(ws: typeof workspaces.$inferSelect): string {
  // A team must never share a legacy store partition with its creator.
  return ws.mode === 'personal' ? ws.owner_user_ref : '/workspace/' + ws.workspace_ref;
}

export async function lookupActor(db: AssistantDb, principal: string, selected: string | undefined,
  request: Request, isLocked: (owner: string) => boolean, privateDevelopmentOwner = false): Promise<ResolvedActorContext> {
  const [row] = await db.select({ ws: workspaces, member: workspaceMembers, identity: actorIdentities })
    .from(workspaceMembers).innerJoin(workspaces, eq(workspaces.workspace_ref, workspaceMembers.workspace_ref))
    .innerJoin(actorIdentities, and(eq(actorIdentities.workspace_ref, workspaceMembers.workspace_ref),
      eq(actorIdentities.subject_ref, workspaceMembers.user_ref)))
    .where(and(eq(workspaceMembers.user_ref, principal), selected ? eq(workspaces.workspace_ref, selected) : undefined))
    .orderBy(sql`CASE WHEN ${workspaces.mode} = 'personal' THEN 0 ELSE 1 END`, asc(workspaces.workspace_ref)).limit(1);
  if (!row && privateDevelopmentOwner && !selected && !principal.startsWith('/workspace/')) {
    // Unconfigured dev_owner historically provides independent private owners (e.g. CLI
    // fixtures). Persist their own partition only on implicit access, never on a request
    // for someone else's workspace. Production principals require explicit enrollment.
    const ref = 'ws_dev_' + createHash('sha256').update(principal).digest('hex');
    await db.transaction(async tx => {
      const inserted = await tx.insert(workspaces).values({ workspace_ref: ref, slug: ref, name: 'Personal',
        mode: 'personal', owner_user_ref: principal }).onConflictDoNothing().returning();
      if (!inserted.length) return;
      await tx.insert(workspaceMembers).values({ workspace_ref: ref, user_ref: principal, role: 'owner' });
      await tx.insert(actorIdentities).values({ workspace_ref: ref, actor_id: 'actor_' + crypto.randomUUID(),
        subject_ref: principal, display_name: principal, actor_kind: 'human' });
    });
    return lookupActor(db, principal, ref, request, isLocked);
  }
  if (!row || row.identity.state !== 'active') {
    throw new ControlPlaneApiError(403, 'forbidden', 'not_workspace_member', false, 'inspect_workspace_access', undefined,
      { reason: 'not_workspace_member', principal, workspace_ref: selected });
  }
  const { identity, member, ws } = row;
  const owner = workspaceOwner(ws);
  // Provenance is bound to the authenticated subject in the DB. Caller-supplied
  // hints may only restrict it, never promote a plugin, child or bot to a human.
  const depthHeader = request.headers.get('x-caller-depth');
  const depth = depthHeader === null ? 0 : Number(depthHeader);
  const source = request.headers.get('x-caller-source') ?? 'session';
  const kind = request.headers.get('x-actor-kind') ?? 'human';
  return {
    workspace_ref: ws.workspace_ref, owner_ref: owner, user_ref: principal, actor_id: identity.actor_id,
    actor_ref: identity.actor_id, actor_kind: identity.actor_kind,
    role: member.role, workspace_role: member.role,
    caller_depth: Math.max(identity.caller_depth, kind === 'human' ? 0 : 1, Number.isSafeInteger(depth) && depth >= 0 ? depth : 1),
    caller_source: source === 'session' ? identity.caller_source : 'herdr_plugin',
    device_locked: isLocked(owner) || isLocked(ws.owner_user_ref) || isLocked(principal),
  };
}

export function requireTopLevel(actor: ResolvedActorContext) {
  if (actor.actor_kind !== 'human' || actor.caller_depth !== 0 || actor.caller_source !== 'session') {
    throw new ControlPlaneApiError(403, 'top_level_only_violation', 'A top-level human session is required.', false, 'request_human_approval');
  }
}

export function requireWorkspaceManager(actor: ResolvedActorContext, revoking = false) {
  requireTopLevel(actor);
  if (actor.role !== 'admin' && actor.role !== 'owner') forbidden('insufficient_role');
  if (actor.device_locked && !revoking) {
    throw new ControlPlaneApiError(423, 'device_locked', 'Unlock the device before changing authorization.');
  }
}
