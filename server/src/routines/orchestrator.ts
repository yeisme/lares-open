import { triggerDispatcherFor } from '../events/dispatcher.js';
import { and, eq } from 'drizzle-orm';
import type { AgentTeam, ControlPlane, Event, Run, RunRole } from '../core.js';
import type { WorktreeMode } from '../runtime/worktree.js';
import type { AssistantDb } from '../db/client.js';
import { ensureRoutineTables } from '../db/migrate.js';
import { assistantStagedRuns } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { MAX_SUBAGENT_DEPTH, MAX_SUBAGENT_DEPTH_CEILING } from '../teams/constants.js';
import { teamsFor } from '../teams/service.js';
import { TEAM_PLAYBOOKS, type PlaybookRole, type TeamPlaybook, type TeamPlaybookStage } from '../team-playbooks.js';
import { budgetsFor } from './budgets.js';
import { routinesEnabled } from './service.js';
import {
  STAGED_RUN_SCHEMA,
  type StagedRun,
  type StagedRunRecord,
  type StagedRunStage,
  type StagedRunState,
} from './types.js';

/**
 * Staged playbook orchestrator (lares.staged_run.v1).
 *
 * `dispatchToTeam({staged:true})` creates a StagedRun whose stage 1 is the lead run. Every later transition is derived
 * from the *runs' own statuses* (event-driven + a scheduler sweep), so it is idempotent and restart-safe:
 *  - completed  -> stage `ended`, handoff packet written, next stage gated / started;
 *  - failed / cancelled / permission_denied -> stage `failed`, StagedRun `failed`, NEVER auto-retried (explicit `retry`);
 *  - unknown / reconcile_required -> `needs_reconcile`; resumes only once reconcile yields a terminal status, never re-sent;
 *  - all stages ended -> StagedRun `ended`. That means the sessions ended; it never writes Goal CompletionEvidence.
 */

const iso = (ms = Date.now()) => new Date(ms).toISOString();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const invalid = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const newStagedRef = () => `sgr_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const parseJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

const MAX_FEEDBACK = 2000;
const MAX_STAGE_BRIEF = 4000;
const LIVE_STAGE = new Set(['running', 'needs_reconcile']);
const CLOSED_STAGE = new Set(['ended', 'skipped']);
/** Errors that mean "not now" (stay pending, the sweep tries again) rather than "this stage failed". */
const DEFER_CODES = new Set(['team_capacity_exceeded', 'queue_capacity_exceeded', 'team_paused', 'writer_unavailable']);
const EVENT_TYPES = new Set(['run.status_changed', 'run.reconciled', 'run.stopped']);

// ------------------------------------------------------------------ store (memory-first, write-through)

export class StagedStore {
  readonly runs = new Map<string, StagedRunRecord>();
  private readonly byRunRef = new Map<string, string>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  lastWriteError?: unknown;

  async attach(db: AssistantDb): Promise<void> {
    await ensureRoutineTables(db);
    this.db = db;
    for (const r of await db.select().from(assistantStagedRuns)) {
      const rec = parseJson<StagedRunRecord>(r.dataJson);
      this.runs.set(r.stagedRunRef, { ...rec, owner_ref: r.ownerRef, revision: r.revision });
      this.index(this.runs.get(r.stagedRunRef)!);
    }
  }

  reset(): void { this.runs.clear(); this.byRunRef.clear(); this.db = undefined; this.pending = []; }
  async settle(): Promise<void> { const p = this.pending; this.pending = []; await Promise.all(p); }

  index(rec: StagedRunRecord): void {
    this.byRunRef.set(rec.root_run_ref, rec.staged_run_ref);
    for (const s of rec.stages) if (s.run_ref) this.byRunRef.set(s.run_ref, rec.staged_run_ref);
  }
  stagedRefForRun(runRef: string): string | undefined { return this.byRunRef.get(runRef); }
  byRoot(rootRunRef: string): StagedRunRecord | undefined {
    const ref = this.byRunRef.get(rootRunRef);
    const rec = ref ? this.runs.get(ref) : undefined;
    return rec?.root_run_ref === rootRunRef ? rec : undefined;
  }

  put(rec: StagedRunRecord): void {
    this.runs.set(rec.staged_run_ref, rec);
    this.index(rec);
    if (!this.db) return;
    const data = structuredClone(rec);
    const values = {
      stagedRunRef: rec.staged_run_ref, ownerRef: rec.owner_ref, teamRef: rec.team_ref, rootRunRef: rec.root_run_ref,
      state: rec.state, revision: rec.revision, dataJson: data, createdAt: new Date(rec.created_at), updatedAt: new Date(rec.updated_at),
    };
    this.pending.push(this.db.insert(assistantStagedRuns).values(values).onConflictDoUpdate({
      target: assistantStagedRuns.stagedRunRef,
      set: { state: values.state, revision: values.revision, dataJson: data, updatedAt: values.updatedAt },
    }).catch((err) => { this.lastWriteError = err; console.error('staged run store write failed', err); }));
  }

  remove(owner: string, ref: string): void {
    this.runs.delete(ref);
    if (!this.db) return;
    this.pending.push(this.db.delete(assistantStagedRuns).where(and(eq(assistantStagedRuns.ownerRef, owner), eq(assistantStagedRuns.stagedRunRef, ref)))
      .catch((err) => { this.lastWriteError = err; }));
  }
}

// ------------------------------------------------------------------ projection helpers

export const publicStagedRun = (rec: StagedRunRecord): StagedRun => {
  const { owner_ref: _o, brief: _b, attempts: _a, feedback: _f, retry_keys: _r, ...pub } = rec;
  return structuredClone(pub);
};

const sortedStages = (pb: TeamPlaybook): TeamPlaybookStage[] =>
  pb.stages.map((s, i) => ({ s, i })).sort((a, b) => a.s.order - b.s.order || a.i - b.i).map((x) => x.s);

export function deriveStagedState(stages: StagedRunStage[]): StagedRunState {
  const has = (st: StagedRunStage['state']) => stages.some((s) => s.state === st);
  if (has('needs_reconcile')) return 'needs_reconcile';
  if (has('cancelled')) return 'cancelled';
  if (has('failed')) return 'failed';
  if (has('waiting_gate')) return 'waiting_gate';
  if (stages.every((s) => CLOSED_STAGE.has(s.state))) return 'ended';
  return 'running';
}

// ------------------------------------------------------------------ service

export class StagedService {
  readonly store = new StagedStore();
  /** Overridable in tests (synthetic playbooks, e.g. parallel same-order stages). */
  playbookLookup: (id: string) => TeamPlaybook | undefined = (id) => TEAM_PLAYBOOKS.find((p) => p.playbook_id === id);
  /** `stagedRun:stage` -> team_ref for stage starts awaiting in this process (counted against max_concurrent_runs). */
  private readonly starting = new Map<string, string>();
  private readonly chains = new Map<string, Promise<void>>();

  constructor(private readonly control: ControlPlane) {}

  async attachDb(db: AssistantDb): Promise<void> { await this.store.attach(db); }
  settle(): Promise<void> { return this.store.settle(); }
  /** Resolves when every queued advance has finished (tests, graceful shutdown). */
  async idle(): Promise<void> { while (this.chains.size) await Promise.all([...this.chains.values()]); }

  private get cp() { return this.control.store; }

  assertEnabled(): void {
    if (!routinesEnabled()) throw new ControlPlaneApiError(503, 'routines_disabled', 'Staged playbook runs are disabled on this control plane (LARES_ROUTINES_ENABLED=false).', false, 'enable_routines');
  }

  // ------------------------------------------------------------ dispatch hooks (called by ControlPlane.dispatchToTeam)

  depthLimit(team: AgentTeam): number {
    return Math.min(MAX_SUBAGENT_DEPTH_CEILING, team.policy.max_subagent_depth ?? Number(process.env.PA_MAX_SUBAGENT_DEPTH ?? MAX_SUBAGENT_DEPTH));
  }

  /** Fail closed BEFORE any run is started. */
  preflight(team: AgentTeam, playbookId: string | undefined): TeamPlaybook {
    if (!routinesEnabled()) throw new ControlPlaneApiError(409, 'staged_playbook_disabled', 'Staged playbook execution is not enabled (staged_playbook_v1).', false, 'enable_routines');
    if (!playbookId) throw new ControlPlaneApiError(409, 'playbook_required', 'Staged dispatch needs a playbook: set team.playbook_id or pass playbook_id.', false, 'choose_playbook');
    const pb = this.playbookLookup(playbookId);
    if (!pb || pb.stages.length === 0) throw invalid(`Unknown or empty playbook_id: ${playbookId}.`);
    if (pb.stages.length > 1 && this.depthLimit(team) < 1) {
      throw new ControlPlaneApiError(409, 'subagent_depth_exceeded', `Staged runs start stages as depth-1 subagents but max_subagent_depth is ${this.depthLimit(team)}.`, false, 'raise_max_subagent_depth');
    }
    return pb;
  }

  /** Stage 1 is the lead run that dispatchToTeam just started; every later stage is started by `advance`. */
  begin(owner: string, team: AgentTeam, rootRun: Run, playbook: TeamPlaybook, brief: string | undefined): StagedRunRecord {
    const stages: StagedRunStage[] = sortedStages(playbook).map((s, i) => ({
      stage_id: s.stage_id, title: s.title, role: s.role, order: s.order, state: 'pending' as const,
      ...(i === 0 ? { state: 'running' as const, run_ref: rootRun.ref, member_ref: team.lead_bot_ref, started_at: iso() } : {}),
    }));
    const at = iso();
    const rec: StagedRunRecord = {
      schema: STAGED_RUN_SCHEMA, staged_run_ref: newStagedRef(), owner_ref: owner, team_ref: team.team_ref, root_run_ref: rootRun.ref,
      playbook_id: playbook.playbook_id, state: 'running', current_stage_id: stages[0]?.stage_id, stages, revision: 1, created_at: at, updated_at: at,
      ...(brief ? { brief } : {}), attempts: {}, feedback: {}, retry_keys: [],
    };
    this.store.put(rec);
    this.emit(rec, 'staged_run.created');
    this.chat(rec, `按剧本「${playbook.name}」分阶段执行，共 ${stages.length} 个阶段，当前：${stages[0]?.title ?? '-'}。`);
    this.kick(rec.staged_run_ref);
    return rec;
  }

  // ------------------------------------------------------------ queries

  private owned(owner: string, ref: string): StagedRunRecord {
    const rec = this.store.runs.get(ref);
    if (!rec || rec.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Staged run not found.');
    return rec;
  }

  byRoot(rootRunRef: string): StagedRun | undefined {
    const rec = this.store.byRoot(rootRunRef);
    return rec ? publicStagedRun(rec) : undefined;
  }

  get(owner: string, ref: string): StagedRun { return publicStagedRun(this.owned(owner, ref)); }

  /** Is a staged run of this team still holding the team (so a routine firing must not start a second one)? */
  teamHasOpenStagedRun(owner: string, teamRef: string): boolean {
    for (const rec of this.store.runs.values()) {
      if (rec.owner_ref === owner && rec.team_ref === teamRef && (rec.state === 'running' || rec.state === 'waiting_gate' || rec.state === 'needs_reconcile')) return true;
    }
    return false;
  }

  list(owner: string, teamRef: string): { items: StagedRun[]; total: number } {
    this.control.getTeam(owner, teamRef); // 404 when missing / foreign
    const items = [...this.store.runs.values()]
      .filter((r) => r.owner_ref === owner && r.team_ref === teamRef)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.staged_run_ref.localeCompare(a.staged_run_ref))
      .map(publicStagedRun);
    return { items, total: items.length };
  }

  // ------------------------------------------------------------ concurrency

  private serial<T>(ref: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.chains.get(ref) ?? Promise.resolve();
    const run = prev.then(fn);
    const tail = run.then(() => undefined, () => undefined);
    this.chains.set(ref, tail);
    void tail.then(() => { if (this.chains.get(ref) === tail) this.chains.delete(ref); });
    return run;
  }

  private kick(ref: string): void {
    this.serial(ref, () => this.advance(ref)).catch((err) => console.error('staged run advance failed', ref, err));
  }

  onEvent = (event: Event): void => {
    if (!EVENT_TYPES.has(event.event_type)) return;
    const ref = this.store.stagedRefForRun(event.correlation.run_ref || event.aggregate_ref);
    if (ref) this.kick(ref);
  };

  /** Scheduler hook: idempotent re-evaluation of every open staged run (missed events, restarts, capacity freed). */
  async sweep(owner: string): Promise<void> {
    if (!routinesEnabled()) return;
    if (this.cp.killSwitches.writer || this.cp.killSwitches.surface) return;
    for (const rec of [...this.store.runs.values()]) {
      if (rec.owner_ref !== owner || rec.state === 'ended' || (rec.state === 'cancelled' && !rec.stages.some((s) => LIVE_STAGE.has(s.state)))) continue;
      try { await this.serial(rec.staged_run_ref, () => this.advance(rec.staged_run_ref)); } catch (err) { console.error('staged run sweep failed', rec.staged_run_ref, err); }
    }
  }

  // ------------------------------------------------------------ core state machine

  private attemptKey(rec: StagedRunRecord, s: StagedRunStage): string {
    return `${rec.staged_run_ref}:${s.stage_id}:a${rec.attempts[s.stage_id] ?? 0}`;
  }

  /** Persist + emit one revision for whatever changed. `state`/`current_stage_id` are always re-derived from the stages. */
  private commit(rec: StagedRunRecord, note?: string): void {
    rec.state = deriveStagedState(rec.stages);
    const cur = rec.stages.find((s) => s.state === 'running' || s.state === 'waiting_gate' || s.state === 'needs_reconcile' || s.state === 'failed')
      ?? rec.stages.find((s) => s.state === 'pending');
    if (cur) rec.current_stage_id = cur.stage_id; else delete rec.current_stage_id;
    rec.revision += 1;
    rec.updated_at = iso();
    this.store.put(rec);
    this.emit(rec, 'staged_run.updated', note);
    this.cp.onMutation();
  }

  private emit(rec: StagedRunRecord, type: string, note?: string): void {
    this.cp.emit(type, rec.staged_run_ref, { owner_ref: rec.owner_ref, team_ref: rec.team_ref, staged_run_ref: rec.staged_run_ref, root_run_ref: rec.root_run_ref },
      { state: rec.state, ...(rec.current_stage_id ? { current_stage_id: rec.current_stage_id } : {}), ...(note ? { note } : {}) }, rec.revision);
  }

  private chat(rec: StagedRunRecord, text: string, type: 'handoff' | 'dispatched' = 'handoff'): void {
    try {
      this.control.postChatEvent(rec.owner_ref, 'team', rec.team_ref, type, clip(text, 300), { team_ref: rec.team_ref, run_ref: rec.root_run_ref });
    } catch (err) { console.error('staged run chat post failed', err); }
  }

  private async advance(ref: string): Promise<void> {
    const rec = this.store.runs.get(ref);
    if (!rec || rec.state === 'ended') return;
    let dirty = false;
    for (const s of rec.stages) {
      if (!LIVE_STAGE.has(s.state)) continue;
      if (await this.syncStage(rec, s)) dirty = true;
    }
    if (dirty) this.commit(rec);
    // Only a healthy staged run starts anything. failed / cancelled / needs_reconcile never advance on their own.
    if (rec.state !== 'running' && rec.state !== 'waiting_gate') return;
    await this.startReady(rec);
  }

  /** Reconcile one live stage with its run's status. Returns true when the stage changed. */
  private async syncStage(rec: StagedRunRecord, s: StagedRunStage): Promise<boolean> {
    const owner = rec.owner_ref;
    if (!s.run_ref) {
      if (this.starting.has(`${rec.staged_run_ref}:${s.stage_id}`)) return false;
      // Claimed but never confirmed (restart mid-start). The spawn key is deterministic: adopt the run if it exists,
      // otherwise this is unknown and is left for a human; it is never started a second time.
      const found = this.cp.idempotency.get(`${owner}:run:${rec.root_run_ref}:stage:${this.attemptKey(rec, s)}`);
      if (found && this.cp.runs.has(found)) { s.run_ref = found; this.store.index(rec); if (s.state === 'needs_reconcile') { s.state = 'running'; delete s.reason; } return true; }
      if (s.state === 'needs_reconcile') return false;
      s.state = 'needs_reconcile';
      s.reason = 'start_unconfirmed: the process stopped before the stage run was confirmed; reconcile or cancel, it is not re-started';
      return true;
    }
    const run = this.cp.runs.get(s.run_ref);
    if (!run) {
      if (s.state === 'needs_reconcile') return false;
      s.state = 'needs_reconcile'; s.reason = 'run_missing: the stage run is not in the control plane state'; return true;
    }
    switch (run.status) {
      case 'completed': return this.completeStage(rec, s, run);
      case 'failed': case 'cancelled': case 'permission_denied':
        s.state = 'failed'; s.reason = `run_${run.status}`; s.ended_at = iso();
        this.chat(rec, `阶段「${s.title}」未完成（${run.status}），不会自动重试；可显式重试。`);
        return true;
      case 'unknown': case 'reconcile_required':
        if (s.state === 'needs_reconcile' && s.reason === `run_status:${run.status}`) return false;
        s.state = 'needs_reconcile'; s.reason = `run_status:${run.status}`;
        this.chat(rec, `阶段「${s.title}」的运行状态未知，等待对账，不会重发。`);
        return true;
      default:
        if (s.state !== 'needs_reconcile') return false;
        s.state = 'running'; delete s.reason; return true;
    }
  }

  private async completeStage(rec: StagedRunRecord, s: StagedRunStage, run: Run): Promise<boolean> {
    const sorted = rec.stages;
    const next = sorted.find((x) => x.order > s.order);
    const summary = clip(run.summary?.trim() || `${s.title} 已结束`, 500);
    try {
      const res = await this.control.handoffSubagent(rec.owner_ref, run.ref, {
        to_role: (next?.role ?? 'lead') as PlaybookRole,
        stage_id: s.stage_id,
        summary,
        next_actions: next ? [next.title] : [],
      }, `${this.attemptKey(rec, s)}:handoff`);
      s.handoff_ref = res.handoff.handoff_ref;
    } catch (err) {
      if (err instanceof ControlPlaneApiError && DEFER_CODES.has(err.code)) return false; // retried by the next sweep (receipt makes it idempotent)
      s.state = 'failed'; s.reason = clip(`handoff_failed: ${err instanceof Error ? err.message : 'unknown error'}`, 300); s.ended_at = iso();
      return true;
    }
    s.state = 'ended'; delete s.reason; s.ended_at = iso();
    this.chat(rec, `阶段「${s.title}」已结束${next ? `，下一阶段：${next.title}` : '，全部阶段已结束（不代表目标完成）'}。`);
    return true;
  }

  // ------------------------------------------------------------ starting stages

  private memberFor(team: AgentTeam, role: string): { member_ref: string; bot_ref: string } {
    const lead = { member_ref: team.lead_bot_ref, bot_ref: team.lead_bot_ref };
    const pick = (m: AgentTeam['members'][number] | undefined) => (m ? { member_ref: m.member_ref, bot_ref: m.kind === 'bot' ? m.member_ref : team.lead_bot_ref } : lead);
    if (role === 'lead') return lead;
    if (role === 'reviewer' || role === 'verifier') return pick(team.members.find((m) => m.role === 'reviewer'));
    const caps = (m: AgentTeam['members'][number]) => (m.capabilities ?? []).map((c) => c.toLowerCase());
    return pick(team.members.find((m) => m.role !== 'lead' && caps(m).some((c) => c === role || c.includes(role))));
  }

  private previousSummary(rec: StagedRunRecord, order: number): string | undefined {
    const prior = rec.stages.filter((x) => x.order < order && x.handoff_ref);
    const top = prior.length ? Math.max(...prior.map((x) => x.order)) : undefined;
    const parts = prior.filter((x) => x.order === top).map((x) => this.cp.handoffs.get(x.handoff_ref!)).filter(Boolean).map((h) => `${h!.stage_id ?? h!.from_role}: ${h!.summary}`);
    return parts.length ? parts.join('\n') : undefined;
  }

  private gateReason(rec: StagedRunRecord, team: AgentTeam, s: StagedRunStage, def: TeamPlaybookStage | undefined): string | undefined {
    if (s.gate?.decision === 'approve') return undefined;
    if (def && def.approval_tier > team.policy.approval_tier_ceiling) {
      return `Stage "${s.title}" needs approval tier ${def.approval_tier}, above the team ceiling ${team.policy.approval_tier_ceiling}.`;
    }
    if (def?.requires_checkpoint) {
      const prior = rec.stages.filter((x) => x.order < s.order && x.handoff_ref);
      const hasCheckpoint = prior.some((x) => this.cp.handoffs.get(x.handoff_ref!)?.checkpoint_ref);
      if (!hasCheckpoint) return `Stage "${s.title}" requires a checkpoint and the previous stage produced none.`;
    }
    return undefined;
  }

  private stageBrief(rec: StagedRunRecord, s: StagedRunStage, def: TeamPlaybookStage | undefined): string {
    const total = rec.stages.length;
    const idx = rec.stages.indexOf(s) + 1;
    const prev = this.previousSummary(rec, s.order);
    const lines = [
      `[Stage ${idx}/${total} · ${s.title} · role: ${s.role}]`,
      def?.description,
      def?.handoff_outputs.length ? `Expected outputs: ${def.handoff_outputs.join(', ')}` : undefined,
      prev ? `Previous stage handoff:\n${prev}` : undefined,
      rec.feedback[s.stage_id] ? `Approver feedback: ${rec.feedback[s.stage_id]}` : undefined,
      rec.brief ? `Original brief: ${rec.brief}` : undefined,
    ].filter(Boolean);
    return clip(lines.join('\n'), MAX_STAGE_BRIEF);
  }

  private async startReady(rec: StagedRunRecord): Promise<void> {
    const team = this.cp.agentTeams.get(rec.team_ref);
    const playbook = this.playbookLookup(rec.playbook_id);
    const open = rec.stages.filter((s) => !CLOSED_STAGE.has(s.state));
    if (!open.length) return;
    const order = Math.min(...open.map((s) => s.order));
    const group = open.filter((s) => s.order === order);
    // A later group never starts while an earlier stage is still live; within the group, pending stages run in parallel.
    for (const s of group.filter((x) => x.state === 'pending')) {
      if (!team) { s.state = 'failed'; s.reason = 'team_missing'; this.commit(rec); return; }
      const def = playbook?.stages.find((x) => x.stage_id === s.stage_id);
      const reason = this.gateReason(rec, team, s, def);
      if (reason) {
        s.state = 'waiting_gate'; s.gate = { reason };
        this.commit(rec, 'gate_waiting');
        this.chat(rec, `阶段「${s.title}」等待你的批准：${reason}`);
        continue;
      }
      const held = budgetsFor(this.control).check(rec.owner_ref, { team_ref: team.team_ref, bot_ref: this.memberFor(team, s.role).bot_ref });
      if (held.state === 'paused') {
        // Stay pending (never failed): resuming/raising the budget lets a later sweep start it.
        const why = held.reason ?? 'budget_paused';
        if (s.reason !== why) { s.reason = why; this.commit(rec); }
        return;
      }
      if (s.reason?.startsWith('budget_paused')) { delete s.reason; }
      const inFlight = [...this.starting.values()].filter((t) => t === team.team_ref).length;
      if (teamsFor(this.control).activeRuns(team.team_ref) + inFlight >= team.policy.max_concurrent_runs) return; // stay pending; a later sweep starts it
      if (rec.state !== 'running' && rec.state !== 'waiting_gate') return;
      await this.startStage(rec, team, s, def);
      if (rec.state !== 'running' && rec.state !== 'waiting_gate') return;
    }
  }

  /**
   * The playbook's isolation promise, carried into the stage run: `isolated_worktree` stages get their own branch lease
   * (stable per staged run + stage, so a retry reuses it); `inherit_readonly` stages read the newest earlier isolated
   * stage's lease (the implementer's diff), falling back to the root run's lease.
   */
  private stageIsolation(rec: StagedRunRecord, s: StagedRunStage, def: TeamPlaybookStage | undefined): {
    worktree_mode?: WorktreeMode; branch?: string; workspace_ref?: string; inherit_worktree_ref?: string;
  } {
    const mode = def?.worktree_mode;
    if (!mode || mode === 'none') return mode ? { worktree_mode: mode } : {};
    const root = this.cp.runs.get(rec.root_run_ref);
    const rootWt = root?.worktree_ref ? this.cp.worktrees.get(root.worktree_ref) : undefined;
    if (mode === 'isolated_worktree') {
      return {
        worktree_mode: mode,
        branch: `wt/${rec.staged_run_ref}/${s.stage_id}`.slice(0, 120),
        ...(rootWt?.workspace_ref ? { workspace_ref: rootWt.workspace_ref } : {}),
      };
    }
    const prior = rec.stages
      .filter((x) => x.order < s.order && x.worktree_mode === 'isolated_worktree' && x.worktree_ref)
      .sort((a, b) => b.order - a.order)[0];
    const inherit = prior?.worktree_ref ?? root?.worktree_ref;
    return { worktree_mode: mode, ...(inherit ? { inherit_worktree_ref: inherit } : {}) };
  }

  private async startStage(rec: StagedRunRecord, team: AgentTeam, s: StagedRunStage, def: TeamPlaybookStage | undefined): Promise<void> {
    const member = this.memberFor(team, s.role);
    const startKey = `${rec.staged_run_ref}:${s.stage_id}`;
    // No await between the capacity check in startReady and this registration.
    s.state = 'running'; s.member_ref = member.member_ref; s.started_at = iso(); delete s.reason; delete s.ended_at;
    this.starting.set(startKey, team.team_ref);
    this.commit(rec, 'stage_starting');
    try {
      const iso_ = this.stageIsolation(rec, s, def);
      const res = await this.control.startStageRun(rec.owner_ref, rec.root_run_ref, {
        brief: this.stageBrief(rec, s, def),
        role: s.role as RunRole,
        bot_ref: member.bot_ref,
        playbook_id: rec.playbook_id,
        ...iso_,
      }, this.attemptKey(rec, s));
      s.run_ref = res.run.ref;
      if (iso_.worktree_mode) s.worktree_mode = iso_.worktree_mode;
      if (res.run.worktree_ref) s.worktree_ref = res.run.worktree_ref; else delete s.worktree_ref;
      this.store.index(rec);
      this.chat(rec, `阶段「${s.title}」已启动，由 ${member.member_ref} 执行。`);
    } catch (err) {
      const code = err instanceof ControlPlaneApiError ? err.code : undefined;
      if (code && DEFER_CODES.has(code)) {
        s.state = 'pending'; delete s.started_at; delete s.member_ref;
      } else {
        s.state = 'failed'; s.ended_at = iso();
        s.reason = clip(err instanceof ControlPlaneApiError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : 'stage start failed', 300);
        this.chat(rec, `阶段「${s.title}」启动失败（${s.reason}），已停止推进。`);
      }
    } finally {
      this.starting.delete(startKey);
    }
    this.commit(rec);
  }

  // ------------------------------------------------------------ user actions

  private stage(rec: StagedRunRecord, stageId: string): StagedRunStage {
    const s = rec.stages.find((x) => x.stage_id === stageId);
    if (!s) throw new ControlPlaneApiError(404, 'not_found', 'Stage not found.');
    return s;
  }

  gate(owner: string, ref: string, stageId: string, input: Record<string, unknown>): Promise<StagedRun> {
    this.assertEnabled();
    this.control.assertWritable();
    const rec0 = this.owned(owner, ref);
    const decision = input.decision;
    if (decision !== 'approve' && decision !== 'reject') throw invalid('decision must be "approve" or "reject".');
    if (input.feedback !== undefined && (typeof input.feedback !== 'string' || input.feedback.length > MAX_FEEDBACK)) throw invalid(`feedback must be a string of at most ${MAX_FEEDBACK} characters.`);
    const feedback = typeof input.feedback === 'string' && input.feedback.trim() ? input.feedback.trim() : undefined;
    return this.serial(rec0.staged_run_ref, async () => {
      const rec = this.owned(owner, ref);
      const s = this.stage(rec, stageId);
      if (s.state !== 'waiting_gate') {
        // Double click / replay: the same decision is a no-op, a different one is a conflict.
        if (s.gate?.decision === decision) return publicStagedRun(rec);
        throw new ControlPlaneApiError(409, 'stage_not_waiting_gate', `Stage is ${s.state}, not waiting for a gate decision.`, false, 'refresh');
      }
      const at = iso();
      s.gate = { ...(s.gate ?? { reason: 'gate' }), decision, decided_by: owner, decided_at: at };
      if (decision === 'approve') {
        s.state = 'pending';
        if (feedback) rec.feedback[s.stage_id] = feedback;
        this.commit(rec, 'gate_approved');
        this.chat(rec, `已批准阶段「${s.title}」${feedback ? `：${clip(feedback, 100)}` : ''}。`);
        await this.advance(rec.staged_run_ref);
      } else {
        s.state = 'cancelled'; s.reason = feedback ? `rejected: ${clip(feedback, 200)}` : 'rejected'; s.ended_at = at;
        for (const o of rec.stages) if (o.state === 'pending' || o.state === 'waiting_gate') { o.state = 'cancelled'; o.reason ??= 'cancelled: gate rejected'; o.ended_at = at; }
        this.commit(rec, 'gate_rejected');
        this.chat(rec, `已驳回阶段「${s.title}」，分阶段执行终止。`);
      }
      return publicStagedRun(rec);
    });
  }

  retry(owner: string, ref: string, stageId: string, idempotencyKey: string | undefined): Promise<StagedRun> {
    this.assertEnabled();
    this.control.assertWritable();
    const rec0 = this.owned(owner, ref);
    const key = idempotencyKey?.trim();
    if (!key) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Stage retry requires an Idempotency-Key.');
    return this.serial(rec0.staged_run_ref, async () => {
      const rec = this.owned(owner, ref);
      const s = this.stage(rec, stageId);
      const rk = `${stageId}:${key.slice(0, 128)}`;
      if (rec.retry_keys.includes(rk)) return publicStagedRun(rec); // replay
      if (s.state === 'needs_reconcile') throw new ControlPlaneApiError(409, 'stage_needs_reconcile', 'This stage is unknown and must be reconciled, not retried.', false, 'reconcile');
      if (s.state !== 'failed') throw new ControlPlaneApiError(409, 'stage_not_failed', `Only a failed stage can be retried (stage is ${s.state}).`, false, 'refresh');
      if (rec.state === 'cancelled' || rec.state === 'ended') throw new ControlPlaneApiError(409, 'staged_run_terminal', `Staged run is ${rec.state}.`, false, 'refresh');
      rec.retry_keys.push(rk);
      rec.attempts[stageId] = (rec.attempts[stageId] ?? 0) + 1;
      s.state = 'pending'; delete s.run_ref; delete s.reason; delete s.ended_at; delete s.handoff_ref;
      this.commit(rec, 'stage_retry');
      this.chat(rec, `重试阶段「${s.title}」（第 ${rec.attempts[stageId] + 1} 次尝试）。`);
      await this.advance(rec.staged_run_ref);
      return publicStagedRun(rec);
    });
  }

  cancel(owner: string, ref: string): Promise<StagedRun> {
    this.assertEnabled();
    this.control.assertWritable();
    const rec0 = this.owned(owner, ref);
    return this.serial(rec0.staged_run_ref, async () => {
      const rec = this.owned(owner, ref);
      if (rec.state === 'ended') throw new ControlPlaneApiError(409, 'staged_run_terminal', 'Staged run already ended.', false, 'refresh');
      const at = iso();
      for (const s of rec.stages) {
        if (s.state === 'pending' || s.state === 'waiting_gate') { s.state = 'cancelled'; s.reason = 'cancelled'; s.ended_at = at; }
      }
      // Cancel and commit the bookkeeping first so a concurrent event can never start another stage.
      this.commit(rec, 'cancel_requested');
      for (const s of rec.stages) {
        if (s.state !== 'running' || !s.run_ref) continue;
        const run = await this.control.stopRun(owner, s.run_ref);
        if (run?.status === 'cancelled') { s.state = 'cancelled'; s.reason = 'cancelled'; s.ended_at = iso(); }
        else if (run && (run.status === 'reconcile_required' || run.status === 'unknown')) { s.state = 'needs_reconcile'; s.reason = `run_status:${run.status}`; }
        else if (run?.status === 'completed' || run?.status === 'failed') { /* finished on its own first: the next sync records it */ }
      }
      if (!rec.stages.some((s) => s.state === 'cancelled')) {
        // Nothing was cancellable (e.g. every remaining stage was already failed/ended): keep the cancel visible.
        const f = rec.stages.find((s) => s.state === 'failed' || s.state === 'running');
        if (f && f.state === 'failed') { f.state = 'cancelled'; f.reason = 'cancelled'; }
      }
      this.commit(rec, 'cancelled');
      this.chat(rec, '分阶段执行已取消，未开始的阶段不再启动。');
      return publicStagedRun(rec);
    });
  }
}

export function stagedFor(control: ControlPlane): StagedService {
  return triggerDispatcherFor(control).staged;
}

/** ControlPlane constructor hook: advance on run terminal / reconcile events. */
export function attachStaged(control: ControlPlane): void {
  control.store.subscribers.add(stagedFor(control).onEvent);
}
