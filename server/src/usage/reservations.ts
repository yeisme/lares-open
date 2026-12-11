import { and, eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantBudgetReservations as table, assistantUsageEntries } from '../db/schema.js';
import { GatewayBudgetLedger, type BudgetReservation, type BudgetLimit } from '../gateway/budget.js';
import { ControlPlaneApiError } from '../errors.js';
import { workspaceForOwner, memoryWorkspace } from '../auth/workspace-policy.js';

function unpack(row: typeof table.$inferSelect, workspace: string): BudgetReservation {
  const data = row.dataJson as Partial<BudgetReservation>;
  return { reservation_ref: row.reservationRef, owner_ref: row.ownerRef, workspace_ref: row.workspaceRef ?? workspace,
    scope_kind: row.scopeKind ?? 'run', scope_ref: row.scopeRef ?? row.runRef, team_ref: data.team_ref, run_ref: row.runRef,
    bot_ref: row.botRef, day: row.day, currency: row.currency, reserved_minor: row.reservedMinor,
    spent_minor: row.spentMinor, held_unknown_minor: row.heldUnknownMinor, state: row.state, reconcile_required: row.reconcileRequired,
    inflight_minor: data.inflight_minor ?? 0, inflight_calls: data.inflight_calls ?? {}, unknown_calls: data.unknown_calls ?? {},
    created_at: row.createdAt.toISOString() };
}

const missing = () => new ControlPlaneApiError(404, 'not_found', 'Budget reservation not found.');

/** All writers acquire the same owner lock before reading headroom or a hold.
 * PostgreSQL READ COMMITTED takes a fresh snapshot after lock acquisition. */
export class ReservationStore {
  constructor(readonly memory: GatewayBudgetLedger, private readonly now: () => number, readonly db?: AssistantDb) {}

  private async change(owner: string, ref: string | undefined, work: (ledger: GatewayBudgetLedger, workspace: string) => string, checkCaps = false) {
    if (!this.db) {
      if (ref && this.memory.get(ref)?.owner_ref !== owner) throw missing();
      const id = work(this.memory, memoryWorkspace(owner));
      return this.memory.get(id)!;
    }
    const updated = await this.db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('lares.budget'), hashtext(${owner}))`);
      const workspace = await workspaceForOwner(tx, owner);
      const at = this.now();
      const [target] = ref ? await tx.select().from(table).where(and(eq(table.ownerRef, owner), eq(table.reservationRef, ref))) : [];
      if (ref && !target) throw missing();
      const day = target?.day ?? new Date(at).toISOString().slice(0, 10);
      const rows = target && !checkCaps ? [target] :
        await tx.select().from(table).where(and(eq(table.ownerRef, owner), eq(table.day, day)));
      const ledger = new GatewayBudgetLedger(() => at);
      for (const row of rows) ledger.restore(unpack(row, workspace));
      const id = work(ledger, workspace);
      const r = ledger.get(id)!;
      const changes = { spentMinor: r.spent_minor, reservedMinor: r.reserved_minor, heldUnknownMinor: r.held_unknown_minor,
        reconcileRequired: r.reconcile_required, state: r.state, dataJson: { ...target?.dataJson as object,
          team_ref: r.team_ref, inflight_minor: r.inflight_minor, inflight_calls: r.inflight_calls, unknown_calls: r.unknown_calls } };
      if (ref) await tx.update(table).set(changes).where(eq(table.reservationRef, ref));
      else await tx.insert(table).values({ ...changes, ownerRef: owner, workspaceRef: workspace, scopeKind: r.scope_kind,
        scopeRef: r.scope_ref, reservationRef: id, day: r.day, currency: r.currency, botRef: r.bot_ref, runRef: r.run_ref, createdAt: new Date(r.created_at) });
      return r;
    });
    this.memory.restore(updated);
    return updated;
  }

  reserve(owner: string, run: string, bot: string, estimate: number, limit: BudgetLimit, team?: string) {
    return this.change(owner, undefined, (ledger, ws) => ledger.preflight(owner, run, bot, estimate, limit, ws, team).reservation_ref);
  }

  draw(owner: string, ref: string, limit: BudgetLimit, call: string, estimate?: number) {
    return this.change(owner, ref, ledger => {
      const row = ledger.get(ref)!;
      if (estimate === undefined && (row.run_ref !== call || row.inflight_minor || row.reconcile_required || row.state !== 'open')) {
        throw new ControlPlaneApiError(409, 'reconcile_required', 'Verify the previous dispatch before continuing.');
      }
      ledger.draw(ref, estimate ?? row.reserved_minor, limit, call);
      return ref;
    }, true);
  }

  update(owner: string, ref: string, fn: (ledger: Pick<GatewayBudgetLedger, 'get' | 'release' | 'cancelCall' | 'settleCall'>) => void) {
    return this.change(owner, ref, ledger => { fn(ledger); return ref; });
  }

  async list(owner: string, workspace: string) {
    if (!this.db) return this.memory.list(owner).filter(r => r.workspace_ref === workspace);
    const rows = await this.db.select().from(table).where(eq(table.ownerRef, owner));
    const legacyWorkspace = await workspaceForOwner(this.db, owner);
    return rows.map(row => unpack(row, legacyWorkspace)).filter(r => r.workspace_ref === workspace);
  }

  /** Re-read immutable usage evidence. Input never supplies an amount or initiates a provider call. */
  async reconcile(owner: string, workspace: string, ref: string, usage: readonly UsageEvidence[]) {
    let evidence = usage;
    if (this.db) {
      const rows = await this.db.select().from(assistantUsageEntries).where(and(eq(assistantUsageEntries.ownerRef, owner),
        sql`${assistantUsageEntries.dataJson}->>'reservation_ref' = ${ref}`));
      evidence = rows.map(row => ({ ...row.dataJson as UsageEvidence, ref: row.entryRef }));
    }
    return this.change(owner, ref, ledger => {
      const r = ledger.get(ref);
      if (!r || r.workspace_ref !== workspace) throw missing();
      for (const e of evidence) {
        if (e.reservation_ref === ref && e.currency === r.currency && e.cost_state === 'actual' &&
          e.run_ref === r.run_ref && Object.hasOwn(r.unknown_calls, e.ref)) ledger.reconcile(ref, e.cost_minor, e.ref);
      }
      return ref;
    });
  }
}

type UsageEvidence = { ref: string; reservation_ref?: string; run_ref?: string; currency?: string; cost_state: string; cost_minor?: number };
