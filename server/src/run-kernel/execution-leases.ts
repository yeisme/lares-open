import { and, eq, lt } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantState } from '../db/schema.js';
import { digestOf } from '../contracts/lares-bot.js';
import type { ExecutionLease } from './types.js';
import { RunKernelError } from './errors.js';

/** Trusted lease issuers publish monotonic revisions, including release/revocation. */
export class ExecutionLeaseStore {
  constructor(private readonly db: AssistantDb) {}

  async put(lease: ExecutionLease) {
    const key = this.key(lease.owner_ref, lease.lease_ref);
    const [written] = await this.db.insert(assistantState).values({ key, ownerRef: lease.owner_ref, revision: lease.revision, state: lease })
      .onConflictDoUpdate({ target: assistantState.key, set: { revision: lease.revision, state: lease }, setWhere: lt(assistantState.revision, lease.revision) })
      .returning({ key: assistantState.key });
    if (!written && digestOf(await this.read(lease.lease_ref, lease.owner_ref)) !== digestOf(lease)) throw new RunKernelError('revision_conflict');
  }

  async read(ref: string, owner: string): Promise<ExecutionLease | null> {
    const [row] = await this.db.select({ state: assistantState.state }).from(assistantState)
      .where(and(eq(assistantState.key, this.key(owner, ref)), eq(assistantState.ownerRef, owner)));
    return row ? row.state as ExecutionLease : null;
  }

  private key(owner: string, ref: string) { return 'execution-lease:' + digestOf([owner, ref]); }
}
