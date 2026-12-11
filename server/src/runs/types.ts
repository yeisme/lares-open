import type { RunCheckpointStore, CheckpointInput } from '../run-kernel/checkpoint.js';
import type { HerdrObservabilityState } from '../runtime/herdr-core.js';
import type { WorktreeMode } from '../runtime/worktree.js';
import type { AttentionState } from '../triage.js';

export type RunStatus = 'accepted'|'running'|'waiting_approval'|'completed'|'failed'|'cancelled'|'unknown'|'reconcile_required'|'permission_denied';

export type RunQueueState = 'queued'|'claimed'|'paused'|'unknown'|'completed'|'failed'|'cancelled';

export type AsyncAdmissionResponse = {
  admission_status: 'queued'|'claimed';
  run_ref: string;
  queue_state: RunQueueState;
  accepted_at: string;
  receipt_ref: string;
  poll_url: string;
  events_url: string;
  retry_after_ms: number;
};

/**
 * Core only depends on the durable admission/lease boundary. The database
 * implementation stays in db/runtime-repository.ts so runtime/provider code is
 * not coupled to HTTP or PostgreSQL details.
 */
export interface RuntimeRepositoryLike {
  readonly runCheckpoints?: RunCheckpointStore;
  listQueueItems?(ownerRef: string): Promise<Array<{ queueItemId: string; ownerRef: string; laneRef: string; itemKind: string; status: string; priority: number; attemptCount: number; leaseToken: string | null; leaseUntil: Date | null; data: Record<string, unknown> }>>;
  admitRun(input: {
    runRef: string;
    ownerRef: string;
    status?: string;
    priority?: number;
    source?: string;
    correlationRef?: string;
    data?: Record<string, unknown>;
    queue?: {
      queueItemId: string;
      itemKind: string;
      payload?: Record<string, unknown>;
      maxAttempts?: number;
      dedupeKey?: string;
    };
  }): Promise<unknown>;
  claimQueueItem(input: {
    queueItemId: string;
    ownerRef?: string;
    workerRef: string;
    leaseToken: string;
    leaseMs?: number;
  }): Promise<{ queueItemId: string; data?: Record<string, unknown>; leaseToken?: string } | undefined>;
  getProjectionVersion?(ownerRef: string, projectionName: string): Promise<{ projectionRef: string; version: number; lastEventId: string | null; state: Record<string, unknown> } | undefined>;
  heartbeatQueueItem?(input: {
    queueItemId: string;
    ownerRef?: string;
    workerRef: string;
    leaseToken: string;
    leaseMs?: number;
  }): Promise<boolean>;
  admitOutboxEffect?(input: {
    effectId: string;
    ownerRef: string;
    runRef?: string;
    effectKind: string;
    payload?: Record<string, unknown>;
    data?: Record<string, unknown>;
    priority?: number;
    retryPolicy?: Record<string, unknown>;
    source?: string;
    correlationRef?: string;
  }): Promise<unknown>;
  leaseOutbox?(input: {
    effectId?: string;
    ownerRef?: string;
    retryMode?: 'safe_retry' | 'uncertain_no_replay' | 'reconcile_only';
    workerRef: string;
    leaseToken: string;
    leaseMs?: number;
  }): Promise<{ effectId: string; leaseToken: string; data?: Record<string, unknown> } | undefined>;
  heartbeatOutbox?(input: {
    effectId?: string;
    ownerRef?: string;
    workerRef: string;
    leaseToken: string;
    leaseMs?: number;
  }): Promise<boolean>;
  settleExecution?(input: {
    effect?: { effectId: string; leaseToken: string; settlement: { status: 'completed'|'failed'|'pending'|'unknown'; resultSummary?: string; error?: string } };
    queue?: { queueItemId: string; leaseToken: string; status: string; lastError?: string };
    run?: { runRef: string; status: string; summary?: string; data?: Record<string, unknown>; leaseToken?: string };
    event?: { eventId: string; ownerRef: string; eventType: string; aggregateType: string; aggregateRef: string; data?: Record<string, unknown>; correlationRef?: string; revision?: number; source?: string };
  }): Promise<boolean>;
}

export type ReconcileOutcome = 'confirmed_succeeded'|'confirmed_not_applied'|'still_unknown'|'manual_resolution_required';

export type Event = {
  schema?: 'assistant.event.v1';
  event_id: string;
  event_type: string;
  aggregate_ref: string;
  aggregate_revision: number;
  source: 'product'|'pa_native'|'hermes'|'herdr'|'plugin'|'connector';
  occurred_at: string;
  cursor?: string;
  correlation: Record<string, string>;
  data: Record<string, unknown>;
};

export type RunRole = 'lead'|'researcher'|'implementer'|'reviewer'|'verifier';

export type Run = {
  ref: string;
  owner_ref: string;
  goal_ref: string;
  role: RunRole;
  status: RunStatus;
  /** In-memory admission projection; unknown remains sticky until reconcile/cancel. */
  queue_state?: RunQueueState;
  queue_priority?: 100|80|70|40|20;
  queue_enqueued_at?: string;
  queue_claimed_at?: string;
  queue_release_at?: string;
  queue_budget?: number;
  budget_reservation_ref?: string;
  trigger: string;
  session_authority?: 'personal_assistant_api_session'|'external_denied';
  idempotency_key: string;
  hermes_run_id?: string;
  summary?: string;
  correlation_id?: string;
  reconcile_outcome?: ReconcileOutcome;
  team_ref?: string;
  /** 非编队 Run 的执行 Bot（例如待办派给单个 Bot） */
  bot_ref?: string;
  parent_run_ref?: string;
  depth?: number;
  spawned_by?: 'control_plane'|'team_dispatch'|'todo_dispatch'|'brief';
  dispatched_by?: { kind: 'user'|'bot'|'team'|'schedule'|'todo'; ref?: string };
  /** Existing command receipt key for async admission; not a receipt query handle. */
  receipt_ref?: string;
  /** assistant.herdr_core.v1 & assistant.worktree_lease.v1 */
  runtime_ref?: string;
  herdr_terminal_id?: string;
  herdr_command_ref?: string;
  herdr_payload_digest?: string;
  template_name?: string;
  playbook_id?: string;
  worktree_ref?: string;
  worktree_mode?: WorktreeMode;
  turn_status?: 'running'|'turn_completed'|'finalizing'|'settled';
  turn_seq?: number;
  guard_state?: CheckpointInput['guard_state'];
  latest_checkpoint_ref?: string;
  attention?: AttentionState;
  fallback_trace?: FallbackTraceEntry[];
  referenced_artifact_refs?: string[];
  revision: number;
  created_at: string;
  updated_at: string;
};

export type FallbackTraceEntry = {
  from: string;
  to: string;
  reason: string;
  latency_ms: number;
  ok: boolean;
};

export type HerdrAgentProjection = {
  pane_ref: string;
  owner_ref: string;
  workspace_ref: string;
  agent_ref: string;
  agent_session_ref: string;
  state: 'idle'|'working'|'blocked'|'unknown'|'disconnected'|'events_lost';
  state_seq: number;
  source: string;
  resume_capability: 'available'|'unavailable'|'blocked';
  controller_owner?: string;
  events_lost?: boolean;
  terminal_id?: string;
  parent_terminal_id?: string | null;
  /** Three-state hierarchy projection: absent = not integrated, null = explicit top-level. */
  parent_agent_ref?: string | null;
  template_name?: string;
  machine_ref?: string;
  worktree_ref?: string;
  branch?: string;
  turn_seq?: number;
  labels?: Record<string, string>;
  observability_state?: HerdrObservabilityState;
  attention?: AttentionState;
  last_seen_at: string;
};

export type HerdrHierarchyCoverage = { total: number; parent_string: number; explicit_top_level: number; unavailable: number; cycles: number; coverage: number };

export function herdrHierarchyCoverage(panes: Iterable<HerdrAgentProjection>): HerdrHierarchyCoverage {
  const list = [...panes];
  let parent_string = 0;
  let explicit_top_level = 0;
  let unavailable = 0;
  let cycles = 0;
  for (const pane of list) {
    if (typeof pane.parent_agent_ref === 'string') parent_string++;
    else if (pane.parent_agent_ref === null) explicit_top_level++;
    else unavailable++;
    if (pane.labels?.['herdr.hierarchy_diagnostic'] === 'parent_cycle') cycles++;
  }
  return { total: list.length, parent_string, explicit_top_level, unavailable, cycles, coverage: list.length ? Math.round((parent_string + explicit_top_level) / list.length * 1000) / 1000 : 0 };
}

export function herdrWorkspacePaneRef(paneId: string): string {
  return `pane_hw_${paneId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export const MAX_CONCURRENT_WORKTREES = 16;

export type RunLink = Pick<
  Run,
  | 'team_ref'
  | 'bot_ref'
  | 'parent_run_ref'
  | 'depth'
  | 'spawned_by'
  | 'dispatched_by'
  | 'runtime_ref'
  | 'template_name'
  | 'worktree_ref'
  | 'worktree_mode'
  | 'herdr_terminal_id'
  | 'referenced_artifact_refs'
  | 'guard_state'
> & { parent_terminal_id?: string; brief?: string; tags?: string[]; beforeAdmission?: (runRef: string) => Promise<void> };
