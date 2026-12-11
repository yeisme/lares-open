import { and, eq } from 'drizzle-orm';
import { ApprovalGrantInputSchema, ApprovalGrantPatchSchema, WorkspaceCreateSchema, WorkspaceMemberInputSchema,
  type ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import { forbidden, requireWorkspaceManager } from '../auth/workspace.js';
import type { ApprovalGrantLedger } from '../approvals/grants.js';
import { actorIdentities, workspaceMembers, workspaces } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { jsonWithCors } from '../http/responses.js';

export const isGovernanceRoute = (path: string) => /^\/v1\/(workspaces|approvals\/grants)(\/|$)/.test(path);

export async function workspaceBody(request: Request): Promise<Record<string, unknown>> {
  if (!request.body) return {};
  const raw: unknown = await request.json().catch(() => null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a JSON object.');
  }
  return raw as Record<string, unknown>;
}

function read<T>(raw: Record<string, unknown>, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid workspace or standing-grant input.');
  return result.data;
}

export async function dispatchWorkspaceRoutes(request: Request, url: URL, actor: ResolvedActorContext, ledger: ApprovalGrantLedger, body: Record<string, unknown>) {
  const path = url.pathname;
  const method = request.method;
  const db = ledger.db;
  const writing = method !== 'GET' && method !== 'HEAD';
  if (writing) {
    requireWorkspaceManager(actor, method === 'DELETE' || path.endsWith('/revoke'));
    const memberWrite = /^\/v1\/workspaces\/[^/]+\/members$/.test(path);
    if ((body.caller_depth !== undefined && body.caller_depth !== 0) ||
        (body.depth !== undefined && body.depth !== 0) ||
        (!memberWrite && body.actor_kind !== undefined && body.actor_kind !== 'human') ||
        (body.caller_source !== undefined && body.caller_source !== 'session')) {
      throw new ControlPlaneApiError(403, 'top_level_only_violation', 'A top-level human session is required.', false, 'request_human_approval');
    }
    // Provenance is checked above. Only the schema-approved business payload reaches storage.
    for (const field of ['workspace_ref', 'caller_depth', 'depth', 'caller_source']) delete body[field];
    if (!memberWrite) delete body.actor_kind;
  }

  if (path === '/v1/workspaces' && method === 'POST') {
    const { name } = read(body, WorkspaceCreateSchema);
    const workspace_ref = 'ws_' + crypto.randomUUID();
    const ws = { workspace_ref, owner_user_ref: actor.user_ref, mode: 'team' as const, name, slug: workspace_ref };
    await db.transaction(async tx => {
      await tx.insert(workspaces).values(ws);
      await tx.insert(workspaceMembers).values({ workspace_ref, user_ref: actor.user_ref, role: 'owner' });
      await tx.insert(actorIdentities).values({ workspace_ref, actor_id: 'actor_' + crypto.randomUUID(), actor_kind: 'human',
        subject_ref: actor.user_ref, display_name: actor.user_ref });
    });
    return jsonWithCors({ ...ws, role: 'owner' }, { status: 201 });
  }

  if (method === 'GET' && (path === '/v1/workspaces' || /^\/v1\/workspaces\/[^/]+$/.test(path))) {
    const list = path === '/v1/workspaces';
    const rows = await db.select({ workspace_ref: workspaces.workspace_ref, name: workspaces.name, slug: workspaces.slug,
      owner_user_ref: workspaces.owner_user_ref, mode: workspaces.mode, role: workspaceMembers.role })
      .from(workspaceMembers).innerJoin(workspaces, eq(workspaceMembers.workspace_ref, workspaces.workspace_ref))
      .innerJoin(actorIdentities, and(eq(actorIdentities.workspace_ref, workspaces.workspace_ref), eq(actorIdentities.subject_ref, workspaceMembers.user_ref)))
      .where(and(eq(workspaceMembers.user_ref, actor.user_ref), eq(actorIdentities.state, 'active'),
        list ? undefined : eq(workspaces.workspace_ref, actor.workspace_ref))).orderBy(workspaces.workspace_ref);
    return jsonWithCors(list ? { workspaces: rows } : rows[0]);
  }

  const members = /^\/v1\/workspaces\/[^/]+\/members(?:\/([^/]+))?$/.exec(path);
  if (members) {
    if (method === 'GET' && !members[1]) {
      const rows = await db.select().from(workspaceMembers).where(eq(workspaceMembers.workspace_ref, actor.workspace_ref));
      return jsonWithCors({ members: rows });
    }
    if ((method === 'POST' && !members[1]) || (method === 'DELETE' && members[1])) {
      const input = method === 'POST' ? read(body, WorkspaceMemberInputSchema) : null;
      const user = input?.user_ref ?? decodeURIComponent(members[1]);
      const key = and(eq(workspaceMembers.workspace_ref, actor.workspace_ref), eq(workspaceMembers.user_ref, user));
      const identityKey = and(eq(actorIdentities.workspace_ref, actor.workspace_ref), eq(actorIdentities.subject_ref, user));
      const member = await db.transaction(async tx => {
        await tx.select().from(workspaces).where(eq(workspaces.workspace_ref, actor.workspace_ref)).for('update');
        const [current] = await tx.select().from(workspaceMembers).where(key);
        const [manager] = await tx.select().from(workspaceMembers).where(and(eq(workspaceMembers.workspace_ref, actor.workspace_ref), eq(workspaceMembers.user_ref, actor.user_ref)));
        if (!manager || (manager.role !== 'owner' && manager.role !== 'admin') || current?.role === 'owner'
          || (manager.role !== 'owner' && (current?.role === 'admin' || input?.role === 'admin'))) forbidden('insufficient_role');
        if (!input) {
          if (!current) throw new ControlPlaneApiError(404, 'not_found', 'Member not found.');
          await tx.delete(workspaceMembers).where(key);
          await tx.delete(actorIdentities).where(identityKey);
          return current;
        }
        const [identity] = await tx.select().from(actorIdentities).where(identityKey);
        if (identity && ((input.actor_kind && identity.actor_kind !== input.actor_kind)
          || (input.provenance && (input.provenance.caller_depth !== identity.caller_depth
              || input.provenance.caller_source !== identity.caller_source)))) forbidden('identity_provenance_mismatch');
        if (!identity) await tx.insert(actorIdentities).values({ actor_id: 'actor_' + crypto.randomUUID(), workspace_ref: actor.workspace_ref,
          subject_ref: user, display_name: user, actor_kind: input.actor_kind ?? 'human', ...input.provenance });
        const [result] = await tx.insert(workspaceMembers).values({ workspace_ref: actor.workspace_ref, user_ref: user, role: input.role })
          .onConflictDoUpdate({ target: [workspaceMembers.workspace_ref, workspaceMembers.user_ref], set: { role: input.role } }).returning();
        return result;
      });
      return jsonWithCors(member);
    }
  }

  const grant = /^\/v1\/approvals\/grants(?:\/([^/]+)(\/revoke)?)?$/.exec(path);
  if (grant) {
    const ref = grant[1] && decodeURIComponent(grant[1]);
    if (!ref && method === 'GET') return jsonWithCors({ grants: await ledger.list(actor) });
    if (!ref && method === 'POST') return jsonWithCors(await ledger.create(actor, read(body, ApprovalGrantInputSchema)), { status: 201 });
    if (ref && !grant[2] && method === 'GET') return jsonWithCors(await ledger.get(actor, ref));
    if (ref && !grant[2] && method === 'PATCH') return jsonWithCors(await ledger.update(actor, ref, read(body, ApprovalGrantPatchSchema)));
    if (ref && ((method === 'POST' && grant[2]) || (method === 'DELETE' && !grant[2]))) return jsonWithCors(await ledger.revoke(actor, ref));
  }
  throw new ControlPlaneApiError(404, 'not_found', 'Workspace route not found.');
}
