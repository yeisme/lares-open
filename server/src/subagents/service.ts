import { bindDelegationRuntime } from './runtime-turn.js';
import { watchChildExecutions, evaluateChildExecution } from './execution.js';
import { DelegationPacketSchema, type TeamRunGraph } from '../../../packages/contracts/src/dag-triage.js';
import { routeTeamRunGraph, type GraphCandidate } from '../teams/run-graph.js';
import { assertMayDelegate, makePacket, type DelegatedRun, type DelegationInput } from './delegation.js';
import type { RuntimeRegistry } from '../runtime/registry.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { ACTIVE_RUN_STATUSES } from '../shared/run-queue.js';
import { MAX_TEAM_MEMBERS, subagentDepthLimit } from '../teams/constants.js';
import type { OutboxService } from '../runtime/outbox.js';
import type { WorktreeManager, WorktreeLease, WorktreeMode } from '../runtime/worktree.js';
import {
  searchActionCatalog,
  TEAM_PLAYBOOKS,
  type ActionDescriptor,
  type PlaybookRole,
  type TeamHandoffPacket,
  type TeamPlaybook,
  type TeamRunTree,
  type TeamRunTreeNode,
} from '../team-playbooks.js';
import type { BriefService } from '../brief/service.js';
import type { RunStatus, RunRole, Run, RunLink } from '../runs/types.js';
import type { Goal } from '../goals/types.js';
import {
  MAX_MESSAGE_CHARS,
  type ChatEventType,
  type ChatMessage,
  type ChatThreadKind,
  type AgentTeam,
  MAX_MESSAGE_ATTACHMENTS,
} from './types.js';
import type { Store } from '../goals/store.js';
import type { RunProjection } from '../runs/projection.js';
import type { PromptGroundingResult } from '../assets-hub/uri-resolver.js';
import type { StagedService } from '../routines/orchestrator.js';
import type { BudgetService } from '../routines/budgets.js';

export interface SubagentServicePorts extends Pick<SubagentService, 'spawnSubagent'> {
  readonly assertWritable: () => void;
  readonly botName: (botRef: string) => string;
  readonly briefs: BriefService;
  readonly runtimes: RuntimeRegistry;
  readonly defaultRuntimeRef: string;
  readonly finalizeRunTurn: (owner: string, run: Run, summaryNote?: string) => Run;
  readonly flushRunCheckpoints: () => Promise<void>;
  readonly getGoal: (owner: string, ref: string) => Goal | undefined;
  readonly outbox: OutboxService;
  readonly postChatEvent: (owner: string, kind: 'bot' | 'team', ref: string, type: ChatEventType, body: string, refs?: Record<string, string>) => ChatMessage;
  readonly projectAsyncAdmission: RunProjection['projectAsyncAdmission'];
  readonly projectRun: RunProjection['projectRun'];
  readonly startRun: (owner: string, goal: Goal, role: RunRole, trigger: string, key: string, link?: RunLink) => Promise<Run>;
  readonly store: Store;
  readonly worktrees: WorktreeManager;
}

interface SubagentServiceHooks {
  readonly assertTeamCanRun: (team: AgentTeam) => void;
  readonly normalizeAttachments: (owner: string, raw: unknown) => string[];
  readonly postChat: (owner: string, kind: ChatThreadKind, ref: string, input: Parameters<Store['addChatMessage']>[2], opts?: { silent_push?: boolean }) => ChatMessage;
  readonly projectTeam: (team: AgentTeam) => AgentTeam;
  readonly requireTeam: (owner: string, teamRef: string) => AgentTeam;
  readonly resolveAssetGrounding: (owner: string, text: string | undefined, extraArtifactRefs?: readonly string[]) =>
    Pick<PromptGroundingResult, 'artifact_refs' | 'grounding_text'> & { resolved: readonly unknown[] };
  readonly staged: Pick<StagedService, 'preflight' | 'byRoot' | 'begin'>;
  readonly budgets: Pick<BudgetService, 'assertAllowed'>;
}

export class SubagentService {
  private readonly admittingNodes = new Map<string, { request: string; done: Promise<unknown> }>();
  constructor(private readonly ports: SubagentServicePorts, private readonly hooks: SubagentServiceHooks) {}

  async dispatchToTeam(
    owner: string,
    teamRef: string,
    input: {
      goal_ref?: string;
      brief?: string;
      approval_tier?: number;
      runtime_ref?: string;
      template_name?: string;
      playbook_id?: string;
      worktree_mode?: WorktreeMode;
      branch?: string;
      workspace_ref?: string;
      artifact_refs?: string[];
      /** Run the team's playbook stage by stage (server default false: lead-only dispatch, unchanged). */
      staged?: boolean;
      run_graph?: TeamRunGraph;
    },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Team dispatch requires an Idempotency-Key.');
    }
    if (input.staged !== undefined && typeof input.staged !== 'boolean') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'staged must be a boolean.');
    }
    const team = this.hooks.requireTeam(owner, teamRef);
    const key = `${owner}:team:${teamRef}:dispatch:${idempotencyKey}`;
    const scope = `team:${teamRef}:dispatch`;
    const digest = computeDigest(JSON.stringify(input));
    const receiptReplay = this.ports.outbox.checkReceipt<{
      replayed: boolean;
      run: Run;
      team: AgentTeam;
    }>(owner, scope, idempotencyKey, digest);
    if (receiptReplay) {
      const replayRun = receiptReplay.run;
      return { ...receiptReplay, replayed: true, ...this.ports.projectAsyncAdmission(replayRun, replayRun.receipt_ref ?? `${owner}:${scope}:${idempotencyKey}`) };
    }
    const replayRef = this.ports.store.idempotency.get(key);
    if (replayRef) {
      const replayRun = this.ports.store.runs.get(replayRef)!;
      replayRun.receipt_ref = replayRun.receipt_ref ?? `${owner}:${scope}:${idempotencyKey}`;
      const replayStaged = input.staged ? this.hooks.staged.byRoot(replayRun.ref) : undefined;
      return { replayed: true, run: replayRun, team: this.hooks.projectTeam(team), ...(replayStaged ? { staged_run_ref: replayStaged.staged_run_ref } : {}), ...this.ports.projectAsyncAdmission(replayRun, replayRun.receipt_ref) };
    }
    const goal = this.ports.getGoal(owner, input.goal_ref ?? team.goal_ref ?? '');
    if (!goal) throw new ControlPlaneApiError(404, 'not_found', 'Dispatch goal not found.');
    if (team.state !== 'active') this.hooks.assertTeamCanRun(team);
    const tier = input.approval_tier ?? 0;
    if (tier > team.policy.approval_tier_ceiling) {
      throw new ControlPlaneApiError(
        409,
        'approval_tier_exceeded',
        `Requested approval tier ${tier} exceeds team ceiling ${team.policy.approval_tier_ceiling}.`,
        false,
        team.policy.escalation === 'ask_approval' ? 'request_approval' : 'notify_owner',
      );
    }
    this.hooks.assertTeamCanRun(team);
    // Automation guard: a paused run budget blocks dispatch (409 budget_exceeded). Direct chat never passes through here.
    this.hooks.budgets.assertAllowed(owner, { team_ref: team.team_ref, bot_ref: team.lead_bot_ref });
    // Staged dispatch is validated before anything is started: flag, playbook and depth fail closed up front.
    const stagedPlaybook = input.staged ? this.hooks.staged.preflight(team, input.playbook_id?.trim() || team.playbook_id) : undefined;
    let graph: DelegatedRun['run_graph'];
    if (input.run_graph !== undefined) {
      if (input.staged) throw new ControlPlaneApiError(400, 'invalid_argument', 'Select a DAG or a staged playbook.');
      const candidates: GraphCandidate[] = this.hooks.projectTeam(team).members.flatMap(m => {
        const runtime_ref = m.kind === 'herdr_agent' ? 'rt_herdr_core' : this.ports.store.bots.get(m.member_ref)?.runtime_ref ?? this.ports.defaultRuntimeRef;
        const transport = this.ports.runtimes.get(runtime_ref)?.probe().transport;
        if (runtime_ref !== 'rt_herdr_core' && !transport) return [];
        return [{ member_ref: m.member_ref, runtime_ref, capability_tags: m.capabilities ?? [],
          runtime_kind: runtime_ref === 'rt_herdr_core' ? 'herdr_terminal' : transport === 'acp_stdio' ? 'byoa_acp' : 'bot_llm' }];
      });
      graph = routeTeamRunGraph(input.run_graph, candidates, subagentDepthLimit(team.policy.max_subagent_depth), team.policy.max_fanout ?? MAX_TEAM_MEMBERS);
    }
    const leadBot = this.ports.store.bots.get(team.lead_bot_ref);
    const runtime_ref = input.runtime_ref ?? leadBot?.runtime_ref;
    const worktree_mode: WorktreeMode = input.worktree_mode ?? (input.branch ? 'isolated_worktree' : 'none');
    const preRunId = id('run_wt');
    let leasedWt: WorktreeLease | undefined;
    if (worktree_mode === 'isolated_worktree') {
      const branch = input.branch?.trim() || `wt/${team.team_ref}-${idempotencyKey.slice(0, 8)}`;
      leasedWt = this.ports.worktrees.acquireWorktree(owner, {
        workspace_ref: input.workspace_ref,
        branch,
        writer_run_ref: preRunId,
        team_ref: team.team_ref,
      });
    }
    team.usage.budget_used += 1;
    const explicitArtifactRefs = input.artifact_refs ? this.hooks.normalizeAttachments(owner, input.artifact_refs) : [];
    const rawBrief = input.brief?.trim();
    const assetGrounding = this.hooks.resolveAssetGrounding(owner, rawBrief, explicitArtifactRefs);
    const referencedArtifacts = [...new Set([...explicitArtifactRefs, ...assetGrounding.artifact_refs])];
    const groundedBrief = assetGrounding.grounding_text
      ? rawBrief
        ? `${rawBrief}\n\n${assetGrounding.grounding_text}`
        : assetGrounding.grounding_text
      : rawBrief;
    const run = await this.ports.startRun(owner, goal, 'lead', 'team_dispatch', key, {
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
      depth: 0,
      spawned_by: 'team_dispatch',
      ...(graph ? { run_graph: graph } : {}),
      dispatched_by: { kind: 'team', ref: team.team_ref },
      ...(runtime_ref ? { runtime_ref } : {}),
      ...(input.template_name ? { template_name: input.template_name } : {}),
      ...(leasedWt ? { worktree_ref: leasedWt.worktree_ref, worktree_mode } : {}),
      ...(referencedArtifacts.length ? { referenced_artifact_refs: referencedArtifacts } : {}),
      ...(groundedBrief ? { brief: groundedBrief } : {}),
    });
    run.receipt_ref = `${owner}:${scope}:${idempotencyKey}`;
    // 调用方没指定剧本时用编队缺省剧本
    const playbookId = input.playbook_id?.trim() || team.playbook_id;
    if (playbookId) {
      run.playbook_id = playbookId;
    }
    if (leasedWt) {
      leasedWt.active_writer_run_ref = run.ref;
    }
    if (rawBrief) run.summary = `${rawBrief} · ${run.summary ?? ''}`;
    team.updated_at = now();
    const stagedRun = stagedPlaybook ? this.hooks.staged.begin(owner, team, run, stagedPlaybook, groundedBrief) : undefined;
    this.ports.store.emit(
      'team.dispatched',
      team.team_ref,
      { team_ref: team.team_ref, owner_ref: owner, run_ref: run.ref, goal_ref: goal.ref },
      {
        state: team.state,
        run_status: run.status,
        lead_bot_ref: team.lead_bot_ref,
        ...(run.herdr_terminal_id ? { herdr_terminal_id: run.herdr_terminal_id } : {}),
        ...(run.worktree_ref ? { worktree_ref: run.worktree_ref } : {}),
      },
      team.revision,
    );
    if (rawBrief) {
      this.hooks.postChat(owner, 'team', team.team_ref, {
        author: { kind: 'user' },
        kind: 'text',
        body: rawBrief.slice(0, MAX_MESSAGE_CHARS),
        delivery_state: 'delivered',
        ...(referencedArtifacts.length ? { attachments: referencedArtifacts.slice(0, MAX_MESSAGE_ATTACHMENTS) } : {}),
      });
    }
    this.ports.postChatEvent(
      owner,
      'team',
      team.team_ref,
      'dispatched',
      `已派给 ${this.ports.botName(team.lead_bot_ref)}：「${goal.title}」，开始执行。`,
      { run_ref: run.ref, goal_ref: goal.ref, team_ref: team.team_ref, bot_ref: team.lead_bot_ref },
    );
    this.ports.postChatEvent(owner, 'bot', team.lead_bot_ref, 'run_started', `接到编队「${team.display_name}」的派发，开始处理「${goal.title}」。`, {
      run_ref: run.ref,
      goal_ref: goal.ref,
      team_ref: team.team_ref,
    });
    const out = { replayed: false, run, team: this.hooks.projectTeam(team), ...(stagedRun ? { staged_run_ref: stagedRun.staged_run_ref } : {}), ...this.ports.projectAsyncAdmission(run, run.receipt_ref) };
    this.ports.outbox.recordReceipt(owner, scope, idempotencyKey, digest, out, run.queue_state === 'queued' ? 202 : 201);
    return out;
  }

  async spawnSubagent(
    owner: string,
    parentRef: string,
    input: DelegationInput & {
      brief?: string;
      role?: RunRole;
      member_ref?: string;
      runtime_ref?: string;
      template_name?: string;
      worktree_mode?: WorktreeMode;
      branch?: string;
      workspace_ref?: string;
      artifact_refs?: string[];
    },
    idempotencyKey?: string,
  ) {
    if (!input.node_ref || !idempotencyKey) return this.spawnChildRun(owner, parentRef, input, idempotencyKey);
    const root = this.findRootRun(owner, parentRef);
    const slot = JSON.stringify([owner, root.ref, input.node_ref]);
    const request = JSON.stringify([parentRef, idempotencyKey, input]);
    const prior = this.admittingNodes.get(slot);
    if (prior) {
      if (prior.request !== request) throw new ControlPlaneApiError(409, 'dag_node_admitted', 'This DAG node already has an admission.');
      await prior.done;
      return this.spawnChildRun(owner, parentRef, input, idempotencyKey);
    }
    const done = Promise.resolve().then(() => this.spawnChildRun(owner, parentRef, input, idempotencyKey));
    this.admittingNodes.set(slot, { request, done });
    try { return await done; } finally { this.admittingNodes.delete(slot); }
  }

  /**
   * Staged playbook runs (`routines/orchestrator.ts`): start the next stage as a depth-1 child of the root (lead) run.
   * Same admission, depth, capacity and receipt spine as `spawnSubagent`, minus the active-parent check: a stage starts
   * after the previous stage (often the lead run itself) has already ended.
   */
  async startStageRun(
    owner: string,
    rootRunRef: string,
    input: DelegationInput & {
      brief?: string;
      role?: RunRole;
      bot_ref?: string;
      playbook_id?: string;
      runtime_ref?: string;
      template_name?: string;
      worktree_mode?: WorktreeMode;
      branch?: string;
      workspace_ref?: string;
      /** For `inherit_readonly`: the lease of an earlier stage (e.g. the implementer) to review instead of the root's. */
      inherit_worktree_ref?: string;
    },
    idempotencyKey?: string,
  ) {
    const { bot_ref, playbook_id, inherit_worktree_ref, ...rest } = input;
    return this.spawnChildRun(owner, rootRunRef, rest, idempotencyKey, {
      stage: { ...(bot_ref ? { bot_ref } : {}), ...(playbook_id ? { playbook_id } : {}), ...(inherit_worktree_ref ? { inherit_worktree_ref } : {}) },
    });
  }

  private async spawnChildRun(
    owner: string,
    parentRef: string,
    input: DelegationInput & {
      brief?: string;
      role?: RunRole;
      member_ref?: string;
      runtime_ref?: string;
      template_name?: string;
      worktree_mode?: WorktreeMode;
      branch?: string;
      workspace_ref?: string;
      artifact_refs?: string[];
    },
    idempotencyKey?: string,
    opts: { completedHandoff?: boolean; stage?: { bot_ref?: string; playbook_id?: string; inherit_worktree_ref?: string } } = {},
  ) {
    this.ports.assertWritable();
    const kind = opts.stage ? 'stage' : 'subagent';
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', opts.stage ? 'Stage start requires an Idempotency-Key.' : 'Subagent spawn requires an Idempotency-Key.');
    }
    const parent: DelegatedRun | undefined = this.ports.store.runs.get(parentRef);
    if (!parent || parent.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Parent run not found.');
    const key = `${owner}:run:${parentRef}:${kind}:${idempotencyKey}`;
    const scope = `run:${parentRef}:${kind}`;
    const digest = computeDigest(JSON.stringify(input));
    const receiptReplay = this.ports.outbox.checkReceipt<{
      replayed: boolean;
      run: Run;
      parent: Run;
    }>(owner, scope, idempotencyKey, digest);
    if (receiptReplay) {
      const replayRun = receiptReplay.run;
      return { ...receiptReplay, replayed: true, ...this.ports.projectAsyncAdmission(replayRun, replayRun.receipt_ref ?? `${owner}:${scope}:${idempotencyKey}`) };
    }
    const replayRef = this.ports.store.idempotency.get(key);
    if (replayRef) {
      const replayRun = this.ports.store.runs.get(replayRef)!;
      replayRun.receipt_ref = replayRun.receipt_ref ?? `${owner}:${scope}:${idempotencyKey}`;
      return { replayed: true, run: replayRun, parent, ...this.ports.projectAsyncAdmission(replayRun, replayRun.receipt_ref) };
    }
    const team = parent.team_ref ? this.ports.store.agentTeams.get(parent.team_ref) : undefined;
    const typed = input.node_ref !== undefined || input.can_delegate !== undefined || input.max_depth !== undefined ||
      input.allowed_asset_uris !== undefined || input.constraints !== undefined;
    const roleBased = !typed && (input.role !== undefined || !!opts.stage || !parent.delegation_packet);
    const { depth, ceiling } = assertMayDelegate(this.ports.store, parent, roleBased);
    const root: DelegatedRun = parent.dag_root_ref ? this.findRootRun(owner, parent.ref) : parent;
    const node = root.run_graph?.find(n => n.node_ref === input.node_ref);
    if ((root.run_graph || input.node_ref !== undefined) && !node) throw new ControlPlaneApiError(400, 'dag_node_required', 'Select a node from the admitted graph.');
    if (node) {
      if (this.ports.runtimes.get(node.runtime_ref)?.probe().state !== 'ready') {
        throw new ControlPlaneApiError(409, 'dag_runtime_unavailable', 'The selected DAG executor is unavailable.');
      }
      const siblings = ([...this.ports.store.runs.values()] as DelegatedRun[]).filter(r => r.owner_ref === owner && r.dag_root_ref === root.ref);
      if (siblings.some(r => r.dag_node_ref === node.node_ref)) throw new ControlPlaneApiError(409, 'dag_node_admitted', 'This DAG node already has an execution.');
      if (node.depends_on.some(dep => !siblings.some(r => r.dag_node_ref === dep && r.status === 'completed'))) {
        throw new ControlPlaneApiError(409, 'dag_dependency_pending', 'DAG dependencies must complete first.');
      }
    }
    if (!opts.stage && !(opts.completedHandoff && parent.status === 'completed') && parent.status !== 'accepted' && parent.status !== 'running' && parent.status !== 'waiting_approval') {
      throw new ControlPlaneApiError(409, 'parent_run_not_active', 'Parent run is not active.');
    }
    if (team) {
      this.hooks.assertTeamCanRun(team);
    }
    const goal = this.ports.getGoal(owner, parent.goal_ref);
    if (!goal) throw new ControlPlaneApiError(404, 'not_found', 'Parent goal not found.');

    const role: RunRole = input.role ?? 'researcher';
    const runtime_ref = node?.runtime_ref ?? input.runtime_ref ?? parent.runtime_ref;
    const worktree_mode: WorktreeMode =
      input.worktree_mode ?? (input.branch ? 'isolated_worktree' : 'none');

    const slice = DelegationPacketSchema.pick({ constraints: true, allowed_asset_uris: true, can_delegate: true }).partial().strip().safeParse(input);
    if (!slice.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid delegation constraints or asset URIs.');
    const explicitRefs = this.hooks.normalizeAttachments(owner, input.artifact_refs);
    const rawBrief = input.brief?.trim() || goal.title;
    const requestedUris = input.allowed_asset_uris ?? [];
    const grounding = this.hooks.resolveAssetGrounding(owner, rawBrief, [...explicitRefs, ...requestedUris]);
    const referencedArtifacts = [...new Set([...explicitRefs, ...grounding.artifact_refs])];
    const uris = grounding.resolved.flatMap(raw => {
      const view = raw as PromptGroundingResult['resolved'][number];
      return view.status === 'resolved' ? [view.uri] : [];
    });
    if (requestedUris.some(uri => !uris.includes(uri))) throw new ControlPlaneApiError(403, 'delegation_asset_forbidden', 'Asset is unavailable.');
    if (input.allowed_asset_uris && uris.some(uri => !requestedUris.includes(uri))) {
      throw new ControlPlaneApiError(403, 'delegation_asset_forbidden', 'Task references an asset outside the explicit allowlist.');
    }
    const summary = grounding.grounding_text ? rawBrief + '\n\n' + grounding.grounding_text : rawBrief;
    const packet = makePacket(parent, input, summary, uris, depth, ceiling, node);
    const prompt = JSON.stringify(packet);
    if (prompt.length > MAX_MESSAGE_CHARS) throw new ControlPlaneApiError(400, 'invalid_argument', 'Delegation packet exceeds the queue prompt limit.');

    let worktree_ref: string | undefined;
    const tempWriterId = id('sub_wt');
    if (worktree_mode === 'isolated_worktree') {
      const branch = input.branch?.trim() || `wt/sub-${parent.ref.slice(-6)}-${idempotencyKey.slice(0, 6)}`;
      const lease = this.ports.worktrees.acquireWorktree(owner, {
        workspace_ref: input.workspace_ref,
        branch,
        writer_run_ref: tempWriterId,
        ...(parent.team_ref ? { team_ref: parent.team_ref } : {}),
      });
      worktree_ref = lease.worktree_ref;
    } else if (worktree_mode === 'inherit_readonly') {
      const inheritRef = opts.stage?.inherit_worktree_ref ?? parent.worktree_ref;
      const inheritWt = inheritRef ? this.ports.store.worktrees.get(inheritRef) : undefined;
      if (inheritWt && inheritWt.owner_ref === owner) {
        worktree_ref = inheritWt.worktree_ref;
      }
    }

    if (team) {
      team.usage.budget_used += 1;
    }
    const parentBot = opts.stage?.bot_ref ?? parent.bot_ref ?? (parent.role === 'lead' && parent.team_ref ? this.ports.store.agentTeams.get(parent.team_ref)?.lead_bot_ref : undefined);
    const parentDispatcher: Run['dispatched_by'] = opts.stage && parent.team_ref
      ? { kind: 'team', ref: parent.team_ref }
      : parentBot
        ? { kind: 'bot', ref: parentBot }
        : parent.team_ref
          ? { kind: 'team', ref: parent.team_ref }
          : undefined;
    bindDelegationRuntime(this.ports, runtime_ref ?? this.ports.defaultRuntimeRef);
    watchChildExecutions(this.ports.store);
    const member = node?.member_ref ?? parentBot;
    const link: RunLink & Partial<DelegatedRun> = {
      parent_run_ref: parent.ref,
      depth,
      spawned_by: 'control_plane',
      ...(parentDispatcher ? { dispatched_by: parentDispatcher } : {}),
      bot_ref: member,
      delegation_packet: packet,
      delegated_member_ref: member,
      legacy_depth_error: !typed && ceiling <= 2 && (parent.legacy_depth_error ?? true),
      ...(node ? { dag_node_ref: node.node_ref, dag_root_ref: root.ref } : {}),
      ...(parent.team_ref ? { team_ref: parent.team_ref } : {}),
      runtime_ref: runtime_ref ?? this.ports.defaultRuntimeRef,
      ...(input.template_name ? { template_name: input.template_name } : {}),
      // Stage runs always record the declared mode, even when there is no lease to inherit yet.
      ...(worktree_ref ? { worktree_ref, worktree_mode } : opts.stage && input.worktree_mode ? { worktree_mode } : {}),
      ...(parent.herdr_terminal_id ? { parent_terminal_id: parent.herdr_terminal_id } : {}),
      ...(referencedArtifacts.length ? { referenced_artifact_refs: referencedArtifacts } : {}),
      brief: prompt,
    };
    const run: DelegatedRun = await this.ports.startRun(owner, goal, role, 'subagent', key, link);
    run.receipt_ref = `${owner}:${scope}:${idempotencyKey}`;
    if (opts.stage?.playbook_id) run.playbook_id = opts.stage.playbook_id;
    if (worktree_ref) {
      const wt = this.ports.store.worktrees.get(worktree_ref);
      if (wt) {
        if (worktree_mode === 'isolated_worktree') wt.active_writer_run_ref = run.ref;
        else if (!wt.readonly_run_refs.includes(run.ref)) wt.readonly_run_refs.push(run.ref);
      }
    }
    if (input.brief?.trim()) run.summary = `${input.brief.trim()} · ${run.summary ?? ''}`;
    this.ports.store.emit(
      'run.subagent_spawned',
      parent.ref,
      {
        run_ref: parent.ref,
        goal_ref: parent.goal_ref,
        owner_ref: owner,
        child_run_ref: run.ref,
        ...(parent.team_ref ? { team_ref: parent.team_ref } : {}),
      },
      {
        child_run_ref: run.ref,
        depth,
        role,
        child_status: run.status,
        ...(run.herdr_terminal_id ? { herdr_terminal_id: run.herdr_terminal_id } : {}),
        ...(run.worktree_ref ? { worktree_ref: run.worktree_ref, worktree_mode } : {}),
      },
      parent.revision,
    );
    if (team) {
      const brief = input.brief?.trim().slice(0, 80);
      this.ports.postChatEvent(
        owner,
        'team',
        team.team_ref,
        'handoff',
        `正在询问 ${role} 子 Agent${brief ? `：${brief}` : ''}…`,
        { run_ref: run.ref, team_ref: team.team_ref, goal_ref: parent.goal_ref },
      );
      this.ports.postChatEvent(owner, 'team', team.team_ref, 'subagent_spawned', `已派生子任务，由 ${this.ports.botName(team.lead_bot_ref)} 汇总结果。`, {
        run_ref: run.ref,
        team_ref: team.team_ref,
        goal_ref: parent.goal_ref,
        bot_ref: team.lead_bot_ref,
      });
    }
    const out = { replayed: false, run, parent, ...this.ports.projectAsyncAdmission(run, run.receipt_ref) };
    this.ports.outbox.recordReceipt(owner, scope, idempotencyKey, digest, out, run.queue_state === 'queued' ? 202 : 201);
    return out;
  }

  // ---- Herdr Core lifecycle bridge, Steer, Wait, Worktree & Checkpoint, Attention Triage ----

  listPlaybooks(): readonly TeamPlaybook[] {
    return TEAM_PLAYBOOKS;
  }

  listActionCatalog(query?: string, domain?: string): ActionDescriptor[] {
    return searchActionCatalog(query, domain);
  }

  private findRootRun(owner: string, runRef: string): Run {
    let cur = this.ports.store.runs.get(runRef);
    if (!cur || cur.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    }
    const visited = new Set<string>([cur.ref]);
    while (cur.parent_run_ref) {
      const parent = this.ports.store.runs.get(cur.parent_run_ref);
      if (!parent || parent.owner_ref !== owner || visited.has(parent.ref)) break;
      visited.add(parent.ref);
      cur = parent;
    }
    return cur;
  }

  getRunTree(owner: string, runRef: string): TeamRunTree {
    const rootRun = this.findRootRun(owner, runRef);
    const allOwnerRuns = [...this.ports.store.runs.values()].filter((r) => r.owner_ref === owner);
    const pendingApprovals = [...this.ports.store.approvals.values()].filter(
      (a) => a.owner_ref === owner && a.status === 'pending',
    );
    let total_nodes = 0;
    let running_nodes = 0;
    let completed_nodes = 0;
    let waiting_approval_nodes = 0;
    let unknown_nodes = 0;
    let checkpoint_count = 0;

    const buildNode = (r: Run): TeamRunTreeNode => {
      evaluateChildExecution(this.ports.store, r);
      total_nodes++;
      if (r.status === 'accepted' || r.status === 'running') running_nodes++;
      else if (r.status === 'completed') completed_nodes++;
      else if (r.status === 'waiting_approval') waiting_approval_nodes++;
      else if (r.status === 'unknown' || r.status === 'reconcile_required') unknown_nodes++;

      const chks = this.ports.worktrees.listCheckpointsForRun(owner, r.ref).map((c) => c.checkpoint_ref);
      checkpoint_count += chks.length;
      const aprRefs = pendingApprovals.filter((a) => a.run_ref === r.ref).map((a) => a.ref);
      const wt = r.worktree_ref ? this.ports.store.worktrees.get(r.worktree_ref) : undefined;
      const projected = this.ports.projectRun(r);
      const pane = r.herdr_terminal_id
        ? [...this.ports.store.herdrPanes.values()].find((p) => p.terminal_id === r.herdr_terminal_id)
        : undefined;
      const children = allOwnerRuns
        .filter((c) => c.parent_run_ref === r.ref)
        .map((c) => buildNode(c));

      return {
        run_ref: r.ref,
        ...(r.parent_run_ref ? { parent_run_ref: r.parent_run_ref } : {}),
        depth: r.depth ?? 0,
        role: r.role,
        ...(r.bot_ref ? { bot_ref: r.bot_ref } : {}),
        status: r.status,
        turn_seq: r.turn_seq ?? 1,
        turn_status: r.turn_status ?? (r.status === 'completed' ? 'settled' : 'running'),
        ...(r.herdr_terminal_id ? { herdr_terminal_id: r.herdr_terminal_id } : {}),
        ...(pane ? { herdr_state: pane.state } : {}),
        ...(r.worktree_ref ? { worktree_ref: r.worktree_ref } : {}),
        ...(r.worktree_mode ? { worktree_mode: r.worktree_mode } : {}),
        ...(wt?.branch ? { branch: wt.branch } : {}),
        checkpoint_refs: chks,
        pending_approval_refs: aprRefs,
        needs_you: Boolean(projected.attention?.needs_you),
        summary: r.summary ?? r.trigger,
        children,
      };
    };

    const rootNode = buildNode(rootRun);
    const handoffs = [...this.ports.store.handoffs.values()].filter(
      (h) => h.owner_ref === owner && h.root_run_ref === rootRun.ref,
    );

    const synthesis_state: TeamRunTree['synthesis_state'] =
      unknown_nodes > 0
        ? 'unknown_requires_reconcile'
        : waiting_approval_nodes > 0
          ? 'blocked_by_approvals'
          : running_nodes > 1 || (running_nodes === 1 && rootNode.children.some((c) => ACTIVE_RUN_STATUSES.has(c.status as RunStatus)))
            ? 'running_children'
            : 'ready_for_synthesis';

    return {
      schema_version: 'assistant.team_run_tree.v1',
      root_run_ref: rootRun.ref,
      ...(rootRun.team_ref ? { team_ref: rootRun.team_ref } : {}),
      goal_ref: rootRun.goal_ref,
      ...(rootRun.playbook_id ? { playbook_id: rootRun.playbook_id } : {}),
      synthesis_state,
      stats: {
        total_nodes,
        running_nodes,
        completed_nodes,
        waiting_approval_nodes,
        unknown_nodes,
        checkpoint_count,
        handoff_count: handoffs.length,
      },
      root: rootNode,
      handoffs,
    };
  }

  async handoffSubagent(
    owner: string,
    fromRunRef: string,
    input: {
      to_role?: PlaybookRole;
      stage_id?: string;
      summary?: string;
      findings?: string[];
      next_actions?: string[];
      checkpoint_ref?: string;
      artifact_refs?: string[];
      brief_ref?: string;
      spawn_next?: boolean;
      next_brief?: string;
      next_worktree_mode?: WorktreeMode;
      next_branch?: string;
    },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Stage handoff requires an Idempotency-Key.');
    }
    const fromRun: DelegatedRun | undefined = this.ports.store.runs.get(fromRunRef);
    if (!fromRun || fromRun.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Source run not found.');
    }
    const to_role: PlaybookRole = input.to_role ?? 'reviewer';
    const summaryText = (input.summary ?? '').trim();
    if (!summaryText) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Handoff summary is required.');
    }
    const digest = computeDigest(`${fromRunRef}|${to_role}|${summaryText}|${Boolean(input.spawn_next)}`);
    const cached = this.ports.outbox.checkReceipt<{
      replayed: boolean;
      handoff: TeamHandoffPacket;
      spawned_run?: Run;
    }>(owner, `run:${fromRunRef}:handoff`, idempotencyKey, digest);
    if (cached) return { ...cached, replayed: true };

    if (input.spawn_next && to_role !== 'lead' && fromRun.delegation_packet) assertMayDelegate(this.ports.store, fromRun, true);
    const rootRun = this.findRootRun(owner, fromRun.ref);
    const handoffScan = [
      summaryText,
      input.next_brief ?? '',
      ...(Array.isArray(input.findings) ? input.findings.map(String) : []),
    ].join('\n');
    const handoffGrounding = this.hooks.resolveAssetGrounding(owner, handoffScan);
    const explicitArtifactRefs = Array.isArray(input.artifact_refs) ? input.artifact_refs.map(String) : [];
    const mergedArtifactRefs = [...new Set([...explicitArtifactRefs, ...handoffGrounding.artifact_refs])];

    // 非根 Lead 节点发起交接时，先结算当前阶段并释放并发槽位/写锁，再派生下一阶段角色
    if ((fromRun.depth ?? 0) > 0 && ACTIVE_RUN_STATUSES.has(fromRun.status)) {
      this.ports.finalizeRunTurn(owner, fromRun, summaryText);
      await this.ports.flushRunCheckpoints();
    }
    let spawnedRun: Run | undefined;
    if (input.spawn_next && to_role !== 'lead') {
      const scopedHandoff = !!fromRun.delegation_packet && !fromRun.legacy_depth_error;
      const parentForNext =
        scopedHandoff || ACTIVE_RUN_STATUSES.has(fromRun.status)
          ? fromRun.ref
          : fromRun.parent_run_ref ?? rootRun.ref;
      const defaultWtMode: WorktreeMode =
        input.next_worktree_mode ??
        (to_role === 'implementer' ? 'isolated_worktree' : fromRun.worktree_ref ? 'inherit_readonly' : 'none');
      const spawnRes = await this.spawnChildRun(
        owner,
        parentForNext,
        {
          brief: input.next_brief?.trim() || `[Handoff from ${fromRun.role}] ${summaryText}`,
          role: to_role,
          worktree_mode: defaultWtMode,
          ...(input.next_branch ? { branch: input.next_branch } : {}),
          ...(handoffGrounding.artifact_refs.length ? { artifact_refs: handoffGrounding.artifact_refs } : {}),
        },
        `${idempotencyKey}:spawn`,
        { completedHandoff: scopedHandoff },
      );
      spawnedRun = spawnRes.run;
    }

    // A brief Run's handoff always carries its brief; an explicit brief_ref must belong to this owner.
    const handoffBrief = input.brief_ref ? this.ports.briefs.get(owner, String(input.brief_ref)).brief_ref : [...this.ports.briefs.briefs.values()].find((b) => b.owner_ref === owner && b.run_refs.includes(fromRun.ref))?.brief_ref;
    const packet: TeamHandoffPacket = {
      schema_version: 'assistant.team_handoff.v1',
      handoff_ref: id('handoff'),
      owner_ref: owner,
      ...(fromRun.team_ref ? { team_ref: fromRun.team_ref } : {}),
      root_run_ref: rootRun.ref,
      from_run_ref: fromRun.ref,
      ...(spawnedRun ? { to_run_ref: spawnedRun.ref } : {}),
      from_role: fromRun.role,
      to_role,
      ...(input.stage_id ? { stage_id: input.stage_id } : {}),
      summary: summaryText,
      findings: Array.isArray(input.findings) ? input.findings.map(String) : [],
      next_actions: Array.isArray(input.next_actions) ? input.next_actions.map(String) : [],
      ...(fromRun.worktree_ref ? { worktree_ref: fromRun.worktree_ref } : {}),
      ...(input.checkpoint_ref ?? fromRun.latest_checkpoint_ref
        ? { checkpoint_ref: input.checkpoint_ref ?? fromRun.latest_checkpoint_ref }
        : {}),
      artifact_refs: mergedArtifactRefs,
      ...(handoffBrief ? { brief_ref: handoffBrief } : {}),
      created_at: now(),
    };
    this.ports.store.handoffs.set(packet.handoff_ref, packet);
    this.ports.store.emit(
      'run.handoff_created',
      fromRun.ref,
      {
        run_ref: fromRun.ref,
        root_run_ref: rootRun.ref,
        goal_ref: fromRun.goal_ref,
        owner_ref: owner,
        ...(fromRun.team_ref ? { team_ref: fromRun.team_ref } : {}),
      },
      {
        handoff_ref: packet.handoff_ref,
        from_role: packet.from_role,
        to_role: packet.to_role,
        ...(spawnedRun ? { to_run_ref: spawnedRun.ref } : {}),
      },
      fromRun.revision,
    );
    if (fromRun.team_ref) {
      this.ports.postChatEvent(
        owner,
        'team',
        fromRun.team_ref,
        'handoff',
        `阶段交接（${packet.from_role} -> ${packet.to_role}）：${summaryText.slice(0, 120)}`,
        {
          run_ref: fromRun.ref,
          ...(spawnedRun ? { child_run_ref: spawnedRun.ref } : {}),
          team_ref: fromRun.team_ref,
          goal_ref: fromRun.goal_ref,
        },
      );
    }
    const out = { replayed: false, handoff: packet, ...(spawnedRun ? { spawned_run: spawnedRun } : {}) };
    this.ports.outbox.recordReceipt(owner, `run:${fromRunRef}:handoff`, idempotencyKey, digest, out, 201);
    return out;
  }
}
