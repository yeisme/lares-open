import { randomBytes } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';

export type BudgetScopeKind = 'workspace' | 'team' | 'bot' | 'run';
export type BudgetLimit = { limit_minor: number; currency: string; caps?: Partial<Record<BudgetScopeKind, number>> };
export type BudgetReservation = {
  reservation_ref: string; owner_ref: string; workspace_ref: string; team_ref?: string;
  scope_kind: BudgetScopeKind; scope_ref: string; run_ref: string; bot_ref: string;
  day: string; currency: string; reserved_minor: number; spent_minor: number; inflight_minor: number;
  held_unknown_minor: number; reconcile_required: number; state: string; created_at: string;
  /** A hold is matched to its own upstream usage record, never to another call in this run. */
  inflight_calls: Record<string, number>; unknown_calls: Record<string, number>;
};

function amount(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 2147483647) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid minor-unit budget amount.');
  return value;
}

export class GatewayBudgetLedger {
  private readonly reservations = new Map<string, BudgetReservation>();
  constructor(private readonly now: () => number = Date.now) {}

  restore(row: BudgetReservation) { this.reservations.set(row.reservation_ref, structuredClone(row)); }
  list(owner: string) { return [...this.reservations.values()].filter(r => r.owner_ref === owner).map(r => structuredClone(r)); }

  private check(r: BudgetReservation, delta: number, limit: BudgetLimit) {
    const caps = { bot: limit.limit_minor, ...limit.caps };
    for (const kind of ['workspace', 'team', 'bot', 'run'] as const) {
      const ref = r[`${kind}_ref`];
      const cap = caps[kind];
      if (ref === undefined || cap === undefined) continue;
      amount(cap);
      let committed = 0;
      for (const other of this.reservations.values()) {
        if (other.owner_ref !== r.owner_ref || other.workspace_ref !== r.workspace_ref || other.day !== r.day ||
          other.currency !== r.currency || other[`${kind}_ref`] !== ref) continue;
        committed += other.state === 'open' ? other.reserved_minor : other.spent_minor + other.held_unknown_minor;
      }
      if (committed + delta > cap) throw new ControlPlaneApiError(402, 'budget_exceeded', 'Pre-flight budget cap exceeded.',
        false, 'raise_budget', undefined, { scope_kind: kind, scope_ref: ref, limit_minor: cap, committed_minor: committed, requested_minor: delta });
    }
  }

  remaining(owner: string, botRef: string, limit: BudgetLimit): number {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    return Math.max(0, limit.limit_minor - this.list(owner).filter(r => r.bot_ref === botRef && r.day === day && r.currency === limit.currency)
      .reduce((n, r) => n + (r.state === 'open' ? r.reserved_minor : r.spent_minor + r.held_unknown_minor), 0));
  }

  preflight(owner: string, runRef: string, botRef: string, estimate: number, limit: BudgetLimit, workspace: string, team?: string) {
    const at = new Date(this.now()).toISOString();
    const r: BudgetReservation = { reservation_ref: 'rsv_' + randomBytes(12).toString('hex'), owner_ref: owner,
      run_ref: runRef, bot_ref: botRef, workspace_ref: workspace, team_ref: team, scope_kind: 'run', scope_ref: runRef,
      day: at.slice(0, 10), currency: limit.currency, reserved_minor: amount(estimate), inflight_minor: 0, spent_minor: 0,
      held_unknown_minor: 0, reconcile_required: 0, state: 'open', created_at: at, inflight_calls: {}, unknown_calls: {} };
    this.check(r, estimate, limit);
    this.reservations.set(r.reservation_ref, r);
    return structuredClone(r);
  }

  reserve(owner: string, runRef: string, botRef: string, estimate: number, limit: BudgetLimit) {
    try { return this.preflight(owner, runRef, botRef, estimate, limit, 'ws_personal'); }
    catch (err) { if (err instanceof ControlPlaneApiError && err.status === 402) return undefined; throw err; }
  }

  draw(ref: string, estimate: number, limit: BudgetLimit, call?: string) {
    const r = this.reservations.get(ref);
    if (!r || r.state !== 'open') throw new ControlPlaneApiError(409, 'reservation_closed', 'Reservation is closed.');
    const delta = Math.max(0, amount(estimate) + r.spent_minor + r.inflight_minor + r.held_unknown_minor - r.reserved_minor);
    if (delta) this.check(r, delta, limit);
    r.reserved_minor += delta;
    r.inflight_minor += estimate;
    if (call) r.inflight_calls[call] = estimate;
  }

  reserveCall(ref: string, estimate: number, limit: BudgetLimit): boolean {
    try { this.draw(ref, estimate, limit); return true; }
    catch (err) { if (err instanceof ControlPlaneApiError && [402, 409].includes(err.status)) return false; throw err; }
  }

  settleCall(ref: string, estimate: number, cost: number | undefined, call?: string): void {
    const r = this.reservations.get(ref);
    if (!r || r.state !== 'open' || (call && !Object.hasOwn(r.inflight_calls, call))) return;
    if (cost !== undefined) amount(cost);
    if (call) delete r.inflight_calls[call];
    r.inflight_minor = Math.max(0, r.inflight_minor - amount(estimate));
    if (cost === undefined) {
      r.held_unknown_minor += estimate;
      r.reconcile_required = 1;
      if (call) r.unknown_calls[call] = estimate;
    } else r.spent_minor += cost;
    r.reserved_minor = Math.max(r.reserved_minor, r.spent_minor + r.inflight_minor + r.held_unknown_minor);
  }

  cancelCall(ref: string, estimate: number, call?: string) { this.settleCall(ref, estimate, 0, call); }

  release(ref: string): void {
    const r = this.reservations.get(ref);
    if (!r || r.state !== 'open') return;
    r.held_unknown_minor += r.inflight_minor;
    Object.assign(r.unknown_calls, r.inflight_calls);
    if (r.inflight_minor || Object.keys(r.inflight_calls).length) r.reconcile_required = 1;
    r.inflight_calls = {};
    r.inflight_minor = 0;
    r.state = 'released';
    r.reserved_minor = r.spent_minor + r.held_unknown_minor;
  }

  reconcile(ref: string, cost_minor?: number, call?: string) {
    const r = this.reservations.get(ref);
    if (!r) return undefined;
    if (r.reconcile_required && cost_minor !== undefined && Number.isInteger(cost_minor) && cost_minor >= 0) {
      const held = call === undefined ? r.held_unknown_minor : r.unknown_calls[call];
      if (held === undefined) return this.get(ref);
      r.held_unknown_minor -= held;
      if (call) delete r.unknown_calls[call]; else r.unknown_calls = {};
      r.spent_minor += amount(cost_minor);
      r.reconcile_required = Number(r.held_unknown_minor > 0 || Object.keys(r.unknown_calls).length > 0);
      const committed = r.spent_minor + r.inflight_minor + r.held_unknown_minor;
      r.reserved_minor = r.state === 'open' ? Math.max(r.reserved_minor, committed) : committed;
    }
    return this.get(ref);
  }

  get(ref: string) { const row = this.reservations.get(ref); return row && structuredClone(row); }

  reservedFor(owner: string, filter: { run_ref?: string; bot_ref?: string } = {}): number {
    return this.list(owner).filter(r => (!filter.run_ref || filter.run_ref === r.run_ref) && (!filter.bot_ref || filter.bot_ref === r.bot_ref))
      .reduce((n, r) => n + (r.state === 'open' ? r.reserved_minor - r.spent_minor : r.held_unknown_minor), 0);
  }
}

export function gatewayBudgetLimits(): BudgetLimit {
  const caps: BudgetLimit['caps'] = {};
  for (const kind of ['workspace', 'team', 'run'] as const) {
    const configured = process.env['LARES_GATEWAY_' + kind.toUpperCase() + '_DAILY_MINOR'];
    if (configured !== undefined) caps[kind] = amount(Number(configured));
  }
  return { limit_minor: amount(Number(process.env.LARES_GATEWAY_BOT_DAILY_MINOR ?? 1000)),
    currency: process.env.LARES_GATEWAY_CURRENCY ?? 'CNY', ...(Object.keys(caps).length && { caps }) };
}
