import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { workspaceForOwner } from '../auth/workspace-policy.js';
import { appendAuditEntry, type AuditChainEntry, type AuditPayload, type AuditScope } from './chain.js';

type Tx = Pick<AssistantDb, 'execute'>;
type AuditInput = Omit<AuditPayload, 'workspace_ref'>;
const columns = sql`owner_ref, workspace_ref, seq, prev_hash, entry_hash, audit_id, event_type, aggregate_kind,
  aggregate_ref, actor_json, summary, outcome, detail_json,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso`;

export async function readAuditChain(db: Tx, scope: AuditScope) {
  return await db.execute(sql`SELECT ${columns} FROM assistant_audit_entries
    WHERE owner_ref = ${scope.owner_ref} AND workspace_ref = ${scope.workspace_ref} ORDER BY seq`) as unknown as AuditChainEntry[];
}

/** Caller owns the transaction. Lock covers genesis as well as an existing head. */
export async function insertAudit(tx: Tx, input: AuditInput, legacy = false) {
  const workspace = await workspaceForOwner(tx, input.owner_ref);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('lares.audit'), hashtext(${input.owner_ref}))`);
  const [head] = await tx.execute(sql`SELECT seq, entry_hash FROM assistant_audit_entries
    WHERE owner_ref = ${input.owner_ref} AND workspace_ref = ${workspace} AND seq IS NOT NULL ORDER BY seq DESC LIMIT 1`);
  const payload = { ...input, workspace_ref: workspace };
  const entry = appendAuditEntry(payload, head ? { owner_ref: input.owner_ref, workspace_ref: workspace,
    seq: Number(head.seq), entry_hash: String(head.entry_hash) } : undefined);
  if (legacy) {
    await tx.execute(sql`UPDATE assistant_audit_entries SET workspace_ref = ${workspace}, seq = ${entry.seq},
      prev_hash = ${entry.prev_hash}, entry_hash = ${entry.entry_hash} WHERE audit_id = ${entry.audit_id} AND seq IS NULL`);
  } else {
    await tx.execute(sql`INSERT INTO assistant_audit_entries (audit_id, owner_ref, workspace_ref, seq, prev_hash, entry_hash,
      event_type, aggregate_kind, aggregate_ref, actor_json, summary, outcome, detail_json, created_at)
      VALUES (${entry.audit_id}, ${entry.owner_ref}, ${workspace}, ${entry.seq}, ${entry.prev_hash}, ${entry.entry_hash},
        ${entry.event_type}, ${entry.aggregate_kind}, ${entry.aggregate_ref}, ${JSON.stringify(entry.actor_json)}::jsonb,
        ${entry.summary}, ${entry.outcome}, ${JSON.stringify(entry.detail_json)}::jsonb, ${entry.created_at_iso})
      ON CONFLICT (audit_id) DO NOTHING`);
  }
}

export async function migrateLegacyAudit(db: AssistantDb) {
  await db.transaction(async tx => {
    const mark = await tx.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum)
      VALUES ('assistant.audit_chain.v1', 'sha256:w17-audit-chain-v1') ON CONFLICT DO NOTHING RETURNING version`);
    if (!mark.length) return;
    const legacy = await tx.execute(sql`SELECT ${columns} FROM assistant_audit_entries WHERE seq IS NULL ORDER BY created_at, audit_id`);
    for (const row of legacy) await insertAudit(tx, row as unknown as AuditInput, true);
  });
}
