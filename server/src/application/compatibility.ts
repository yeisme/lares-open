import { insertAudit } from '../audit/storage.js';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { AssistantDb } from '../db/client.js';
import {
  ACTION_ALIAS_INVENTORY,
  ACTION_CATALOG,
  resolveActionAlias,
} from '../team-playbooks.js';
import {
  APPLICATION_COMMAND_SCHEMA,
  CANONICAL_RESULT_SCHEMA,
  CANONICAL_STATUS_FIXTURES,
  createApplicationCommand,
  type ApplicationCommand,
  type ApplicationSourceKind,
  type CanonicalResult,
} from './contracts.js';
import { normalizeApplicationIdentity, type ApplicationIdentityContext } from './identity.js';
import { withApplicationReadTransaction, withApplicationTransaction } from './transaction.js';

/** The digest is deliberately metadata-only: it never contains a prompt or a catalog payload. */
export type CompatibilityFreeze = Readonly<{
  catalog_version: 'v1';
  catalog_digest: string;
  action_count: number;
  alias_count: number;
  fixture_statuses: readonly CanonicalResult['status'][];
}>;

const stableCatalogText = ACTION_ALIAS_INVENTORY
  .map((entry) => `${entry.alias}=${entry.canonical_action}@${entry.action_version}`)
  .sort()
  .join('|');

/** A stable, process-local M0 freeze. Catalog objects are never returned for mutation. */
export const COMPATIBILITY_FREEZE: CompatibilityFreeze = Object.freeze({
  catalog_version: 'v1',
  // This is a catalog identity, not a secret or a request digest.
  catalog_digest: `sha256:${createHash('sha256').update(stableCatalogText).digest('hex')}`, 
  action_count: ACTION_CATALOG.length,
  alias_count: ACTION_ALIAS_INVENTORY.length,
  fixture_statuses: Object.freeze(CANONICAL_STATUS_FIXTURES.map((fixture) => fixture.status)),
});

export type ShadowEntry = {
  alias: string;
  params: Record<string, unknown>;
  identity: ApplicationIdentityContext;
  idempotency_key?: string;
  confirm_digest?: string | null;
  expected_revision?: number;
  source?: ApplicationSourceKind;
  client_ref?: string;
  request_ref?: string;
};

export type ShadowEquivalenceReport = Readonly<{
  read_only: true;
  equivalent: boolean;
  alias: string;
  canonical_action: string | null;
  command: ApplicationCommand | null;
  mismatches: readonly string[];
  side_effects: Readonly<{
    external_effects: 0;
    runs_created: 0;
    notifications_created: 0;
    provider_calls: 0;
  }>;
}>;

/**
 * M1 shadow construction. This function only normalizes input and computes a command;
 * it intentionally accepts no database or effect port, making a second execution
 * impossible by construction.
 */
export function constructShadowCommand(entry: ShadowEntry): ApplicationCommand | null {
  const descriptor = resolveActionAlias(entry.alias);
  if (!descriptor) return null;
  const source = entry.identity.source && typeof entry.identity.source === 'object' ? entry.identity.source as Record<string, unknown> : {};
  const identity = normalizeApplicationIdentity({
    ...entry.identity,
    source: {
      kind: entry.source ?? source.kind ?? 'cli',
      client_ref: entry.client_ref ?? source.client_ref ?? 'legacy',
      request_ref: entry.request_ref ?? source.request_ref ?? 'shadow',
    },
  });
  return createApplicationCommand({
    command_ref: `shadow_${descriptor.action}`,
    action: descriptor.action,
    action_version: descriptor.action_version,
    owner_ref: identity.owner_ref,
    actor_ref: identity.actor_ref,
    params: entry.params,
    idempotency: { key: entry.idempotency_key, required: descriptor.idempotency_required },
    confirm_digest: entry.confirm_digest ?? null,
    source: identity.source,
  }, descriptor.params_schema);
}

/** Alias retained for adapters that call this operation an inspect rather than a shadow. */
export const shadowConstructCommand = constructShadowCommand;

export function shadowEquivalenceReport(entry: ShadowEntry, expected?: Partial<ApplicationCommand>): ShadowEquivalenceReport {
  const command = constructShadowCommand(entry);
  const mismatches: string[] = [];
  if (!command) mismatches.push('action_not_found');
  if (command && expected) {
    if (expected.action && expected.action !== command.action) mismatches.push('action');
    if (expected.owner_ref && expected.owner_ref !== command.owner_ref) mismatches.push('owner_ref');
    if (expected.payload_digest && expected.payload_digest !== command.payload_digest) mismatches.push('payload_digest');
    if (expected.action_version && expected.action_version !== command.action_version) mismatches.push('action_version');
  }
  return Object.freeze({
    read_only: true,
    equivalent: mismatches.length === 0,
    alias: entry.alias,
    canonical_action: command?.action ?? null,
    command,
    mismatches: Object.freeze(mismatches),
    side_effects: Object.freeze({ external_effects: 0, runs_created: 0, notifications_created: 0, provider_calls: 0 }),
  });
}

export const buildShadowEquivalenceReport = shadowEquivalenceReport;

export type LegacyRenderOptions = {
  /** Owner scope is supplied by the already-authenticated adapter, never inferred from a resource. */
  owner_ref?: string;
  scope?: string;
  include_canonical?: boolean;
};

/**
 * M2 renderer. Legacy field names are additive views over the canonical result; the
 * status is copied verbatim so `unknown` can never become `failed` or `completed`.
 */
export function renderLegacyResult(result: CanonicalResult, options: LegacyRenderOptions = {}): Record<string, unknown> {
  const resource = result.resource;
  const legacy: Record<string, unknown> = {
    status: result.status,
    outcome: result.outcome,
    command_ref: result.command_ref,
    action: result.action,
    owner_ref: options.owner_ref,
    scope: options.scope ?? result.action,
    run_ref: resource?.kind === 'run' ? resource.ref : undefined,
    resource_ref: resource?.ref,
    resource_kind: resource?.kind,
    revision: resource?.revision,
    receipt_ref: result.receipt_ref,
    replayed: result.replayed,
    recovery: result.recovery,
    recovery_hint: result.recovery.action,
    error: result.error,
    // Old clients use events_url; canonical clients use events.url.
    events_url: result.events?.url,
    cursor: result.events?.cursor,
  };
  if (options.include_canonical !== false) legacy.canonical_result = result;
  return Object.fromEntries(Object.entries(legacy).filter(([, value]) => value !== undefined));
}

export const legacyResultRenderer = renderLegacyResult;

export type CanonicalReceiptLookup = {
  owner_ref: string;
  scope: string;
  idempotency_key: string;
};

/** Read the existing canonical receipt. No compatibility table or second idempotency store is used. */
export async function readCanonicalResult(db: AssistantDb, lookup: CanonicalReceiptLookup): Promise<CanonicalResult | null> {
  return await withApplicationReadTransaction(db, async (readDb) => {
    const rows = await readDb.execute(sql`SELECT result_json FROM assistant_command_receipts WHERE owner_ref = ${lookup.owner_ref} AND scope = ${lookup.scope} AND idempotency_key = ${lookup.idempotency_key}`);
    const row = (rows as unknown as Array<{ result_json?: unknown }>)[0];
    if (!row) return null;
    return (typeof row.result_json === 'string' ? JSON.parse(row.result_json) : row.result_json) as CanonicalResult;
  });
}

// The canonical guard lives in ./result.ts (it validates schema, refs and
// status). Re-export it here so compatibility callers keep a single source of
// truth instead of a weaker duplicate that could accept a malformed result.
export { isCanonicalResult } from './result.js';

export { APPLICATION_COMMAND_SCHEMA };

export type DiscoveryCompatibilityMark = {
  alias: string;
  canonical_action: string;
  deprecated: boolean;
  replacement: string;
  deprecation_stage: 'M6';
};

export function compatibilityDiscoveryMarks(): readonly DiscoveryCompatibilityMark[] {
  return Object.freeze(ACTION_ALIAS_INVENTORY
    .filter((entry) => entry.alias !== entry.canonical_action)
    .map((entry) => Object.freeze({ alias: entry.alias, canonical_action: entry.canonical_action, deprecated: true, replacement: entry.canonical_action, deprecation_stage: 'M6' as const })));
}

export type LegacySnapshot = {
  owner_ref: string;
  source_ref: string;
  source_kind?: string;
  payload_digest: string;
  revision: number;
  result: CanonicalResult;
};

export type BackfillOutcome = {
  source_ref: string;
  state: 'backfilled' | 'already_present' | 'conflict';
  conflict_ref?: string;
  recovery: 'none' | 'reconcile_required';
};

/**
 * M5 backfill into the existing command receipt. Conflict rows are immutable audit
 * records; neither source nor canonical state is overwritten. Re-running the same
 * input returns the same outcome and creates no second audit record.
 */
const migrationCommand = (snapshot: LegacySnapshot): ApplicationCommand => ({
  schema: APPLICATION_COMMAND_SCHEMA,
  command_ref: `migration_${snapshot.source_ref}`,
  action: 'application.migration.backfill',
  action_version: 'v1',
  owner_ref: snapshot.owner_ref,
  actor_ref: 'system.migration',
  params: { source_ref: snapshot.source_ref },
  payload_digest: snapshot.payload_digest,
  idempotency: { key: snapshot.source_ref, required: true },
  confirm_digest: null,
  source: { kind: 'cli', client_ref: 'application-migration', request_ref: `migration_${snapshot.source_ref}` },
});

export async function backfillLegacySnapshot(db: AssistantDb, snapshot: LegacySnapshot): Promise<BackfillOutcome> {
  return await withApplicationTransaction(db, migrationCommand(snapshot), async (tx) => {
    const existingRows = await tx.db.execute(sql`SELECT payload_digest, result_json FROM assistant_command_receipts WHERE owner_ref = ${snapshot.owner_ref} AND scope = ${snapshot.result.action} AND idempotency_key = ${snapshot.source_ref}`);
    const existing = (existingRows as unknown as Array<{ payload_digest?: string; result_json?: unknown }>)[0];
    const conflict = (): BackfillOutcome => {
      const conflictRef = `migration_conflict_${snapshot.owner_ref}_${snapshot.source_ref}`;
      return { source_ref: snapshot.source_ref, state: 'conflict', conflict_ref: conflictRef, recovery: 'reconcile_required' };
    };
    if (existing) {
      const result = typeof existing.result_json === 'string' ? JSON.parse(existing.result_json) : existing.result_json as CanonicalResult;
      const revision = result.resource?.revision ?? 0;
      if (existing.payload_digest === snapshot.payload_digest && revision === snapshot.revision) return { source_ref: snapshot.source_ref, state: 'already_present', recovery: 'none' };
      const outcome = conflict();
      await insertAudit(tx.db, { audit_id: outcome.conflict_ref!, owner_ref: snapshot.owner_ref, event_type: 'application.migration_conflict',
        aggregate_kind: 'command_receipt', aggregate_ref: snapshot.source_ref, actor_json: {}, created_at_iso: new Date().toISOString(),
        summary: 'Legacy snapshot conflicts with canonical receipt; reconcile required.', outcome: 'reconcile_required',
        detail_json: { source_ref: snapshot.source_ref, expected_revision: snapshot.revision, observed_revision: revision, reason: existing.payload_digest === snapshot.payload_digest ? 'revision_conflict' : 'digest_conflict' } });
      return outcome;
    }
    const inserted = await tx.db.execute(sql`INSERT INTO assistant_command_receipts (receipt_key, owner_ref, scope, idempotency_key, payload_digest, response_status, result_json) VALUES (${`${snapshot.owner_ref}:${snapshot.result.action}:${snapshot.source_ref}`}, ${snapshot.owner_ref}, ${snapshot.result.action}, ${snapshot.source_ref}, ${snapshot.payload_digest}, 200, ${JSON.stringify(snapshot.result)}::jsonb) ON CONFLICT (owner_ref, scope, idempotency_key) DO NOTHING`);
    if (Number((inserted as { count?: number }).count ?? 0) > 0) return { source_ref: snapshot.source_ref, state: 'backfilled', recovery: 'none' };
    // A concurrent/restarted worker won the insert. Read it and classify rather than claiming success.
    const winnerRows = await tx.db.execute(sql`SELECT payload_digest, result_json FROM assistant_command_receipts WHERE owner_ref = ${snapshot.owner_ref} AND scope = ${snapshot.result.action} AND idempotency_key = ${snapshot.source_ref}`);
    const winner = (winnerRows as unknown as Array<{ payload_digest?: string; result_json?: unknown }>)[0];
    const winnerResult = winner?.result_json as CanonicalResult | undefined;
    const winnerRevision = winnerResult?.resource?.revision ?? 0;
    if (winner && winner.payload_digest === snapshot.payload_digest && winnerRevision === snapshot.revision) return { source_ref: snapshot.source_ref, state: 'already_present', recovery: 'none' };
    const outcome = conflict();
    await insertAudit(tx.db, { audit_id: outcome.conflict_ref!, owner_ref: snapshot.owner_ref, event_type: 'application.migration_conflict',
        aggregate_kind: 'command_receipt', aggregate_ref: snapshot.source_ref, actor_json: {}, created_at_iso: new Date().toISOString(),
        summary: 'Legacy snapshot conflicts with canonical receipt; reconcile required.', outcome: 'reconcile_required',
        detail_json: { source_ref: snapshot.source_ref, expected_revision: snapshot.revision, observed_revision: winnerRevision, reason: winner?.payload_digest === snapshot.payload_digest ? 'revision_conflict' : 'digest_conflict' } });
    return outcome;
  });
}

export async function backfillLegacySnapshots(db: AssistantDb, snapshots: LegacySnapshot | readonly LegacySnapshot[]): Promise<BackfillOutcome | readonly BackfillOutcome[]> {
  if (!Array.isArray(snapshots)) return await backfillLegacySnapshot(db, snapshots as LegacySnapshot);
  const outcomes: BackfillOutcome[] = [];
  for (const snapshot of snapshots) outcomes.push(await backfillLegacySnapshot(db, snapshot));
  return outcomes;
}
export const constructShadowApplicationCommand = constructShadowCommand;
export const compareShadowCommand = shadowEquivalenceReport;
export const renderLegacyResponse = renderLegacyResult;
export const readCanonicalReceipt = readCanonicalResult;
export const canonicalRead = readCanonicalResult;
export const runLegacyBackfill = backfillLegacySnapshot;
