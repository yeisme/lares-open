import type { ReconcileOutcome } from '../runs/types.js';

export type SensitivityLevel = 'public'|'personal'|'sensitive'|'private'|'secret';

export type GroundingState = 'grounded'|'partially_grounded'|'ungrounded'|'grounding_unavailable';

export type ActionIntentStatus =
  | 'proposed'
  | 'awaiting_approval'
  | 'approved'
  | 'executing'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'reconcile_required'
  | 'cancelled'
  | 'tier3_disabled';

export type Approval = {
  ref: string;
  owner_ref: string;
  run_ref: string;
  parent_run_ref?: string;
  team_ref?: string;
  subagent_label?: string;
  /** Runtime permission approvals require a live executor resolver. */
  kind?: 'runtime_permission';
  feedback?: string;
  status: 'pending'|'approved'|'denied'|'expired';
  revision: number;
  created_at: string;
  updated_at: string;
};

export type CommitmentLoop = {
  ref: string;
  loop_id: string;
  owner_ref: string;
  target_owner: string;
  goal_ref: string;
  revision: number;
  status: 'open'|'active'|'due'|'at_risk'|'completed'|'rescheduled'|'cancelled'|'blocked'|'unknown';
  next_action: string;
  title: string;
  objective_summary: string;
  redacted_preview: string;
  sensitivity: SensitivityLevel;
  due_at: string;
  at_risk_reasons: string[];
  last_receipt_ref?: string;
  reconcile_outcome?: ReconcileOutcome;
  source_refs: string[];
  updated_at: string;
};

export type ActionIntent = {
  resource_id: string;
  owner_ref: string;
  assistant_session_id: string;
  goal_ref?: string;
  revision: number;
  status: ActionIntentStatus;
  origin: string;
  effect: string;
  explicitness: 'explicit'|'inferred';
  target_owner: string;
  risk_tier: 0|1|2|3;
  sensitivity: SensitivityLevel;
  payload_digest: string;
  preview_title: string;
  preview_summary: string;
  redacted_preview: string;
  safe_manual_alternative?: string;
  required_authentication: 'none'|'session_authenticated'|'device_unlock';
  approval_expires_at?: string;
  grounding_state: GroundingState;
  source_refs: string[];
  idempotency_key: string;
  correlation_id: string;
  reconcile_outcome?: ReconcileOutcome;
  receipt_ref?: string;
  /** Set when post-approval execution failed (status `failed`); stable machine code, never raw error text. */
  execution_error_code?: string;
  /** Number of times execution was started from `approved`; resume is allowed at most once. */
  execution_attempts?: number;
  /** Set when a human approval was recorded (both approval paths). Tier>=2 intents that executed without it are counted as unapproved external writes. */
  approved_at?: string;
  /** Only when the submitter supplied the prior and proposed text of an edit; never synthesized. */
  preview_before?: string;
  preview_after?: string;
  created_at: string;
  updated_at: string;
};

export type NotificationAction = {
  action_id: string;
  label: string;
  kind: 'snooze'|'reminder_complete'|'open_preview'|'reconcile';
  risk_tier: 0|1|2|3;
  authentication_requirement: 'none'|'device_unlock';
  lock_screen_safe: boolean;
  expires_at: string;
};

export type NotificationEnvelope = {
  notification_id: string;
  owner_ref: string;
  category: 'commitment_due'|'approval_pending'|'reconcile_alert'|'quiet_hours_deferred'|'run_result'|'resident_result'|'bot_lifecycle'|'budget_alert';
  /** 应用内通知中心：分级与已读（旧信封没有，视为 info / 未读） */
  severity?: 'info'|'success'|'warning'|'critical';
  read_at?: string;
  bot_ref?: string;
  run_ref?: string;
  url?: string;
  created_at?: string;
  sensitivity: SensitivityLevel;
  title: string;
  full_summary: string;
  redacted_preview: string;
  commitment_loop_id?: string;
  action_intent_id?: string;
  quiet_hours_deferred_until?: string;
  superseded_by_device?: string;
  allowed_actions: NotificationAction[];
  revision: number;
  updated_at: string;
};

export type TranscriptArchive = {
  transcript_id: string;
  owner_ref: string;
  assistant_session_id: string;
  sensitivity: SensitivityLevel;
  title: string;
  summary: string;
  redacted_preview: string;
  grounding_state: GroundingState;
  source_refs: string[];
  receipt_refs: string[];
  status: 'active'|'tombstoned';
  created_at: string;
  tombstone?: {
    deleted_at: string;
    reason_code: string;
    digest: string;
  };
};

export type DeviceRegistration = {
  device_id: string;
  owner_ref: string;
  surface: 'windows'|'android'|'ios'|'web';
  device_label: string;
  trust_tier: 'trusted_primary'|'companion_verified'|'readonly_browser';
  status: 'online'|'locked'|'paused_permission'|'offline';
  capabilities: string[];
  revision: number;
  last_seen_at: string;
};

export type WakeArbitrationRecord = {
  wake_claim_id: string;
  owner_ref: string;
  assistant_session_id: string;
  winning_device_id: string | null;
  decision: 'granted'|'suppressed'|'no_grant'|'paused_locked'|'paused_permission'|'offline_local_only';
  reason_code: string;
  suppressed_devices: string[];
  detected_at: string;
};

export type KillSwitchState = {
  wake: boolean;
  runtime: boolean;
  writer: boolean;
  notification: boolean;
  surface: boolean;
};
