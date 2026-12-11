import { sql } from 'drizzle-orm';
import { boolean, bigint, integer, jsonb, pgTable, text, timestamp, uniqueIndex, index, primaryKey } from 'drizzle-orm/pg-core';

const jsonObjectDefault = {};

/** Narrow durable admission record. Runtime orchestration is intentionally not coupled to this table. */
export const assistantRuns = pgTable('assistant_runs', {
  runRef: text('run_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  laneRef: text('lane_ref'),
  status: text('status').notNull().default('admitted'),
  priority: integer('priority').notNull().default(0),
  retryPolicy: jsonb('retry_policy').notNull().default(jsonObjectDefault),
  leaseToken: text('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  source: text('source').notNull().default('runtime'),
  correlationRef: text('correlation_ref'),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_runs_owner_status_idx').on(table.ownerRef, table.status, table.updatedAt),
  index('assistant_runs_lease_idx').on(table.status, table.leaseUntil),
  index('assistant_runs_correlation_idx').on(table.correlationRef),
]);

export const assistantHerdrBindings = pgTable('assistant_herdr_bindings', {
  ownerRef: text('owner_ref').notNull(),
  terminalId: text('terminal_id').notNull(),
  parentTerminalId: text('parent_terminal_id'),
  templateName: text('template_name'),
  labels: jsonb('labels').$type<Record<string, string>>().notNull().default({}),
}, (t) => [primaryKey({ columns: [t.ownerRef, t.terminalId] })]);

export const assistantHerdrCommands = pgTable('assistant_herdr_commands', {
  ownerRef: text('owner_ref').notNull(), runRef: text('run_ref').notNull(), commandRef: text('command_ref').notNull(),
  machineRef: text('machine_ref').notNull(), terminalId: text('terminal_id').notNull(),
  promptDigest: text('prompt_digest').notNull(), dispatchedAt: timestamp('dispatched_at', { withTimezone: true }).notNull(),
}, t => [primaryKey({ columns: [t.ownerRef, t.runRef, t.commandRef] })]);

export const assistantState = pgTable('assistant_state', {
  key: text('key').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  revision: integer('revision').notNull().default(0),
  state: jsonb('state').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('assistant_state_owner_idx').on(table.ownerRef)]);

export const assistantCommandReceipts = pgTable('assistant_command_receipts', {
  receiptKey: text('receipt_key').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  scope: text('scope').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  payloadDigest: text('payload_digest').notNull(),
  responseStatus: integer('response_status').notNull().default(200),
  resultJson: jsonb('result_json').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('assistant_command_receipts_scope_key_idx').on(table.ownerRef, table.scope, table.idempotencyKey),
  index('assistant_command_receipts_owner_created_idx').on(table.ownerRef, table.createdAt),
]);

export const assistantOutboxEffects = pgTable('assistant_outbox_effects', {
  effectId: text('effect_id').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  runRef: text('run_ref'),
  effectKind: text('effect_kind').notNull(),
  payloadJson: jsonb('payload_json').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  status: text('status').notNull().default('pending'),
  priority: integer('priority').notNull().default(0),
  retryPolicy: jsonb('retry_policy').notNull().default(jsonObjectDefault),
  attemptCount: integer('attempt_count').notNull().default(0),
  resultSummary: text('result_summary'),
  claimedBy: text('claimed_by'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  leaseToken: text('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  lastError: text('last_error'),
  source: text('source').notNull().default('runtime'),
  correlationRef: text('correlation_ref'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_outbox_effects_status_available_idx').on(table.status, table.availableAt, table.createdAt),
  index('assistant_outbox_effects_owner_status_idx').on(table.ownerRef, table.status, table.updatedAt),
  index('assistant_outbox_effects_run_idx').on(table.runRef),
]);

export const assistantWorktreeLeases = pgTable('assistant_worktree_leases', {
  worktreeRef: text('worktree_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  workspaceRef: text('workspace_ref').notNull(),
  repoName: text('repo_name').notNull().default('personal-assistant'),
  branch: text('branch').notNull(),
  baseBranch: text('base_branch').notNull().default('develop'),
  worktreePathLabel: text('worktree_path_label').notNull().default(''),
  activeWriterRunRef: text('active_writer_run_ref'),
  readonlyRunRefs: jsonb('readonly_run_refs').notNull().default([]),
  teamRef: text('team_ref'),
  leaseStatus: text('lease_status').notNull(),
  stateJson: jsonb('state_json').notNull(),
  aheadCount: integer('ahead_count').notNull().default(0),
  behindCount: integer('behind_count').notNull().default(0),
  dirtyFileCount: integer('dirty_file_count').notNull().default(0),
  latestCheckpointRef: text('latest_checkpoint_ref'),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_worktree_leases_owner_workspace_branch_idx').on(table.ownerRef, table.workspaceRef, table.branch),
  index('assistant_worktree_leases_active_writer_idx').on(table.ownerRef, table.activeWriterRunRef),
  index('assistant_worktree_leases_status_updated_idx').on(table.leaseStatus, table.updatedAt),
]);

export const assistantProjectionVersions = pgTable('assistant_projection_versions', {
  projectionRef: text('projection_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  projectionName: text('projection_name').notNull(),
  version: integer('version').notNull().default(0),
  lastEventId: text('last_event_id'),
  stateJson: jsonb('state_json').notNull().default(jsonObjectDefault),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  source: text('source').notNull().default('runtime'),
  correlationRef: text('correlation_ref'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_projection_versions_owner_name_idx').on(table.ownerRef, table.projectionName),
  index('assistant_projection_versions_updated_idx').on(table.updatedAt),
]);

export const assistantEvents = pgTable('assistant_events', {
  eventId: text('event_id').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  eventType: text('event_type').notNull(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateRef: text('aggregate_ref').notNull(),
  correlationRef: text('correlation_ref'),
  causationRef: text('causation_ref'),
  eventSeq: bigint('event_seq', { mode: 'number' }).notNull(),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull(),
  source: text('source').notNull().default('runtime'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_events_owner_occurred_idx').on(table.ownerRef, table.occurredAt),
  index('assistant_events_aggregate_revision_idx').on(table.aggregateType, table.aggregateRef, table.revision),
  uniqueIndex('assistant_events_owner_seq_idx').on(table.ownerRef, table.eventSeq),
  index('assistant_events_correlation_idx').on(table.correlationRef),
]);

export const assistantInteractionLanes = pgTable('assistant_interaction_lanes', {
  laneRef: text('lane_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  laneKey: text('lane_key').notNull(),
  laneType: text('lane_type').notNull().default('default'),
  status: text('status').notNull().default('active'),
  maxConcurrency: integer('max_concurrency').notNull().default(1),
  metadataJson: jsonb('metadata_json').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_interaction_lanes_owner_key_idx').on(table.ownerRef, table.laneKey),
  index('assistant_interaction_lanes_owner_status_idx').on(table.ownerRef, table.status),
]);

export const assistantQueueItems = pgTable('assistant_queue_items', {
  queueItemId: text('queue_item_id').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  laneRef: text('lane_ref').notNull(),
  itemKind: text('item_kind').notNull(),
  payloadJson: jsonb('payload_json').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  status: text('status').notNull().default('queued'),
  priority: integer('priority').notNull().default(0),
  retryPolicy: jsonb('retry_policy').notNull().default(jsonObjectDefault),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  attemptCount: integer('attempt_count').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  claimedBy: text('claimed_by'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  leaseToken: text('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  lastError: text('last_error'),
  source: text('source').notNull().default('runtime'),
  correlationRef: text('correlation_ref'),
  dedupeKey: text('dedupe_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_queue_items_claim_idx').on(table.status, table.availableAt, table.priority, table.createdAt),
  index('assistant_queue_items_owner_lane_status_idx').on(table.ownerRef, table.laneRef, table.status),
  index('assistant_queue_items_claimed_by_idx').on(table.claimedBy, table.leaseUntil),
  uniqueIndex('assistant_queue_items_owner_dedupe_idx').on(table.ownerRef, table.dedupeKey),
]);

export const assistantWorkerLeases = pgTable('assistant_worker_leases', {
  workerLeaseRef: text('worker_lease_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  workerRef: text('worker_ref').notNull(),
  laneRef: text('lane_ref'),
  leaseToken: text('lease_token').notNull(),
  status: text('status').notNull().default('active'),
  leasedUntil: timestamp('leased_until', { withTimezone: true }).notNull(),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_worker_leases_owner_worker_idx').on(table.ownerRef, table.workerRef),
  index('assistant_worker_leases_expiry_idx').on(table.status, table.leasedUntil),
  index('assistant_worker_leases_owner_lane_idx').on(table.ownerRef, table.laneRef, table.status),
]);

// ---- assistant.office.v1 additive tables (PGlite & PostgreSQL isomorphic) ----

export const assistantMemories = pgTable('assistant_memories', {
  memoryRef: text('memory_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  content: text('content').notNull().default(''),
  redactedPreview: text('redacted_preview').notNull().default('个人记忆（锁屏已遮蔽）'),
  importance: integer('importance_milli').notNull().default(500),
  durability: text('durability').notNull().default('permanent'),
  source: text('source').notNull().default('manual'),
  state: text('state').notNull().default('active'),
  tagsJson: jsonb('tags_json').notNull().default([]),
  sensitivity: text('sensitivity').notNull().default('personal'),
  threadRef: text('thread_ref'),
  pinaxProposalRef: text('pinax_proposal_ref'),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_memories_owner_state_idx').on(table.ownerRef, table.state, table.updatedAt),
]);

export const assistantPromptApps = pgTable('assistant_prompt_apps', {
  appRef: text('app_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  name: text('name').notNull(),
  category: text('category'),
  description: text('description').notNull().default(''),
  template: text('template').notNull(),
  fieldsJson: jsonb('fields_json').notNull().default([]),
  configJson: jsonb('config_json').notNull().default(jsonObjectDefault),
  state: text('state').notNull().default('ready'),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_prompt_apps_owner_idx').on(table.ownerRef, table.updatedAt),
]);

export const assistantPlugins = pgTable('assistant_plugins', {
  pluginRef: text('plugin_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  pluginId: text('plugin_id').notNull(),
  version: text('version').notNull().default('0.1.0'),
  tier: text('tier').notNull().default('worker_sandbox'),
  state: text('state').notNull().default('disabled'),
  digestSha256: text('digest_sha256').notNull().default(''),
  manifestJson: jsonb('manifest_json').notNull().default(jsonObjectDefault),
  storageJson: jsonb('storage_json').notNull().default(jsonObjectDefault),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_plugins_owner_id_idx').on(table.ownerRef, table.pluginId),
  index('assistant_plugins_owner_state_idx').on(table.ownerRef, table.state),
]);

export const assistantConnectors = pgTable('assistant_connectors', {
  connectorRef: text('connector_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  frameworkRef: text('framework_ref').notNull(),
  platform: text('platform').notNull(),
  displayName: text('display_name').notNull(),
  driver: text('driver').notNull(),
  state: text('state').notNull().default('not_configured'),
  configJson: jsonb('config_json').notNull().default(jsonObjectDefault),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_connectors_owner_idx').on(table.ownerRef, table.platform),
]);

export const assistantPairedDevices = pgTable('assistant_paired_devices', {
  deviceRef: text('device_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  label: text('label').notNull(),
  platform: text('platform').notNull(),
  transport: text('transport').notNull(),
  state: text('state').notNull().default('paired'),
  fingerprintSha256: text('fingerprint_sha256').notNull(),
  publicKeyX25519: text('public_key_x25519').notNull(),
  revision: integer('revision').notNull().default(1),
  lastSeq: integer('last_seq').notNull().default(0),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_paired_devices_owner_idx').on(table.ownerRef, table.state),
]);

export const assistantAuditEntries = pgTable('assistant_audit_entries', {
  auditId: text('audit_id').primaryKey(),
  workspaceRef: text('workspace_ref'),
  seq: integer('seq'),
  prevHash: text('prev_hash'),
  entryHash: text('entry_hash'),
  ownerRef: text('owner_ref').notNull(),
  eventType: text('event_type').notNull(),
  aggregateKind: text('aggregate_kind').notNull(),
  aggregateRef: text('aggregate_ref').notNull(),
  actorJson: jsonb('actor_json').notNull().default(jsonObjectDefault),
  summary: text('summary').notNull(),
  outcome: text('outcome').notNull().default('ok'),
  detailJson: jsonb('detail_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_audit_entries_scope_seq_idx').on(table.ownerRef, table.workspaceRef, table.seq),
  index('assistant_audit_entries_owner_created_idx').on(table.ownerRef, table.createdAt),
]);

export const assistantUsageEntries = pgTable('assistant_usage_entries', {
  entryRef: text('entry_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull(),
  runtimeKind: text('runtime_kind').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_usage_entries_owner_at_idx').on(table.ownerRef, table.at),
]);

export const assistantRoutePolicies = pgTable('assistant_route_policies', {
  policyRef: text('policy_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  priority: integer('priority').notNull().default(100),
  state: text('state').notNull().default('active'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_route_policies_owner_prio_idx').on(table.ownerRef, table.priority),
]);

export const assistantSkills = pgTable('assistant_skills', {
  skillRef: text('skill_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  state: text('state').notNull().default('enabled'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_skills_owner_idx').on(table.ownerRef, table.updatedAt),
]);

export const assistantMcpServers = pgTable('assistant_mcp_servers', {
  serverRef: text('server_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  state: text('state').notNull().default('disconnected'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_mcp_servers_owner_idx').on(table.ownerRef, table.updatedAt),
]);

export const assistantBotToolPolicies = pgTable('assistant_bot_tool_policies', {
  botRef: text('bot_ref').notNull(),
  ownerRef: text('owner_ref').notNull(),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerRef, table.botRef] }),
  index('assistant_bot_tool_policies_owner_idx').on(table.ownerRef, table.updatedAt),
]);

export { channelCounters, channelDeliveries, channelFeishuReceipts, channelSettings } from '../channels/schema.js';

export {
  laresCommerceEntitlements,
  laresCrewSessions,
  laresHostedSites,
  laresMediaJobs,
  laresProactiveDrafts,
} from '../commerce/schema.js';

/** assistant.run_event.v1（Event Spine）：一行一个去重键，(owner_ref, dedupe_key) 唯一 */
export const assistantRunEvents = pgTable('assistant_run_events', {
  ownerRef: text('owner_ref').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  eventRef: text('event_ref').notNull(),
  runRef: text('run_ref').notNull(),
  kind: text('kind').notNull(),
  seq: integer('seq').notNull(),
  source: text('source').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_run_events_owner_dedupe_uq').on(table.ownerRef, table.dedupeKey),
  index('assistant_run_events_owner_run_idx').on(table.ownerRef, table.runRef, table.seq),
]);

/** Event Spine evidence blobs（art_…）：正文/diff/命令全文，只在本机 */
export const assistantRunEventBlobs = pgTable('assistant_run_event_blobs', {
  artifactRef: text('artifact_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  runRef: text('run_ref').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const assistantUsageBackfill = pgTable('assistant_usage_backfill', {
  backfillRef: text('backfill_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), sourceRef: text('source_ref').notNull(), sourceKind: text('source_kind').notNull(), costState: text('cost_state').notNull(), reconcileRequired: integer('reconcile_required').notNull().default(0), dataJson: jsonb('data_json').notNull().default(jsonObjectDefault), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('assistant_usage_backfill_owner_source_idx').on(table.ownerRef, table.sourceRef), index('assistant_usage_backfill_reconcile_idx').on(table.ownerRef, table.reconcileRequired)]);
export const assistantBudgetReservations = pgTable('assistant_budget_reservations', {
  workspaceRef: text('workspace_ref'),
  scopeKind: text('scope_kind', { enum: ['workspace', 'team', 'bot', 'run'] }),
  scopeRef: text('scope_ref'),
  reservationRef: text('reservation_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), runRef: text('run_ref').notNull(), botRef: text('bot_ref').notNull(), day: text('day').notNull(), currency: text('currency').notNull(), reservedMinor: integer('reserved_minor').notNull(), spentMinor: integer('spent_minor').notNull().default(0), heldUnknownMinor: integer('held_unknown_minor').notNull().default(0), state: text('state').notNull(), reconcileRequired: integer('reconcile_required').notNull().default(0), dataJson: jsonb('data_json').notNull().default(jsonObjectDefault), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('assistant_budget_reservations_owner_day_idx').on(table.ownerRef, table.day), index('assistant_budget_reservations_reconcile_idx').on(table.ownerRef, table.reconcileRequired)]);

// Canonical run-kernel v1 tables. These are additive to the legacy runtime tables.
export const assistantKernelRuns = pgTable('assistant_kernel_runs', {
  runRef: text('run_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), commandRef: text('command_ref').notNull(), payloadDigest: text('payload_digest').notNull(), status: text('status').notNull(), revision: integer('revision').notNull().default(0), fencingToken: text('fencing_token'), reconcileRequired: integer('reconcile_required').notNull().default(0), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export const assistantKernelEvents = pgTable('assistant_kernel_events', {
  eventRef: text('event_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), runRef: text('run_ref').notNull(), dedupeKey: text('dedupe_key').notNull(), seq: bigint('seq', { mode: 'number' }).notNull(), eventJson: jsonb('event_json').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('assistant_kernel_events_owner_dedupe_idx').on(table.ownerRef, table.dedupeKey), uniqueIndex('assistant_kernel_events_owner_seq_idx').on(table.ownerRef, table.seq), index('assistant_kernel_events_run_idx').on(table.ownerRef, table.runRef)]);
export const assistantKernelReceipts = pgTable('assistant_kernel_receipts', {
  receiptRef: text('receipt_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), runRef: text('run_ref').notNull(), receiptJson: jsonb('receipt_json').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('assistant_kernel_receipts_run_idx').on(table.ownerRef, table.runRef)]);
export const assistantKernelOutbox = pgTable('assistant_kernel_outbox', {
  effectRef: text('effect_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), runRef: text('run_ref').notNull(), commandRef: text('command_ref').notNull(), payloadDigest: text('payload_digest').notNull(), status: text('status').notNull(), fencingToken: text('fencing_token'), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export const assistantKernelEvidence = pgTable('assistant_kernel_evidence', {
  evidenceRef: text('evidence_ref').primaryKey(), ownerRef: text('owner_ref').notNull(), runRef: text('run_ref').notNull(), evidenceJson: jsonb('evidence_json').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('assistant_kernel_evidence_run_idx').on(table.ownerRef, table.runRef)]);

/** assistant.routines.v1 — typed contract for the hand-written DDL in migrate.ts `ensureRoutineTables`. */
export const assistantRoutines = pgTable('assistant_routines', {
  routineRef: text('routine_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  state: text('state').notNull().default('active'),
  nextFireAt: timestamp('next_fire_at', { withTimezone: true }),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_routines_owner_due_idx').on(table.ownerRef, table.state, table.nextFireAt),
]);

export const assistantRoutineFirings = pgTable('assistant_routine_firings', {
  firingRef: text('firing_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  routineRef: text('routine_ref').notNull(),
  slotKey: text('slot_key').notNull(),
  decision: text('decision').notNull(),
  outcome: text('outcome'),
  runRef: text('run_ref'),
  firedAt: timestamp('fired_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
}, (table) => [
  uniqueIndex('assistant_routine_firings_slot_idx').on(table.ownerRef, table.routineRef, table.slotKey),
  index('assistant_routine_firings_routine_idx').on(table.ownerRef, table.routineRef, table.firedAt),
  index('assistant_routine_firings_run_idx').on(table.runRef),
]);

export const assistantStagedRuns = pgTable('assistant_staged_runs', {
  stagedRunRef: text('staged_run_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  teamRef: text('team_ref').notNull(),
  rootRunRef: text('root_run_ref').notNull(),
  state: text('state').notNull().default('running'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_staged_runs_team_idx').on(table.ownerRef, table.teamRef, table.createdAt),
  index('assistant_staged_runs_root_idx').on(table.rootRunRef),
]);

export const assistantBudgets = pgTable('assistant_budgets', {
  ownerRef: text('owner_ref').notNull(),
  scopeKind: text('scope_kind').notNull(),
  scopeRef: text('scope_ref').notNull(),
  revision: integer('revision').notNull().default(1),
  pausedAt: timestamp('paused_at', { withTimezone: true }),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerRef, table.scopeKind, table.scopeRef] }),
]);

export const assistantBudgetUsage = pgTable('assistant_budget_usage', {
  ownerRef: text('owner_ref').notNull(),
  scopeKind: text('scope_kind').notNull(),
  scopeRef: text('scope_ref').notNull(),
  windowKind: text('window_kind').notNull(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  runs: integer('runs').notNull().default(0),
  tokensKnown: bigint('tokens_known', { mode: 'number' }).notNull().default(0),
  unknownCalls: integer('unknown_calls').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerRef, table.scopeKind, table.scopeRef, table.windowKind, table.windowStart] }),
]);

export const assistantInboxRead = pgTable('assistant_inbox_read', {
  ownerRef: text('owner_ref').notNull(),
  itemId: text('item_id').notNull(),
  readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerRef, table.itemId] }),
]);

// ---- assistant.hiring_assets.v1 additive tables (PGlite & PostgreSQL isomorphic) ----

export const assistantHiringCandidates = pgTable('assistant_hiring_candidates', {
  candidateRef: text('candidate_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  status: text('status').notNull().default('candidate'),
  hiredBotRef: text('hired_bot_ref'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_hiring_candidates_owner_status_idx').on(table.ownerRef, table.status, table.updatedAt),
  index('assistant_hiring_candidates_hired_bot_idx').on(table.ownerRef, table.hiredBotRef),
]);

export const assistantHiringTrials = pgTable('assistant_hiring_trials', {
  receiptRef: text('receipt_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  candidateRef: text('candidate_ref').notNull(),
  status: text('status').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_hiring_trials_owner_cand_idx').on(table.ownerRef, table.candidateRef, table.createdAt),
]);

export const assistantOrgReporting = pgTable('assistant_org_reporting', {
  botRef: text('bot_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  candidateRef: text('candidate_ref').notNull(),
  managerBotRef: text('manager_bot_ref'),
  employeeStatus: text('employee_status').notNull().default('active'),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_org_reporting_owner_status_idx').on(table.ownerRef, table.employeeStatus, table.updatedAt),
  index('assistant_org_reporting_owner_manager_idx').on(table.ownerRef, table.managerBotRef),
]);

export const assistantAssetRecords = pgTable('assistant_asset_records', {
  assetRef: text('asset_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  domain: text('domain').notNull(),
  collectorId: text('collector_id').notNull(),
  externalKey: text('external_key').notNull(),
  healthState: text('health_state').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('assistant_asset_records_owner_domain_key_idx').on(table.ownerRef, table.domain, table.externalKey),
  index('assistant_asset_records_owner_domain_idx').on(table.ownerRef, table.domain, table.observedAt),
  index('assistant_asset_records_owner_collector_idx').on(table.ownerRef, table.collectorId),
]);

export const assistantAssetSubscriptions = pgTable('assistant_asset_subscriptions', {
  subscriptionRef: text('subscription_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  category: text('category').notNull(),
  status: text('status').notNull().default('active'),
  expiresAt: text('expires_at').notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_asset_subscriptions_owner_status_idx').on(table.ownerRef, table.status, table.expiresAt),
]);

export const assistantStewardBriefs = pgTable('assistant_steward_briefs', {
  briefRef: text('brief_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  cadence: text('cadence').notNull().default('manual'),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_steward_briefs_owner_created_idx').on(table.ownerRef, table.createdAt),
]);

export const assistantStewardProposals = pgTable('assistant_steward_proposals', {
  proposalRef: text('proposal_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  status: text('status').notNull().default('pending_approval'),
  proposalDigest: text('proposal_digest').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_steward_proposals_owner_status_idx').on(table.ownerRef, table.status, table.createdAt),
]);

// ---- assistant.byok.v1 additive table (PGlite & PostgreSQL isomorphic) ----

export const assistantByokProviders = pgTable('assistant_byok_providers', {
  ownerRef: text('owner_ref').notNull(),
  providerId: text('provider_id').notNull(),
  baseUrl: text('base_url').notNull(),
  apiKey: text('api_key').notNull().default(''),
  model: text('model').notNull().default(''),
  tierModelsJson: jsonb('tier_models_json').notNull().default(jsonObjectDefault),
  enabled: integer('enabled').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerRef, table.providerId] }),
  index('assistant_byok_providers_owner_idx').on(table.ownerRef, table.enabled),
]);

// ---- assistant.memory_telegram.v1 additive tables (PGlite & PostgreSQL isomorphic) ----

export const assistantMemoryEntries = pgTable('assistant_memory_entries', {
  entryRef: text('entry_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  scopeKind: text('scope_kind').notNull(),
  botRef: text('bot_ref'),
  title: text('title').notNull().default(''),
  content: text('content').notNull().default(''),
  tagsJson: jsonb('tags_json').notNull().default([]),
  sourceRef: text('source_ref'),
  locked: integer('locked').notNull().default(0),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_memory_entries_owner_scope_bot_idx').on(table.ownerRef, table.scopeKind, table.botRef),
]);

export const assistantTelegramBridge = pgTable('assistant_telegram_bridge', {
  ownerRef: text('owner_ref').primaryKey(),
  enabled: integer('enabled').notNull().default(0),
  botToken: text('bot_token').notNull().default(''),
  allowedChatIdsJson: jsonb('allowed_chat_ids_json').notNull().default([]),
  webhookSecret: text('webhook_secret').notNull().default(''),
  pollingEnabled: integer('polling_enabled').notNull().default(0),
  quietHoursRespect: integer('quiet_hours_respect').notNull().default(1),
  pushCategoriesJson: jsonb('push_categories_json').notNull().default([]),
  deliveriesJson: jsonb('deliveries_json').notNull().default([]),
  botUsername: text('bot_username').notNull().default(''),
  revision: integer('revision').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---- assistant.asset_boards.v1 additive tables (PGlite & PostgreSQL isomorphic) ----

export const assistantAssetBoards = pgTable('assistant_asset_boards', {
  boardRef: text('board_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  name: text('name').notNull(),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
}, (table) => [
  index('assistant_asset_boards_owner_updated_idx').on(table.ownerRef, table.updatedAt),
  uniqueIndex('assistant_asset_boards_owner_name_idx').on(table.ownerRef, table.name),
]);

export const assistantAssetBoardItems = pgTable('assistant_asset_board_items', {
  boardRef: text('board_ref').notNull(),
  ownerRef: text('owner_ref').notNull(),
  artifactRef: text('artifact_ref').notNull(),
  x: integer('x').notNull(),
  y: integer('y').notNull(),
  w: integer('w').notNull(),
  h: integer('h').notNull(),
  z: integer('z').notNull().default(0),
  regionRef: text('region_ref'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.boardRef, table.artifactRef] }),
  index('assistant_asset_board_items_owner_board_idx').on(table.ownerRef, table.boardRef),
  index('assistant_asset_board_items_owner_artifact_idx').on(table.ownerRef, table.artifactRef),
]);

// ---- assistant.bot_sessions.v1 additive tables (durable BotSession, Dossier & Runtime Approvals) ----

export const assistantBotSessions = pgTable('assistant_bot_sessions', {
  sessionId: text('session_id').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  botRef: text('bot_ref').notNull(),
  runRef: text('run_ref'),
  teamRef: text('team_ref'),
  runtimeRef: text('runtime_ref').notNull(),
  machineRef: text('machine_ref').notNull().default('local'),
  terminalId: text('terminal_id'),
  externalSessionId: text('external_session_id'),
  worktreeLeaseId: text('worktree_lease_id'),
  laneKey: text('lane_key').notNull(),
  status: text('status').notNull().default('provisioning'),
  fencingToken: integer('fencing_token').notNull().default(1),
  lastSeq: integer('last_seq').notNull().default(0),
  metaJson: jsonb('meta_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_bot_sessions_owner_bot_idx').on(table.ownerRef, table.botRef),
  index('assistant_bot_sessions_owner_status_idx').on(table.ownerRef, table.status),
  index('assistant_bot_sessions_terminal_idx').on(table.machineRef, table.terminalId),
]);

export const assistantBotDossiers = pgTable('assistant_bot_dossiers', {
  botRef: text('bot_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  archetypeId: text('archetype_id').notNull().default('custom'),
  dossierJson: jsonb('dossier_json').notNull().default(jsonObjectDefault),
  revision: integer('revision').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_bot_dossiers_owner_idx').on(table.ownerRef),
]);

export const assistantRuntimeApprovals = pgTable('assistant_runtime_approvals', {
  approvalRef: text('approval_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  sessionId: text('session_id').notNull(),
  botRef: text('bot_ref'),
  runtimeRef: text('runtime_ref').notNull(),
  status: text('status').notNull().default('pending'),
  payloadJson: jsonb('payload_json').notNull().default(jsonObjectDefault),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (table) => [
  index('assistant_runtime_approvals_owner_status_idx').on(table.ownerRef, table.status),
  index('assistant_runtime_approvals_session_idx').on(table.sessionId),
]);


export const assistantAgentPlans = pgTable('assistant_agent_plans', {
  planRef: text('plan_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  threadKey: text('thread_key').notNull(),
  goalRef: text('goal_ref'),
  status: text('status').notNull(),
  mode: text('mode').notNull(),
  executionPolicy: text('execution_policy').notNull(),
  title: text('title').notNull(),
  payloadJson: jsonb('payload_json').notNull(),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_agent_plans_owner_thread_idx').on(table.ownerRef, table.threadKey, table.updatedAt),
  index('assistant_agent_plans_owner_status_idx').on(table.ownerRef, table.status, table.updatedAt),
]);

// ---- task_completion_stats_v1 additive table (PGlite & PostgreSQL isomorphic) ----

export const assistantTaskCompletionStats = pgTable('assistant_task_completion_stats', {
  taskRef: text('task_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  subjectKind: text('subject_kind').notNull().default('run'),
  title: text('title').notNull().default(''),
  status: text('status').notNull().default('completed'),
  totalDurationMs: integer('total_duration_ms').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  /** Nullable cost in minor units; null when unknown (never fabricated as 0). */
  costMinor: integer('cost_minor'),
  currency: text('currency'),
  hasCompletionEvidence: integer('has_completion_evidence').notNull().default(0),
  payloadJson: jsonb('payload_json').notNull().default(jsonObjectDefault),
  completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('assistant_task_completion_stats_owner_completed_idx').on(table.ownerRef, table.completedAt),
  index('assistant_task_completion_stats_owner_kind_idx').on(table.ownerRef, table.subjectKind, table.updatedAt),
]);

// Workspace authorization is independent of the legacy owner-scoped resource tables.
export const workspaces = pgTable('workspaces', {
  workspace_ref: text('workspace_ref').primaryKey(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  mode: text('mode', { enum: ['personal', 'team'] }).notNull(),
  owner_user_ref: text('owner_user_ref').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [uniqueIndex('workspaces_personal_owner_idx').on(t.owner_user_ref).where(sql`${t.mode} = 'personal'`)]);

export const workspaceMembers = pgTable('workspace_members', {
  workspace_ref: text('workspace_ref').notNull().references(() => workspaces.workspace_ref),
  user_ref: text('user_ref').notNull(),
  role: text('role', { enum: ['owner', 'admin', 'operator', 'member', 'viewer'] }).notNull(),
  joined_at: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [primaryKey({ columns: [t.workspace_ref, t.user_ref] })]);

export const actorIdentities = pgTable('actor_identities', {
  actor_id: text('actor_id').primaryKey(),
  workspace_ref: text('workspace_ref').notNull().references(() => workspaces.workspace_ref),
  actor_kind: text('actor_kind', { enum: ['human', 'bot_actor'] }).notNull(),
  subject_ref: text('subject_ref').notNull(),
  display_name: text('display_name').notNull(),
  state: text('state').notNull().default('active'),
  caller_depth: integer('caller_depth').notNull().default(0),
  caller_source: text('caller_source', { enum: ['session', 'herdr_plugin'] }).notNull().default('session'),
}, t => [uniqueIndex('actor_identities_workspace_subject_idx').on(t.workspace_ref, t.subject_ref)]);

export const resourceAcls = pgTable('resource_acls', {
  acl_id: text('acl_id').primaryKey(),
  workspace_ref: text('workspace_ref').notNull().references(() => workspaces.workspace_ref),
  resource_kind: text('resource_kind', { enum: ['bot_ref', 'team_ref', 'connector_ref', 'asset_ref'] }).notNull(),
  resource_ref: text('resource_ref').notNull(),
  principal_kind: text('principal_kind', { enum: ['user', 'bot', 'role'] }).notNull(),
  principal_ref: text('principal_ref').notNull(),
  permission: text('permission', { enum: ['read', 'use', 'edit', 'admin'] }).notNull(),
}, t => [index('resource_acls_workspace_resource_idx').on(t.workspace_ref, t.resource_kind, t.resource_ref)]);

export const assistantApprovalGrants = pgTable('assistant_approval_grants', {
  grant_ref: text('grant_ref').primaryKey(),
  workspace_ref: text('workspace_ref').notNull().references(() => workspaces.workspace_ref),
  owner_ref: text('owner_ref').notNull(),
  subject_kind: text('subject_kind', { enum: ['bot', 'team'] }).notNull(),
  subject_ref: text('subject_ref').notNull(),
  capability_scope: text('capability_scope', { enum: ['command', 'tool', 'connector_egress', 'memory_write'] }).notNull(),
  pattern: text('pattern').notNull(),
  security_mode: text('security_mode', { enum: ['deny', 'allowlist', 'full'] }).notNull(),
  ask_mode: text('ask_mode', { enum: ['off', 'on_miss', 'always'] }).notNull(),
  max_uses: integer('max_uses'),
  used_count: integer('used_count').notNull().default(0),
  expires_at: timestamp('expires_at', { withTimezone: true }),
  revoked_at: timestamp('revoked_at', { withTimezone: true }),
  granted_by_user_ref: text('granted_by_user_ref').notNull(),
  top_level_only: boolean('top_level_only').notNull().default(true),
}, t => [index('approval_grants_subject_idx').on(t.workspace_ref, t.subject_kind, t.subject_ref, t.capability_scope)]);

export const triageIntakes = pgTable('triage_intakes', {
  intake_ref: text('intake_ref').primaryKey(),
  workspace_ref: text('workspace_ref').notNull().references(() => workspaces.workspace_ref),
  owner_ref: text('owner_ref').notNull(),
  title: text('title').notNull(),
  state: text('state', { enum: ['pending_triage', 'accepted', 'snoozed', 'declined', 'duplicate'] }).notNull().default('pending_triage'),
  snoozed_until: timestamp('snoozed_until', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('triage_intakes_scope_state_idx').on(t.workspace_ref, t.owner_ref, t.state)]);

export const assetVersions = pgTable('asset_versions', {
  version_id: text().primaryKey(), workspace_ref: text().notNull(), owner_ref: text().notNull(),
  asset_uri: text().notNull(), version_number: integer().notNull(), kind: text().notNull(), title: text().notNull(),
  content_digest: text().notNull(), content_json: jsonb().$type<Record<string, unknown>>().notNull(),
  sensitive: boolean().notNull(), created_by: text().notNull(), approval_receipt_ref: text(),
  created_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
}, t => [uniqueIndex('asset_versions_history').on(t.workspace_ref, t.owner_ref, t.asset_uri, t.version_number)]);

export const assetAclGrants = pgTable('asset_acl_grants', {
  workspace_ref: text().notNull(), owner_ref: text().notNull(), asset_uri: text().notNull(),
  subject_kind: text({ enum: ['workspace', 'team', 'bot', 'user'] }).notNull(), subject_ref: text().notNull(),
  access_level: text({ enum: ['read', 'write', 'admin'] }).notNull(), granted_by: text().notNull(),
  revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
}, t => [primaryKey({ columns: [t.workspace_ref, t.owner_ref, t.asset_uri, t.subject_kind, t.subject_ref] })]);

export const memoryProposals = pgTable('memory_proposals', {
  proposal_ref: text().primaryKey(), workspace_ref: text().notNull(), owner_ref: text().notNull(),
  bot_ref: text(), memory_key: text().notNull(), before_content: text(), proposed_content: text().notNull(),
  diff_summary: jsonb().$type<{ before: string | null; proposed: string }>().notNull(),
  source_actor: text().notNull(), status: text({ enum: ['pending_memory_proposal', 'approved', 'rejected'] }).notNull(),
  approval_required: boolean().notNull(), decided_by: text(), decided_at: timestamp({ withTimezone: true, mode: 'string' }),
  created_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(), payload_json: jsonb().notNull(),
});
