import { eq } from 'drizzle-orm';
import { ApprovalGrantLedger, standingGrantLedgers } from '../approvals/grants.js';
import type { ControlPlane } from '../core.js';
import { createPgliteAssistantDb, type AssistantDb } from '../db/client.js';
import { ensureWorkspaceAuthorization } from '../db/migrate.js';
import { workspaces } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';

const starting = new WeakMap<ControlPlane, Promise<ApprovalGrantLedger>>();

export async function attachWorkspaceDb(control: ControlPlane, db: AssistantDb, close?: () => Promise<void>) {
  const [desktop] = await db.select({ user: workspaces.owner_user_ref }).from(workspaces)
    .where(eq(workspaces.workspace_ref, 'ws_personal'));
  const ledger = new ApprovalGrantLedger(db, ref => !!(control.store.deviceLocked.get(ref)
    || (desktop && control.store.deviceLocked.get(desktop.user))), close);
  standingGrantLedgers.set(control, ledger);
  return ledger;
}

export function needsWorkspaceLedger(control: ControlPlane, explicit: boolean) {
  return explicit || standingGrantLedgers.has(control) || starting.has(control) || process.env.NODE_ENV === 'production';
}

export async function workspaceLedger(control: ControlPlane) {
  const bound = standingGrantLedgers.get(control);
  if (bound) return bound;
  if (control.runtime.persistence !== 'memory' || process.env.NODE_ENV === 'production') {
    throw new ControlPlaneApiError(503, 'workspace_store_unavailable', 'Workspace authorization storage is unavailable.');
  }
  // All HTTP handlers for the same memory host share a single authorization database.
  let pending = starting.get(control);
  if (!pending) {
    pending = (async () => {
      const opened = await createPgliteAssistantDb('memory://');
      try {
        await ensureWorkspaceAuthorization(opened.db);
        return await attachWorkspaceDb(control, opened.db, opened.close);
      } catch (error) { await opened.close(); throw error; }
    })();
    starting.set(control, pending);
  }
  try { return await pending; } finally { starting.delete(control); }
}
