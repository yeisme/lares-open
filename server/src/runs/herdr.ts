import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, now } from '../shared/primitives.js';
import { ACTIVE_RUN_STATUSES } from '../shared/run-queue.js';
import { FakeHerdrCoreClient, type HerdrCoreClient, type HerdrLifecycleEvent, type HerdrTemplateItem } from '../runtime/herdr-core.js';
import {
  evaluateAttention,
  formatHerdrSettledLabel,
  parseHerdrSettledLabel,
  type AttentionReason,
  type AttentionState,
  type InboxTriageItem,
  type TriageTargetKind,
} from '../triage.js';
import type { RunEventSpine } from '../spine/run-events.js';
import type { HerdrWorkspaceAgent, HerdrWorkspaceInfo } from '../runtime/herdr-workspace.js';
import {
  type Event,
  type Run,
  type HerdrAgentProjection,
  type HerdrHierarchyCoverage,
  herdrHierarchyCoverage,
  herdrWorkspacePaneRef,
} from './types.js';
import type { BotProfile, AgentTeam } from '../subagents/types.js';
import type { Store } from '../goals/store.js';
import type { RunProjection } from './projection.js';

export interface HerdrServicePorts extends Pick<HerdrService, 'projectPane'> {
  readonly assertWritable: () => void;
  readonly finalizeRunTurn: (owner: string, run: Run, summaryNote?: string) => Run;
  readonly herdrCore: HerdrCoreClient;
  readonly projectRun: RunProjection['projectRun'];
  readonly requireBot: (owner: string, botRef: string) => BotProfile;
  readonly runEvents: RunEventSpine;
  readonly store: Store;
}

interface HerdrServiceHooks {
  readonly rawReasonForRun: RunProjection['rawReasonForRun'];
  readonly requireTeam: (owner: string, teamRef: string) => AgentTeam;
}

export class HerdrService {
  constructor(private readonly ports: HerdrServicePorts, private readonly hooks: HerdrServiceHooks) {}

  /**
   * Herdr 断开 → 关联 Run 写一条 observability.gap（Run 状态不变）；
   * 同一面板重新上报状态 → 关闭缺口区间，之后由 transcript 回填。
   */
  bridgeHerdrObservability(event: Event) {
    const t = event.event_type;
    if (t !== 'herdr.observability_disconnected' && t !== 'herdr.events_lost' && t !== 'herdr.session_reported' && t !== 'herdr.state_changed') return;
    const owner = event.correlation.owner_ref;
    if (!owner) return;
    const runs = new Set<string>();
    if (event.correlation.run_ref) runs.add(event.correlation.run_ref);
    const pane = event.correlation.pane_ref ? this.ports.store.herdrPanes.get(event.correlation.pane_ref) : undefined;
    if (pane) {
      for (const r of this.ports.store.runs.values()) {
        if (r.owner_ref === owner && ((pane.terminal_id && r.herdr_terminal_id === pane.terminal_id) || pane.labels?.pa_run === r.ref)) runs.add(r.ref);
      }
    }
    const state = String(event.data.state ?? '');
    const lost = t === 'herdr.observability_disconnected' || t === 'herdr.events_lost' || state === 'disconnected' || state === 'events_lost';
    for (const runRef of runs) {
      if (lost) {
        if (!this.ports.runEvents.openGaps(owner, runRef).length) this.ports.runEvents.gap(owner, runRef, t === 'herdr.session_reported' ? 'herdr.disconnected' : t);
      } else {
        this.ports.runEvents.closeGap(owner, runRef);
      }
    }
  }

  private rawReasonForPane(pane: HerdrAgentProjection): AttentionReason | undefined {
    if (pane.state === 'blocked') return 'herdr_blocked';
    if (pane.state === 'unknown' || pane.state === 'events_lost') return 'reconcile_required';
    return undefined;
  }

  private herdrParentProjection(pane: HerdrAgentProjection): { parent_agent_ref?: string | null; cycle: boolean } {
    const panes = [...this.ports.store.herdrPanes.values()].filter((candidate) => candidate.owner_ref === pane.owner_ref);
    const byTerminal = new Map(panes.filter((candidate) => candidate.terminal_id).map((candidate) => [candidate.terminal_id!, candidate]));
    const runFor = (candidate: HerdrAgentProjection) => candidate.terminal_id
      ? [...this.ports.store.runs.values()].find((run) => run.owner_ref === candidate.owner_ref && run.herdr_terminal_id === candidate.terminal_id)
      : undefined;
    const parentTerminalFor = (candidate: HerdrAgentProjection): string | null | undefined => {
      if (Object.prototype.hasOwnProperty.call(candidate, 'parent_terminal_id')) return candidate.parent_terminal_id;
      const run = runFor(candidate);
      const parentRun = run?.parent_run_ref ? this.ports.store.runs.get(run.parent_run_ref) : undefined;
      return parentRun?.owner_ref === candidate.owner_ref ? parentRun.herdr_terminal_id : undefined;
    };
    const directParentTerminal = parentTerminalFor(pane);
    if (directParentTerminal === null) return { parent_agent_ref: null, cycle: false };
    if (directParentTerminal === undefined) return { cycle: false };
    const directParent = byTerminal.get(directParentTerminal);
    if (!directParent) return { cycle: false };
    const visited = new Set<string>();
    let current: HerdrAgentProjection | undefined = pane;
    while (current?.terminal_id) {
      if (visited.has(current.terminal_id)) return { cycle: true };
      visited.add(current.terminal_id);
      const parentTerminal = parentTerminalFor(current);
      if (parentTerminal === null || parentTerminal === undefined) break;
      if (visited.has(parentTerminal)) return { cycle: true };
      current = byTerminal.get(parentTerminal);
    }
    const parentAgentRef = directParent.agent_ref.trim();
    return parentAgentRef ? { parent_agent_ref: parentAgentRef, cycle: false } : { cycle: false };
  }

  projectPane(pane: HerdrAgentProjection): HerdrAgentProjection & { terminal_id?: string; run_ref?: string } {
    const key = `pane:${pane.pane_ref}`;
    const existing = this.ports.store.triageStates.get(key) ?? pane.attention;
    const { attention } = evaluateAttention({
      rawReason: this.rawReasonForPane(pane),
      turnSeq: pane.turn_seq ?? pane.state_seq ?? 1,
      existing,
    });
    const matchedRun = pane.terminal_id
      ? [...this.ports.store.runs.values()].find((r) => r.owner_ref === pane.owner_ref && r.herdr_terminal_id === pane.terminal_id)
      : undefined;
    const hierarchy = this.herdrParentProjection(pane);
    return {
      ...pane,
      ...(pane.terminal_id ? { terminal_id: pane.terminal_id } : {}),
      ...(matchedRun ? { run_ref: matchedRun.ref } : {}),
      ...(hierarchy.cycle
        ? { parent_agent_ref: undefined, labels: { ...(pane.labels ?? {}), 'herdr.hierarchy_diagnostic': 'parent_cycle' } }
        : hierarchy.parent_agent_ref === null
          ? { parent_agent_ref: null }
          : hierarchy.parent_agent_ref !== undefined
            ? { parent_agent_ref: hierarchy.parent_agent_ref }
            : {}),
      attention,
    };
  }

  herdrHierarchyCoverage(owner?: string): HerdrHierarchyCoverage {
    return herdrHierarchyCoverage([...this.ports.store.herdrPanes.values()].filter((pane) => owner === undefined || pane.owner_ref === owner).map((pane) => this.ports.projectPane(pane)));
  }

  listHerdrTemplates(): HerdrTemplateItem[] {
    return this.ports.herdrCore.listTemplates();
  }

  upsertHerdrPaneFromTerminal(
    owner: string,
    terminal: {
      terminal_id: string;
      parent_terminal_id?: string;
      template_name?: string;
      machine_ref: string;
      osc_state: string;
      turn_seq: number;
      labels: Record<string, string>;
    },
    run?: Run,
  ) {
    const pane_ref = `pane_hc_${terminal.terminal_id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const existing = this.ports.store.herdrPanes.get(pane_ref);
    const mappedState: HerdrAgentProjection['state'] =
      terminal.osc_state === 'working'
        ? 'working'
        : terminal.osc_state === 'blocked'
          ? 'blocked'
          : terminal.osc_state === 'error'
            ? 'unknown'
            : 'idle';
    const wt = run?.worktree_ref ? this.ports.store.worktrees.get(run.worktree_ref) : undefined;
    const pane: HerdrAgentProjection = {
      pane_ref,
      owner_ref: owner,
      workspace_ref: wt?.workspace_ref ?? existing?.workspace_ref ?? 'ws_personal_assistant',
      agent_ref: terminal.template_name ?? existing?.agent_ref ?? 'pa-agent',
      agent_session_ref: `sess_hc_${terminal.terminal_id}`,
      state: mappedState,
      state_seq: (existing?.state_seq ?? 0) + 1,
      source: 'herdr_core',
      resume_capability: mappedState === 'blocked' ? 'blocked' : 'available',
      controller_owner: 'herdr-core',
      events_lost: false,
      terminal_id: terminal.terminal_id,
      ...(terminal.parent_terminal_id ? { parent_terminal_id: terminal.parent_terminal_id } : {}),
      ...(terminal.template_name ? { template_name: terminal.template_name } : {}),
      machine_ref: terminal.machine_ref,
      ...(run?.worktree_ref ? { worktree_ref: run.worktree_ref } : {}),
      ...(wt?.branch ? { branch: wt.branch } : {}),
      turn_seq: terminal.turn_seq,
      labels: { ...terminal.labels },
      observability_state: 'connected',
      last_seen_at: now(),
    };
    this.ports.store.herdrPanes.set(pane_ref, pane);
    this.ports.store.emit(
      'herdr.session_reported',
      pane_ref,
      { pane_ref, owner_ref: owner, ...(run ? { run_ref: run.ref, goal_ref: run.goal_ref } : {}) },
      { terminal_id: terminal.terminal_id, state: pane.state, state_seq: pane.state_seq, turn_seq: pane.turn_seq },
      pane.state_seq,
      'herdr',
    );
    return pane;
  }

  /** herdr 工作区同步：只投影带 Agent 的面板，状态变化才发事件；消失的面板移除 */
  replaceHerdrWorkspacePanes(owner: string, agents: HerdrWorkspaceAgent[], workspaces: HerdrWorkspaceInfo[]): number {
    const wsLabel = new Map(workspaces.map((w) => [w.workspace_id, w.label.replace(/^\d+\s+/, '')]));
    const seen = new Set<string>();
    for (const a of agents) {
      if (!a.pane_id || !a.terminal_id) continue;
      const pane_ref = herdrWorkspacePaneRef(a.pane_id);
      seen.add(pane_ref);
      const existing = this.ports.store.herdrPanes.get(pane_ref);
      const state: HerdrAgentProjection['state'] =
        a.agent_status === 'working' ? 'working' : a.agent_status === 'blocked' ? 'blocked' : a.agent_status === 'idle' || a.agent_status === 'done' ? 'idle' : 'unknown';
      const cwd = a.foreground_cwd || a.cwd;
      const labels: Record<string, string> = {
        'herdr.pane_id': a.pane_id,
        'herdr.workspace': wsLabel.get(a.workspace_id) ?? a.workspace_id,
        ...(a.terminal_title_stripped ? { 'herdr.title': a.terminal_title_stripped.slice(0, 120) } : {}),
        ...(a.display_agent ? { 'herdr.display_agent': a.display_agent.slice(0, 80) } : {}),
        ...(a.agent_status ? { 'herdr.agent_status': a.agent_status } : {}),
        ...(cwd ? { cwd } : {}),
      };
      const changed = !existing || existing.state !== state || existing.observability_state !== 'connected'
        || JSON.stringify(existing.labels ?? {}) !== JSON.stringify(labels);
      if (!changed) continue;
      const pane: HerdrAgentProjection = {
        pane_ref,
        owner_ref: owner,
        workspace_ref: `herdr:${a.workspace_id}`,
        agent_ref: a.agent ?? 'shell',
        agent_session_ref: `sess_hw_${a.terminal_id}`,
        state,
        state_seq: (existing?.state_seq ?? 0) + 1,
        source: 'herdr_workspace',
        resume_capability: state === 'blocked' ? 'blocked' : 'available',
        controller_owner: 'herdr',
        events_lost: false,
        terminal_id: a.terminal_id,
        machine_ref: 'local',
        turn_seq: a.state_change_seq ?? existing?.turn_seq ?? 1,
        labels,
        observability_state: 'connected',
        ...(existing?.attention ? { attention: existing.attention } : {}),
        last_seen_at: now(),
      };
      this.ports.store.herdrPanes.set(pane_ref, pane);
      this.ports.store.emit('herdr.session_reported', pane_ref, { pane_ref, owner_ref: owner }, { terminal_id: a.terminal_id, state, state_seq: pane.state_seq }, pane.state_seq, 'herdr');
    }
    for (const p of [...this.ports.store.herdrPanes.values()]) {
      if (p.source === 'herdr_workspace' && p.owner_ref === owner && !seen.has(p.pane_ref)) this.ports.store.herdrPanes.delete(p.pane_ref);
    }
    return seen.size;
  }

  markHerdrWorkspaceDisconnected(owner: string, _reason: string): void {
    for (const p of this.ports.store.herdrPanes.values()) {
      if (p.source !== 'herdr_workspace' || p.owner_ref !== owner || p.observability_state === 'observability_disconnected') continue;
      p.observability_state = 'observability_disconnected';
      p.state = 'disconnected';
      p.state_seq += 1;
      this.ports.store.emit('herdr.session_reported', p.pane_ref, { pane_ref: p.pane_ref, owner_ref: owner }, { state: p.state, state_seq: p.state_seq }, p.state_seq, 'herdr');
    }
  }

  /**
   * 受信 Herdr 事件桥接入口：处理 OSC 7501 状态变化、turn 推进、labels 双向同步、
   * 进程丢失（unknown 边界）以及 seq 跳号 / missed 恢复。
   */
  ingestHerdrEvent(owner: string, input: Partial<HerdrLifecycleEvent>) {
    this.ports.assertWritable();
    const type = input.type ?? 'status';
    const terminalId = input.terminal_id;
    const paneRef =
      input.pane_ref ??
      (terminalId ? `pane_hc_${terminalId.replace(/[^a-zA-Z0-9_-]/g, '_')}` : 'pane_pa_lead_01');
    let pane = this.ports.store.herdrPanes.get(paneRef);
    const nowIso = now();

    if (!pane) {
      pane = {
        pane_ref: paneRef,
        owner_ref: owner,
        workspace_ref: input.workspace_ref ?? 'ws_personal_assistant',
        agent_ref: input.agent_ref ?? 'pa-agent',
        agent_session_ref: input.session_ref ?? `sess_${paneRef}`,
        state: 'idle',
        state_seq: 0,
        source: 'herdr_core',
        resume_capability: 'available',
        events_lost: false,
        ...(terminalId ? { terminal_id: terminalId } : {}),
        turn_seq: 1,
        labels: {},
        observability_state: 'connected',
        last_seen_at: nowIso,
      };
      this.ports.store.herdrPanes.set(paneRef, pane);
    }

    const incomingSeq = typeof input.seq === 'number' ? input.seq : pane.state_seq + 1;
    // 检测序列跳号或显式 missed 通知
    if (type === 'missed' || (pane.state_seq > 0 && incomingSeq > pane.state_seq + 1)) {
      pane.state = 'events_lost';
      pane.events_lost = true;
      pane.observability_state = 'events_lost';
      pane.state_seq = incomingSeq;
      pane.last_seen_at = nowIso;
      this.clearSettled(`pane:${pane.pane_ref}`, owner, pane.pane_ref);
      const evt = this.ports.store.emit(
        'herdr.events_lost',
        pane.pane_ref,
        { pane_ref: pane.pane_ref, owner_ref: owner },
        { events_lost: true, state: 'events_lost', state_seq: pane.state_seq },
        pane.state_seq,
        'herdr',
      );
      return { pane: this.ports.projectPane(pane), event: evt };
    }

    pane.state_seq = incomingSeq;
    pane.events_lost = false;
    pane.observability_state = 'connected';
    pane.last_seen_at = nowIso;

    const linkedRun =
      [...this.ports.store.runs.values()].find(
        (r) =>
          r.owner_ref === owner &&
          ((terminalId && r.herdr_terminal_id === terminalId) ||
            (pane.terminal_id && r.herdr_terminal_id === pane.terminal_id)),
      ) ?? (pane.labels?.pa_run ? this.ports.store.runs.get(pane.labels.pa_run) : undefined);

    if (type === 'turn' || typeof input.turn_seq === 'number') {
      const nextTurn = input.turn_seq ?? (pane.turn_seq ?? 1) + 1;
      if (nextTurn > (pane.turn_seq ?? 0)) {
        pane.turn_seq = nextTurn;
        this.clearSettled(`pane:${pane.pane_ref}`, owner, pane.pane_ref);
        if (linkedRun) {
          linkedRun.turn_seq = nextTurn;
          this.clearSettled(`run:${linkedRun.ref}`, owner, linkedRun.ref);
        }
      }
    }

    if (type === 'labels' && input.labels) {
      pane.labels = { ...(pane.labels ?? {}), ...input.labels };
      this.syncTriageFromHerdrLabels(owner, `pane:${pane.pane_ref}`, pane.pane_ref, pane.labels, pane.turn_seq ?? 1);
      if (linkedRun) {
        this.syncTriageFromHerdrLabels(owner, `run:${linkedRun.ref}`, linkedRun.ref, pane.labels, linkedRun.turn_seq ?? 1);
      }
    }

    if (type === 'lost') {
      // 遵循 hc --keep 与 SoloCut Pi/herdr 契约：settled 前进程丢失属于 unknown 边界，绝不静默标为 failed，也不自动重跑
      pane.state = 'unknown';
      pane.resume_capability = 'unavailable';
      if (linkedRun && linkedRun.turn_status !== 'settled' && ACTIVE_RUN_STATUSES.has(linkedRun.status)) {
        linkedRun.status = 'unknown';
        linkedRun.summary = 'Herdr 终端在 settled 前非正常退出（unknown boundary），禁止自动重跑，请先对账。';
        linkedRun.revision++;
        linkedRun.updated_at = nowIso;
        this.clearSettled(`run:${linkedRun.ref}`, owner, linkedRun.ref);
        this.ports.store.emit(
          'run.status_changed',
          linkedRun.ref,
          { run_ref: linkedRun.ref, goal_ref: linkedRun.goal_ref, owner_ref: owner },
          { status: 'unknown', reason: input.reason ?? 'process_lost_before_settle' },
          linkedRun.revision,
          'herdr',
        );
      }
    } else if (input.osc_state) {
      if (terminalId && this.ports.herdrCore instanceof FakeHerdrCoreClient) {
        this.ports.herdrCore.setTerminalOscState(terminalId, input.osc_state);
      }
      if (input.osc_state === 'working') {
        pane.state = 'working';
        pane.resume_capability = 'available';
      } else if (input.osc_state === 'blocked') {
        pane.state = 'blocked';
        pane.resume_capability = 'blocked';
        this.clearSettled(`pane:${pane.pane_ref}`, owner, pane.pane_ref);
        if (linkedRun) {
          this.clearSettled(`run:${linkedRun.ref}`, owner, linkedRun.ref);
          this.ports.store.emit(
            'run.subagent_blocked',
            linkedRun.ref,
            {
              run_ref: linkedRun.ref,
              goal_ref: linkedRun.goal_ref,
              owner_ref: owner,
              ...(linkedRun.parent_run_ref ? { parent_run_ref: linkedRun.parent_run_ref } : {}),
              ...(linkedRun.team_ref ? { team_ref: linkedRun.team_ref } : {}),
            },
            { terminal_id: terminalId, message: input.message ?? 'Herdr agent reported blocked (OSC 7501)' },
            linkedRun.revision,
            'herdr',
          );
        }
      } else if (input.osc_state === 'done' || input.osc_state === 'idle') {
        pane.state = 'idle';
        pane.resume_capability = 'available';
        if (linkedRun && input.osc_state === 'done' && linkedRun.status !== 'unknown' && linkedRun.status !== 'reconcile_required' && linkedRun.turn_status !== 'settled') {
          this.ports.finalizeRunTurn(owner, linkedRun, input.message);
        }
      } else if (input.osc_state === 'error') {
        pane.state = 'unknown';
      }
    }

    const evt = this.ports.store.emit(
      'herdr.state_changed',
      pane.pane_ref,
      {
        pane_ref: pane.pane_ref,
        owner_ref: owner,
        ...(linkedRun ? { run_ref: linkedRun.ref, goal_ref: linkedRun.goal_ref } : {}),
      },
      {
        state: pane.state,
        osc_state: input.osc_state ?? pane.state,
        state_seq: pane.state_seq,
        turn_seq: pane.turn_seq ?? 1,
      },
      pane.state_seq,
      'herdr',
    );
    return { pane: this.ports.projectPane(pane), run: linkedRun ? this.ports.projectRun(linkedRun) : undefined, event: evt };
  }

  private herdrControllerMutation(owner: string, paneId: string, expectedControllerOwner: string, idempotencyKey: string, mode: 'takeover' | 'handback') {
    this.ports.assertWritable()
    if (this.ports.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before changing Herdr controller state.', false, 'unlock_device')
    if (!idempotencyKey.trim()) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Herdr controller mutations require an Idempotency-Key.')
    if (!expectedControllerOwner.trim()) throw new ControlPlaneApiError(400, 'invalid_argument', 'expected_controller_owner is required.')
    const pane = this.ports.store.herdrPanes.get(paneId)
    if (!pane || pane.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Herdr pane not found.')
    const scope = owner + ':herdr-pane:' + paneId + ':' + mode + ':' + idempotencyKey
    const digest = computeDigest(mode + '|' + paneId + '|' + expectedControllerOwner)
    const prior = this.ports.store.mutationIdempotency.get(scope)
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different Herdr controller request.')
      return structuredClone(prior.result) as Record<string, unknown>
    }
    if ((pane.controller_owner ?? '') !== expectedControllerOwner) {
      throw new ControlPlaneApiError(409, 'controller_owner_conflict', 'Herdr pane controller changed; refresh before retrying.', true, 'fetch_latest', undefined, { controller_owner: pane.controller_owner ?? null })
    }
    if (mode === 'takeover') {
      pane.labels = { ...(pane.labels ?? {}), 'lares.previous_controller_owner': pane.controller_owner ?? 'none' }
      pane.controller_owner = owner
    } else {
      const previous = pane.labels?.['lares.previous_controller_owner']
      pane.controller_owner = previous || (pane.source === 'herdr_core' ? 'herdr-core' : pane.source === 'herdr_workspace' ? 'herdr' : 'none')
      if (pane.labels) {
        const { ['lares.previous_controller_owner']: _removed, ...labels } = pane.labels
        pane.labels = labels
      }
    }
    pane.state_seq += 1
    pane.last_seen_at = now()
    const result = { pane: this.ports.projectPane(pane), controller_owner: pane.controller_owner ?? null, id: pane.pane_ref, revision: pane.state_seq }
    this.ports.store.mutationIdempotency.set(scope, { digest, result })
    this.ports.store.emit('herdr.controller_changed', pane.pane_ref, { pane_ref: pane.pane_ref, owner_ref: owner }, { controller_owner: pane.controller_owner ?? null, mode }, pane.state_seq, 'herdr')
    this.ports.store.onMutation()
    return result
  }

  takeoverHerdrPane(owner: string, paneId: string, expectedControllerOwner: string, idempotencyKey: string) {
    return this.herdrControllerMutation(owner, paneId, expectedControllerOwner, idempotencyKey, 'takeover')
  }

  handbackHerdrPane(owner: string, paneId: string, expectedControllerOwner: string, idempotencyKey: string) {
    return this.herdrControllerMutation(owner, paneId, expectedControllerOwner, idempotencyKey, 'handback')
  }

  // ---- T3 Code / Herdr-T3 Attention Triage (Settle & Snooze) ----

  clearSettled(key: string, owner: string, targetRef: string) {
    const existing = this.ports.store.triageStates.get(key);
    if (existing?.settled_at) {
      delete existing.settled_at;
      delete existing.settled_turn;
      existing.needs_you = true;
      this.ports.store.triageStates.set(key, existing);
      this.ports.store.emit(
        'attention.unsettled',
        targetRef,
        { owner_ref: owner, target_ref: targetRef },
        { key, turn_seq: existing.turn_seq },
        existing.turn_seq,
      );
    }
  }

  private syncTriageFromHerdrLabels(
    owner: string,
    key: string,
    targetRef: string,
    labels: Record<string, string>,
    turnSeq: number,
  ) {
    const current = this.ports.store.triageStates.get(key) ?? { needs_you: false, turn_seq: turnSeq };
    if ('settled' in labels) {
      const parsed = parseHerdrSettledLabel(labels.settled);
      if (parsed) {
        current.settled_at = parsed.settledAtIso;
        current.settled_turn = parsed.turnSeq;
        current.needs_you = false;
      } else {
        delete current.settled_at;
        delete current.settled_turn;
      }
    }
    if ('snoozed' in labels) {
      const ms = Number(labels.snoozed);
      if (Number.isFinite(ms) && ms > Date.now()) {
        current.snoozed_until = new Date(ms).toISOString();
        current.needs_you = false;
      } else {
        delete current.snoozed_until;
      }
    }
    this.ports.store.triageStates.set(key, current);
    this.ports.store.emit(
      current.settled_at ? 'attention.settled' : 'attention.unsettled',
      targetRef,
      { owner_ref: owner, target_ref: targetRef },
      { via: 'herdr_label', ...current },
      turnSeq,
      'herdr',
    );
  }

  async settleTriageTarget(owner: string, kind: TriageTargetKind, ref: string, input: { settled?: boolean } = {}) {
    this.ports.assertWritable();
    const { turnSeq, terminalId } = this.requireTriageTarget(owner, kind, ref);
    const key = `${kind}:${ref}`;
    const wantSettled = input.settled !== false;
    const nowIso = now();
    const state: AttentionState = this.ports.store.triageStates.get(key) ?? { needs_you: false, turn_seq: turnSeq };
    state.turn_seq = turnSeq;
    if (wantSettled) {
      state.settled_at = nowIso;
      state.settled_turn = turnSeq;
      state.needs_you = false;
    } else {
      delete state.settled_at;
      delete state.settled_turn;
    }
    this.ports.store.triageStates.set(key, state);
    if (terminalId && this.ports.herdrCore.isConnected()) {
      await this.ports.herdrCore.setLabels(terminalId, {
        settled: wantSettled ? formatHerdrSettledLabel(nowIso, turnSeq) : null,
      });
    }
    this.ports.store.emit(
      wantSettled ? 'attention.settled' : 'attention.unsettled',
      ref,
      { owner_ref: owner, target_ref: ref, target_kind: kind },
      { settled_at: state.settled_at ?? null, settled_turn: state.settled_turn ?? null, turn_seq: turnSeq },
      turnSeq,
    );
    return { target_kind: kind, target_ref: ref, attention: { ...state } };
  }

  async snoozeTriageTarget(owner: string, kind: TriageTargetKind, ref: string, input: { until?: string | null; minutes?: number }) {
    this.ports.assertWritable();
    const { turnSeq, terminalId } = this.requireTriageTarget(owner, kind, ref);
    const key = `${kind}:${ref}`;
    const state: AttentionState = this.ports.store.triageStates.get(key) ?? { needs_you: false, turn_seq: turnSeq };
    state.turn_seq = turnSeq;
    let untilIso: string | undefined;
    if (input.until) {
      const parsed = Date.parse(input.until);
      if (!Number.isFinite(parsed)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid snooze until timestamp.');
      untilIso = new Date(parsed).toISOString();
    } else if (typeof input.minutes === 'number' && input.minutes > 0) {
      untilIso = new Date(Date.now() + input.minutes * 60_000).toISOString();
    }
    if (untilIso) {
      state.snoozed_until = untilIso;
      state.needs_you = false;
    } else {
      delete state.snoozed_until;
    }
    this.ports.store.triageStates.set(key, state);
    if (terminalId && this.ports.herdrCore.isConnected()) {
      await this.ports.herdrCore.setLabels(terminalId, {
        snoozed: untilIso ? String(Date.parse(untilIso)) : null,
      });
    }
    this.ports.store.emit(
      untilIso ? 'attention.snoozed' : 'attention.woke',
      ref,
      { owner_ref: owner, target_ref: ref, target_kind: kind },
      { snoozed_until: state.snoozed_until ?? null, turn_seq: turnSeq },
      turnSeq,
    );
    return { target_kind: kind, target_ref: ref, attention: { ...state } };
  }

  sweepExpiredSnoozes(owner: string) {
    const nowMs = Date.now();
    for (const [key, state] of this.ports.store.triageStates.entries()) {
      if (state.snoozed_until && Date.parse(state.snoozed_until) <= nowMs) {
        delete state.snoozed_until;
        const [kind, ref] = key.split(':') as [TriageTargetKind, string];
        this.ports.store.emit(
          'attention.woke',
          ref,
          { owner_ref: owner, target_ref: ref, target_kind: kind },
          { woke_at: new Date(nowMs).toISOString(), turn_seq: state.turn_seq },
          state.turn_seq,
        );
      }
    }
  }

  private requireTriageTarget(owner: string, kind: TriageTargetKind, ref: string): { turnSeq: number; terminalId?: string } {
    if (kind === 'run') {
      const r = this.ports.store.runs.get(ref);
      if (!r || r.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
      return { turnSeq: r.turn_seq ?? r.revision ?? 1, terminalId: r.herdr_terminal_id };
    }
    if (kind === 'pane') {
      const p = this.ports.store.herdrPanes.get(ref);
      if (!p || p.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Herdr pane not found.');
      return { turnSeq: p.turn_seq ?? p.state_seq ?? 1, terminalId: p.terminal_id };
    }
    if (kind === 'bot') {
      const b = this.ports.requireBot(owner, ref);
      return { turnSeq: b.revision ?? 1 };
    }
    if (kind === 'team') {
      const t = this.hooks.requireTeam(owner, ref);
      return { turnSeq: t.revision ?? 1 };
    }
    throw new ControlPlaneApiError(400, 'invalid_argument', `Unsupported triage target kind: ${String(kind)}.`);
  }

  listInboxTriage(owner: string): InboxTriageItem[] {
    const items: InboxTriageItem[] = [];
    const nowMs = Date.now();
    for (const r of this.ports.store.runs.values()) {
      if (r.owner_ref !== owner) continue;
      const rawReason = this.hooks.rawReasonForRun(r);
      const turnSeq = r.turn_seq ?? r.revision ?? 1;
      const key = `run:${r.ref}`;
      const existing = this.ports.store.triageStates.get(key) ?? r.attention;
      const { attention, unsettledByNewActivity } = evaluateAttention({ rawReason, turnSeq, existing, nowMs });
      if (unsettledByNewActivity && existing) {
        this.ports.store.triageStates.set(key, attention);
      }
      if (!rawReason && !attention.settled_at && !attention.snoozed_until) continue;
      items.push({
        schema: 'assistant.triage_item.v1',
        target_kind: 'run',
        target_ref: r.ref,
        title: `${r.role} · ${r.ref}`,
        subtitle: r.summary ?? r.status,
        needs_you: attention.needs_you,
        ...(attention.reason ? { reason: attention.reason } : {}),
        turn_seq: turnSeq,
        ...(attention.settled_at ? { settled_at: attention.settled_at } : {}),
        ...(attention.snoozed_until ? { snoozed_until: attention.snoozed_until } : {}),
        ...(r.herdr_terminal_id ? { herdr_terminal_id: r.herdr_terminal_id } : {}),
        ...(r.worktree_ref ? { worktree_ref: r.worktree_ref } : {}),
        updated_at: r.updated_at,
      });
    }
    for (const p of this.ports.store.herdrPanes.values()) {
      if (p.owner_ref !== owner) continue;
      const rawReason = this.rawReasonForPane(p);
      const turnSeq = p.turn_seq ?? p.state_seq ?? 1;
      const key = `pane:${p.pane_ref}`;
      const existing = this.ports.store.triageStates.get(key) ?? p.attention;
      const { attention, unsettledByNewActivity } = evaluateAttention({ rawReason, turnSeq, existing, nowMs });
      if (unsettledByNewActivity && existing) {
        this.ports.store.triageStates.set(key, attention);
      }
      if (!rawReason && !attention.settled_at && !attention.snoozed_until) continue;
      items.push({
        schema: 'assistant.triage_item.v1',
        target_kind: 'pane',
        target_ref: p.pane_ref,
        title: `Herdr · ${p.agent_ref}`,
        subtitle: `${p.workspace_ref} (${p.state})`,
        needs_you: attention.needs_you,
        ...(attention.reason ? { reason: attention.reason } : {}),
        turn_seq: turnSeq,
        ...(attention.settled_at ? { settled_at: attention.settled_at } : {}),
        ...(attention.snoozed_until ? { snoozed_until: attention.snoozed_until } : {}),
        ...(p.terminal_id ? { herdr_terminal_id: p.terminal_id } : {}),
        ...(p.worktree_ref ? { worktree_ref: p.worktree_ref } : {}),
        updated_at: p.last_seen_at,
      });
    }
    return items.sort((a, b) => Number(b.needs_you) - Number(a.needs_you) || b.updated_at.localeCompare(a.updated_at));
  }
}
