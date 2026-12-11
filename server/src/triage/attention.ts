/**
 * assistant.triage.v1：吸收 T3 Code Inbox Triage 与 Herdr-T3 (JinJieBeWater/herdr-t3) 设计。
 *
 * 核心原则：
 * 1. 让用户即使同时运行十几个 Agent/Subagent，也只需关注真正需要人工处理的项（needs_you = true）；
 * 2. 支持 Settle（把已处理或已读完的项收起归档，当 turn_seq 推进或重新进入 blocked/waiting_approval 时自动弹回 Inbox）；
 * 3. 支持 Snooze（推迟到指定时间，到期由 Scheduler 自动唤醒并发出 attention.woke）；
 * 4. 双向同步 Herdr Core 标签：
 *    - `hc label <terminal> settled=<ms>:<turn>`
 *    - `hc label <terminal> snoozed=<ms>`
 */

export type TriageTargetKind = 'run' | 'bot' | 'pane' | 'team';
export type AttentionReason =
  | 'approval_pending'
  | 'herdr_blocked'
  | 'reconcile_required'
  | 'review_needed'
  | 'unseen_done'
  | 'team_attention';

export type AttentionState = {
  needs_you: boolean;
  reason?: AttentionReason;
  settled_at?: string;
  settled_turn?: number;
  snoozed_until?: string;
  turn_seq: number;
};

export type InboxTriageItem = {
  schema: 'assistant.triage_item.v1';
  target_kind: TriageTargetKind;
  target_ref: string;
  title: string;
  subtitle: string;
  needs_you: boolean;
  reason?: AttentionReason;
  turn_seq: number;
  settled_at?: string;
  snoozed_until?: string;
  herdr_terminal_id?: string;
  worktree_ref?: string;
  updated_at: string;
};

export function parseHerdrSettledLabel(raw: string | undefined): { settledAtIso: string; turnSeq: number } | undefined {
  if (!raw) return undefined;
  const [msStr, turnStr] = raw.split(':');
  const ms = Number(msStr);
  const turnSeq = Number(turnStr ?? '0');
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return {
    settledAtIso: new Date(ms).toISOString(),
    turnSeq: Number.isFinite(turnSeq) ? turnSeq : 0,
  };
}

export function formatHerdrSettledLabel(iso: string, turnSeq: number): string {
  const ms = Date.parse(iso);
  return `${Number.isFinite(ms) ? ms : Date.now()}:${turnSeq}`;
}

export function evaluateAttention(input: {
  rawReason?: AttentionReason;
  turnSeq: number;
  existing?: AttentionState;
  nowMs?: number;
}): { attention: AttentionState; wokeFromSnooze: boolean; unsettledByNewActivity: boolean } {
  const nowMs = input.nowMs ?? Date.now();
  const prev = input.existing;
  let settled_at = prev?.settled_at;
  let settled_turn = prev?.settled_turn;
  let snoozed_until = prev?.snoozed_until;
  let wokeFromSnooze = false;
  let unsettledByNewActivity = false;

  // Snooze 到期自动唤醒
  if (snoozed_until && Date.parse(snoozed_until) <= nowMs) {
    snoozed_until = undefined;
    wokeFromSnooze = true;
  }

  // 如果已有 Settle，但 turn_seq 推进了，或者出现了高优阻塞原因（approval_pending / herdr_blocked / reconcile_required），自动解除 Settle
  if (settled_at !== undefined) {
    const turnAdvanced = settled_turn !== undefined && input.turnSeq > settled_turn;
    const urgentBlock =
      input.rawReason === 'approval_pending' ||
      input.rawReason === 'herdr_blocked' ||
      input.rawReason === 'reconcile_required';
    if (turnAdvanced || (urgentBlock && input.turnSeq >= (settled_turn ?? 0) && prev?.needs_you === false && turnAdvanced)) {
      settled_at = undefined;
      settled_turn = undefined;
      unsettledByNewActivity = true;
    }
  }

  const isSnoozed = Boolean(snoozed_until && Date.parse(snoozed_until) > nowMs);
  const isSettled = Boolean(settled_at);
  const needs_you = Boolean(input.rawReason) && !isSnoozed && !isSettled;

  return {
    attention: {
      needs_you,
      ...(input.rawReason ? { reason: input.rawReason } : {}),
      ...(settled_at ? { settled_at } : {}),
      ...(settled_turn !== undefined ? { settled_turn } : {}),
      ...(snoozed_until ? { snoozed_until } : {}),
      turn_seq: input.turnSeq,
    },
    wokeFromSnooze,
    unsettledByNewActivity,
  };
}
