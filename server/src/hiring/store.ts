import { asc } from 'drizzle-orm';
import type { CandidateView, TrialReceipt } from '../../../packages/contracts/src/hiring.js';
import type { AssistantDb } from '../db/client.js';
import { ensureHiringTables } from '../db/migrate.js';
import {
  assistantHiringCandidates,
  assistantHiringTrials,
  assistantOrgReporting,
} from '../db/schema.js';
import type { HiredEmployeeRecord, HiringOrgStore } from './service.js';

const parseJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

/**
 * Durable PGlite/PostgreSQL write-through persistence store for Hiring & Org Governance:
 * - `assistant_hiring_candidates`
 * - `assistant_hiring_trials`
 * - `assistant_org_reporting`
 *
 * Fail-closed: write errors are recorded in `lastWriteError` and rethrown on `settle()`.
 * Fresh databases remain cleanly empty (zero fake seeded rows).
 */
export class HiringPersistenceStore {
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  private pendingErrors: unknown[] = [];
  /** Last write-through failure; surfaced to operators/tests and rethrown on `settle()`. */
  lastWriteError?: unknown;

  async attach(db: AssistantDb, store: HiringOrgStore): Promise<void> {
    await ensureHiringTables(db);
    this.db = db;

    const candidateRows = await db
      .select()
      .from(assistantHiringCandidates)
      .orderBy(asc(assistantHiringCandidates.createdAt));
    for (const row of candidateRows) {
      const rec = parseJson<CandidateView>(row.dataJson);
      store.candidates.set(row.candidateRef, {
        ...rec,
        candidate_ref: row.candidateRef,
        owner_ref: row.ownerRef,
        status: row.status as CandidateView['status'],
        revision: row.revision,
        ...(row.hiredBotRef ? { hired_bot_ref: row.hiredBotRef } : {}),
      });
    }

    const trialRows = await db
      .select()
      .from(assistantHiringTrials)
      .orderBy(asc(assistantHiringTrials.createdAt));
    for (const row of trialRows) {
      const receipt = Object.freeze(parseJson<TrialReceipt>(row.dataJson));
      const existing = store.trialReceipts.get(row.candidateRef) ?? [];
      if (!existing.some((r) => r.receipt_ref === receipt.receipt_ref)) {
        existing.push(receipt);
        store.trialReceipts.set(row.candidateRef, existing);
      }
    }

    const reportingRows = await db
      .select()
      .from(assistantOrgReporting)
      .orderBy(asc(assistantOrgReporting.createdAt));
    for (const row of reportingRows) {
      const rec = parseJson<HiredEmployeeRecord>(row.dataJson);
      const hydrated: HiredEmployeeRecord = {
        ...rec,
        bot_ref: row.botRef,
        owner_ref: row.ownerRef,
        candidate_ref: row.candidateRef,
        employee_status: row.employeeStatus as HiredEmployeeRecord['employee_status'],
      };
      if (row.managerBotRef !== null && row.managerBotRef !== undefined) {
        hydrated.manager_bot_ref = row.managerBotRef;
      }
      store.employees.set(row.botRef, hydrated);
      if (hydrated.budget) {
        store.budgets.set(row.botRef, { ...hydrated.budget });
      }
    }
  }

  isAttached(): boolean {
    return this.db !== undefined;
  }

  reset(): void {
    this.db = undefined;
    this.pending = [];
    this.pendingErrors = [];
    this.lastWriteError = undefined;
  }

  async settle(): Promise<void> {
    while (this.pending.length > 0) {
      const batch = this.pending.splice(0, this.pending.length);
      await Promise.all(batch);
    }
    if (this.pendingErrors.length > 0) {
      const errors = this.pendingErrors.splice(0, this.pendingErrors.length);
      const first = errors[0];
      throw first instanceof Error ? first : new Error(String(first));
    }
  }

  private track(op: Promise<unknown>): void {
    const guarded = op.catch((err) => {
      this.lastWriteError = err;
      this.pendingErrors.push(err);
      console.error('[hiring-store] db write failed:', err);
    });
    this.pending.push(guarded);
  }

  persistCandidate(candidate: CandidateView): void {
    if (!this.db) return;
    if (!candidate.owner_ref) {
      throw new Error(`Cannot persist candidate "${candidate.candidate_ref}" without owner_ref.`);
    }
    const data = structuredClone(candidate);
    const values = {
      candidateRef: candidate.candidate_ref,
      ownerRef: candidate.owner_ref,
      status: candidate.status,
      hiredBotRef: candidate.hired_bot_ref ?? null,
      revision: candidate.revision,
      dataJson: data,
      createdAt: new Date(candidate.created_at),
      updatedAt: new Date(candidate.updated_at),
    };
    this.track(
      this.db
        .insert(assistantHiringCandidates)
        .values(values)
        .onConflictDoUpdate({
          target: assistantHiringCandidates.candidateRef,
          set: {
            status: values.status,
            hiredBotRef: values.hiredBotRef,
            revision: values.revision,
            dataJson: data,
            updatedAt: values.updatedAt,
          },
        }),
    );
  }

  persistTrial(ownerRef: string, receipt: TrialReceipt): void {
    if (!this.db) return;
    const data = structuredClone(receipt);
    const values = {
      receiptRef: receipt.receipt_ref,
      ownerRef,
      candidateRef: receipt.candidate_ref,
      status: receipt.status,
      dataJson: data,
      createdAt: new Date(receipt.created_at),
    };
    this.track(
      this.db
        .insert(assistantHiringTrials)
        .values(values)
        .onConflictDoUpdate({
          target: assistantHiringTrials.receiptRef,
          set: {
            status: values.status,
            dataJson: data,
          },
        }),
    );
  }

  persistEmployee(employee: HiredEmployeeRecord): void {
    if (!this.db) return;
    const data = structuredClone(employee);
    const values = {
      botRef: employee.bot_ref,
      ownerRef: employee.owner_ref,
      candidateRef: employee.candidate_ref,
      managerBotRef: employee.manager_bot_ref ?? null,
      employeeStatus: employee.employee_status,
      dataJson: data,
      createdAt: new Date(employee.created_at),
      updatedAt: new Date(employee.updated_at),
    };
    this.track(
      this.db
        .insert(assistantOrgReporting)
        .values(values)
        .onConflictDoUpdate({
          target: assistantOrgReporting.botRef,
          set: {
            managerBotRef: values.managerBotRef,
            employeeStatus: values.employeeStatus,
            dataJson: data,
            updatedAt: values.updatedAt,
          },
        }),
    );
  }
}
