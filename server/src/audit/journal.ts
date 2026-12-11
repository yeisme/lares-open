import { memoryWorkspace } from '../auth/workspace-policy.js';
import { projectAuditEntry } from '../agents-audit.js';
import type { ControlPlane, Event } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { appendAuditEntry, type AuditChainEntry, type AuditScope } from './chain.js';
import { insertAudit, readAuditChain } from './storage.js';

const journals = new WeakMap<ControlPlane, AuditJournal>();

/** Capture payloads at emission, before callers can mutate their event objects. */
class AuditJournal {
  private readonly memory = new Map<string, AuditChainEntry[]>();
  private pending: Promise<void> = Promise.resolve();
  private failure?: unknown;

  constructor(control: ControlPlane, readonly db?: AssistantDb) {
    const record = (event: Event) => {
      // Some adapters also notify subscribers with transient partial messages.
      // Only persisted control-plane events carry an id and an occurrence time.
      if (!event.event_id || !event.occurred_at) return;
      const goal = control.store.goals.get(event.correlation.goal_ref ?? '');
      const owner = event.correlation.owner_ref ?? goal?.owner_ref;
      if (!owner) return;
      const view = projectAuditEntry(event, false);
      const payload = { owner_ref: owner, audit_id: event.event_id, event_type: view.event_type,
        aggregate_kind: view.aggregate_kind, aggregate_ref: view.aggregate_ref, actor_json: view.actor,
        summary: view.summary, outcome: view.outcome, detail_json: structuredClone(view.detail), created_at_iso: view.occurred_at };
      if (db) {
        this.pending = this.pending.then(() => db.transaction(tx => insertAudit(tx, payload)))
          .catch(error => { this.failure = error; });
      } else {
        const rows = this.memory.get(owner) ?? [];
        rows.push(appendAuditEntry({ ...payload, workspace_ref: memoryWorkspace(owner) }, rows.at(-1)));
        this.memory.set(owner, rows);
      }
    };
    for (const event of control.store.events) record(event);
    control.store.subscribers.add(record);
    this.unsubscribe = () => control.store.subscribers.delete(record);
  }
  readonly unsubscribe: () => void;
  async read(scope: AuditScope) {
    await this.flush();
    return this.db ? readAuditChain(this.db, scope) : this.memory.get(scope.owner_ref) ?? [];
  }
  async flush() {
    await this.pending;
    if (this.failure) throw this.failure;
  }
}

export function auditJournal(control: ControlPlane, db?: AssistantDb) {
  const previous = journals.get(control);
  if (previous && (!db || previous.db === db)) return previous;
  previous?.unsubscribe();
  const journal = new AuditJournal(control, db);
  journals.set(control, journal);
  return journal;
}
