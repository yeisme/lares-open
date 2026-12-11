import { and, asc, eq, sql } from 'drizzle-orm';
import type { ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import type { TriageIntake, TriageTransition } from '../../../packages/contracts/src/dag-triage.js';
import type { AssistantDb } from '../db/client.js';
import { triageIntakes as rows } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';

type Scope = Pick<ResolvedActorContext, 'workspace_ref' | 'owner_ref'>;
function partition(scope: Scope) {
  return and(eq(rows.workspace_ref, scope.workspace_ref), eq(rows.owner_ref, scope.owner_ref));
}

// The due time is part of the persisted state. Reads and conditional updates see
// the same effective state without a scheduler or a write on the GET path.
function effectiveState(now: Date) {
  return sql<TriageIntake['state']>`case when ${rows.state} = 'snoozed' and ${rows.snoozed_until} <= ${now.toISOString()} then 'pending_triage' else ${rows.state} end`;
}
function view(row: typeof rows.$inferSelect, now: Date): TriageIntake {
  const due = row.state === 'snoozed' && row.snoozed_until && row.snoozed_until <= now;
  return { ...row, state: due ? 'pending_triage' : row.state, snoozed_until: due ? null : row.snoozed_until?.toISOString() ?? null,
    created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

export async function listIntakes(db: AssistantDb, scope: Scope, state?: TriageIntake['state']) {
  const now = new Date();
  const result = await db.select().from(rows).where(and(partition(scope), state && eq(effectiveState(now), state)))
    .orderBy(asc(rows.created_at), asc(rows.intake_ref));
  return result.map(row => view(row, now));
}

export async function createIntake(db: AssistantDb, scope: Scope, title: string) {
  const [row] = await db.insert(rows).values({ workspace_ref: scope.workspace_ref, owner_ref: scope.owner_ref,
    intake_ref: 'triage_' + crypto.randomUUID(), title }).returning();
  return view(row!, new Date());
}

const next = { accept: 'accepted', decline: 'declined', duplicate: 'duplicate', snooze: 'snoozed', wake: 'pending_triage' } as const;
export async function transitionIntake(db: AssistantDb, scope: Scope, ref: string, input: TriageTransition) {
  const now = new Date();
  const until = input.action === 'snooze' ? new Date(input.snoozed_until) : null;
  if (until && until <= now) throw new ControlPlaneApiError(400, 'invalid_argument', 'Snooze deadline must be in the future.');
  const owned = and(partition(scope), eq(rows.intake_ref, ref));
  const from = input.action === 'wake' ? 'snoozed' : 'pending_triage';
  const [row] = await db.update(rows).set({ state: next[input.action], updated_at: now, snoozed_until: until })
    .where(and(owned, eq(effectiveState(now), from))).returning();
  if (row) return view(row, now);
  const [existing] = await db.select({ ref: rows.intake_ref }).from(rows).where(owned);
  if (!existing) throw new ControlPlaneApiError(404, 'not_found', 'Intake not found.');
  throw new ControlPlaneApiError(409, 'invalid_triage_transition', 'This transition is unavailable in the current state.');
}
