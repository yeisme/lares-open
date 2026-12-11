import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { ControlPlaneApiError } from '../errors.js';
import { stripSecretText } from '../import/secrets.js';
import type { RunEventSpine } from '../spine/run-events.js';
import type { WorktreeManager } from '../runtime/worktree.js';
import { runCheck } from './checks.js';
import { parseBrief } from './contract.js';
import {
  EXECUTION_RECEIPT_SCHEMA, MAX_RED_ROUNDS, TERMINAL_BRIEF_STATES,
  type Brief, type BriefState, type ExecutionReceipt, type ReceiptCheck,
} from './types.js';

export type BriefRunView = { ref: string; owner_ref: string; status: string; depth?: number; goal_ref: string; worktree_ref?: string; team_ref?: string };
export type ApprovalRequest = {
  subject_ref: string; kind: 'brief_dispatch' | 'brief_merge' | 'brief_bypass'; risk_tier: 1 | 2;
  digest: string; revision: number; run_ref?: string; onDecided: (decision: 'approved' | 'denied', feedback?: string) => void;
};

/** What the brief service needs from the control plane; core.ts supplies it. */
export type BriefHost = {
  worktrees: WorktreeManager;
  runEvents: RunEventSpine;
  getRun(ref: string): BriefRunView | undefined;
  resolveGoal(owner: string, goalRef: string | undefined, parentRunRef: string | undefined, teamRef: string | undefined): string;
  openApproval(owner: string, req: ApprovalRequest): string;
  closeApproval(approvalRef: string, reason: string): void;
  /** Start the Run for a round; the lease is already held with `writerRef` as placeholder writer. */
  startRun(owner: string, brief: Brief, round: number, worktreeRef: string | undefined, beforeAdmission?: (ref: string) => Promise<void>): Promise<string>;
  stopRun(owner: string, runRef: string): Promise<void>;
  reserveBudget(owner: string, runRef: string, botRef: string, minor: number, teamRef?: string): string | undefined | Promise<string | undefined>;
  releaseBudget(reservationRef: string, owner: string): void;
  emit(owner: string, eventType: string, brief: Brief, data: Record<string, unknown>): void;
  autoApproveDispatch(owner: string, brief: Brief): boolean;
  repoRoot(workspaceRef: string): string | undefined;
  now(): string;
};

const ACTIVE_RUN = new Set(['accepted', 'running', 'waiting_approval']);
export const MAX_BRIEF_DEPTH = 2;

export class BriefService {
  private readonly handledRuns = new Set<string>();
  private readonly pending = new Set<Promise<unknown>>();

  constructor(readonly host: BriefHost, readonly briefs: Map<string, Brief> = new Map()) {}

  /** Wait for async launches / receipt collection kicked off by approvals and Run transitions. */
  async settle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p)).catch(() => undefined);
    return p;
  }

  get(owner: string, ref: string): Brief {
    const b = this.briefs.get(ref);
    if (!b || b.owner_ref !== owner) throw new ControlPlaneApiError(404, 'brief_not_found', 'Brief not found.');
    return b;
  }

  list(owner: string): Brief[] {
    return [...this.briefs.values()].filter((b) => b.owner_ref === owner).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  byRun(runRef: string): Brief | undefined {
    for (const b of this.briefs.values()) if (b.run_ref === runRef) return b;
    return undefined;
  }

  transition(brief: Brief, to: BriefState, reason?: string) {
    const from = brief.state;
    brief.state = to;
    brief.revision += 1;
    brief.updated_at = this.host.now();
    brief.history.push({ state: to, at: brief.updated_at, ...(reason ? { reason } : {}) });
    this.host.emit(brief.owner_ref, 'brief.state_changed', brief, { from, to, ...(reason ? { reason } : {}) });
  }

  private fail(brief: Brief, code: string, message: string) {
    brief.last_error = { code, message };
  }

  submit(owner: string, markdown: unknown, opts: { parent_run_ref?: string; team_ref?: string; goal_ref?: string } = {}): Brief {
    const parsed = parseBrief(markdown);
    const prior = parsed.front.brief_ref ? this.briefs.get(parsed.front.brief_ref) : undefined;
    if (parsed.front.brief_ref && (!prior || prior.owner_ref !== owner)) throw new ControlPlaneApiError(404, 'brief_not_found', 'brief_ref in front matter is not a known brief.');
    if (prior && prior.state !== 'draft') throw new ControlPlaneApiError(409, 'brief_not_draft', `Only a draft brief can be revised (state=${prior.state}).`);
    const parentRef = opts.parent_run_ref ?? prior?.parent_run_ref;
    const parent = parentRef ? this.host.getRun(parentRef) : undefined;
    if (parentRef && (!parent || parent.owner_ref !== owner)) throw new ControlPlaneApiError(404, 'not_found', 'Parent run not found.');
    const depth = parent ? (parent.depth ?? 0) + 1 : 1;
    if (depth > MAX_BRIEF_DEPTH) throw new ControlPlaneApiError(409, 'subagent_depth_exceeded', `Brief Run depth ${depth} exceeds limit ${MAX_BRIEF_DEPTH}.`);
    if (parsed.front.lease_mode === 'inherit_readonly' && !parent?.worktree_ref) {
      throw new ControlPlaneApiError(400, 'brief_lease_mode_invalid', 'inherit_readonly briefs need a parent_run_ref that holds a worktree.');
    }
    const teamRef = opts.team_ref ?? prior?.team_ref ?? parent?.team_ref;
    const goalRef = this.host.resolveGoal(owner, opts.goal_ref ?? parsed.front.goal_ref ?? prior?.goal_ref, parentRef, teamRef);
    const at = this.host.now();
    const ref = prior?.brief_ref ?? `brf_${randomBytes(6).toString('hex')}`;
    const repo = parsed.front.repo;
    const brief: Brief = prior ?? {
      schema: 'assistant.brief.v1', brief_ref: ref, owner_ref: owner, state: 'draft', revision: 0,
      title: '', front: parsed.front, sections: parsed.sections, file_globs: [], checks: [], digest_sha256: '', markdown_ref: '',
      goal_ref: goalRef, depth, branch: `lares/${ref}`,
      workspace_ref: repo ? (repo.startsWith('ws_') ? repo : `ws_${repo}`) : 'ws_personal_assistant',
      run_refs: [], red_rounds: 0, receipts: [], executor_claims: {}, history: [{ state: 'draft', at }], created_at: at, updated_at: at,
    };
    Object.assign(brief, {
      title: parsed.front.title, front: { ...parsed.front, brief_ref: ref }, sections: parsed.sections, file_globs: parsed.file_globs,
      checks: parsed.checks, digest_sha256: parsed.digest_sha256, goal_ref: goalRef, depth,
      ...(parentRef ? { parent_run_ref: parentRef } : {}), ...(teamRef ? { team_ref: teamRef } : {}),
      ...(parsed.front.lease_mode === 'inherit_readonly' ? { worktree_ref: parent!.worktree_ref } : {}),
      markdown_ref: this.host.runEvents.putBlob(owner, ref, { kind: 'brief_markdown', markdown: String(markdown) }),
    });
    delete brief.feedback;
    delete brief.last_error;
    this.briefs.set(ref, brief);
    this.host.emit(owner, prior ? 'brief.revised' : 'brief.submitted', brief, { digest_sha256: brief.digest_sha256, checks: brief.checks.length });
    this.openDispatch(owner, brief);
    return brief;
  }

  private openDispatch(owner: string, brief: Brief) {
    const digest = `sha256:${brief.digest_sha256}`;
    this.transition(brief, 'pending_approval');
    if (this.host.autoApproveDispatch(owner, brief)) {
      brief.dispatch = { approval_ref: 'policy:auto', payload_digest: digest, intent_revision: brief.revision, state: 'approved' };
      this.onDispatchDecided(owner, brief.brief_ref, 'approved');
      return;
    }
    const approvalRef = this.host.openApproval(owner, {
      subject_ref: brief.brief_ref, kind: 'brief_dispatch', risk_tier: 1, digest, revision: brief.revision,
      ...(brief.parent_run_ref ? { run_ref: brief.parent_run_ref } : {}),
      onDecided: (decision, feedback) => this.onDispatchDecided(owner, brief.brief_ref, decision, feedback),
    });
    brief.dispatch = { approval_ref: approvalRef, payload_digest: digest, intent_revision: brief.revision, state: 'pending' };
  }

  private onDispatchDecided(owner: string, ref: string, decision: 'approved' | 'denied', feedback?: string) {
    const brief = this.briefs.get(ref);
    if (!brief || brief.state !== 'pending_approval') return;
    if (brief.dispatch) brief.dispatch.state = decision;
    if (decision === 'denied') {
      if (feedback?.trim()) {
        brief.feedback = feedback.trim().slice(0, 2000);
        this.transition(brief, 'draft', 'denied_with_feedback');
      } else this.transition(brief, 'rejected', 'dispatch_denied');
      return;
    }
    this.transition(brief, 'approved');
    this.track(this.launch(owner, ref)).catch(() => undefined);
  }

  /** approved → running (round 1). Also the explicit retry path after a 409 lease conflict. */
  async launch(owner: string, ref: string): Promise<Brief> {
    const brief = this.get(owner, ref);
    if (brief.state === 'running') return brief;
    if (brief.state !== 'approved') throw new ControlPlaneApiError(409, 'brief_not_approved', `Brief is ${brief.state}; it needs an approved dispatch.`);
    try {
      await this.startRound(owner, brief, 1);
    } catch (err) {
      const e = err as ControlPlaneApiError;
      this.fail(brief, e.code ?? 'launch_failed', e.message ?? String(err));
      throw err;
    }
    return brief;
  }

  private async startRound(owner: string, brief: Brief, round: number) {
    const isolated = brief.front.lease_mode === 'isolated_worktree';
    const placeholder = `run_brf_${randomBytes(6).toString('hex')}`;
    if (isolated) {
      const lease = this.host.worktrees.acquireWorktree(owner, {
        workspace_ref: brief.workspace_ref, branch: brief.branch, base_branch: brief.front.base, writer_run_ref: placeholder,
        ...(brief.team_ref ? { team_ref: brief.team_ref } : {}),
      });
      brief.worktree_ref = lease.worktree_ref;
    }
    let runRef: string;
    try {
      const minor = brief.front.budget_minor;
      const beforeAdmission = round === 1 && minor ? async (ref: string) => {
        if (brief.budget_reservation_ref) throw new ControlPlaneApiError(409, 'reconcile_required', 'Verify the previous run admission before retrying.');
        const hold = await this.host.reserveBudget(owner, ref, brief.front.bot_ref ?? 'brief', minor, brief.team_ref);
        if (!hold) throw new ControlPlaneApiError(402, 'budget_exceeded', 'Model budget cannot cover this brief.', false, 'ask_owner');
        brief.budget_reservation_ref = hold;
      } : undefined;
      runRef = await this.host.startRun(owner, brief, round, brief.worktree_ref, beforeAdmission);
    } catch (err) {
      if (isolated && brief.worktree_ref) this.host.worktrees.releaseWorktree(owner, brief.worktree_ref, { force: true, run_ref: placeholder });
      throw err;
    }
    if (isolated && brief.worktree_ref) {
      const lease = this.host.worktrees.leases.get(brief.worktree_ref);
      if (lease) lease.active_writer_run_ref = runRef;
    }
    brief.run_ref = runRef;
    brief.run_refs.push(runRef);
    delete brief.last_error;
    this.transition(brief, 'running', round > 1 ? `fix_round_${round}` : undefined);
  }

  /** Run status changed: completed → receipt, failed → red, unknown → unknown, cancelled → cancelled. */
  onRunStatus(runRef: string) {
    const brief = this.byRun(runRef);
    const run = this.host.getRun(runRef);
    if (!brief || !run || brief.state !== 'running' || ACTIVE_RUN.has(run.status) || this.handledRuns.has(runRef)) return;
    this.handledRuns.add(runRef);
    const owner = brief.owner_ref;
    if (run.status === 'completed') {
      this.track(this.collectReceipt(owner, brief, runRef)).catch(() => undefined);
    } else if (run.status === 'failed' || run.status === 'permission_denied') {
      this.track(this.red(owner, brief, `run_${run.status}`)).catch(() => undefined);
    } else if (run.status === 'cancelled') {
      this.finish(owner, brief, 'cancelled', 'run_cancelled');
    } else {
      this.fail(brief, 'run_unknown', `Run ended in ${run.status}; reconcile before trusting the outcome.`);
      this.transition(brief, 'unknown', `run_${run.status}`);
    }
  }

  recordClaims(owner: string, ref: string, claims: { command?: unknown; exit_code?: unknown }[]) {
    const brief = this.get(owner, ref);
    for (const c of claims.slice(0, 20)) {
      if (typeof c.command === 'string' && Number.isInteger(c.exit_code)) brief.executor_claims[c.command.trim()] = Number(c.exit_code);
    }
    return brief;
  }

  /** Re-run every acceptance command in the lease worktree; the measured exit codes decide. */
  async collectReceipt(owner: string, brief: Brief, runRef: string): Promise<void> {
    const lease = brief.worktree_ref ? this.host.worktrees.leases.get(brief.worktree_ref) : undefined;
    if (!lease?.local_dir || !existsSync(lease.local_dir)) {
      this.fail(brief, 'receipt_missing', 'Lease worktree is not available on this host; acceptance could not be re-run.');
      this.transition(brief, 'unknown', 'receipt_missing');
      return;
    }
    const spine = this.host.runEvents;
    const redact = (s: string) => stripSecretText(s.split(lease.local_dir!).join('$WT')).text;
    const checks: ReceiptCheck[] = [];
    for (const cmd of brief.checks) {
      const started = new Date().toISOString();
      const r = await runCheck(cmd, lease.local_dir);
      if (r.timed_out) {
        this.fail(brief, 'check_timeout', `Acceptance command timed out: ${cmd.command}`);
        this.transition(brief, 'unknown', 'check_timeout');
        return;
      }
      const stdout_ref = spine.putBlob(owner, runRef, { stream: 'stdout', command: cmd.command, text: redact(r.stdout) });
      const stderr_ref = spine.putBlob(owner, runRef, { stream: 'stderr', command: cmd.command, text: redact(r.stderr) });
      spine.record(owner, {
        run_id: runRef, kind: 'command.exec', source: 'native', actor: { kind: 'runtime', ref: 'control_plane' }, tool: 'acceptance',
        target: cmd.command, cwd: '$WT', started_at: started, ended_at: new Date().toISOString(), status: r.exit_code === 0 ? 'ok' : 'error',
        source_call_id: `acc:${brief.brief_ref}:${brief.red_rounds + 1}:${cmd.command}`,
      });
      const claimed = brief.executor_claims[cmd.command];
      checks.push({
        command: cmd.command, exit_code: r.exit_code, duration_ms: r.duration_ms, stdout_ref, stderr_ref, ran_by: 'control_plane', cwd: '$WT',
        ...(claimed !== undefined ? { executor_claimed_exit_code: claimed } : {}),
      });
    }
    const chk = this.host.worktrees.createCheckpoint(owner, runRef, lease.worktree_ref, { label: `brief ${brief.brief_ref} round ${brief.red_rounds + 1}` });
    const receipt: ExecutionReceipt = {
      schema: EXECUTION_RECEIPT_SCHEMA, receipt_ref: `rcp_${randomBytes(8).toString('hex')}`, run_ref: runRef, brief_ref: brief.brief_ref,
      round: brief.red_rounds + 1, checks, all_green: checks.every((c) => c.exit_code === 0), checkpoint_ref: chk.git_ref,
      diff_stats: { files: chk.diff_summary.changed_files.length, added: chk.diff_summary.insertions, removed: chk.diff_summary.deletions },
      created_at: this.host.now(),
    };
    brief.receipts.push(receipt);
    this.host.emit(owner, 'brief.receipt_recorded', brief, { receipt_ref: receipt.receipt_ref, all_green: receipt.all_green, round: receipt.round });
    this.transition(brief, 'delivered');
    if (receipt.all_green) this.transition(brief, 'accepted');
    else await this.red(owner, brief, 'acceptance_red');
  }

  private async red(owner: string, brief: Brief, reason: string) {
    brief.red_rounds += 1;
    this.transition(brief, 'red', reason);
    if (brief.red_rounds >= MAX_RED_ROUNDS) {
      this.transition(brief, 'needs_owner', `red_x${brief.red_rounds}`);
      this.host.emit(owner, 'brief.needs_owner', brief, { red_rounds: brief.red_rounds, attention: 'needs_you' });
      return;
    }
    try {
      await this.startRound(owner, brief, brief.red_rounds + 1);
    } catch (err) {
      const e = err as ControlPlaneApiError;
      this.fail(brief, e.code ?? 'fix_round_failed', e.message ?? String(err));
    }
  }

  /** unknown → delivered | failed. Never re-runs the executor; only re-reads the Run and re-runs acceptance. */
  async reconcile(owner: string, ref: string): Promise<Brief> {
    const brief = this.get(owner, ref);
    if (brief.state !== 'unknown') return brief;
    const run = brief.run_ref ? this.host.getRun(brief.run_ref) : undefined;
    if (run && ACTIVE_RUN.has(run.status)) return brief;
    if (run?.status === 'completed') {
      this.transition(brief, 'running', 'reconcile');
      await this.collectReceipt(owner, brief, run.ref);
      return brief;
    }
    this.finish(owner, brief, 'failed', `reconcile_${run?.status ?? 'run_missing'}`);
    return brief;
  }

  async cancel(owner: string, ref: string, reason = 'owner_cancelled'): Promise<Brief> {
    const brief = this.get(owner, ref);
    if (TERMINAL_BRIEF_STATES.has(brief.state)) return brief;
    const run = brief.run_ref ? this.host.getRun(brief.run_ref) : undefined;
    if (run && ACTIVE_RUN.has(run.status)) {
      this.handledRuns.add(run.ref);
      await this.host.stopRun(owner, run.ref);
    }
    this.finish(owner, brief, 'cancelled', reason);
    return brief;
  }

  /** Terminal exit: release the lease writer, the budget reservation and any open approvals. */
  finish(owner: string, brief: Brief, to: BriefState, reason: string) {
    for (const slot of [brief.dispatch, brief.merge, brief.bypass]) {
      if (slot?.state === 'pending') {
        slot.state = 'cancelled';
        this.host.closeApproval(slot.approval_ref, reason);
      }
    }
    if (brief.front.lease_mode === 'isolated_worktree' && brief.worktree_ref && this.host.worktrees.leases.get(brief.worktree_ref)?.lease_status !== 'pruned' && this.host.worktrees.leases.has(brief.worktree_ref)) {
      try { this.host.worktrees.releaseWorktree(owner, brief.worktree_ref, { force: true }); } catch { /* already pruned */ }
    }
    if (brief.budget_reservation_ref) this.host.releaseBudget(brief.budget_reservation_ref, owner);
    this.transition(brief, to, reason);
  }

  digestOf(parts: unknown[]): string {
    return `sha256:${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;
  }
}
