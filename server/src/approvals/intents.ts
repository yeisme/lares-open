import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import type { Goal } from '../goals/types.js';
import type { CommitmentLoop, ActionIntent } from './types.js';
import type { Store } from '../goals/store.js';
import type { ControlSnapshot } from '../goals/snapshot.js';

const ALLOWED_ENTRY_SURFACES = new Set(['web', 'windows', 'android', 'feishu', 'ios']);

const ALLOWED_ENTRY_MECHANISMS = new Set([
  'local_wake',
  'global_hotkey',
  'tray',
  'app_button',
  'quick_settings',
  'launcher_shortcut',
  'widget',
  'lock_screen_notification',
  'notification_action',
  'headset_button',
  'shortcut',
  'remote_chat',
  'unspecified',
]);

const ALLOWED_ENTRY_INTERACTIONS = new Set(['voice', 'typed', 'button', 'notification']);

export interface ActionIntentServicePorts {
  readonly executeApprovedIntent?: (intent: ActionIntent, ctx: { idempotency_key: string; attempt: number }) => void;
  readonly getGoal: (owner: string, ref: string) => Goal | undefined;
  readonly snapshot: ControlSnapshot['snapshot'];
  readonly store: Store;
}

export class ActionIntentService {
  constructor(private readonly ports: ActionIntentServicePorts) {}

  submitActionIntent(
    owner: string,
    input: {
      origin?: string;
      effect?: string;
      explicitness?: 'explicit'|'inferred';
      target_owner?: string;
      entry_point?: Record<string, unknown>;
      payload?: { schema?: string; summary?: string; previous_text?: string; proposed_text?: string };
    },
    idempotencyKey?: string,
  ) {
    if (input.entry_point !== undefined) {
      const ep = input.entry_point;
      if (
        typeof ep !== 'object' ||
        ep === null ||
        !ALLOWED_ENTRY_SURFACES.has(String(ep.surface ?? '')) ||
        !ALLOWED_ENTRY_MECHANISMS.has(String(ep.mechanism ?? '')) ||
        !ALLOWED_ENTRY_INTERACTIONS.has(String(ep.interaction ?? '')) ||
        typeof ep.client_instance_ref !== 'string' ||
        !ep.client_instance_ref.trim()
      ) {
        throw new ControlPlaneApiError(
          400,
          'unsupported_entry_point',
          'Unknown or malformed entry_point enum rejected fail-closed.',
          false,
          'check_entry_point',
        );
      }
    }

    if (this.ports.store.killSwitches.writer || this.ports.store.killSwitches.surface) {
      throw new ControlPlaneApiError(
        503,
        'writer_unavailable',
        'Writer or surface kill-switch is active; mutations are blocked fail-closed.',
        true,
        'inspect_kill_switches',
      );
    }

    if (this.ports.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        'Device is in locked privacy protection state; unlock before submitting intents.',
        false,
        'unlock_device',
      );
    }

    const summaryText = String(input.payload?.summary ?? '').trim();
    if (!summaryText) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'ActionIntent payload.summary is required.');
    }

    const editBefore = typeof input.payload?.previous_text === 'string' && input.payload.previous_text.trim() ? input.payload.previous_text.slice(0, 2000) : undefined;
    const editAfter = typeof input.payload?.proposed_text === 'string' && input.payload.proposed_text.trim() ? input.payload.proposed_text.slice(0, 2000) : undefined;
    const hasEditPreview = editBefore !== undefined && editAfter !== undefined;
    // The digest binds the shown before/after text, but stays unchanged for intents without it.
    const payloadDigest = computeDigest(`${input.effect ?? 'task.create'}|${summaryText}${hasEditPreview ? `|${editBefore}|${editAfter}` : ''}`);
    const idemKey = idempotencyKey || id('idem_intent');
    const idemScope = `${owner}:intent:${idemKey}`;
    const existing = this.ports.store.mutationIdempotency.get(idemScope);
    if (existing) {
      if (existing.digest !== payloadDigest) {
        throw new ControlPlaneApiError(
          409,
          'idempotency_conflict',
          'Same Idempotency-Key submitted with a different payload digest.',
          false,
          'inspect_original_request',
        );
      }
      const prevIntent = existing.result as ActionIntent;
      return { intent: prevIntent, snapshot: this.ports.snapshot(owner) };
    }

    const isTier3 =
      /删除全部|导出密钥|密码|付款|转账|credential|rotate/i.test(summaryText) ||
      String(input.effect ?? '').startsWith('credential.');
    const videoEdit = input.effect === 'video_decision_execute';
    const ventureLaunch = input.effect === 'venture_launch';
    const isTier2 =
      !isTier3 &&
      (videoEdit || ventureLaunch || /发消息|发送|群|邀请|邮件/i.test(summaryText) ||
        input.effect === 'message.send' ||
        input.explicitness === 'inferred');

    const nowIso = now();
    const ownerGoals = [...this.ports.store.goals.values()].filter((g) => g.owner_ref === owner);
    const linkedGoalRef = ownerGoals[0]?.ref;
    const grounding = this.ports.store.groundingOverview.get(owner)?.state ?? 'grounded';

    const intent: ActionIntent = {
      resource_id: id('pai'),
      owner_ref: owner,
      assistant_session_id: 'session_01HPA901',
      goal_ref: linkedGoalRef,
      revision: 1,
      status: isTier3 ? 'tier3_disabled' : isTier2 ? 'awaiting_approval' : 'succeeded',
      origin: input.entry_point
        ? `${String(input.entry_point.surface)}_${String(input.entry_point.mechanism)}`
        : String(input.origin ?? 'typed_explicit'),
      effect: isTier3 ? 'security.restricted' : ventureLaunch ? 'venture_launch' : videoEdit ? 'video_decision_execute' : isTier2 ? 'message.send' : String(input.effect ?? 'task.create'),
      explicitness: input.explicitness === 'inferred' ? 'inferred' : 'explicit',
      target_owner: isTier3 ? 'credentialctl' : ventureLaunch ? 'venture.launch' : videoEdit ? 'video.edit' : isTier2 ? 'lark.im' : String(input.target_owner ?? 'lark.task'),
      risk_tier: isTier3 ? 3 : isTier2 ? 2 : 1,
      sensitivity: isTier3 ? 'secret' : isTier2 ? 'sensitive' : 'personal',
      payload_digest: payloadDigest,
      preview_title: summaryText,
      preview_summary: isTier3
        ? '命中 Tier 3 不可逆/凭据规则，策略引擎已永久阻断自动执行。'
        : isTier2
          ? `检测到跨人员/外部发送动作，需核对摘要并完成设备解锁确认：${summaryText}`
          : `已在可信会话按 Tier 1 直接创建个人可逆任务：${summaryText}`,
      redacted_preview: '个人事务动作预览（锁屏已隐藏正文）',
      ...(isTier2 && hasEditPreview ? { preview_before: editBefore, preview_after: editAfter } : {}),
      safe_manual_alternative: isTier3 ? '请使用对应受控 CLI 在本地终端手动执行该高危操作。' : undefined,
      required_authentication: isTier2 || isTier3 ? 'device_unlock' : 'session_authenticated',
      approval_expires_at: isTier2 ? new Date(Date.now() + 3600_000).toISOString() : undefined,
      grounding_state: grounding === 'grounding_unavailable' ? 'ungrounded' : grounding,
      source_refs: grounding === 'grounded' ? ['pinax://context/active-session'] : [],
      idempotency_key: idemKey,
      correlation_id: id('corr'),
      receipt_ref: !isTier2 && !isTier3 ? id('rcpt_tier1') : undefined,
      created_at: nowIso,
      updated_at: nowIso,
    };

    this.ports.store.actionIntents.set(intent.resource_id, intent);
    if (!isTier2 && !isTier3) {
      const loopId = id('loop');
      const loop: CommitmentLoop = {
        ref: loopId,
        loop_id: loopId,
        owner_ref: owner,
        target_owner: 'lark.task',
        goal_ref: linkedGoalRef ?? '',
        revision: 1,
        status: 'due',
        next_action: 'inspect_goal',
        title: summaryText,
        objective_summary: `由快速意图 (${intent.resource_id}) 自动登记的个人承诺闭环。`,
        redacted_preview: '个人承诺事项（锁屏保护中）',
        sensitivity: 'personal',
        due_at: new Date(Date.now() + 86400_000).toISOString(),
        at_risk_reasons: [],
        last_receipt_ref: intent.receipt_ref,
        source_refs: intent.source_refs,
        updated_at: nowIso,
      };
      this.ports.store.commitments.set(loopId, loop);
    }

    this.ports.store.mutationIdempotency.set(idemScope, { digest: payloadDigest, result: intent });
    this.ports.store.emit(
      'action_intent.created',
      intent.resource_id,
      { intent_ref: intent.resource_id, owner_ref: owner, ...(linkedGoalRef ? { goal_ref: linkedGoalRef } : {}) },
      { status: intent.status, risk_tier: intent.risk_tier, payload_digest: intent.payload_digest },
      intent.revision,
    );
    return { intent, snapshot: this.ports.snapshot(owner) };
  }

  /** Marks execution as starting; refuses a second resume from `approved`. Returns the attempt number. */
  beginExecution(intent: ActionIntent): number {
    if ((intent.execution_attempts ?? 0) >= 2) {
      throw new ControlPlaneApiError(409, 'execution_attempts_exhausted', 'Approved action was already resumed once; reconcile instead of retrying.', false, 'reconcile');
    }
    return (intent.execution_attempts = (intent.execution_attempts ?? 0) + 1);
  }

  emitIntentUpdated(owner: string, intent: ActionIntent) {
    this.ports.store.emit(
      'action_intent.updated',
      intent.resource_id,
      { intent_ref: intent.resource_id, owner_ref: owner, ...(intent.goal_ref ? { goal_ref: intent.goal_ref } : {}) },
      { status: intent.status, payload_digest: intent.payload_digest, ...(intent.execution_error_code ? { execution_error_code: intent.execution_error_code } : {}) },
      intent.revision,
    );
  }

  approveActionIntent(
    owner: string,
    intentId: string,
    input: {
      intent_revision?: number;
      payload_digest?: string;
      decision?: 'approve'|'reject';
      authentication?: { method?: string; proof_ref?: string };
    },
    ifMatch?: string,
  ) {
    const intent = this.ports.store.actionIntents.get(intentId);
    if (!intent || intent.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'invalid_argument', 'ActionIntent not found.');
    }
    if (this.ports.store.killSwitches.writer) {
      throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
    }
    if (this.ports.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        'Device unlock authentication is required before approving Tier 2 intents.',
        false,
        'unlock_device',
      );
    }
    if (intent.risk_tier === 3 || intent.status === 'tier3_disabled') {
      throw new ControlPlaneApiError(403, 'tier3_disabled', 'Tier 3 actions are permanently disabled in V1.');
    }
    // The desktop capsule may approve inline only Tier 1 intents; Tier 2 always needs the main-window preview.
    if (input.authentication?.proof_ref === 'capsule_tier1_inline' && intent.risk_tier !== 1) {
      throw new ControlPlaneApiError(403, 'capsule_tier_forbidden', 'Inline capsule approval is limited to Tier 1 intents.', false, 'open_main_window');
    }

    // `approved` is the persisted intermediate state (approved, execution not yet confirmed); re-approving resumes it.
    if (intent.status !== 'awaiting_approval' && intent.status !== 'approved') {
      throw new ControlPlaneApiError(
        409,
        'intent_not_pending',
        `ActionIntent is ${intent.status}, not awaiting approval; fetch the latest state.`,
        false,
        'fetch_latest',
      );
    }

    const expectedRev = input.intent_revision ?? (ifMatch ? Number(ifMatch) : undefined);
    if (expectedRev !== intent.revision || input.payload_digest !== intent.payload_digest) {
      if (input.payload_digest && input.payload_digest !== intent.payload_digest) {
        throw new ControlPlaneApiError(
          409,
          'approval_digest_mismatch',
          'Approval payload_digest or revision does not match current ActionIntent.',
          false,
          're_preview_changed_payload',
        );
      }
      throw new ControlPlaneApiError(
        409,
        'revision_conflict',
        'ActionIntent revision has changed; fetch latest preview before approving.',
        true,
        'fetch_latest_and_repreview',
      );
    }

    if (input.decision !== 'approve' && input.decision !== 'reject') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Decision must be approve or reject.');
    }

    if (input.decision === 'approve') {
      // Phase 1: persist the approval (`approved` + receipt_ref minted once) before any execution side effect.
      if (intent.status !== 'approved') {
        intent.revision++;
        intent.status = 'approved';
      }
      intent.receipt_ref ??= id('rcpt_approved');
      intent.approved_at ??= now();
      delete intent.execution_error_code;
      intent.updated_at = now();
      const attempt = this.beginExecution(intent);
      this.emitIntentUpdated(owner, intent);
      // Phase 2: execute; the outcome is a second persisted transition. receipt_ref is the executor idempotency key.
      try {
        this.ports.executeApprovedIntent?.(intent, { idempotency_key: intent.receipt_ref!, attempt });
      } catch (error) {
        intent.revision++;
        intent.status = 'failed';
        intent.execution_error_code = error instanceof ControlPlaneApiError ? error.code : 'execution_failed';
        intent.updated_at = now();
        this.emitIntentUpdated(owner, intent);
        throw new ControlPlaneApiError(502, 'intent_execution_failed', 'Approved action failed to execute; the intent is marked failed.', false, 'fetch_latest');
      }
      intent.revision++;
      intent.status = 'succeeded';
    } else {
      intent.revision++;
      intent.status = 'cancelled';
    }
    intent.updated_at = now();

    for (const [nid, notif] of this.ports.store.notifications.entries()) {
      if (notif.owner_ref === owner && notif.action_intent_id === intent.resource_id) {
        this.ports.store.notifications.delete(nid);
      }
    }

    if (intent.goal_ref) {
      const goal = this.ports.getGoal(owner, intent.goal_ref);
      if (goal && goal.status === 'waiting_approval' && input.decision === 'approve') {
        goal.status = 'active';
        goal.revision++;
        goal.updated_at = now();
      }
    }

    this.ports.store.emit(
      'action_intent.updated',
      intent.resource_id,
      { intent_ref: intent.resource_id, owner_ref: owner, ...(intent.goal_ref ? { goal_ref: intent.goal_ref } : {}) },
      { status: intent.status, payload_digest: intent.payload_digest },
      intent.revision,
    );

    return { intent, snapshot: this.ports.snapshot(owner) };
  }

  mutateCommitmentLoop(
    owner: string,
    loopId: string,
    input: {
      action?: 'complete'|'reschedule'|'snooze'|'cancel'|'reconcile';
      expected_revision?: number;
      new_due_at?: string;
    },
    ifMatch?: string,
  ) {
    const loop = this.ports.store.commitments.get(loopId);
    if (!loop || loop.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'invalid_argument', 'CommitmentLoop not found.');
    }
    const expectedRevision = input.expected_revision ?? (ifMatch ? Number(ifMatch) : undefined);
    if (expectedRevision !== undefined && expectedRevision !== loop.revision) {
      throw new ControlPlaneApiError(
        409,
        'revision_conflict',
        'CommitmentLoop revision changed on another surface; refresh snapshot before retrying.',
        true,
        'fetch_latest_and_repreview',
      );
    }
    const action = input.action ?? 'complete';
    loop.revision++;
    loop.status =
      action === 'complete'
        ? 'completed'
        : action === 'cancel'
          ? 'cancelled'
          : action === 'reschedule' || action === 'snooze'
            ? 'rescheduled'
            : 'active';
    loop.next_action = action === 'complete' ? 'none' : 'inspect_goal';
    if (input.new_due_at) {
      loop.due_at = input.new_due_at;
    }
    if (action === 'complete') {
      loop.at_risk_reasons = [];
      for (const [nid, notif] of this.ports.store.notifications.entries()) {
        if (notif.owner_ref === owner && notif.commitment_loop_id === loop.loop_id) {
          this.ports.store.notifications.delete(nid);
        }
      }
    }
    loop.last_receipt_ref = id(`rcpt_loop_${action}`);
    loop.updated_at = now();

    this.ports.store.emit(
      'commitment_loop.updated',
      loop.loop_id,
      { loop_id: loop.loop_id, owner_ref: owner, ...(loop.goal_ref ? { goal_ref: loop.goal_ref } : {}) },
      { status: loop.status, revision: loop.revision },
      loop.revision,
    );
    return { loop, snapshot: this.ports.snapshot(owner) };
  }

  actOnNotification(
    owner: string,
    notificationId: string,
    input: { action_id?: string; expected_revision?: number },
    ifMatch?: string,
  ) {
    const notif = this.ports.store.notifications.get(notificationId);
    if (!notif || notif.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'invalid_argument', 'Notification not found.');
    }
    if (this.ports.store.killSwitches.notification) {
      throw new ControlPlaneApiError(503, 'policy_unavailable', 'Notification action kill-switch is active.');
    }
    const expectedRev = input.expected_revision ?? (ifMatch ? Number(ifMatch) : undefined);
    if (expectedRev !== undefined && expectedRev !== notif.revision) {
      throw new ControlPlaneApiError(
        409,
        'revision_conflict',
        'Notification was already handled on another device.',
        true,
        'refresh_snapshot',
      );
    }
    const actionSpec = notif.allowed_actions.find((a) => a.action_id === input.action_id);
    if (this.ports.store.deviceLocked.get(owner) && actionSpec && !actionSpec.lock_screen_safe) {
      throw new ControlPlaneApiError(423, 'device_locked', 'This notification action requires device unlock.');
    }
    if (notif.commitment_loop_id) {
      const loop = this.ports.store.commitments.get(notif.commitment_loop_id);
      if (loop && loop.owner_ref === owner) {
        loop.revision++;
        loop.status = actionSpec?.kind === 'reminder_complete' ? 'completed' : 'rescheduled';
        loop.updated_at = now();
      }
    }
    this.ports.store.notifications.delete(notificationId);
    this.ports.store.emit('notification.acted', notificationId, { owner_ref: owner }, { action_id: input.action_id });
    return { snapshot: this.ports.snapshot(owner) };
  }

  deleteTranscript(
    owner: string,
    transcriptId: string,
    input: { authentication?: { method?: string; proof_ref?: string } },
  ) {
    const transcript = this.ports.store.transcripts.get(transcriptId);
    if (!transcript || transcript.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'invalid_argument', 'Transcript not found.');
    }
    if (this.ports.store.deviceLocked.get(owner) || input.authentication?.method !== 'device_unlock') {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        'Destructive transcript deletion requires unlocked device authentication.',
        false,
        'unlock_device',
      );
    }
    const nowIso = now();
    transcript.title = '已永久删除的对话档案（Tombstone）';
    transcript.summary = '';
    transcript.redacted_preview = '';
    transcript.grounding_state = 'ungrounded';
    transcript.source_refs = [];
    transcript.receipt_refs = [];
    transcript.status = 'tombstoned';
    transcript.tombstone = {
      deleted_at: nowIso,
      reason_code: 'user_verified_privacy_purge',
      digest: `sha256:tombstone_${transcriptId}`,
    };

    const gOverview = this.ports.store.groundingOverview.get(owner);
    if (gOverview) {
      gOverview.active_source_count = Math.max(0, gOverview.active_source_count - 1);
      gOverview.filtered_invalid_count += 1;
      gOverview.note = `ContextPack 已绑定 ${gOverview.active_source_count} 条有效 Pinax 笔记来源；${gOverview.filtered_invalid_count} 条已删除转录的派生摘要已过滤。`;
    }

    this.ports.store.emit(
      'transcript.deleted',
      transcriptId,
      { transcript_id: transcriptId, owner_ref: owner },
      { status: 'tombstoned', digest: transcript.tombstone.digest },
    );
    return { snapshot: this.ports.snapshot(owner) };
  }
}
