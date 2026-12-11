export type GoalStatus = 'draft'|'active'|'waiting'|'due'|'running'|'waiting_approval'|'blocked'|'completed'|'cancelled';

export type Decision = 'no_change'|'run_lead'|'run_research'|'notify'|'ask_approval'|'suppress';

export type Goal = {
  ref: string;
  owner_ref: string;
  revision: number;
  digest?: string;
  title: string;
  success_criteria: string;
  status: GoalStatus;
  next_check_at: string;
  cooldown_until?: string;
  budget_remaining?: number;
  /** assistant.goal_control.v1：暂停时间；有值时 tick 不推进 */
  paused_at?: string;
  created_at: string;
  updated_at: string;
};

export type Observation = {
  ref: string;
  owner_ref: string;
  goal_ref: string;
  source_event_id: string;
  kind: string;
  summary: string;
  status: 'new'|'consumed';
  created_at: string;
};

export type CompletionEvidence = {
  ref: string;
  owner_ref: string;
  goal_ref: string;
  summary: string;
  source_ref?: string;
  created_at: string;
};
