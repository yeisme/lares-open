import { TransactionRollbackError, and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { ApprovalGrant, ApprovalGrantInput, GrantCapabilityScope, ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import { forbidden, requireWorkspaceManager } from '../auth/workspace.js';
import type { AssistantDb } from '../db/client.js';
import { assistantApprovalGrants as grants, workspaces } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';

type Row = typeof grants.$inferSelect;
type Action = { subject_kind: 'bot' | 'team'; subject_ref: string; capability_scope: GrantCapabilityScope; action: string };

export function runtimeGrantAction(tool: string): Pick<Action, 'capability_scope' | 'action'> | undefined {
  if (tool.startsWith('shell: ')) {
    // The Codex adapter truncates shell titles at 160 characters and substitutes
    // "command" when there is no payload. Neither is a verifiable command.
    if (tool.length >= 160 || tool === 'shell: command') return undefined;
    return { capability_scope: 'command', action: tool.slice(7) };
  }
  if (tool === 'memory_save' || tool === 'memory_write') return { capability_scope: 'memory_write', action: tool };
  if (tool === 'office_send_message' || tool === 'connector_egress') return { capability_scope: 'connector_egress', action: tool };
  return { capability_scope: 'tool', action: tool };
}

function activeGrant() {
  return and(isNull(grants.revoked_at), or(isNull(grants.expires_at), gt(grants.expires_at, sql`clock_timestamp()`)),
    or(isNull(grants.max_uses), lt(grants.used_count, grants.max_uses)));
}

export const standingGrantLedgers = new WeakMap<object, ApprovalGrantLedger>();

export class ApprovalGrantLedger {
  constructor(readonly db: AssistantDb, readonly deviceLocked: (owner: string) => boolean, readonly close?: () => Promise<void>) {}

  private project(row: Row, actor: ResolvedActorContext): ApprovalGrant {
    return { ...row, configured_ask_mode: row.ask_mode,
      ask_mode: actor.device_locked || this.deviceLocked(row.owner_ref) || this.deviceLocked(row.granted_by_user_ref) ? 'always' : row.ask_mode,
      remaining_uses: row.max_uses === null ? null : Math.max(0, row.max_uses - row.used_count),
      expires_at: row.expires_at?.toISOString() ?? null, revoked_at: row.revoked_at?.toISOString() ?? null,
      top_level_only: true };
  }

  async list(actor: ResolvedActorContext) {
    const rows = await this.db.select().from(grants).where(eq(grants.workspace_ref, actor.workspace_ref)).orderBy(grants.grant_ref);
    return rows.map(row => this.project(row, actor));
  }

  private async missing(ref: string): Promise<never> {
    const [exists] = await this.db.select({ ref: grants.grant_ref }).from(grants).where(eq(grants.grant_ref, ref));
    if (exists) forbidden('workspace_mismatch');
    throw new ControlPlaneApiError(404, 'not_found', 'Standing grant not found.');
  }

  async get(actor: ResolvedActorContext, ref: string) {
    const [row] = await this.db.select().from(grants).where(this.key(actor, ref));
    if (!row) return this.missing(ref);
    return this.project(row, actor);
  }

  private key(actor: ResolvedActorContext, ref: string) {
    return and(eq(grants.workspace_ref, actor.workspace_ref), eq(grants.grant_ref, ref));
  }

  async create(actor: ResolvedActorContext, input: ApprovalGrantInput) {
    requireWorkspaceManager(actor);
    const [row] = await this.db.insert(grants).values({ ...input, expires_at: input.expires_at ? new Date(input.expires_at) : null,
      grant_ref: 'grant_' + crypto.randomUUID(), workspace_ref: actor.workspace_ref,
      owner_ref: actor.owner_ref, granted_by_user_ref: actor.user_ref }).returning();
    return this.project(row, actor);
  }

  async update(actor: ResolvedActorContext, ref: string, input: Partial<ApprovalGrantInput>) {
    requireWorkspaceManager(actor);
    const { expires_at, ...patch } = input;
    const [row] = await this.db.update(grants).set({ ...patch,
      ...(expires_at !== undefined && { expires_at: expires_at ? new Date(expires_at) : null }) })
      .where(and(this.key(actor, ref), activeGrant())).returning();
    if (!row) {
      const current = await this.get(actor, ref);
      throw new ControlPlaneApiError(409, current.revoked_at ? 'grant_revoked' : 'grant_inactive', 'An inactive grant cannot be changed.');
    }
    return this.project(row, actor);
  }

  async revoke(actor: ResolvedActorContext, ref: string) {
    requireWorkspaceManager(actor, true);
    const [row] = await this.db.update(grants).set({ revoked_at: sql`coalesce(${grants.revoked_at}, now())` })
      .where(this.key(actor, ref)).returning();
    if (!row) return this.missing(ref);
    return this.project(row, actor);
  }

  /** Only the execution bridge consumes authority. Inspecting or listing a grant never debits it. */
  async consume(owner: string, input: Action, allowOnce = true): Promise<'allow' | 'ask' | 'unmatched'> {
    if (this.deviceLocked(owner)) return 'ask';
    let deviceOwner = owner;
    let grantor = owner;
    const locked = () => [owner, deviceOwner, grantor].some(this.deviceLocked);
    const decision = await this.db.transaction<'allow' | 'ask' | 'unmatched'>(async tx => {
      const rows = await tx.select({ grant: grants, deviceOwner: workspaces.owner_user_ref,
        active: sql<boolean>`${activeGrant()}` })
        .from(grants).innerJoin(workspaces, eq(grants.workspace_ref, workspaces.workspace_ref))
        .where(and(eq(grants.owner_ref, owner), eq(grants.subject_kind, input.subject_kind),
          eq(grants.subject_ref, input.subject_ref), eq(grants.capability_scope, input.capability_scope),
          or(eq(grants.pattern, input.action), eq(grants.pattern, '*'))))
        .orderBy(grants.grant_ref).for('update', { of: grants });
      if (!rows.length) return 'unmatched';
      const active = rows.filter(row => row.active);
      if (!allowOnce || !active.length || active.some(({ grant, deviceOwner }) => this.deviceLocked(deviceOwner) || this.deviceLocked(grant.granted_by_user_ref)
        || grant.security_mode === 'deny' || grant.ask_mode === 'always')) return 'ask';
      const chosen = active.find(({ grant }) => grant.pattern === input.action) ?? active[0];
      deviceOwner = chosen.deviceOwner;
      grantor = chosen.grant.granted_by_user_ref;
      const [spent] = await tx.update(grants).set({ used_count: sql`${grants.used_count} + 1` })
        .where(and(eq(grants.grant_ref, chosen.grant.grant_ref), activeGrant())).returning({ ref: grants.grant_ref });
      if (locked()) { tx.rollback(); }
      return spent ? 'allow' : 'ask';
    }).catch((error: unknown) => {
      if (error instanceof TransactionRollbackError) return 'ask' as const;
      throw error;
    });
    return decision === 'allow' && locked() ? 'ask' : decision;
  }
}
