import { runtimeGrantAction, standingGrantLedgers } from './grants.js';
import type { PaNativeHostCallbacks, PendingNativeToolCall } from '../runtime/pa-native.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { ACTIVE_RUN_STATUSES } from '../shared/run-queue.js';
import type { RuntimePermissionRequest } from '../runtime/registry.js';
import { runtimeToolRiskTier } from '../runtime/approval-bridge.js';
import type { PaNativeRuntime } from '../runtime/pa-native.js';
import type { HerdrCoreClient } from '../runtime/herdr-core.js';
import type { WorktreeManager } from '../runtime/worktree.js';
import type { TodoService } from '../todos.js';
import { describeTodoViewProposal } from '../todo-projects.js';
import {
  projectProposal,
  queryAuditEntries,
  validateProposalCreateInput,
  type AuditQuery,
  type ProposalDecisionKind,
  type ProposalRecord,
} from '../agents-audit.js';
import type { ModelGateway } from '../gateway/model-gateway.js';
import type { CredentialImports, CredentialImportInput } from '../gateway/credential-import.js';
import type { BriefService, ApprovalRequest } from '../brief/service.js';
import type { Brief } from '../brief/types.js';
import { bypassFor as briefBypassFor, requestBypass as requestBriefBypass, requestMerge as requestBriefMerge } from '../brief/merge.js';
import type { RunEventSpine } from '../spine/run-events.js';
import type { Goal } from '../goals/types.js';
import type { RunRole, Run, RunLink } from '../runs/types.js';
import type { Approval, ActionIntent } from './types.js';
import type { ChatEventType, ChatMessage, AgentTeam } from '../subagents/types.js';
import type { Store } from '../goals/store.js';

export interface ApprovalServicePorts extends Pick<ApprovalService, 'requestApproval' | 'projectBrief' | 'briefBypassFor' | 'sweepExpiredProposals'> {
  readonly assertWritable: () => void;
  readonly briefs: BriefService;
  readonly createGoal: (owner_ref: string, input: { title: string; success_criteria: string; check_every_minutes?: number }, idempotencyKey?: string) => Goal;
  readonly credentialImports: CredentialImports;
  readonly gateway: ModelGateway;
  readonly getGoal: (owner: string, ref: string) => Goal | undefined;
  readonly herdrCore: HerdrCoreClient;
  readonly listTeams: (owner: string) => AgentTeam[];
  readonly paNative: PaNativeRuntime;
  readonly postChatEvent: (owner: string, kind: 'bot' | 'team', ref: string, type: ChatEventType, body: string, refs?: Record<string, string>) => ChatMessage;
  readonly runEvents: RunEventSpine;
  readonly startRun: (owner: string, goal: Goal, role: RunRole, trigger: string, key: string, link?: RunLink) => Promise<Run>;
  readonly steerRun: (owner: string, runRef: string, input: { message: string }, key: string) => Promise<unknown>;
  readonly stopRun: (owner: string, runRef: string) => Promise<Run | undefined>;
  readonly store: Store;
  readonly todos: TodoService;
  readonly worktrees: WorktreeManager;
}

interface ApprovalServiceHooks {
  readonly beginExecution: (intent: ActionIntent) => number;
  readonly clearSettled: (key: string, owner: string, targetRef: string) => void;
  readonly emitIntentUpdated: (owner: string, intent: ActionIntent) => void;
}

export class ApprovalService {
  private readonly approvalHooks = new Map<string, { digest: string; revision?: number; onDecided: (decision: 'approved'|'denied', feedback?: string) => void }>();
  private pendingRuntimeApprovals = new Map<
    string,
    {
      resolve: (res: { decision: 'approved'|'denied'; optionId?: string; feedback?: string }) => void;
      owner: string;
      runRef: string;
      threadKey: string;
      allowOptionId?: string;
    }
  >();
  constructor(private readonly ports: ApprovalServicePorts, private readonly hooks: ApprovalServiceHooks) {}

  requestTier2ToolApproval({ owner, threadKey, botRef, toolId, summary, payloadDigest }: Parameters<PaNativeHostCallbacks['requestTier2ToolApproval']>[0]) {
    const ownerGoals = [...this.ports.store.goals.values()].filter((g) => g.owner_ref === owner && g.status !== 'completed' && g.status !== 'cancelled');
    const goal = ownerGoals[0] ?? this.ports.createGoal(owner, { title: `原生办公动作：${toolId}`, success_criteria: '用户核验对外动作回执后完成' });
    const runRef = id('run');
    const createdAt = now();
    const run: Run = {
      ref: runRef,
      owner_ref: owner,
      goal_ref: goal.ref,
      role: 'lead',
      status: 'waiting_approval',
      queue_state: 'claimed',
      trigger: 'chat_tool',
      session_authority: 'personal_assistant_api_session',
      idempotency_key: `native_tool_${runRef}`,
      summary: `等待批准 ${toolId}：${summary.slice(0, 100)}`,
      revision: 1,
      bot_ref: botRef,
      runtime_ref: 'rt_pa_native',
      spawned_by: 'control_plane',
      dispatched_by: { kind: 'bot', ref: botRef },
      created_at: createdAt,
      updated_at: createdAt,
    };
    this.ports.store.runs.set(runRef, run);
    const intentRef = id('pai');
    const intent: ActionIntent = {
      resource_id: intentRef,
      owner_ref: owner,
      assistant_session_id: `session_native_${botRef}`,
      goal_ref: goal.ref,
      revision: 1,
      status: 'awaiting_approval',
      origin: 'pa_native_tool',
      effect: toolId,
      explicitness: 'explicit',
      target_owner: toolId === 'calendar_invite' ? 'office.calendar' : toolId === 'document_writeback' ? 'office.docs' : 'office.im',
      risk_tier: 2,
      sensitivity: 'sensitive',
      payload_digest: payloadDigest,
      preview_title: summary.slice(0, 120),
      preview_summary: `原生 Pi 内核请求执行对外动作（${toolId}）：${summary}`,
      redacted_preview: '对外办公动作待确认（锁屏已隐藏详情）',
      required_authentication: 'device_unlock',
      approval_expires_at: new Date(Date.now() + 3600_000).toISOString(),
      grounding_state: 'grounded',
      source_refs: [],
      idempotency_key: `intent_${runRef}`,
      correlation_id: `corr_${runRef}`,
      created_at: createdAt,
      updated_at: createdAt,
    };
    this.ports.store.actionIntents.set(intentRef, intent);
    const approval = this.ports.requestApproval(owner, runRef, toolId)!;
    const [rawKind, ref = botRef] = threadKey.includes(':') ? threadKey.split(':', 2) : ['bot', botRef];
    const kind: 'bot'|'team' = rawKind === 'team' ? 'team' : 'bot';
    this.ports.postChatEvent(owner, kind, ref, 'approval_requested', `待你批准对外动作：${summary.slice(0, 80)}`, {
      approval_ref: approval.ref,
      run_ref: runRef,
      goal_ref: goal.ref,
      bot_ref: botRef,
    });
    return { approvalRef: approval.ref, runRef, intentRef, intentRevision: intent.revision };
  }

  completeApprovedToolAction(pending: PendingNativeToolCall) {
    const intent = this.ports.store.actionIntents.get(pending.intentRef);
    if (!intent || (intent.status !== 'awaiting_approval' && intent.status !== 'approved')) {
      throw new ControlPlaneApiError(409, 'resource_terminal', 'ActionIntent is no longer awaiting approval.');
    }
    if (intent.payload_digest !== pending.payloadDigest) {
      throw new ControlPlaneApiError(409, 'approval_digest_mismatch', 'ActionIntent payload_digest drifted before execution.');
    }
    // The `approved` intermediate state bumps revision once; that is expected, any other drift is not.
    if (intent.revision !== pending.intentRevision && !(intent.status === 'approved' && intent.revision === pending.intentRevision + 1)) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'ActionIntent revision drifted before execution.');
    }
    const receiptRef = intent.receipt_ref ?? id('rcpt_native');
    intent.status = 'succeeded';
    intent.receipt_ref = receiptRef;
    intent.revision += 1;
    intent.updated_at = now();
    const run = this.ports.store.runs.get(pending.runRef);
    if (run) {
      run.status = 'completed';
      run.queue_state = 'completed';
      run.summary = `已完成受控动作 ${pending.toolId}（回执 ${receiptRef}）；本次结束，目标仍待确认。`;
      run.revision += 1;
      run.updated_at = now();
      this.ports.store.emit(
        'run.status_changed',
        run.ref,
        { goal_ref: run.goal_ref, run_ref: run.ref, owner_ref: pending.owner },
        { status: run.status, summary: run.summary, receipt_ref: receiptRef },
        run.revision,
        'pa_native',
      );
    }
    return { receiptRef };
  }

  requestApproval(owner: string, runRef: string, subagentLabel?: string, kind?: Approval['kind']) {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) return undefined;
    const existing = [...this.ports.store.approvals.values()].find((a) => a.run_ref === runRef && a.status === 'pending');
    if (existing) return existing;
    const approval: Approval = {
      ref: id('approval'),
      owner_ref: owner,
      run_ref: runRef,
      ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
      ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      ...(subagentLabel ? { subagent_label: subagentLabel } : {}),
      ...(kind ? { kind } : {}),
      status: 'pending',
      revision: 1,
      created_at: now(),
      updated_at: now(),
    };
    this.ports.store.approvals.set(approval.ref, approval);
    run.status = 'waiting_approval';
    run.turn_seq = (run.turn_seq ?? 1) + 1;
    run.revision++;
    run.updated_at = now();
    // 新审批请求自动唤醒已 settled 的状态
    this.hooks.clearSettled(`run:${run.ref}`, owner, run.ref);
    this.ports.store.emit(
      'approval.created',
      approval.ref,
      {
        goal_ref: run.goal_ref,
        run_ref: run.ref,
        owner_ref: owner,
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      },
      {
        status: approval.status,
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
      },
      approval.revision,
    );
    // T3 Code 式 Subagent 审批冒泡到父会话与 Team 线程
    if (run.team_ref) {
      this.ports.postChatEvent(
        owner,
        'team',
        run.team_ref,
        'approval_requested',
        `子任务 ${subagentLabel ?? run.ref} 请求审批：${run.summary ?? run.role}（可在当前会话直接批准或带反馈拒绝）。`,
        {
          approval_ref: approval.ref,
          run_ref: run.ref,
          ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
          team_ref: run.team_ref,
          goal_ref: run.goal_ref,
        },
      );
    }
    return approval;
  }

  /** design §2.6：显式导入第三方凭据。只收 owner 粘贴的值，不扫描任何目录或钥匙串；写 Tier 2 Approval 与审计。 */
  requestCredentialImport(owner: string, input: CredentialImportInput) {
    this.ports.assertWritable();
    const item = this.ports.credentialImports.request(owner, input);
    const at = now();
    const approval: Approval = { ref: id('approval'), owner_ref: owner, run_ref: item.ref, subagent_label: 'credential_import', status: 'pending', revision: 1, created_at: at, updated_at: at };
    this.ports.store.approvals.set(approval.ref, approval);
    this.ports.credentialImports.attachApproval(item.ref, approval.ref);
    this.approvalHooks.set(approval.ref, {
      digest: item.payload_digest,
      onDecided: (decision) => {
        const decided = this.ports.credentialImports.decided(item.ref, decision);
        this.auditCredential(owner, decision === 'approved' ? 'credential.imported' : 'credential.import_denied', item.ref, { status: decided?.status ?? decision });
      },
    });
    this.ports.store.emit('approval.created', approval.ref, { owner_ref: owner }, { status: 'pending', kind: 'credential_import', risk_tier: 2, payload_digest: item.payload_digest }, approval.revision);
    this.auditCredential(owner, 'credential.import_requested', item.ref, { source: item.source, scope: item.scope, revoke_via: item.revoke_via, approval_ref: approval.ref });
    return { import: this.ports.credentialImports.get(owner, item.ref)!, approval: { ...approval, approval_ref: approval.ref, risk_tier: 2, payload_digest: item.payload_digest } };
  }

  revokeCredentialImport(owner: string, ref: string) {
    this.ports.assertWritable();
    const item = this.ports.credentialImports.revoke(owner, ref);
    if (!item) return undefined;
    if (item.approval_ref && this.approvalHooks.has(item.approval_ref)) {
      this.approvalHooks.delete(item.approval_ref);
      const approval = this.ports.store.approvals.get(item.approval_ref);
      if (approval?.status === 'pending') {
        approval.status = 'denied';
        approval.feedback = 'credential import revoked';
        approval.revision++;
        approval.updated_at = now();
      }
    }
    this.auditCredential(owner, 'credential.revoked', ref, { status: item.status });
    return item;
  }

  private auditCredential(owner: string, eventType: string, ref: string, detail: Record<string, unknown>) {
    this.ports.store.emit(eventType, ref, { owner_ref: owner }, { actor: { kind: 'user', label: '你' }, aggregate_kind: 'credential', summary: eventType, outcome: 'ok', detail });
  }

  // ---- assistant.brief.v1 (execution-spine W3) ----

  briefHost() {
    return {
      worktrees: this.ports.worktrees,
      runEvents: this.ports.runEvents,
      now,
      getRun: (ref: string) => this.ports.store.runs.get(ref),
      repoRoot: (ws: string) => this.ports.worktrees.repoRootFor(ws),
      resolveGoal: (owner: string, goalRef?: string, parentRunRef?: string, teamRef?: string) => {
        const ref = goalRef
          ?? (parentRunRef ? this.ports.store.runs.get(parentRunRef)?.goal_ref : undefined)
          ?? (teamRef ? this.ports.store.agentTeams.get(teamRef)?.goal_ref : undefined);
        if (!ref) throw new ControlPlaneApiError(400, 'brief_goal_required', 'A brief needs goal_ref, a parent_run_ref or a team with a goal.');
        if (!this.ports.getGoal(owner, ref)) throw new ControlPlaneApiError(404, 'not_found', 'Brief goal not found.');
        return ref;
      },
      autoApproveDispatch: (owner: string, brief: Brief) => {
        const team = brief.team_ref ? this.ports.store.agentTeams.get(brief.team_ref) : undefined;
        return Boolean(team && team.owner_ref === owner && team.policy.escalation !== 'ask_approval' && brief.front.approval_tier <= team.policy.approval_tier_ceiling);
      },
      openApproval: (owner: string, req: ApprovalRequest) => {
        const at = now();
        // run_ref points at the brief, not a Run: deciding a control-plane approval must never resume/fail a Run.
        const approval: Approval = {
          ref: id('approval'), owner_ref: owner, run_ref: req.subject_ref, subagent_label: req.kind, status: 'pending', revision: 1, created_at: at, updated_at: at,
        };
        this.ports.store.approvals.set(approval.ref, approval);
        this.approvalHooks.set(approval.ref, {
          digest: req.digest, ...(req.risk_tier === 2 ? { revision: req.revision } : {}),
          onDecided: (decision, feedback) => {
            this.ports.store.emit('approval.decided', approval.ref, { owner_ref: owner, brief_ref: req.subject_ref, ...(req.run_ref ? { run_ref: req.run_ref } : {}) }, {
              status: decision, kind: req.kind, ...(feedback?.trim() ? { feedback: feedback.trim() } : {}),
            }, approval.revision);
            req.onDecided(decision, feedback);
          },
        });
        this.ports.store.emit('approval.created', approval.ref, { owner_ref: owner, ...(req.run_ref ? { run_ref: req.run_ref } : {}) }, {
          status: 'pending', kind: req.kind, risk_tier: req.risk_tier, payload_digest: req.digest, intent_revision: req.revision, brief_ref: req.subject_ref,
        }, approval.revision);
        return approval.ref;
      },
      closeApproval: (approvalRef: string, reason: string) => {
        this.approvalHooks.delete(approvalRef);
        const approval = this.ports.store.approvals.get(approvalRef);
        if (approval?.status === 'pending') {
          approval.status = 'expired';
          approval.feedback = reason;
          approval.revision++;
          approval.updated_at = now();
        }
      },
      startRun: async (owner: string, brief: Brief, round: number, worktreeRef?: string, beforeAdmission?: (ref: string) => Promise<void>) => {
        const goal = this.ports.getGoal(owner, brief.goal_ref);
        if (!goal) throw new ControlPlaneApiError(404, 'not_found', 'Brief goal not found.');
        const bot = brief.front.bot_ref;
        const last = brief.receipts.at(-1);
        const failing = round > 1 && last ? last.checks.filter((c) => c.exit_code !== 0).map((c) => c.command) : [];
        const text = [`[brief ${brief.brief_ref}${round > 1 ? ` · fix round ${round}` : ''}] ${brief.title}`, brief.sections['目标'],
          ...(failing.length ? [`红灯：${failing.join('；')}`] : [])].join('\n');
        const run = await this.ports.startRun(owner, goal, 'implementer', 'brief', `${owner}:brief:${brief.brief_ref}:round:${round}`, {
          beforeAdmission, depth: brief.depth,
          spawned_by: 'brief',
          dispatched_by: bot ? { kind: 'bot', ref: bot } : { kind: 'user' },
          ...(bot ? { bot_ref: bot } : {}),
          ...(brief.parent_run_ref ? { parent_run_ref: brief.parent_run_ref } : {}),
          ...(brief.team_ref ? { team_ref: brief.team_ref } : {}),
          ...(brief.front.runtime_ref ? { runtime_ref: brief.front.runtime_ref } : {}),
          ...(worktreeRef ? { worktree_ref: worktreeRef, worktree_mode: brief.front.lease_mode } : {}),
          brief: text,
        });
        if (worktreeRef && brief.front.lease_mode === 'inherit_readonly') {
          const wt = this.ports.store.worktrees.get(worktreeRef);
          if (wt && !wt.readonly_run_refs.includes(run.ref)) wt.readonly_run_refs.push(run.ref);
        }
        return run.ref;
      },
      stopRun: async (owner: string, runRef: string) => {
        await this.ports.stopRun(owner, runRef);
      },
      reserveBudget: async (owner: string, runRef: string, botRef: string, minor: number, teamRef?: string) =>
        (await this.ports.gateway.reserveBudget(owner, runRef, botRef, minor, teamRef)).reservation_ref,
      releaseBudget: (ref: string, owner: string) => this.ports.gateway.releaseBudget(owner, ref),
      emit: (owner: string, eventType: string, brief: Brief, data: Record<string, unknown>) => {
        this.ports.store.emit(eventType, brief.brief_ref, {
          owner_ref: owner, brief_ref: brief.brief_ref, ...(brief.run_ref ? { run_ref: brief.run_ref } : {}), goal_ref: brief.goal_ref,
          ...(brief.team_ref ? { team_ref: brief.team_ref } : {}),
        }, { state: brief.state, ...data }, brief.revision);
      },
    };
  }

  submitBrief(owner: string, input: { markdown?: unknown; parent_run_ref?: string; team_ref?: string; goal_ref?: string }) {
    this.ports.assertWritable();
    return this.ports.projectBrief(this.ports.briefs.submit(owner, input.markdown, {
      ...(input.parent_run_ref ? { parent_run_ref: String(input.parent_run_ref) } : {}),
      ...(input.team_ref ? { team_ref: String(input.team_ref) } : {}),
      ...(input.goal_ref ? { goal_ref: String(input.goal_ref) } : {}),
    }));
  }

  getBrief(owner: string, ref: string) {
    return this.ports.projectBrief(this.ports.briefs.get(owner, ref));
  }

  listBriefs(owner: string) {
    return this.ports.briefs.list(owner).map((b) => this.ports.projectBrief(b, false));
  }

  /** Public brief view: no raw markdown (blob ref only); receipts, lease and gate state; `explain` lines for CLI. */
  projectBrief(brief: Brief, full = true) {
    const lease = brief.worktree_ref ? this.ports.store.worktrees.get(brief.worktree_ref) : undefined;
    const run = brief.run_ref ? this.ports.store.runs.get(brief.run_ref) : undefined;
    const next: Record<string, string> = {
      draft: '修改后重新提交（feedback 见 feedback 字段）', pending_approval: '等待派发审批（Tier 1）', approved: '等待租约与 Run 启动；409 时可 launch 重试',
      running: '执行器在租约 worktree 内工作', delivered: '控制面正在判定验收结果', accepted: '可以申请合并（Tier 2，--no-ff）',
      merged: '已合并，租约已清理', unknown: 'Receipt 缺失：需要 reconcile，不会自动重跑执行器', red: '验收红灯，正在开修复轮',
      needs_owner: '连续三轮红灯，需要你接手', rejected: '派发被拒绝', failed: '对账确认失败', cancelled: '已取消，租约与预算已释放',
    };
    const explain = [
      `${brief.brief_ref} · ${brief.title} · state=${brief.state} · rev ${brief.revision}`,
      `digest sha256:${brief.digest_sha256.slice(0, 12)} · checks ${brief.checks.length} · red ${brief.red_rounds}/3 · depth ${brief.depth}`,
      `branch ${brief.branch}${lease ? ` · lease ${lease.worktree_ref} (${lease.lease_status})` : ''}${run ? ` · run ${run.ref} (${run.status})` : ''}`,
      ...(brief.receipts.length ? [`last receipt ${brief.receipts.at(-1)!.receipt_ref}: ${brief.receipts.at(-1)!.all_green ? 'all green' : 'red'}`] : []),
      ...(brief.last_error ? [`last_error ${brief.last_error.code}: ${brief.last_error.message}`] : []),
      `next: ${next[brief.state] ?? '—'}`,
    ];
    const { sections, ...rest } = brief;
    return {
      ...rest,
      ...(full ? { sections } : {}),
      run_status: run?.status ?? null,
      worktree: lease ? this.ports.worktrees.projectLease(lease) : null,
      needs_you: brief.state === 'needs_owner' || brief.state === 'unknown' || brief.state === 'pending_approval' || brief.merge?.state === 'pending',
      explain,
    };
  }

  async launchBrief(owner: string, ref: string) {
    this.ports.assertWritable();
    return this.ports.projectBrief(await this.ports.briefs.launch(owner, ref));
  }

  async cancelBrief(owner: string, ref: string) {
    this.ports.assertWritable();
    return this.ports.projectBrief(await this.ports.briefs.cancel(owner, ref));
  }

  async reconcileBrief(owner: string, ref: string) {
    return this.ports.projectBrief(await this.ports.briefs.reconcile(owner, ref));
  }

  reportBrief(owner: string, ref: string, claims: unknown) {
    return this.ports.projectBrief(this.ports.briefs.recordClaims(owner, ref, Array.isArray(claims) ? claims : []));
  }

  requestBriefMerge(owner: string, ref: string) {
    this.ports.assertWritable();
    return this.ports.projectBrief(requestBriefMerge(this.ports.briefs, owner, ref));
  }

  requestBriefBypass(owner: string, ref: string, ttlS: unknown) {
    this.ports.assertWritable();
    return this.ports.projectBrief(requestBriefBypass(this.ports.briefs, owner, ref, ttlS));
  }

  /** Executor approval bridge hook (W4): true = waived under an active per-brief Bypass, audited. */
  /**
   * 执行器审批请求 → 控制面 Approval（execution-spine §4.4）。
   * 先查 brief bypass：同一 Bot 正在跑的 brief Run 若有未过期授权且风险 ≤ Tier 1，由控制面自动应答（审计 approval.bypassed）；
   * 否则落成 waiting_approval 的 Run + Approval 冒泡给用户，decline-with-feedback 由 decideApproval 转成 steer。
   */
  async bridgeRuntimePermission(
    spec: { runtime_ref: string; display_name: string },
    req: RuntimePermissionRequest,
  ): Promise<{ decision: 'approved'|'denied'; optionId?: string; feedback?: string }> {
    const [rawKind, ref = req.botRef ?? req.threadKey] = req.threadKey.includes(':')
      ? (req.threadKey.split(':', 2) as [string, string])
      : ['bot', req.botRef ?? req.threadKey];
    const kind: 'bot'|'team' = rawKind === 'team' ? 'team' : 'bot';
    const boundOwner = kind === 'team' ? this.ports.store.agentTeams.get(ref)?.owner_ref : this.ports.store.bots.get(ref)?.owner_ref;
    const ownerRef = req.owner ?? boundOwner ?? (process.env.PA_OWNER_REF ?? 'yeisme');
    const once = req.options.find(option => option.kind === 'allow_once');
    const action = runtimeGrantAction(req.toolName);
    const boundThread = boundOwner === ownerRef && (rawKind === 'team' || (rawKind === 'bot' && (!req.botRef || req.botRef === ref)));
    const ledger = standingGrantLedgers.get(this.ports);
    const grant = ledger && boundThread && action ? await ledger.consume(ownerRef, {
      subject_kind: kind, subject_ref: ref, ...action,
    }, !!once) : 'unmatched';
    const locked = ledger?.deviceLocked(ownerRef) || this.ports.store.deviceLocked.get(ownerRef);
    if (grant === 'allow' && !locked && once) return { decision: 'approved', optionId: once.optionId };
    const briefRun = !locked && grant === 'unmatched' && this.activeBriefRunFor(ownerRef, req.botRef, spec.runtime_ref);
    if (briefRun && this.ports.briefBypassFor(ownerRef, briefRun, runtimeToolRiskTier(req.toolName), req.toolName)) {
      const allow = once?.optionId ?? req.options.find(o => o.kind?.includes('allow'))?.optionId ?? req.options[0]?.optionId;
      return { decision: 'approved', ...(allow ? { optionId: allow } : {}) };
    }
    const effectiveBotRef = kind === 'bot' ? (req.botRef ?? ref) : req.botRef;
    const ownerGoals = [...this.ports.store.goals.values()].filter(
      (g) => g.owner_ref === ownerRef && g.status !== 'completed' && g.status !== 'cancelled',
    );
    const goal =
      ownerGoals[0] ??
      this.ports.createGoal(ownerRef, {
        title: `${spec.display_name} 运行时权限：${req.toolName}`,
        success_criteria: '用户明确确认目标已完成并提交完成证据',
      });
    const runRef = id('run');
    const createdAt = now();
    const run: Run = {
      ref: runRef,
      owner_ref: ownerRef,
      goal_ref: goal.ref,
      role: 'lead',
      status: 'waiting_approval',
      queue_state: 'claimed',
      trigger: 'chat_tool',
      session_authority: 'personal_assistant_api_session',
      idempotency_key: `acp_perm_${runRef}`,
      summary: `${spec.display_name} 请求权限（${req.toolName}）：${req.summary.slice(0, 100)}`,
      revision: 1,
      ...(kind === 'team' ? { team_ref: ref } : {}),
      ...(effectiveBotRef ? { bot_ref: effectiveBotRef } : {}),
      runtime_ref: spec.runtime_ref,
      spawned_by: 'control_plane',
      dispatched_by: kind === 'team' ? { kind: 'team', ref } : { kind: 'bot', ref: effectiveBotRef ?? ref },
      created_at: createdAt,
      updated_at: createdAt,
    };
    this.ports.store.runs.set(runRef, run);
    const approval = this.ports.requestApproval(ownerRef, runRef, req.toolName, 'runtime_permission')!;
    this.ports.postChatEvent(
      ownerRef,
      kind,
      ref,
      'approval_requested',
      `待你批准运行时权限（${req.toolName}）：${req.summary.slice(0, 80)}`,
      {
        approval_ref: approval.ref,
        run_ref: runRef,
        goal_ref: goal.ref,
        ...(kind === 'team' ? { team_ref: ref } : {}),
        ...(effectiveBotRef ? { bot_ref: effectiveBotRef } : {}),
      },
    );
    const allowOptionId =
      once?.optionId ?? req.options.find((o) => o.kind?.includes('allow'))?.optionId ?? req.options[0]?.optionId;
    return await new Promise<{ decision: 'approved'|'denied'; optionId?: string; feedback?: string }>((resolve) => {
      this.pendingRuntimeApprovals.set(approval.ref, {
        resolve,
        owner: ownerRef,
        runRef,
        threadKey: req.threadKey,
        allowOptionId,
      });
    });
  }

  /** 同一 Bot（或同一运行时）下正在跑的 brief Run，用于 bypass 判定 */
  private activeBriefRunFor(owner: string, botRef: string | undefined, runtimeRef: string): string | undefined {
    for (const b of this.ports.briefs.briefs.values()) {
      if (b.owner_ref !== owner || b.state !== 'running' || !b.run_ref) continue;
      const run = this.ports.store.runs.get(b.run_ref);
      if (!run || !ACTIVE_RUN_STATUSES.has(run.status)) continue;
      if ((botRef && run.bot_ref === botRef) || run.runtime_ref === runtimeRef) return run.ref;
    }
    return undefined;
  }

  briefBypassFor(owner: string, runRef: string, tier: number, tool: string): boolean {
    return briefBypassFor(this.ports.briefs, owner, runRef, tier, tool);
  }

  /** Current Tier 2 guard values + preview for a pending approval (undefined when it has no linked native intent). */
  approvalGuardPreview(owner: string, approvalRef: string) {
    const approval = this.ports.store.approvals.get(approvalRef);
    if (!approval || approval.owner_ref !== owner) return undefined;
    const pending = this.ports.paNative.getPendingApproval(approvalRef);
    const intent = pending ? this.ports.store.actionIntents.get(pending.intentRef) : undefined;
    if (!intent || intent.owner_ref !== owner) return undefined;
    return {
      intent_ref: intent.resource_id,
      payload_digest: intent.payload_digest,
      intent_revision: intent.revision,
      digest_short: intent.payload_digest.replace(/^sha256:/, '').slice(0, 8),
      risk_tier: intent.risk_tier,
      target: intent.target_owner,
      title: intent.preview_title,
    };
  }

  decideApproval(
    owner: string,
    approvalRef: string,
    decision: 'approved'|'denied',
    feedback?: string,
    guards?: { expected_digest?: string; expected_revision?: number; idempotencyKey?: string },
  ): Approval | undefined {
    const idemScope = guards?.idempotencyKey ? `${owner}:approval:${approvalRef}:${guards.idempotencyKey}` : undefined;
    const idemDigest = computeDigest(`${approvalRef}|${decision}|${feedback ?? ''}`);
    if (idemScope) {
      const prior = this.ports.store.mutationIdempotency.get(idemScope);
      if (prior) {
        if (prior.digest !== idemDigest) {
          throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different approval decision.');
        }
        return prior.result as Approval;
      }
    }
    const approval = this.ports.store.approvals.get(approvalRef);
    if (!approval || approval.owner_ref !== owner || approval.status !== 'pending') return undefined;
    if (decision === 'approved' && this.ports.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before approving actions.', false, 'unlock_device');
    }
    const hook = this.approvalHooks.get(approvalRef);
    if (hook && decision === 'approved' && guards?.expected_digest !== hook.digest) {
      throw new ControlPlaneApiError(409, 'approval_digest_mismatch', 'Tier 2 approval requires matching payload_digest.', false, 'refresh_preview');
    }
    if (hook && decision === 'approved' && hook.revision !== undefined && guards?.expected_revision !== hook.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Tier 2 approval requires matching expected_revision.', true, 'refresh_preview');
    }
    // Runtime permission resolvers are process-local. A persisted approval may
    // survive a restart, but approving it without the live waiter would only
    // create a UI success while no executor can receive the decision.
    const runtimeResolverMissing = approval.kind === 'runtime_permission' && !this.pendingRuntimeApprovals.has(approvalRef);
    const effectiveDecision = runtimeResolverMissing ? 'denied' as const : decision;
    const effectiveFeedback = runtimeResolverMissing ? 'restart_reconcile' : feedback;
    const pendingNative = this.ports.paNative.getPendingApproval(approvalRef);
    if (pendingNative && effectiveDecision === 'approved') {
      const linkedIntent = this.ports.store.actionIntents.get(pendingNative.intentRef);
      // `approved` means an interrupted attempt (resume at most once); `failed` is terminal, as in approveActionIntent.
      if (!linkedIntent || !['awaiting_approval', 'approved'].includes(linkedIntent.status)) {
        throw new ControlPlaneApiError(409, 'resource_terminal', 'Linked Tier 2 ActionIntent is no longer awaiting approval.');
      }
      if (!guards?.expected_digest || linkedIntent.payload_digest !== guards.expected_digest) {
        throw new ControlPlaneApiError(409, 'approval_digest_mismatch', 'Tier 2 approval requires matching payload_digest.', false, 'refresh_preview');
      }
      if (guards?.expected_revision === undefined || linkedIntent.revision !== guards.expected_revision) {
        throw new ControlPlaneApiError(409, 'revision_conflict', 'Tier 2 approval requires matching expected_revision.', true, 'refresh_preview');
      }
      // Persist the intermediate `approved` state (receipt minted once) before executing, so a crash/throw never leaves it half-done.
      if (linkedIntent.status !== 'approved') {
        linkedIntent.revision++;
        linkedIntent.status = 'approved';
      }
      linkedIntent.receipt_ref ??= id('rcpt_native');
      linkedIntent.approved_at ??= now();
      delete linkedIntent.execution_error_code;
      this.hooks.beginExecution(linkedIntent);
      linkedIntent.updated_at = now();
      this.hooks.emitIntentUpdated(owner, linkedIntent);
    }
    try {
      const decided = this.applyApprovalDecision(owner, approval, effectiveDecision, effectiveFeedback, pendingNative !== undefined);
      if (hook) {
        this.approvalHooks.delete(approvalRef);
        hook.onDecided(effectiveDecision, effectiveFeedback);
      }
      if (idemScope) {
        this.ports.store.mutationIdempotency.set(idemScope, { digest: idemDigest, result: structuredClone(decided) });
      }
      return decided;
    } catch (error) {
      // The native execution step runs before any approval/run mutation, so nothing needs rolling back; only the intent is marked failed.
      const linked = pendingNative ? this.ports.store.actionIntents.get(pendingNative.intentRef) : undefined;
      if (linked && linked.status === 'approved') {
        linked.revision++;
        linked.status = 'failed';
        linked.execution_error_code = error instanceof ControlPlaneApiError ? error.code : 'execution_failed';
        linked.updated_at = now();
        this.hooks.emitIntentUpdated(owner, linked);
      }
      throw error;
    }
  }

  cancelPendingRuntimeApprovals(
    owner: string,
    filter: { runRef?: string; threadKey?: string },
    reason: string,
  ): void {
    for (const [approvalRef, pending] of this.pendingRuntimeApprovals) {
      if (pending.owner !== owner) continue;
      if (filter.runRef && pending.runRef !== filter.runRef) continue;
      if (filter.threadKey && pending.threadKey !== filter.threadKey) continue;
      this.pendingRuntimeApprovals.delete(approvalRef);
      const approval = this.ports.store.approvals.get(approvalRef);
      if (approval && approval.status === 'pending') {
        approval.status = 'denied';
        approval.feedback = reason;
        approval.revision += 1;
        approval.updated_at = now();
      }
      pending.resolve({ decision: 'denied', feedback: reason });
    }
  }

  private applyApprovalDecision(owner: string, approval: Approval, decision: 'approved'|'denied', feedback: string | undefined, nativeGated: boolean): Approval {
    const approvalRef = approval.ref;
    const run = this.ports.store.runs.get(approval.run_ref);
    // Run the only step that can throw (native execution) BEFORE mutating approval/run or notifying anyone.
    let nativeHandled = false;
    if (run) nativeHandled = this.ports.paNative.onApprovalDecided(approvalRef, decision, typeof feedback === 'string' && feedback.trim() ? feedback.trim() : undefined).handled;
    approval.status = decision;
    const trimmedFeedback = typeof feedback === 'string' ? feedback.trim() : '';
    if (trimmedFeedback) approval.feedback = trimmedFeedback;
    approval.revision++;
    approval.updated_at = now();
    if (run) {
      if (decision === 'approved') {
        if (!(nativeGated && nativeHandled)) run.status = 'running';
        if (run.herdr_terminal_id && this.ports.herdrCore.isConnected()) {
          void this.ports.herdrCore.sendToTerminal(run.herdr_terminal_id, 'Approval granted. Continue.', { force: true });
        }
      } else if (trimmedFeedback && trimmedFeedback !== 'restart_reconcile') {
        // T3 Code 式 Decline-with-Feedback：拒绝审批但附带文本反馈时，将反馈注入原 Agent 并保持 running 继续修正
        run.status = 'running';
        run.turn_seq = (run.turn_seq ?? 1) + 1;
        run.summary = `已拒绝审批并转向修正：${trimmedFeedback.slice(0, 120)}`;
        if (run.herdr_terminal_id && this.ports.herdrCore.isConnected()) {
          void this.ports.herdrCore.sendToTerminal(run.herdr_terminal_id, `Approval declined. Feedback: ${trimmedFeedback}`, { force: true });
        }
        this.ports.store.emit(
          'run.steered',
          run.ref,
          {
            goal_ref: run.goal_ref,
            run_ref: run.ref,
            owner_ref: owner,
            ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
            ...(run.team_ref ? { team_ref: run.team_ref } : {}),
          },
          { message: trimmedFeedback, via: 'approval_decline_feedback', turn_seq: run.turn_seq },
          run.revision + 1,
        );
      } else {
        run.status = 'failed';
      }
      run.revision++;
      run.updated_at = now();
      this.ports.store.emit(
        'approval.decided',
        approval.ref,
        {
          goal_ref: run.goal_ref,
          run_ref: run.ref,
          owner_ref: owner,
          ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
          ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        },
        { status: decision, run_status: run.status, ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}) },
        approval.revision,
      );
    }
    const pendingRuntime = this.pendingRuntimeApprovals.get(approvalRef);
    if (pendingRuntime) {
      this.pendingRuntimeApprovals.delete(approvalRef);
      pendingRuntime.resolve({
        decision,
        ...(decision === 'approved' && pendingRuntime.allowOptionId ? { optionId: pendingRuntime.allowOptionId } : {}),
        ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
      });
    }
    return approval;
  }

  // ---- assistant.agents_audit.v1: Proposals & Audit ----

  sweepExpiredProposals(owner: string): void {
    const nowMs = Date.now();
    for (const p of this.ports.store.proposals.values()) {
      if (p.owner_ref !== owner || p.status !== 'pending' || !p.expires_at) continue;
      if (Date.parse(p.expires_at) <= nowMs) {
        p.status = 'expired';
        p.revision += 1;
        p.updated_at = now();
        this.ports.store.emit(
          'proposal.expired',
          p.proposal_ref,
          { owner_ref: owner, ...(p.run_ref ? { run_ref: p.run_ref } : {}), ...(p.team_ref ? { team_ref: p.team_ref } : {}) },
          { title: p.title, revision: p.revision },
          p.revision,
        );
      }
    }
  }

  createProposal(owner: string, rawInput: unknown, idempotencyKey?: string) {
    this.ports.assertWritable();
    const v = validateProposalCreateInput(rawInput);
    const scope = idempotencyKey ? `${owner}:proposal:create:${idempotencyKey}` : undefined;
    const digest = computeDigest(JSON.stringify(v));
    if (scope) {
      const prior = this.ports.store.mutationIdempotency.get(scope);
      if (prior) {
        if (prior.digest !== digest) {
          throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different proposal.');
        }
        return { proposal: projectProposal(prior.result as ProposalRecord), replayed: true };
      }
    }
    const ts = now();
    const proposalRef = v.proposal_ref ?? id('prop');
    if (this.ports.store.proposals.has(proposalRef)) {
      throw new ControlPlaneApiError(409, 'idempotency_conflict', `Proposal ${proposalRef} already exists.`);
    }
    const record: ProposalRecord = {
      ...v,
      proposal_ref: proposalRef,
      owner_ref: owner,
      status: 'pending',
      revision: 1,
      created_at: ts,
      updated_at: ts,
    };
    this.ports.store.proposals.set(record.proposal_ref, record);
    if (scope) {
      this.ports.store.mutationIdempotency.set(scope, { digest, result: record });
    }
    this.ports.store.emit(
      'proposal.created',
      record.proposal_ref,
      {
        owner_ref: owner,
        ...(record.run_ref ? { run_ref: record.run_ref } : {}),
        ...(record.bot_ref ? { bot_ref: record.bot_ref } : {}),
        ...(record.team_ref ? { team_ref: record.team_ref } : {}),
      },
      {
        title: record.title,
        options: record.options.length,
        external_writes: record.options.reduce((n, o) => n + o.impact.external_writes.length, 0),
      },
      record.revision,
    );
    const teamRef = record.team_ref ?? (record.run_ref ? this.ports.store.runs.get(record.run_ref)?.team_ref : undefined);
    if (teamRef && this.ports.store.agentTeams.get(teamRef)?.owner_ref === owner) {
      this.ports.postChatEvent(owner, 'team', teamRef, 'approval_requested', `有一个方案等你决定：「${record.title}」`, {
        proposal_ref: record.proposal_ref,
        ...(record.run_ref ? { run_ref: record.run_ref } : {}),
        team_ref: teamRef,
      });
    }
    return { proposal: projectProposal(record), replayed: false };
  }

  listProposals(owner: string, status?: string) {
    this.ports.sweepExpiredProposals(owner);
    return [...this.ports.store.proposals.values()]
      .filter((p) => p.owner_ref === owner)
      .filter((p) => !status || p.status === status)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(projectProposal);
  }

  async decideProposal(
    owner: string,
    proposalRef: string,
    input: { kind?: string; option_id?: string; reason?: string },
    idempotencyKey?: string,
    ifMatch?: string,
  ) {
    this.ports.sweepExpiredProposals(owner);
    if (!idempotencyKey || !idempotencyKey.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Deciding a proposal requires an Idempotency-Key.');
    }
    const kind = input.kind as ProposalDecisionKind | undefined;
    const reasonTrim = typeof input.reason === 'string' ? input.reason.trim() : undefined;
    const scope = `${owner}:proposal:decide:${proposalRef}:${idempotencyKey}`;
    const digest = computeDigest(JSON.stringify([proposalRef, kind ?? '', input.option_id ?? '', reasonTrim ?? '']));
    const prior = this.ports.store.mutationIdempotency.get(scope);
    if (prior) {
      if (prior.digest !== digest) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different proposal decision.');
      }
      return { proposal: projectProposal(prior.result as ProposalRecord), replayed: true };
    }

    const record = this.ports.store.proposals.get(proposalRef);
    if (!record || record.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Proposal not found.');
    }
    if (record.status === 'reconcile_required') {
      throw new ControlPlaneApiError(409, 'reconcile_required', 'Proposal state is unknown; reconcile first.', false, 'reconcile');
    }
    if (record.status !== 'pending') {
      throw new ControlPlaneApiError(409, 'invalid_transition', `Proposal is already ${record.status}.`);
    }
    if (ifMatch === undefined || ifMatch.trim() === '' || Number(ifMatch) !== record.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Proposal changed since you loaded it.', true, 'fetch_latest_and_repreview');
    }
    if (kind !== 'accept' && kind !== 'reject' && kind !== 'request_revision') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Decision kind must be accept, reject, or request_revision.');
    }
    if (kind === 'accept' && (!input.option_id || !record.options.some((o) => o.option_id === input.option_id))) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'option_id must match one of the proposal options.');
    }
    if ((kind === 'reject' || kind === 'request_revision') && !reasonTrim) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'A reason is required to reject or request revision.');
    }
    if (reasonTrim && [...reasonTrim].length > 1000) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Reason must be <= 1000 characters.');
    }
    this.ports.assertWritable();

    const ts = now();
    record.status = kind === 'accept' ? 'accepted' : kind === 'reject' ? 'rejected' : 'revision_requested';
    record.decision = {
      kind,
      ...(kind === 'accept' ? { option_id: input.option_id } : {}),
      ...(reasonTrim ? { reason: reasonTrim } : {}),
      decided_by: owner,
      decided_at: ts,
    };
    record.revision += 1;
    record.updated_at = ts;

    const chosenOption = kind === 'accept' ? record.options.find((o) => o.option_id === input.option_id) : undefined;
    const summaryLabel =
      kind === 'accept'
        ? `采纳「${chosenOption?.label ?? input.option_id}」`
        : kind === 'reject'
          ? '驳回'
          : '要求修改';

    this.ports.store.emit(
      'proposal.decided',
      record.proposal_ref,
      {
        owner_ref: owner,
        ...(record.run_ref ? { run_ref: record.run_ref } : {}),
        ...(record.bot_ref ? { bot_ref: record.bot_ref } : {}),
        ...(record.team_ref ? { team_ref: record.team_ref } : {}),
      },
      {
        summary: `${summaryLabel}：${record.title}`,
        decision: kind,
        ...(chosenOption ? { option_id: chosenOption.option_id } : {}),
        ...(reasonTrim ? { reason: reasonTrim } : {}),
        revision: record.revision,
      },
      record.revision,
    );

    if (record.run_ref) {
      const targetRun = this.ports.store.runs.get(record.run_ref);
      if (targetRun && targetRun.owner_ref === owner && ACTIVE_RUN_STATUSES.has(targetRun.status)) {
        const steerText =
          kind === 'accept'
            ? `用户采纳了方案：${chosenOption?.label ?? input.option_id}`
            : kind === 'reject'
              ? `用户驳回了方案「${record.title}」：${reasonTrim}`
              : `用户要求修改方案「${record.title}」：${reasonTrim}`;
        const prevStatus = targetRun.status;
        try {
          await this.ports.steerRun(owner, targetRun.ref, { message: steerText }, `prop:${record.proposal_ref}:r${record.revision}`);
          // Keep original active status (e.g. waiting_approval) unchanged when proposal decision does not alter run lifecycle
          if (prevStatus !== targetRun.status && prevStatus === 'waiting_approval') {
            targetRun.status = prevStatus;
          }
        } catch {
          // Non-fatal if terminal delivery fails; proposal decision remains recorded
        }
      }
    }

    const storedSnapshot = structuredClone(record);
    this.ports.store.mutationIdempotency.set(scope, { digest, result: storedSnapshot });
    return { proposal: projectProposal(record), replayed: false };
  }

  queryAudit(owner: string, query: AuditQuery) {
    const ownedGoalRefs = new Set([...this.ports.store.goals.values()].filter((g) => g.owner_ref === owner).map((g) => g.ref));
    const locked = this.ports.store.deviceLocked.get(owner) ?? false;
    return queryAuditEntries(this.ports.store.events, owner, ownedGoalRefs, query, locked);
  }

  describeTodoView(owner: string, text: string) {
    const bots = [...this.ports.store.bots.values()]
      .filter((b) => b.owner_ref === owner)
      .map((b) => ({ key: `bot:${b.bot_ref}`, name: b.display_name }));
    const teams = this.ports.listTeams(owner).map((t) => ({ key: `team:${t.team_ref}`, name: t.display_name }));
    const projects = this.ports.todos.listProjects(owner).map((p) => ({ ref: p.project_ref, name: p.name }));
    const tagSet = new Set<string>();
    for (const todo of this.ports.todos.list(owner)) {
      for (const tag of todo.tags) tagSet.add(tag);
    }
    return describeTodoViewProposal(text, {
      assignees: [...bots, ...teams],
      projects,
      tags: [...tagSet],
    });
  }

  dispose() {
    const ledger = standingGrantLedgers.get(this.ports);
    void ledger?.close?.();
    for (const [approvalRef, pending] of this.pendingRuntimeApprovals) {
      this.pendingRuntimeApprovals.delete(approvalRef);
      pending.resolve({ decision: 'denied', feedback: 'control_plane_disposed' });
    }
  }
}
