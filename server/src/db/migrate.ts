import { migrateLegacyAudit } from '../audit/storage.js';
import { sql } from 'drizzle-orm';
import type { AssistantDb } from './client.js';
import { ensureRunEventTable } from '../spine/run-events.js';

/**
 * DDL is intentionally kept here. The Drizzle schema is the typed query contract;
 * this migration remains additive so databases created by earlier releases survive.
 */
export const ASSISTANT_SCHEMA_VERSION = 'assistant.runtime.v2';
export const ASSISTANT_SCHEMA_CHECKSUM = 'sha256:7f4c0d5a6b1e2c39a8d4f0b6e1c7a2d5f9b3c6a1e4d8c2b7f5a9e3d1c6b4a8f2';
export const ASSISTANT_OFFICE_SCHEMA_VERSION = 'assistant.office.v1';
export const ASSISTANT_OFFICE_SCHEMA_CHECKSUM = 'sha256:3e9a1b4c8d2f0756a1c4e9b2d8f03471a5c9e2b6d1f40873c6a2e8b4d0f19573';
export const ASSISTANT_USAGE_TOOLING_SCHEMA_VERSION = 'assistant.usage_tooling.v1';
export const ASSISTANT_USAGE_TOOLING_SCHEMA_CHECKSUM = 'sha256:9b2e4d6a8c0f1357b9d2e4f6a8c01357e9b2d4f6a8c01357b9d2e4f6a8c01357';
export const ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION = 'assistant.execution_spine.v1';
/** sha256 of the assistant_run_events DDL in ensureRunEventTable (run events table + unique (owner_ref, dedupe_key) + run index + evidence blobs). */
export const ASSISTANT_EXECUTION_SPINE_SCHEMA_CHECKSUM = 'sha256:1b9430c86721e396bac620ea3438c021522c14829edb94c464b0613dcf699482';
export const ASSISTANT_RUN_KERNEL_SCHEMA_VERSION = 'assistant.run_kernel.v1';
export const ASSISTANT_RUN_KERNEL_SCHEMA_CHECKSUM = 'sha256:run-kernel-v1-additive-canonical-20261118';
/** Sequence allocation is additive to the already-recorded kernel v1 tables. */
export const ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_VERSION = 'assistant.run_kernel.sequence.v1';
export const ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_CHECKSUM = 'sha256:run-kernel-sequence-v1-20261118';
export const ASSISTANT_MODEL_GOVERNANCE_BACKFILL_VERSION = 'assistant.model_governance_backfill.v1';
export const ASSISTANT_MODEL_GOVERNANCE_BACKFILL_CHECKSUM = 'sha256:model-governance-backfill-v1-20261118';
/** M5 is additive: the existing command receipts table is the canonical store. */
export const ASSISTANT_APPLICATION_COMPATIBILITY_VERSION = 'assistant.application_compatibility.v1';
export const ASSISTANT_APPLICATION_COMPATIBILITY_CHECKSUM = 'sha256:application-compatibility-v1-existing-receipts-20261119';

/** Routines (cron/once triggers), staged runs, budgets and unified-inbox read state. Additive only. */
export const ASSISTANT_ROUTINES_SCHEMA_VERSION = 'assistant.routines.v1';
export const ASSISTANT_ROUTINES_SCHEMA_CHECKSUM = 'sha256:routines-v1-additive-routines-firings-staged-budgets-inbox-20261126';

/** Hiring, org governance, personal asset hub and steward patrol tables. Additive only. */
export const ASSISTANT_HIRING_ASSETS_SCHEMA_VERSION = 'assistant.hiring_assets.v1';
export const ASSISTANT_HIRING_ASSETS_SCHEMA_CHECKSUM = 'sha256:hiring-assets-v1-additive-7-tables-20261127';

/** BYOK multi-provider LLM configuration table. Additive only. */
export const ASSISTANT_BYOK_SCHEMA_VERSION = 'assistant.byok.v1';
export const ASSISTANT_BYOK_SCHEMA_CHECKSUM = 'sha256:byok-v1-additive-providers-20261127';

/** Three-tier persistent memory entries and Telegram board bridge tables. Additive only. */
export const ASSISTANT_MEMORY_TELEGRAM_SCHEMA_VERSION = 'assistant.memory_telegram.v1';
export const ASSISTANT_MEMORY_TELEGRAM_SCHEMA_CHECKSUM = 'sha256:memory-telegram-v1-additive-20261127';
export const ASSISTANT_ASSET_BOARDS_SCHEMA_VERSION = 'asset_boards_v1';
export const ASSISTANT_ASSET_BOARDS_SCHEMA_CHECKSUM = 'sha256:asset-boards-v1-additive-2-tables-20261129';
export const ASSISTANT_AGENT_PLANS_SCHEMA_VERSION = 'agent_plans_v1';
export const ASSISTANT_AGENT_PLANS_SCHEMA_CHECKSUM = 'sha256:agent-plans-v1-additive-20261130';
export const ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_VERSION = 'task_completion_stats_v1';
export const ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_CHECKSUM = 'sha256:task-completion-stats-v1-additive-20261130';

export const WORKSPACE_RBAC_SCHEMA_VERSION = 'assistant.workspace_rbac.v1';
const WORKSPACE_RBAC_CHECKSUM = 'sha256:workspace-rbac-standing-grants-v1';

export async function migrateAssistantDb(db: AssistantDb): Promise<void> {
  await ensureAssetGovernanceTables(db);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_runs (
      run_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      lane_ref text,
      status text NOT NULL DEFAULT 'admitted',
      priority integer NOT NULL DEFAULT 0,
      retry_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      lease_token text,
      lease_until timestamptz,
      heartbeat_at timestamptz,
      source text NOT NULL DEFAULT 'runtime',
      correlation_ref text,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_command_receipts (
      receipt_key text PRIMARY KEY,
      owner_ref text NOT NULL,
      scope text NOT NULL,
      idempotency_key text NOT NULL,
      payload_digest text NOT NULL,
      response_status integer NOT NULL DEFAULT 200,
      result_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    ALTER TABLE assistant_command_receipts
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS expires_at timestamptz
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_outbox_effects (
      effect_id text PRIMARY KEY,
      owner_ref text NOT NULL,
      run_ref text,
      effect_kind text NOT NULL,
      payload_json jsonb NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'pending',
      priority integer NOT NULL DEFAULT 0,
      retry_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      attempt_count integer NOT NULL DEFAULT 0,
      result_summary text,
      claimed_by text,
      claimed_at timestamptz,
      lease_token text,
      lease_until timestamptz,
      heartbeat_at timestamptz,
      available_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      last_error text,
      source text NOT NULL DEFAULT 'runtime',
      correlation_ref text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    ALTER TABLE assistant_outbox_effects
      ADD COLUMN IF NOT EXISTS data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS retry_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS claimed_by text,
      ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
      ADD COLUMN IF NOT EXISTS lease_token text,
      ADD COLUMN IF NOT EXISTS lease_until timestamptz,
      ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz,
      ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS completed_at timestamptz,
      ADD COLUMN IF NOT EXISTS last_error text,
      ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'runtime',
      ADD COLUMN IF NOT EXISTS correlation_ref text
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_worktree_leases (
      worktree_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      workspace_ref text NOT NULL,
      branch text NOT NULL,
      active_writer_run_ref text,
      lease_status text NOT NULL,
      state_json jsonb NOT NULL,
      revision integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    ALTER TABLE assistant_worktree_leases
      ADD COLUMN IF NOT EXISTS repo_name text NOT NULL DEFAULT 'personal-assistant',
      ADD COLUMN IF NOT EXISTS base_branch text NOT NULL DEFAULT 'develop',
      ADD COLUMN IF NOT EXISTS worktree_path_label text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS readonly_run_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS team_ref text,
      ADD COLUMN IF NOT EXISTS ahead_count integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS behind_count integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS dirty_file_count integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS latest_checkpoint_ref text,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_projection_versions (
      projection_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      projection_name text NOT NULL,
      version integer NOT NULL DEFAULT 0,
      last_event_id text,
      state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      source text NOT NULL DEFAULT 'runtime',
      correlation_ref text,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_event_sequences (
      owner_ref text PRIMARY KEY,
      next_seq bigint NOT NULL
    )
  `);
  await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS assistant_events_event_seq`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_events (
      event_id text PRIMARY KEY,
      owner_ref text NOT NULL,
      event_type text NOT NULL,
      aggregate_type text NOT NULL,
      aggregate_ref text NOT NULL,
      correlation_ref text,
      causation_ref text,
      event_seq bigint NOT NULL DEFAULT nextval('assistant_events_event_seq'),
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL,
      source text NOT NULL DEFAULT 'runtime',
      occurred_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_interaction_lanes (
      lane_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      lane_key text NOT NULL,
      lane_type text NOT NULL DEFAULT 'default',
      status text NOT NULL DEFAULT 'active',
      max_concurrency integer NOT NULL DEFAULT 1,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_queue_items (
      queue_item_id text PRIMARY KEY,
      owner_ref text NOT NULL,
      lane_ref text NOT NULL,
      item_kind text NOT NULL,
      payload_json jsonb NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'queued',
      priority integer NOT NULL DEFAULT 0,
      retry_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      available_at timestamptz NOT NULL DEFAULT now(),
      attempt_count integer NOT NULL DEFAULT 0,
      max_attempts integer NOT NULL DEFAULT 3,
      claimed_by text,
      claimed_at timestamptz,
      lease_token text,
      lease_until timestamptz,
      heartbeat_at timestamptz,
      lease_expires_at timestamptz,
      completed_at timestamptz,
      last_error text,
      source text NOT NULL DEFAULT 'runtime',
      correlation_ref text,
      dedupe_key text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_worker_leases (
      worker_lease_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      worker_ref text NOT NULL,
      lane_ref text,
      lease_token text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      leased_until timestamptz NOT NULL,
      heartbeat_at timestamptz NOT NULL DEFAULT now(),
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    ALTER TABLE assistant_queue_items
      ADD COLUMN IF NOT EXISTS payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'queued',
      ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS retry_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3,
      ADD COLUMN IF NOT EXISTS lease_token text,
      ADD COLUMN IF NOT EXISTS lease_until timestamptz,
      ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz,
      ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
      ADD COLUMN IF NOT EXISTS claimed_by text,
      ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
      ADD COLUMN IF NOT EXISTS completed_at timestamptz,
      ADD COLUMN IF NOT EXISTS last_error text,
      ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'runtime',
      ADD COLUMN IF NOT EXISTS correlation_ref text,
      ADD COLUMN IF NOT EXISTS dedupe_key text,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()
  `);
  await db.execute(sql`
    ALTER TABLE assistant_projection_versions
      ADD COLUMN IF NOT EXISTS data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'runtime',
      ADD COLUMN IF NOT EXISTS correlation_ref text
  `);
  await db.execute(sql`
    ALTER TABLE assistant_events
      ADD COLUMN IF NOT EXISTS event_seq bigint,
      ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'runtime'
  `);
  await db.execute(sql`
    SELECT setval(
      'assistant_events_event_seq',
      COALESCE(MAX(event_seq), 1),
      MAX(event_seq) IS NOT NULL
    )
    FROM assistant_events
  `);
  await db.execute(sql`
    UPDATE assistant_events SET event_seq = nextval('assistant_events_event_seq') WHERE event_seq IS NULL
  `);
  await db.execute(sql`
    SELECT setval(
      'assistant_events_event_seq',
      COALESCE(MAX(event_seq), 1),
      COUNT(*) > 0
    )
    FROM assistant_events
  `);
  await db.execute(sql`
    ALTER TABLE assistant_events
      ALTER COLUMN event_seq SET DEFAULT nextval('assistant_events_event_seq'),
      ALTER COLUMN event_seq SET NOT NULL
  `);


  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_state_owner_idx ON assistant_state (owner_ref)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_command_receipts_scope_key_idx ON assistant_command_receipts (owner_ref, scope, idempotency_key)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_command_receipts_owner_created_idx ON assistant_command_receipts (owner_ref, created_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_runs_owner_status_idx ON assistant_runs (owner_ref, status, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_runs_lease_idx ON assistant_runs (status, lease_until)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_runs_correlation_idx ON assistant_runs (correlation_ref)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_outbox_effects_status_available_idx ON assistant_outbox_effects (status, available_at, priority, created_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_outbox_effects_owner_status_idx ON assistant_outbox_effects (owner_ref, status, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_outbox_effects_run_idx ON assistant_outbox_effects (run_ref)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_worktree_leases_owner_workspace_branch_idx ON assistant_worktree_leases (owner_ref, workspace_ref, branch)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_worktree_leases_active_writer_idx ON assistant_worktree_leases (owner_ref, active_writer_run_ref)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_worktree_leases_status_updated_idx ON assistant_worktree_leases (lease_status, updated_at)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_projection_versions_owner_name_idx ON assistant_projection_versions (owner_ref, projection_name)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_projection_versions_updated_idx ON assistant_projection_versions (updated_at)`);
  await db.execute(sql`
    INSERT INTO assistant_event_sequences (owner_ref, next_seq)
    SELECT owner_ref, COALESCE(MAX(event_seq), 0)
    FROM assistant_events
    GROUP BY owner_ref
    ON CONFLICT (owner_ref) DO UPDATE SET next_seq = GREATEST(assistant_event_sequences.next_seq, EXCLUDED.next_seq)
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_events_owner_occurred_idx ON assistant_events (owner_ref, occurred_at)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_events_owner_seq_idx ON assistant_events (owner_ref, event_seq)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_events_aggregate_revision_idx ON assistant_events (aggregate_type, aggregate_ref, revision)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_events_correlation_idx ON assistant_events (correlation_ref)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_interaction_lanes_owner_key_idx ON assistant_interaction_lanes (owner_ref, lane_key)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_interaction_lanes_owner_status_idx ON assistant_interaction_lanes (owner_ref, status)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_queue_items_claim_idx ON assistant_queue_items (status, available_at, priority, created_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_queue_items_owner_lane_status_idx ON assistant_queue_items (owner_ref, lane_ref, status)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_queue_items_claimed_by_idx ON assistant_queue_items (claimed_by, lease_until)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_queue_items_owner_dedupe_idx ON assistant_queue_items (owner_ref, dedupe_key)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_worker_leases_owner_worker_idx ON assistant_worker_leases (owner_ref, worker_ref)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_worker_leases_expiry_idx ON assistant_worker_leases (status, leased_until)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_worker_leases_owner_lane_idx ON assistant_worker_leases (owner_ref, lane_ref, status)`);

  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_kernel_runs (run_ref text PRIMARY KEY, owner_ref text NOT NULL, command_ref text NOT NULL, payload_digest text NOT NULL, status text NOT NULL, revision integer NOT NULL DEFAULT 0, fencing_token text, reconcile_required integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_kernel_runs_owner_status_idx ON assistant_kernel_runs (owner_ref, status, updated_at)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_kernel_events (event_ref text PRIMARY KEY, owner_ref text NOT NULL, run_ref text NOT NULL, dedupe_key text NOT NULL, seq bigint NOT NULL, event_json jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_kernel_events_owner_dedupe_idx ON assistant_kernel_events (owner_ref, dedupe_key)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_kernel_events_owner_seq_idx ON assistant_kernel_events (owner_ref, seq)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_kernel_events_run_idx ON assistant_kernel_events (owner_ref, run_ref)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_kernel_event_sequences (owner_ref text PRIMARY KEY, next_seq bigint NOT NULL DEFAULT 0)`);
  await db.execute(sql`INSERT INTO assistant_kernel_event_sequences (owner_ref, next_seq) SELECT owner_ref, MAX(seq) FROM assistant_kernel_events GROUP BY owner_ref ON CONFLICT (owner_ref) DO UPDATE SET next_seq = GREATEST(assistant_kernel_event_sequences.next_seq, EXCLUDED.next_seq)`);
  const sequenceRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_VERSION}`);
  const sequenceChecksum = (sequenceRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (sequenceChecksum && sequenceChecksum !== ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_CHECKSUM) throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_VERSION}`);
  if (!sequenceChecksum) await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_VERSION}, ${ASSISTANT_RUN_KERNEL_SEQUENCE_SCHEMA_CHECKSUM})`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_kernel_receipts (receipt_ref text PRIMARY KEY, owner_ref text NOT NULL, run_ref text NOT NULL, receipt_json jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_kernel_receipts_run_idx ON assistant_kernel_receipts (owner_ref, run_ref)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_kernel_outbox (effect_ref text PRIMARY KEY, owner_ref text NOT NULL, run_ref text NOT NULL, command_ref text NOT NULL, payload_digest text NOT NULL, status text NOT NULL, fencing_token text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_kernel_evidence (evidence_ref text PRIMARY KEY, owner_ref text NOT NULL, run_ref text NOT NULL, evidence_json jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_kernel_evidence_run_idx ON assistant_kernel_evidence (owner_ref, run_ref)`);
  const kernelRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_RUN_KERNEL_SCHEMA_VERSION}`);
  const kernelChecksum = (kernelRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (kernelChecksum && kernelChecksum !== ASSISTANT_RUN_KERNEL_SCHEMA_CHECKSUM) throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_RUN_KERNEL_SCHEMA_VERSION}`);
  if (!kernelChecksum) await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_RUN_KERNEL_SCHEMA_VERSION}, ${ASSISTANT_RUN_KERNEL_SCHEMA_CHECKSUM})`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_usage_backfill (backfill_ref text PRIMARY KEY, owner_ref text NOT NULL, source_ref text NOT NULL, source_kind text NOT NULL, cost_state text NOT NULL, reconcile_required integer NOT NULL DEFAULT 0, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_usage_backfill_owner_source_idx ON assistant_usage_backfill (owner_ref, source_ref)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_usage_backfill_reconcile_idx ON assistant_usage_backfill (owner_ref, reconcile_required)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_budget_reservations (reservation_ref text PRIMARY KEY, owner_ref text NOT NULL, run_ref text NOT NULL, bot_ref text NOT NULL, day text NOT NULL, currency text NOT NULL, reserved_minor integer NOT NULL, spent_minor integer NOT NULL DEFAULT 0, held_unknown_minor integer NOT NULL DEFAULT 0, state text NOT NULL, reconcile_required integer NOT NULL DEFAULT 0, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now())`);
  await db.execute(sql`ALTER TABLE assistant_budget_reservations
    ADD COLUMN IF NOT EXISTS workspace_ref text,
    ADD COLUMN IF NOT EXISTS scope_kind text CHECK (scope_kind IN ('workspace','team','bot','run')),
    ADD COLUMN IF NOT EXISTS scope_ref text,
    ADD COLUMN IF NOT EXISTS held_unknown_minor integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS reconcile_required integer NOT NULL DEFAULT 0`);
  await db.execute(sql`UPDATE assistant_budget_reservations
    SET held_unknown_minor = GREATEST(held_unknown_minor, reserved_minor - spent_minor), reconcile_required = 1
    WHERE state IN ('unknown','timeout') AND reconcile_required = 0`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_budget_reservations_owner_day_idx ON assistant_budget_reservations (owner_ref, day)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_budget_reservations_reconcile_idx ON assistant_budget_reservations (owner_ref, reconcile_required)`);
  const compatibilityRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_APPLICATION_COMPATIBILITY_VERSION}`);
  const compatibilityChecksum = (compatibilityRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (compatibilityChecksum && compatibilityChecksum !== ASSISTANT_APPLICATION_COMPATIBILITY_CHECKSUM) throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_APPLICATION_COMPATIBILITY_VERSION}`);
  if (!compatibilityChecksum) await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_APPLICATION_COMPATIBILITY_VERSION}, ${ASSISTANT_APPLICATION_COMPATIBILITY_CHECKSUM})`);

  const govRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_MODEL_GOVERNANCE_BACKFILL_VERSION}`);
  const govChecksum = (govRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (govChecksum && govChecksum !== ASSISTANT_MODEL_GOVERNANCE_BACKFILL_CHECKSUM) throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_MODEL_GOVERNANCE_BACKFILL_VERSION}`);
  if (!govChecksum) await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_MODEL_GOVERNANCE_BACKFILL_VERSION}, ${ASSISTANT_MODEL_GOVERNANCE_BACKFILL_CHECKSUM})`);
  const recorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_SCHEMA_VERSION}`);
  // SAFETY: postgres-js returns row objects for this fixed, single-column SELECT; the narrow shape is local to the migration ledger.
  const checksum = (recorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (checksum && checksum !== ASSISTANT_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_SCHEMA_VERSION}`);
  }
  if (!checksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_SCHEMA_VERSION}, ${ASSISTANT_SCHEMA_CHECKSUM})`);
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_herdr_bindings (
      owner_ref text NOT NULL,
      terminal_id text NOT NULL,
      parent_terminal_id text,
      template_name text,
      labels jsonb NOT NULL DEFAULT '{}'::jsonb,
      PRIMARY KEY (owner_ref, terminal_id)
    )
  `);

  await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_herdr_commands (
    owner_ref text NOT NULL, run_ref text NOT NULL, command_ref text NOT NULL,
    machine_ref text NOT NULL, terminal_id text NOT NULL, prompt_digest text NOT NULL, dispatched_at timestamptz NOT NULL,
    PRIMARY KEY (owner_ref, run_ref, command_ref)
  )`);

  // Additive office-agent v1 schema tables (identical DDL across PGlite and PostgreSQL)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_memories (
      memory_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      content text NOT NULL DEFAULT '',
      redacted_preview text NOT NULL DEFAULT '个人记忆（锁屏已遮蔽）',
      importance_milli integer NOT NULL DEFAULT 500,
      durability text NOT NULL DEFAULT 'permanent',
      source text NOT NULL DEFAULT 'manual',
      state text NOT NULL DEFAULT 'active',
      tags_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      sensitivity text NOT NULL DEFAULT 'personal',
      thread_ref text,
      pinax_proposal_ref text,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_memories_owner_state_idx ON assistant_memories (owner_ref, state, updated_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_prompt_apps (
      app_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      name text NOT NULL,
      category text,
      description text NOT NULL DEFAULT '',
      template text NOT NULL,
      fields_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      state text NOT NULL DEFAULT 'ready',
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_prompt_apps_owner_idx ON assistant_prompt_apps (owner_ref, updated_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_plugins (
      plugin_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      plugin_id text NOT NULL,
      version text NOT NULL DEFAULT '0.1.0',
      tier text NOT NULL DEFAULT 'worker_sandbox',
      state text NOT NULL DEFAULT 'disabled',
      digest_sha256 text NOT NULL DEFAULT '',
      manifest_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      storage_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_plugins_owner_id_idx ON assistant_plugins (owner_ref, plugin_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_plugins_owner_state_idx ON assistant_plugins (owner_ref, state)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_connectors (
      connector_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      framework_ref text NOT NULL,
      platform text NOT NULL,
      display_name text NOT NULL,
      driver text NOT NULL,
      state text NOT NULL DEFAULT 'not_configured',
      config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_connectors_owner_idx ON assistant_connectors (owner_ref, platform)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_paired_devices (
      device_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      label text NOT NULL,
      platform text NOT NULL,
      transport text NOT NULL,
      state text NOT NULL DEFAULT 'paired',
      fingerprint_sha256 text NOT NULL,
      public_key_x25519 text NOT NULL,
      revision integer NOT NULL DEFAULT 1,
      last_seq integer NOT NULL DEFAULT 0,
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`ALTER TABLE assistant_paired_devices ADD COLUMN IF NOT EXISTS last_seq integer NOT NULL DEFAULT 0`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_paired_devices_owner_idx ON assistant_paired_devices (owner_ref, state)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_audit_entries (
      audit_id text PRIMARY KEY,
      owner_ref text NOT NULL,
      event_type text NOT NULL,
      aggregate_kind text NOT NULL,
      aggregate_ref text NOT NULL,
      actor_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      summary text NOT NULL,
      outcome text NOT NULL DEFAULT 'ok',
      detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`ALTER TABLE assistant_audit_entries
    ADD COLUMN IF NOT EXISTS workspace_ref text, ADD COLUMN IF NOT EXISTS seq integer,
    ADD COLUMN IF NOT EXISTS prev_hash text, ADD COLUMN IF NOT EXISTS entry_hash text`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_audit_entries_scope_seq_idx
    ON assistant_audit_entries (owner_ref, workspace_ref, seq)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_audit_entries_owner_created_idx ON assistant_audit_entries (owner_ref, created_at)`);

  const officeRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_OFFICE_SCHEMA_VERSION}`);
  const officeChecksum = (officeRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (officeChecksum && officeChecksum !== ASSISTANT_OFFICE_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_OFFICE_SCHEMA_VERSION}`);
  }
  if (!officeChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_OFFICE_SCHEMA_VERSION}, ${ASSISTANT_OFFICE_SCHEMA_CHECKSUM})`);
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_usage_entries (
      entry_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      at timestamptz NOT NULL,
      runtime_kind text NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_usage_entries_owner_at_idx ON assistant_usage_entries (owner_ref, at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_route_policies (
      policy_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      priority integer NOT NULL DEFAULT 100,
      state text NOT NULL DEFAULT 'active',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_route_policies_owner_prio_idx ON assistant_route_policies (owner_ref, priority)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_skills (
      skill_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      state text NOT NULL DEFAULT 'enabled',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_skills_owner_idx ON assistant_skills (owner_ref, updated_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_mcp_servers (
      server_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      state text NOT NULL DEFAULT 'disconnected',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_mcp_servers_owner_idx ON assistant_mcp_servers (owner_ref, updated_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_bot_tool_policies (
      bot_ref text NOT NULL,
      owner_ref text NOT NULL,
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_ref, bot_ref)
    )
  `);
  await db.execute(sql`ALTER TABLE assistant_bot_tool_policies DROP CONSTRAINT IF EXISTS assistant_bot_tool_policies_pkey`);
  await db.execute(sql`ALTER TABLE assistant_bot_tool_policies ADD CONSTRAINT assistant_bot_tool_policies_pkey PRIMARY KEY (owner_ref, bot_ref)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_bot_tool_policies_owner_idx ON assistant_bot_tool_policies (owner_ref, updated_at)`);

  // Notification channels (channel settings + delivery receipts). Additive & idempotent:
  // `ChannelStore.attach` runs the same CREATE IF NOT EXISTS for raw-db paths that skip this migration.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS channel_settings (
      owner_ref text PRIMARY KEY,
      data_json jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS channel_deliveries (
      delivery_id text PRIMARY KEY,
      owner_ref text NOT NULL,
      channel text NOT NULL,
      event_type text NOT NULL,
      dedupe_key text,
      status text NOT NULL,
      data_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS channel_deliveries_owner_created_idx ON channel_deliveries (owner_ref, created_at DESC)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS channel_counters (
      counter_key text PRIMARY KEY,
      value bigint NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS channel_feishu_receipts (
      receipt_key text PRIMARY KEY,
      owner_ref text NOT NULL,
      digest text NOT NULL,
      result_json jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);


  const utRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_USAGE_TOOLING_SCHEMA_VERSION}`);
  // SAFETY: drizzle raw execute returns rows as array-like record objects normalized by wrapPgliteExecutor/postgres-js
  const utChecksum = (utRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (utChecksum && utChecksum !== ASSISTANT_USAGE_TOOLING_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_USAGE_TOOLING_SCHEMA_VERSION}`);
  }
  if (!utChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_USAGE_TOOLING_SCHEMA_VERSION}, ${ASSISTANT_USAGE_TOOLING_SCHEMA_CHECKSUM})`);
  }

  await ensureRunEventTable(db);
  const esRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION}`);
  // SAFETY: same row normalization as the blocks above
  const esChecksum = (esRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (esChecksum && esChecksum !== ASSISTANT_EXECUTION_SPINE_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION}`);
  }
  if (!esChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION}, ${ASSISTANT_EXECUTION_SPINE_SCHEMA_CHECKSUM})`);
  }

  await ensureRoutineTables(db);
  const rtRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_ROUTINES_SCHEMA_VERSION}`);
  // SAFETY: same row normalization as the blocks above
  const rtChecksum = (rtRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (rtChecksum && rtChecksum !== ASSISTANT_ROUTINES_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_ROUTINES_SCHEMA_VERSION}`);
  }
  if (!rtChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_ROUTINES_SCHEMA_VERSION}, ${ASSISTANT_ROUTINES_SCHEMA_CHECKSUM})`);
  }

  await ensureHiringTables(db);
  await ensureAssetHubTables(db);
  const haRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_HIRING_ASSETS_SCHEMA_VERSION}`);
  const haChecksum = (haRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (haChecksum && haChecksum !== ASSISTANT_HIRING_ASSETS_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_HIRING_ASSETS_SCHEMA_VERSION}`);
  }
  if (!haChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_HIRING_ASSETS_SCHEMA_VERSION}, ${ASSISTANT_HIRING_ASSETS_SCHEMA_CHECKSUM})`);
  }

  await ensureByokTables(db);
  const byokRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_BYOK_SCHEMA_VERSION}`);
  const byokChecksum = (byokRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (byokChecksum && byokChecksum !== ASSISTANT_BYOK_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_BYOK_SCHEMA_VERSION}`);
  }
  if (!byokChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_BYOK_SCHEMA_VERSION}, ${ASSISTANT_BYOK_SCHEMA_CHECKSUM})`);
  }

  await ensureMemoryTables(db);
  await ensureTelegramBridgeTables(db);
  const mtRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_MEMORY_TELEGRAM_SCHEMA_VERSION}`);
  const mtChecksum = (mtRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (mtChecksum && mtChecksum !== ASSISTANT_MEMORY_TELEGRAM_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_MEMORY_TELEGRAM_SCHEMA_VERSION}`);
  }
  if (!mtChecksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_MEMORY_TELEGRAM_SCHEMA_VERSION}, ${ASSISTANT_MEMORY_TELEGRAM_SCHEMA_CHECKSUM})`);
  }
  await ensureAssetBoardTables(db);
  const boardRecorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_ASSET_BOARDS_SCHEMA_VERSION}`);
  const boardChecksum = (boardRecorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (boardChecksum && boardChecksum !== ASSISTANT_ASSET_BOARDS_SCHEMA_CHECKSUM) throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_ASSET_BOARDS_SCHEMA_VERSION}`);
  if (!boardChecksum) await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_ASSET_BOARDS_SCHEMA_VERSION}, ${ASSISTANT_ASSET_BOARDS_SCHEMA_CHECKSUM})`);
  await ensureAgentPlanTables(db);
  await ensureTaskCompletionStatsTables(db);
  await ensurePerformanceIndexes(db);
  await ensureWorkspaceAuthorization(db);
  await migrateLegacyAudit(db);
  await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum)
    VALUES (${WORKSPACE_RBAC_SCHEMA_VERSION}, ${WORKSPACE_RBAC_CHECKSUM}) ON CONFLICT DO NOTHING`);
  const [rbac] = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${WORKSPACE_RBAC_SCHEMA_VERSION}`);
  if (rbac?.checksum !== WORKSPACE_RBAC_CHECKSUM) throw new Error('assistant schema checksum mismatch for ' + WORKSPACE_RBAC_SCHEMA_VERSION);
}

/**
 * Idempotent composite indexes for high-frequency read queries across both PGlite and PostgreSQL.
 * All indexes use `CREATE INDEX IF NOT EXISTS` and match actual schema columns.
 */
export async function ensurePerformanceIndexes(db: AssistantDb): Promise<void> {
  // Agent plans: hot status / owner + updated_at DESC listing
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_agent_plans_status_updated_desc_idx ON assistant_agent_plans (status, updated_at DESC)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_agent_plans_owner_status_updated_desc_idx ON assistant_agent_plans (owner_ref, status, updated_at DESC)`);

  // Task completion stats: recent completions & status/subject rollups
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_task_completion_stats_created_status_idx ON assistant_task_completion_stats (created_at DESC, status)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_task_completion_stats_owner_completed_desc_idx ON assistant_task_completion_stats (owner_ref, completed_at DESC)`);

  // Staged team runs: recent team activity
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_staged_runs_created_team_idx ON assistant_staged_runs (created_at DESC, team_ref)`);

  // Runs & kernel runs: active status + updated_at DESC scans
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_runs_status_updated_desc_idx ON assistant_runs (status, updated_at DESC)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_runs_owner_status_updated_desc_idx ON assistant_runs (owner_ref, status, updated_at DESC)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_kernel_runs_status_updated_desc_idx ON assistant_kernel_runs (status, updated_at DESC)`);

  // Events & kernel events: high-frequency SSE replay / cursor tail scans
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_events_owner_seq_desc_idx ON assistant_events (owner_ref, event_seq DESC)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_events_owner_occurred_desc_idx ON assistant_events (owner_ref, occurred_at DESC)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_kernel_events_owner_seq_desc_idx ON assistant_kernel_events (owner_ref, seq DESC)`);
}

/** Idempotent DDL shared by migration and AssetBoardService.attach. */
export async function ensureAssetBoardTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_asset_boards (
      board_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      name text NOT NULL,
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      archived_at timestamptz
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_asset_boards_owner_updated_idx ON assistant_asset_boards (owner_ref, updated_at)`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_asset_boards_owner_name_idx ON assistant_asset_boards (owner_ref, name)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_asset_board_items (
      board_ref text NOT NULL,
      owner_ref text NOT NULL,
      artifact_ref text NOT NULL,
      x integer NOT NULL,
      y integer NOT NULL,
      w integer NOT NULL,
      h integer NOT NULL,
      z integer NOT NULL DEFAULT 0,
      region_ref text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (board_ref, artifact_ref)
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_asset_board_items_owner_board_idx ON assistant_asset_board_items (owner_ref, board_ref)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_asset_board_items_owner_artifact_idx ON assistant_asset_board_items (owner_ref, artifact_ref)`);
}

/** Idempotent DDL shared by migration and PlanService.attach. */
export async function ensureAgentPlanTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_agent_plans (
      plan_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      thread_key text NOT NULL,
      goal_ref text,
      status text NOT NULL,
      mode text NOT NULL,
      execution_policy text NOT NULL,
      title text NOT NULL,
      payload_json jsonb NOT NULL,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_agent_plans_owner_thread_idx ON assistant_agent_plans (owner_ref, thread_key, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_agent_plans_owner_status_idx ON assistant_agent_plans (owner_ref, status, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_agent_plans_status_updated_desc_idx ON assistant_agent_plans (status, updated_at DESC)`);
  const recorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_AGENT_PLANS_SCHEMA_VERSION}`);
  const checksum = (recorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (checksum && checksum !== ASSISTANT_AGENT_PLANS_SCHEMA_CHECKSUM) throw new Error('assistant schema checksum mismatch for ' + ASSISTANT_AGENT_PLANS_SCHEMA_VERSION);
  if (!checksum) await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_AGENT_PLANS_SCHEMA_VERSION}, ${ASSISTANT_AGENT_PLANS_SCHEMA_CHECKSUM})`);
}

/** Idempotent DDL shared by migration and TaskStatsService.attach. */
export async function ensureTaskCompletionStatsTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_task_completion_stats (
      task_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      subject_kind text NOT NULL DEFAULT 'run',
      title text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'completed',
      total_duration_ms integer NOT NULL DEFAULT 0,
      total_tokens integer NOT NULL DEFAULT 0,
      cost_minor integer,
      currency text,
      has_completion_evidence integer NOT NULL DEFAULT 0,
      payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      completed_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_task_completion_stats_owner_completed_idx ON assistant_task_completion_stats (owner_ref, completed_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_task_completion_stats_owner_kind_idx ON assistant_task_completion_stats (owner_ref, subject_kind, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_task_completion_stats_created_status_idx ON assistant_task_completion_stats (created_at DESC, status)`);
  const recorded = await db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_VERSION}`);
  const checksum = (recorded as unknown as Array<{ checksum?: string }>)[0]?.checksum;
  if (checksum && checksum !== ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_CHECKSUM) {
    throw new Error(`assistant schema checksum mismatch for ${ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_VERSION}`);
  }
  if (!checksum) {
    await db.execute(sql`INSERT INTO assistant_schema_migrations (version, checksum) VALUES (${ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_VERSION}, ${ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_CHECKSUM})`);
  }
}

export const ensureAssistantSchema = migrateAssistantDb;

/** Idempotent DDL shared by the migration and RoutineStore.attach (so a store attached to a bare db still works). */
export async function ensureRoutineTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_routines (
      routine_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      state text NOT NULL DEFAULT 'active',
      next_fire_at timestamptz,
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_routines_owner_due_idx ON assistant_routines (owner_ref, state, next_fire_at)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_routine_firings (
      firing_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      routine_ref text NOT NULL,
      slot_key text NOT NULL,
      decision text NOT NULL,
      outcome text,
      run_ref text,
      fired_at timestamptz NOT NULL,
      finished_at timestamptz,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb
    )
  `);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_routine_firings_slot_idx ON assistant_routine_firings (owner_ref, routine_ref, slot_key)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_routine_firings_routine_idx ON assistant_routine_firings (owner_ref, routine_ref, fired_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_routine_firings_run_idx ON assistant_routine_firings (run_ref)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_staged_runs (
      staged_run_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      team_ref text NOT NULL,
      root_run_ref text NOT NULL,
      state text NOT NULL DEFAULT 'running',
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_staged_runs_team_idx ON assistant_staged_runs (owner_ref, team_ref, created_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_staged_runs_root_idx ON assistant_staged_runs (root_run_ref)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_budgets (
      owner_ref text NOT NULL,
      scope_kind text NOT NULL,
      scope_ref text NOT NULL,
      revision integer NOT NULL DEFAULT 1,
      paused_at timestamptz,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_ref, scope_kind, scope_ref)
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_budget_usage (
      owner_ref text NOT NULL,
      scope_kind text NOT NULL,
      scope_ref text NOT NULL,
      window_kind text NOT NULL,
      window_start timestamptz NOT NULL,
      runs integer NOT NULL DEFAULT 0,
      tokens_known bigint NOT NULL DEFAULT 0,
      unknown_calls integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_ref, scope_kind, scope_ref, window_kind, window_start)
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_inbox_read (
      owner_ref text NOT NULL,
      item_id text NOT NULL,
      read_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_ref, item_id)
    )
  `);
}

/** Idempotent DDL shared by the migration and HiringPersistenceStore.attach. */
export async function ensureHiringTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_hiring_candidates (
      candidate_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      status text NOT NULL DEFAULT 'candidate',
      hired_bot_ref text,
      revision integer NOT NULL DEFAULT 1,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_hiring_candidates_owner_status_idx ON assistant_hiring_candidates (owner_ref, status, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_hiring_candidates_hired_bot_idx ON assistant_hiring_candidates (owner_ref, hired_bot_ref)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_hiring_trials (
      receipt_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      candidate_ref text NOT NULL,
      status text NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_hiring_trials_owner_cand_idx ON assistant_hiring_trials (owner_ref, candidate_ref, created_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_org_reporting (
      bot_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      candidate_ref text NOT NULL,
      manager_bot_ref text,
      employee_status text NOT NULL DEFAULT 'active',
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_org_reporting_owner_status_idx ON assistant_org_reporting (owner_ref, employee_status, updated_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_org_reporting_owner_manager_idx ON assistant_org_reporting (owner_ref, manager_bot_ref)`);
}

/** Idempotent DDL shared by the migration and AssetHubPersistenceStore.attach. */
export async function ensureAssetHubTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_asset_records (
      asset_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      domain text NOT NULL,
      collector_id text NOT NULL,
      external_key text NOT NULL,
      health_state text NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      observed_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_asset_records_owner_domain_key_idx ON assistant_asset_records (owner_ref, domain, external_key)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_asset_records_owner_domain_idx ON assistant_asset_records (owner_ref, domain, observed_at)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_asset_records_owner_collector_idx ON assistant_asset_records (owner_ref, collector_id)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_asset_subscriptions (
      subscription_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      category text NOT NULL,
      status text NOT NULL DEFAULT 'active',
      expires_at text NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_asset_subscriptions_owner_status_idx ON assistant_asset_subscriptions (owner_ref, status, expires_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_steward_briefs (
      brief_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      cadence text NOT NULL DEFAULT 'manual',
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_steward_briefs_owner_created_idx ON assistant_steward_briefs (owner_ref, created_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_steward_proposals (
      proposal_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      status text NOT NULL DEFAULT 'pending_approval',
      proposal_digest text NOT NULL,
      expires_at timestamptz NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_steward_proposals_owner_status_idx ON assistant_steward_proposals (owner_ref, status, created_at)`);
}

/** Idempotent DDL shared by the migration and ByokStore.attach. */
export async function ensureByokTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_byok_providers (
      owner_ref text NOT NULL,
      provider_id text NOT NULL,
      base_url text NOT NULL,
      api_key text NOT NULL DEFAULT '',
      model text NOT NULL DEFAULT '',
      tier_models_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      enabled integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_ref, provider_id)
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_byok_providers_owner_idx ON assistant_byok_providers (owner_ref, enabled)`);
}

/** Idempotent DDL shared by the migration and MemoryService.attach. */
export async function ensureMemoryTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_memory_entries (
      entry_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      scope_kind text NOT NULL,
      bot_ref text,
      title text NOT NULL DEFAULT '',
      content text NOT NULL DEFAULT '',
      tags_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      source_ref text,
      locked integer NOT NULL DEFAULT 0,
      revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_memory_entries_owner_scope_bot_idx ON assistant_memory_entries (owner_ref, scope_kind, bot_ref)`);
}

/** Idempotent DDL shared by the migration and TelegramBoardBridge.attach. */
export async function ensureTelegramBridgeTables(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_telegram_bridge (
      owner_ref text PRIMARY KEY,
      enabled integer NOT NULL DEFAULT 0,
      bot_token text NOT NULL DEFAULT '',
      allowed_chat_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      webhook_secret text NOT NULL DEFAULT '',
      polling_enabled integer NOT NULL DEFAULT 0,
      quiet_hours_respect integer NOT NULL DEFAULT 1,
      push_categories_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      deliveries_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      bot_username text NOT NULL DEFAULT '',
      revision integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

// Use the same owner as main.ts and the session bootstrap. A later configuration change
// must never silently rebind an existing desktop or recreate a revoked membership.
export async function ensureWorkspaceAuthorization(db: AssistantDb, owner = process.env.PA_OWNER_REF?.trim()
  || (process.env.PA_AUTH_MODE === 'session' ? 'owner' : 'yeisme')): Promise<void> {
  await db.transaction(async tx => {
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS workspaces (
      workspace_ref text PRIMARY KEY, slug text NOT NULL, name text NOT NULL,
      mode text NOT NULL CHECK (mode IN ('personal','team')), owner_user_ref text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await tx.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS workspaces_personal_owner_idx
      ON workspaces (owner_user_ref) WHERE mode = 'personal'`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_ref text NOT NULL REFERENCES workspaces, user_ref text NOT NULL,
      role text NOT NULL CHECK (role IN ('owner','admin','operator','member','viewer')),
      joined_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace_ref, user_ref))`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS actor_identities (
      actor_id text PRIMARY KEY, workspace_ref text NOT NULL REFERENCES workspaces,
      actor_kind text NOT NULL CHECK (actor_kind IN ('human','bot_actor')), subject_ref text NOT NULL,
      display_name text NOT NULL, state text NOT NULL DEFAULT 'active',
      caller_depth integer NOT NULL DEFAULT 0 CHECK (caller_depth >= 0),
      caller_source text NOT NULL DEFAULT 'session' CHECK (caller_source IN ('session','herdr_plugin')))`);
    await tx.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS actor_identities_workspace_subject_idx
      ON actor_identities (workspace_ref, subject_ref)`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS resource_acls (
      acl_id text PRIMARY KEY, workspace_ref text NOT NULL REFERENCES workspaces,
      resource_kind text NOT NULL CHECK (resource_kind IN ('bot_ref','team_ref','connector_ref','asset_ref')),
      resource_ref text NOT NULL, principal_kind text NOT NULL CHECK (principal_kind IN ('user','bot','role')),
      principal_ref text NOT NULL, permission text NOT NULL CHECK (permission IN ('read','use','edit','admin')))`);
    await tx.execute(sql`CREATE INDEX IF NOT EXISTS resource_acls_workspace_resource_idx
      ON resource_acls (workspace_ref, resource_kind, resource_ref)`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS assistant_approval_grants (
      grant_ref text PRIMARY KEY, workspace_ref text NOT NULL REFERENCES workspaces, owner_ref text NOT NULL,
      subject_kind text NOT NULL CHECK (subject_kind IN ('bot','team')), subject_ref text NOT NULL,
      capability_scope text NOT NULL CHECK (capability_scope IN ('command','tool','connector_egress','memory_write')),
      pattern text NOT NULL, security_mode text NOT NULL CHECK (security_mode IN ('deny','allowlist','full')),
      ask_mode text NOT NULL CHECK (ask_mode IN ('off','on_miss','always')),
      max_uses integer CHECK (max_uses > 0), used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
      expires_at timestamptz, revoked_at timestamptz, granted_by_user_ref text NOT NULL,
      top_level_only boolean NOT NULL DEFAULT true CHECK (top_level_only))`);
    await tx.execute(sql`CREATE INDEX IF NOT EXISTS approval_grants_subject_idx
      ON assistant_approval_grants (workspace_ref, subject_kind, subject_ref, capability_scope)`);
    const created = await tx.execute(sql`INSERT INTO workspaces (workspace_ref, slug, name, mode, owner_user_ref)
      SELECT 'ws_personal', 'personal', 'Personal', 'personal', ${owner} WHERE NOT EXISTS (SELECT 1 FROM workspaces)
      ON CONFLICT DO NOTHING RETURNING workspace_ref`);
    if (created.length) {
      await tx.execute(sql`INSERT INTO workspace_members (workspace_ref, user_ref, role) VALUES ('ws_personal', ${owner}, 'owner')`);
      await tx.execute(sql`INSERT INTO actor_identities (actor_id, workspace_ref, actor_kind, subject_ref, display_name)
        VALUES ('actor_local_owner','ws_personal','human',${owner},'Local device owner')`);
    }
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS triage_intakes (
      intake_ref text PRIMARY KEY, workspace_ref text NOT NULL REFERENCES workspaces, owner_ref text NOT NULL,
      title text NOT NULL, state text NOT NULL DEFAULT 'pending_triage'
        CHECK (state IN ('pending_triage','accepted','snoozed','declined','duplicate')),
      snoozed_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK ((state = 'snoozed') = (snoozed_until IS NOT NULL)))`);
    await tx.execute(sql`CREATE INDEX IF NOT EXISTS triage_intakes_scope_state_idx ON triage_intakes (workspace_ref,owner_ref,state)`);
  });
}

/** Shared DDL for the durable host and standalone memory-service attachment. */
export async function ensureAssetGovernanceTables(db: AssistantDb) {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_state (
      key text PRIMARY KEY,
      owner_ref text NOT NULL,
      revision integer NOT NULL DEFAULT 0,
      state jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.transaction(async tx => {
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS asset_versions (
      version_id text PRIMARY KEY, workspace_ref text NOT NULL, owner_ref text NOT NULL, asset_uri text NOT NULL,
      version_number integer NOT NULL CHECK (version_number > 0), kind text NOT NULL, title text NOT NULL,
      content_digest text NOT NULL, content_json jsonb NOT NULL, sensitive boolean NOT NULL,
      created_by text NOT NULL, approval_receipt_ref text, created_at timestamptz NOT NULL)`);
    await tx.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS asset_versions_history ON asset_versions
      (workspace_ref, owner_ref, asset_uri, version_number)`);
    await tx.execute(sql`CREATE OR REPLACE FUNCTION reject_asset_version_change() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Asset versions are immutable' USING ERRCODE = '55000'; END $$`);
    await tx.execute(sql`CREATE OR REPLACE TRIGGER asset_versions_immutable BEFORE UPDATE OR DELETE ON asset_versions
      FOR EACH ROW EXECUTE FUNCTION reject_asset_version_change()`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS asset_acl_grants (
      workspace_ref text NOT NULL, owner_ref text NOT NULL, asset_uri text NOT NULL,
      subject_kind text NOT NULL CHECK (subject_kind IN ('workspace','team','bot','user')), subject_ref text NOT NULL,
      access_level text NOT NULL CHECK (access_level IN ('read','write','admin')), granted_by text NOT NULL,
      revoked_at timestamptz, PRIMARY KEY(workspace_ref, owner_ref, asset_uri, subject_kind, subject_ref))`);
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS memory_proposals (
      proposal_ref text PRIMARY KEY, workspace_ref text NOT NULL, owner_ref text NOT NULL, bot_ref text,
      memory_key text NOT NULL, before_content text, proposed_content text NOT NULL, diff_summary jsonb NOT NULL,
      source_actor text NOT NULL, status text NOT NULL CHECK (status IN ('pending_memory_proposal','approved','rejected')),
      approval_required boolean NOT NULL, decided_by text, decided_at timestamptz, created_at timestamptz NOT NULL,
      payload_json jsonb NOT NULL)`);
  });
}
