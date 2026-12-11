/**
 * Server-side mirror of `packages/contracts/src/routines.ts` (`lares.routine.v1`).
 * The server package does not depend on `@pa/contracts`; shapes here MUST stay wire-compatible with it.
 */
export const ROUTINE_SCHEMA = 'lares.routine.v1' as const;
export const ROUTINE_FIRING_SCHEMA = 'lares.routine_firing.v1' as const;

export type RoutineTrigger =
  | { kind: 'cron'; expr: string; timezone: string }
  | { kind: 'once'; at: string }
  | { kind: 'webhook'; token_hint: string }
  | { kind: 'event'; event_type: string; match?: Record<string, string> };
export type RoutineState = 'active' | 'paused';
export type RoutineOverlap = 'skip' | 'queue';
export type RoutineMissed = 'catch_up_once' | 'skip';
export type RoutineSource = 'routine' | 'resident';
export interface RoutineTarget { kind: 'bot' | 'team'; ref: string; playbook_id?: string; staged?: boolean }

export type RoutineFiringDecision = 'fired' | 'skipped_overlap' | 'pending' | 'capped' | 'missed_skipped' | 'budget_paused' | 'deduped' | 'start_failed';
export type RoutineFiringOutcome = 'running' | 'session_ended' | 'failed' | 'unknown';

export interface RoutineFiring {
  firing_ref: string;
  routine_ref: string;
  trigger_kind: RoutineTrigger['kind'] | 'manual';
  slot_key: string;
  decision: RoutineFiringDecision;
  outcome?: RoutineFiringOutcome;
  run_ref?: string;
  staged_run_ref?: string;
  reason?: string;
  fired_at: string;
  finished_at?: string;
}

export interface Routine {
  schema: typeof ROUTINE_SCHEMA;
  routine_ref: string;
  owner_ref?: string;
  display_name: string;
  prompt: string;
  target: RoutineTarget;
  triggers: RoutineTrigger[];
  state: RoutineState;
  overlap: RoutineOverlap;
  missed: RoutineMissed;
  max_fires_per_hour: number;
  source: RoutineSource;
  next_fire_at?: string;
  last_firing?: RoutineFiring;
  revision: number;
  created_at: string;
  updated_at: string;
}

/** What is persisted: the Routine minus projections (`source`, `last_firing`). */
export type RoutineRecord = Omit<Routine, 'source' | 'last_firing' | 'owner_ref'> & {
  owner_ref: string;
  /** Webhook bearer token, sha256 hex. Server-only: never projected. The plaintext token is shown once by rotate-token. */
  webhook_token_sha256?: string;
};
/** A firing as stored (owner scoped). `context` is sanitised webhook/event data appended to the brief; server-only. */
export type FiringRecord = RoutineFiring & { owner_ref: string; context?: string };

export interface RoutineInput {
  display_name: string;
  prompt: string;
  target: RoutineTarget;
  triggers: RoutineTrigger[];
  state?: RoutineState;
  overlap?: RoutineOverlap;
  missed?: RoutineMissed;
  max_fires_per_hour?: number;
  /** Server extension (additive): for bot targets, disable `bot.resident` in the same call (prompt is kept). */
  replace_resident?: boolean;
}
export type RoutinePatch = Partial<RoutineInput>;

export interface RoutineFireResponse { firing_ref: string; decision: RoutineFiringDecision; run_ref?: string }

// ---------------------------------------------------------------- staged playbook runs (lares.staged_run.v1)
export const STAGED_RUN_SCHEMA = 'lares.staged_run.v1' as const;
export type StageState = 'pending' | 'running' | 'waiting_gate' | 'needs_reconcile' | 'failed' | 'ended' | 'skipped' | 'cancelled';
export type StagedRunState = 'running' | 'waiting_gate' | 'needs_reconcile' | 'failed' | 'ended' | 'cancelled';
export interface StageGate { reason: string; decided_by?: string; decision?: 'approve' | 'reject'; decided_at?: string }
export interface StagedRunStage {
  stage_id: string;
  title: string;
  role: string;
  order: number;
  state: StageState;
  run_ref?: string;
  member_ref?: string;
  handoff_ref?: string;
  /** Isolation the playbook declares for this stage, and the lease the stage run actually got. */
  worktree_mode?: 'none' | 'isolated_worktree' | 'inherit_readonly';
  worktree_ref?: string;
  gate?: StageGate;
  reason?: string;
  started_at?: string;
  ended_at?: string;
}
export interface StagedRun {
  schema: typeof STAGED_RUN_SCHEMA;
  staged_run_ref: string;
  team_ref: string;
  root_run_ref: string;
  playbook_id: string;
  state: StagedRunState;
  current_stage_id?: string;
  stages: StagedRunStage[];
  revision: number;
  created_at: string;
  updated_at: string;
}
/** Stored form: the public StagedRun plus server-only bookkeeping that never leaves the server. */
export interface StagedRunRecord extends StagedRun {
  owner_ref: string;
  /** Original dispatch brief, replayed into every stage brief. */
  brief?: string;
  /** Per-stage start attempt counter (retry bumps it; part of the deterministic spawn idempotency key). */
  attempts: Record<string, number>;
  /** Gate-approval feedback, folded into that stage's brief. */
  feedback: Record<string, string>;
  /** Idempotency-Keys already honoured by `retry` (stage_id:key). */
  retry_keys: string[];
}

// ---------------------------------------------------------------- run budgets (lares.run_budget.v1)
export const RUN_BUDGET_SCHEMA = 'lares.run_budget.v1' as const;
export type RunBudgetScopeKind = 'bot' | 'team';
export interface RunBudgetScope { kind: RunBudgetScopeKind; ref: string }
export interface RunBudget {
  schema: typeof RUN_BUDGET_SCHEMA;
  scope: RunBudgetScope;
  runs_per_hour?: number;
  runs_per_day?: number;
  tokens_per_day?: number;
  warn_ratio: number;
  on_exceed: 'pause';
  paused_at?: string;
  revision: number;
}
export interface RunBudgetUsage { runs_hour: number; runs_day: number; tokens_known_day: number; unknown_calls_day: number }
export interface RunBudgetStatus { budget: RunBudget; usage: RunBudgetUsage; state: 'ok' | 'warning' | 'paused' }
export type RunBudgetInput = Partial<Pick<RunBudget, 'runs_per_hour' | 'runs_per_day' | 'tokens_per_day' | 'warn_ratio'>>;
export type BudgetDimension = 'runs_hour' | 'runs_day' | 'tokens_day';
/** Stored form. `warned[dim]` = ISO start of the window that already produced its one warning (server-only). */
export interface RunBudgetRecord {
  owner_ref: string;
  scope: RunBudgetScope;
  runs_per_hour?: number;
  runs_per_day?: number;
  tokens_per_day?: number;
  warn_ratio: number;
  paused_at?: string;
  revision: number;
  warned: Partial<Record<BudgetDimension, string>>;
  created_at: string;
  updated_at: string;
}
/** A persisted usage snapshot for one `(scope, window)`; rolled each scheduler tick. */
export interface BudgetUsageRow { runs: number; tokens_known: number; unknown_calls: number }
