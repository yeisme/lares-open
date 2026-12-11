import { createHash } from 'node:crypto';

export interface AuditScope {
  owner_ref: string;
  workspace_ref: string;
}

export interface AuditPayload extends AuditScope {
  audit_id: string;
  event_type: string;
  aggregate_kind: string;
  aggregate_ref: string;
  actor_json: Record<string, unknown>;
  summary: string;
  outcome: string;
  detail_json: Record<string, unknown>;
  created_at_iso: string;
}

export interface AuditChainEntry extends AuditPayload {
  seq: number;
  prev_hash: string;
  entry_hash: string;
}

export interface ChainVerification {
  valid: boolean;
  /** Number of rows examined, including the first failed row. */
  checked: number;
  /** First expected sequence position that could not be verified. */
  broken_at_seq?: number;
  expected_hash?: string;
  actual_hash?: string;
}

export const GENESIS_HASH = '0'.repeat(64);
const hashPattern = /^sha256:[a-f0-9]{64}$/;

// PostgreSQL jsonb can reorder object fields. Canonicalize every object below
// actor_json/detail_json, retaining array order and rejecting non-JSON values.
function sortedJson(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return Array.from(value, sortedJson);
  if (typeof value === 'object' && value && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, sortedJson(item)]));
  }
  throw new TypeError('Audit payload contains a non-JSON value.');
}

export function computeEntryHash(entry: AuditPayload & { seq: number; prev_hash: string }): string {
  const { seq, workspace_ref, owner_ref, audit_id, event_type, aggregate_kind, aggregate_ref,
    actor_json, summary, outcome, detail_json, created_at_iso } = entry;
  if (![workspace_ref, owner_ref, audit_id, event_type, aggregate_kind, aggregate_ref, summary, outcome, created_at_iso]
    .every((v) => typeof v === 'string') || !Number.isSafeInteger(seq) || seq < 1
    || !actor_json || typeof actor_json !== 'object' || Array.isArray(actor_json)
    || !detail_json || typeof detail_json !== 'object' || Array.isArray(detail_json)) {
    throw new TypeError('Invalid audit chain payload.');
  }
  const payload = JSON.stringify({
    seq, workspace_ref, owner_ref, audit_id, event_type, aggregate_kind, aggregate_ref,
    actor_json: sortedJson(actor_json), summary, outcome, detail_json: sortedJson(detail_json), created_at_iso,
  });
  return 'sha256:' + createHash('sha256').update(entry.prev_hash + '\n' + payload, 'utf8').digest('hex');
}

type ChainHead = Pick<AuditChainEntry, 'owner_ref' | 'workspace_ref' | 'seq' | 'entry_hash'>;

/** The persistence adapter supplies the tenant's locked head and inserts the
 * returned row in the same transaction. Omitting the head starts a new chain. */
export function appendAuditEntry(payload: AuditPayload, head?: ChainHead): AuditChainEntry {
  if (head && (head.owner_ref !== payload.owner_ref || head.workspace_ref !== payload.workspace_ref
    || !Number.isSafeInteger(head.seq) || head.seq < 1 || !hashPattern.test(head.entry_hash))) {
    throw new TypeError('Invalid audit chain head for this tenant.');
  }
  const entry = { ...structuredClone(payload), seq: head ? head.seq + 1 : 1, prev_hash: head?.entry_hash ?? GENESIS_HASH };
  return { ...entry, entry_hash: computeEntryHash(entry) };
}

/** Verify stored rows in sequence order, starting at genesis. Never sort or re-sign them. */
export function verifyChain(entries: readonly AuditChainEntry[]): ChainVerification {
  let prev = GENESIS_HASH;
  for (const [i, row] of entries.entries()) {
    const position = i + 1;
    const broken = { valid: false, checked: position, broken_at_seq: position };
    if (!row || row.seq !== position || row.owner_ref !== entries[0].owner_ref || row.workspace_ref !== entries[0].workspace_ref) return broken;
    if (row.prev_hash !== prev) return { ...broken, expected_hash: prev, actual_hash: row.prev_hash };
    let expected: string;
    try {
      expected = computeEntryHash(row);
    } catch {
      return broken;
    }
    if (row.entry_hash !== expected) return { ...broken, expected_hash: expected, actual_hash: row.entry_hash };
    prev = expected;
  }
  return { valid: true, checked: entries.length };
}
