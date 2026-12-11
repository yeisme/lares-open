import { formatLaresAssetUri } from '../../../packages/contracts/src/asset-uri.js';
import { isSensitivePathDenied } from '../../../packages/contracts/src/assets-hub.js';
import { canReadMemory as canReadSpaceMemory } from '../../../packages/contracts/src/social-workos.js';
import {
  SWARM_SITUATIONAL_BRIEF_SCHEMA,
  type HandoffProposal,
  type SwarmSituationalBrief,
  type SwarmWorkerStatusLight,
} from '../../../packages/contracts/src/swarm-blackboard.js';
import { assetAndMemoryFor, type AssetActor } from '../assets-hub/asset-and-memory-service.js';
import { isArtifactSensitive } from '../assets-hub/uri-resolver.js';
import { memoryWorkspace } from '../auth/workspace-policy.js';
import type { AgentTeam, ControlPlane, Run } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { gatewayBudgetLimits } from '../gateway/budget.js';
import { stripSecretText } from '../import/secrets.js';
import type { DelegatedRun } from '../subagents/delegation.js';
import type { ChildExecution } from '../subagents/execution.js';
import { threadKey } from '../shared/threads.js';
import { collaborationFor, teamsFor } from './service.js';
import type { GroupThread } from './collaboration.js';
import {
  extractBoardMentions,
  getSwarmBoardOrchestration,
  listSwarmBoardPendingRulings,
} from './swarm-board.js';

export interface SituationalBriefOptions {
  compact?: boolean;
  teamRef?: string;
  viewerBotRef?: string;
  actor?: AssetActor;
  canReadMemory?: boolean;
  allowedAssetUris?: readonly string[];
  incognito?: boolean;
  isLeafDelegation?: boolean;
  dailyTokenBudget?: { limit: number; remaining: number };
  nowMs?: number;
}

const LOCKED_REDACTED = '[redacted:device_locked]';
const ACTIVE_RUN_STATUSES = new Set(['accepted', 'running']);
const BLOCKED_RUN_STATUSES = new Set(['waiting_approval', 'unknown', 'reconcile_required']);
const FAILED_RUN_STATUSES = new Set(['failed', 'permission_denied']);

export function estimateJsonTokens(value: unknown): number {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  let weightedChars = 0;
  for (let i = 0; i < json.length; i += 1) {
    // Count non-ASCII / CJK characters conservatively as ~1.5x ASCII token weight.
    weightedChars += json.charCodeAt(i) > 127 ? 1.5 : 1;
  }
  return Math.ceil(weightedChars / 3.8);
}

function toHandle(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || raw.trim().toLowerCase();
}

function scrub(text: string, locked: boolean, maxLen: number): string {
  if (locked) return LOCKED_REDACTED;
  const cleaned = stripSecretText(text).text.replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, Math.max(1, maxLen - 1))}…` : cleaned;
}

function workerLight(teamState: AgentTeam['state'], workerRuns: Run[], botLiveState?: string): SwarmWorkerStatusLight {
  if (teamState === 'paused') return 'paused';
  if (workerRuns.some((r) => ACTIVE_RUN_STATUSES.has(r.status))) return 'working';
  if (workerRuns.some((r) => BLOCKED_RUN_STATUSES.has(r.status))) return 'blocked';
  if (workerRuns.some((r) => r.queue_state === 'queued')) return 'waiting';
  if (workerRuns.length > 0 && workerRuns.every((r) => FAILED_RUN_STATUSES.has(r.status))) return 'failed';
  if (botLiveState === 'busy') return 'working';
  if (workerRuns.length > 0) return 'waiting';
  return 'idle';
}

export function isLeafDelegationThread(control: ControlPlane, threadKeyValue?: string): boolean {
  if (!threadKeyValue || !threadKeyValue.startsWith('run:')) return false;
  const runRef = threadKeyValue.slice(4);
  const run = control.store.runs.get(runRef) as DelegatedRun | undefined;
  return Boolean(run && (run.parent_run_ref || run.delegation_packet));
}

export function botParticipatesInActiveTeam(control: ControlPlane, owner: string, botRef: string): boolean {
  if (teamsFor(control).membershipsOf(owner, botRef).some((m) => m.state === 'active')) {
    return true;
  }
  const orgTeams = collaborationFor(control).orgTeams(owner);
  return orgTeams.some(
    (t) => t.state === 'active' && t.members.some((m) => m.kind === 'bot' && m.member_ref === botRef),
  );
}

function resolveViewerSpace(control: ControlPlane, owner: string, botRef?: string): string | null {
  if (!botRef) return null;
  const svc = collaborationFor(control).social.svc;
  for (const space of svc.listSpaces(owner)) {
    if (space.bot_refs.includes(botRef)) return space.ref;
  }
  return null;
}

function fitToTokenBudget(brief: SwarmSituationalBrief, maxTokens: number): SwarmSituationalBrief {
  const recalc = () => {
    brief.estimated_tokens = 0;
    const est = estimateJsonTokens(brief);
    brief.estimated_tokens = est;
    return est;
  };

  if (recalc() <= maxTokens) return brief;

  // Step 1: First shorten long post bodies while keeping last 5 posts per active team, then trim secondary lists before reducing post count.
  for (const bodyLimit of [100, 64, 48]) {
    for (const t of brief.active_teams) {
      t.recent_board_posts = t.recent_board_posts.slice(-5).map((p) => ({
        ...p,
        body: p.body.length > bodyLimit ? `${p.body.slice(0, Math.max(1, bodyLimit - 1))}…` : p.body,
        mentions: p.mentions.slice(0, 3),
      }));
    }
    if (recalc() <= maxTokens) return brief;
  }

  // Step 2: Trim secondary lists (handoffs, shared assets, goals) while keeping 5 posts intact.
  brief.handoff_proposals = brief.handoff_proposals.slice(0, 2).map((h) => ({
    ...h,
    summary: h.summary.slice(0, 40),
  }));
  brief.shared_assets = brief.shared_assets.slice(0, 6);
  brief.active_goals = brief.active_goals.slice(0, 4).map((g) => ({
    ...g,
    title: g.title.slice(0, 40),
  }));
  if (recalc() <= maxTokens) return brief;

  // Step 2b: Only now progressively reduce post count if still above budget (e.g. compact=1 <=400 tokens).
  for (const [postLimit, bodyLimit] of [
    [4, 48],
    [3, 48],
    [2, 40],
    [1, 36],
    [0, 0],
  ] as const) {
    for (const t of brief.active_teams) {
      t.recent_board_posts = t.recent_board_posts.slice(-postLimit).map((p) => ({
        ...p,
        body: p.body.length > bodyLimit ? `${p.body.slice(0, Math.max(1, bodyLimit - 1))}…` : p.body,
        mentions: p.mentions.slice(0, 2),
      }));
    }
    if (recalc() <= maxTokens) return brief;
  }

  // Step 3: Trim workers per team and gate arrays (preserving truthful pending_human_gates.total).
  brief.handoff_proposals = [];
  brief.shared_assets = brief.shared_assets.slice(0, 2);
  brief.pending_human_gates.approvals = brief.pending_human_gates.approvals.slice(0, 2).map((a) => ({
    ...a,
    summary: a.summary.slice(0, 32),
  }));
  brief.pending_human_gates.memory_proposals = brief.pending_human_gates.memory_proposals.slice(0, 2);
  brief.pending_human_gates.rulings = brief.pending_human_gates.rulings.slice(0, 2).map((r) => ({
    ...r,
    question: r.question.slice(0, 32),
  }));
  brief.pending_human_gates.unknown_reconcile = brief.pending_human_gates.unknown_reconcile.slice(0, 2).map((u) => ({
    ...u,
    summary: u.summary.slice(0, 32),
  }));
  for (const t of brief.active_teams) {
    t.workers = t.workers.slice(0, 3);
    t.recent_board_posts = [];
  }
  if (recalc() <= maxTokens) return brief;

  // Step 4: Hard compact clamp for extreme stress (e.g., 30 teams in compact=1 <= 400 tokens).
  brief.shared_assets = [];
  brief.active_goals = brief.active_goals.slice(0, 2);
  brief.pending_human_gates.approvals = brief.pending_human_gates.approvals.slice(0, 1);
  brief.pending_human_gates.memory_proposals = [];
  brief.pending_human_gates.rulings = brief.pending_human_gates.rulings.slice(0, 1);
  brief.pending_human_gates.unknown_reconcile = brief.pending_human_gates.unknown_reconcile.slice(0, 1);
  while (brief.active_teams.length > 1 && recalc() > maxTokens) {
    brief.active_teams.pop();
  }
  while (brief.active_teams.length === 1 && brief.active_teams[0]!.workers.length > 1 && recalc() > maxTokens) {
    brief.active_teams[0]!.workers.pop();
  }
  if (recalc() > maxTokens) {
    brief.active_goals = [];
    brief.active_teams = [];
    brief.pending_human_gates.approvals = [];
    brief.pending_human_gates.rulings = [];
    brief.pending_human_gates.unknown_reconcile = [];
    delete brief.budget_headroom.team_caps_minor;
    delete brief.fleet_summary;
    recalc();
  }
  return brief;
}

export function projectSwarmSituationalBrief(
  control: ControlPlane,
  owner: string,
  options: SituationalBriefOptions = {},
): SwarmSituationalBrief {
  if (options.actor && options.actor.owner_ref !== owner) {
    throw new ControlPlaneApiError(403, 'permission_denied', 'Workspace actor does not match owner partition.');
  }
  if (options.incognito) {
    throw new ControlPlaneApiError(403, 'incognito_blocked', 'Swarm situational brief is disabled in incognito mode.');
  }
  if (options.isLeafDelegation) {
    throw new ControlPlaneApiError(
      403,
      'leaf_delegation_isolated',
      'Swarm situational brief is disabled for leaf DelegationPacket subagents.',
    );
  }

  const nowMs = options.nowMs ?? Date.now();
  const compact = options.compact === true;
  const maxTokens = compact ? 400 : 2000;
  const locked = Boolean(options.actor?.device_locked || control.store.deviceLocked.get(owner));
  const workspaceRef = options.actor?.workspace_ref ?? memoryWorkspace(owner);
  const viewerBotRef = options.viewerBotRef?.trim() || undefined;
  const canReadMem = options.canReadMemory !== false;
  const allowedUriSet = options.allowedAssetUris ? new Set(options.allowedAssetUris) : undefined;
  const store = control.store;

  const viewerActor: AssetActor = options.actor ?? {
    owner_ref: owner,
    workspace_ref: workspaceRef,
    user_ref: viewerBotRef ?? owner,
    actor_kind: viewerBotRef ? 'bot_actor' : 'human',
    caller_depth: viewerBotRef ? 1 : 0,
    caller_source: viewerBotRef ? 'herdr_plugin' : 'session',
    device_locked: locked,
    role: viewerBotRef ? 'member' : 'owner',
  };

  // 1. Active goals (never claim completed without evidence; exclude terminal states).
  const evidenceByGoal = new Set<string>();
  for (const ev of store.evidence.values()) {
    if (ev.owner_ref === owner) evidenceByGoal.add(ev.goal_ref);
  }
  const activeGoals = [...store.goals.values()]
    .filter((g) => g.owner_ref === owner && g.status !== 'completed' && g.status !== 'cancelled')
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, compact ? 3 : 8)
    .map((g) => ({
      goal_ref: g.ref,
      title: scrub(g.title, locked, compact ? 40 : 80),
      status: g.status,
      has_completion_evidence: evidenceByGoal.has(g.ref),
    }));

  // 2. Active teams + worker status lights + last 5 #seq blackboard posts per active team.
  const viewerSpace = resolveViewerSpace(control, owner, viewerBotRef);
  const collab = collaborationFor(control);
  const coreTeams = teamsFor(control).list(owner).filter((t) => t.state !== 'archived');
  const orgTeams = collab.orgTeams(owner).filter((t) => {
    if (t.state === 'archived') return false;
    if (!viewerBotRef || !viewerSpace) return true;
    const group = collab.social.svc.repo.get<GroupThread>('group', t.team_ref, owner);
    if (!group?.space_ref) return true;
    return canReadSpaceMemory(
      { space_ref: group.space_ref, tier: 'space_board', owner_ref: viewerBotRef },
      { space_ref: viewerSpace, bot_ref: viewerBotRef },
    );
  });
  let teams: AgentTeam[] = [...coreTeams, ...orgTeams];
  if (options.teamRef) {
    teams = teams.filter((t) => t.team_ref === options.teamRef);
  }
  if (viewerBotRef) {
    // Prioritize teams this bot participates in so token trimming preserves its immediate swarm first.
    teams.sort((a, b) => {
      const aMember = a.members.some((m) => m.member_ref === viewerBotRef) ? 0 : 1;
      const bMember = b.members.some((m) => m.member_ref === viewerBotRef) ? 0 : 1;
      if (aMember !== bMember) return aMember - bMember;
      return b.updated_at.localeCompare(a.updated_at);
    });
  }

  const allOwnerRuns = [...store.runs.values()].filter((r) => r.owner_ref === owner);
  const maxTeams = compact ? 3 : 8;
  const maxPostsPerTeam = compact ? 2 : 5;
  const maxBodyLen = compact ? 56 : 160;
  const activeTeamRefs = new Set<string>();

  const activeTeams = teams.slice(0, maxTeams).map((team) => {
    activeTeamRefs.add(team.team_ref);
    const teamRuns = allOwnerRuns.filter((r) => r.team_ref === team.team_ref);
    const workers = team.members.slice(0, compact ? 4 : 12).map((member) => {
      const bot = member.kind === 'bot' ? store.bots.get(member.member_ref) : undefined;
      const herdr = member.kind === 'herdr_agent' ? store.herdrPanes.get(member.member_ref) : undefined;
      const displayName = bot?.display_name ?? herdr?.agent_ref ?? member.member_ref;
      const workerRuns = teamRuns
        .filter((r) => r.bot_ref === member.member_ref || (member.role === 'lead' && !r.bot_ref))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const activeRun =
        workerRuns.find((r) => ACTIVE_RUN_STATUSES.has(r.status) || BLOCKED_RUN_STATUSES.has(r.status)) ?? null;
      return {
        worker_ref: member.member_ref,
        handle: toHandle(displayName),
        display_name: scrub(displayName, false, 40),
        kind: member.kind,
        role: member.role,
        status_light: workerLight(team.state, workerRuns, bot?.live_owner_state),
        active_run_ref: activeRun?.ref ?? null,
      };
    });

    const rawBoard = store.chatMessages.get(threadKey('team', team.team_ref)) ?? [];
    const recentBoardPosts = rawBoard.slice(-maxPostsPerTeam).map((msg) => {
      const mentions = extractBoardMentions(msg.body);
      const authorName =
        msg.author.kind === 'bot' && msg.author.ref
          ? (store.bots.get(msg.author.ref)?.display_name ?? msg.author.ref)
          : (msg.author.ref ?? msg.author.kind);
      return {
        seq: msg.seq,
        seq_label: `#${msg.seq}`,
        author_kind: msg.author.kind,
        author_name: scrub(authorName, false, 32),
        body: scrub(msg.body, locked, maxBodyLen),
        mentions: locked ? [] : mentions.slice(0, 6),
        is_done: /\[done\]/i.test(msg.body),
        created_at: msg.created_at,
      };
    });

    const boardOrch = getSwarmBoardOrchestration(control, owner, team.team_ref);
    let orchestrationStatus: 'idle' | 'active' | 'suspended_for_ruling' = boardOrch.status;
    if (orchestrationStatus !== 'suspended_for_ruling' && team.group_ref) {
      const socialGroup = collab.social.svc.repo.get('group', team.group_ref, owner);
      if (socialGroup && collab.social.svc.orch(owner, team.group_ref).status === 'suspended_for_ruling') {
        orchestrationStatus = 'suspended_for_ruling';
      }
    }

    return {
      team_ref: team.team_ref,
      display_name: scrub(team.display_name, false, 48),
      state: team.state,
      ...(team.group_ref ? { group_ref: team.group_ref } : {}),
      ...(team.goal_ref ? { goal_ref: team.goal_ref } : {}),
      orchestration_status: orchestrationStatus,
      workers,
      recent_board_posts: recentBoardPosts,
    };
  });

  // 3. Pending human gates (approvals, memory_proposals, rulings, unknown_reconcile).
  const approvals = [
    ...[...store.approvals.values()]
      .filter((a) => a.owner_ref === owner && a.status === 'pending')
      .map((a) => ({
        approval_ref: a.ref,
        kind: a.kind ?? 'run_approval',
        summary: scrub(a.subagent_label || a.feedback || `Pending approval for ${a.run_ref}`, locked, 80),
        run_ref: a.run_ref ?? null,
      })),
    ...[...store.actionIntents.values()]
      .filter((i) => i.owner_ref === owner && i.status === 'awaiting_approval')
      .map((i) => ({
        approval_ref: i.resource_id,
        kind: 'action_intent',
        summary: scrub(i.preview_summary || i.preview_title || i.target_owner, locked, 80),
        risk_tier: i.risk_tier,
        run_ref: null,
      })),
  ];

  const governance = assetAndMemoryFor(store);
  const memoryProposals = canReadMem
    ? governance.listPendingProposalDigests(owner, workspaceRef).map((p) => ({
        proposal_ref: p.proposal_ref,
        memory_key: scrub(p.memory_key, locked, 64),
        bot_ref: p.bot_ref,
        status: p.status,
      }))
    : [];

  const boardRulings = listSwarmBoardPendingRulings(control, owner).map((r) => ({
    ruling_ref: r.ruling_ref,
    scope_ref: r.team_ref,
    reason: r.reason,
    question: scrub(r.question, locked, 80),
  }));
  const socialRulings: Array<{ ruling_ref: string; scope_ref: string; reason: string; question: string }> = [];
  for (const group of collab.social.svc.repo.list<GroupThread>('group', owner)) {
    if (viewerBotRef && viewerSpace && group.space_ref !== viewerSpace) continue;
    const orch = collab.social.svc.orch(owner, group.ref);
    if (orch.status === 'suspended_for_ruling' && orch.pending_ruling) {
      socialRulings.push({
        ruling_ref: orch.pending_ruling.ruling_ref,
        scope_ref: group.ref,
        reason: orch.pending_ruling.reason,
        question: scrub(String(orch.pending_ruling.block?.question ?? 'Pending human ruling'), locked, 80),
      });
    }
  }
  const rulings = [...boardRulings, ...socialRulings];

  const unknownRuns = allOwnerRuns
    .filter((r) => r.status === 'unknown' || r.status === 'reconcile_required' || Boolean((r as ChildExecution).reconcile_required))
    .map((r) => ({
      kind: 'run' as const,
      ref: r.ref,
      summary: scrub(r.summary ?? `Run ${r.status}`, locked, 64),
    }));
  const unknownIntents = [...store.actionIntents.values()]
    .filter((i) => i.owner_ref === owner && (i.status === 'unknown' || i.status === 'reconcile_required'))
    .map((i) => ({
      kind: 'action_intent' as const,
      ref: i.resource_id,
      summary: scrub(i.preview_summary || i.preview_title || i.target_owner, locked, 64),
    }));
  const reservations = control.gateway.reservations.memory.list(owner);
  const unknownReservations = reservations
    .filter((r) => r.reconcile_required > 0)
    .map((r) => ({
      kind: 'reservation' as const,
      ref: r.reservation_ref,
      summary: `held_unknown=${r.held_unknown_minor} ${r.currency}`,
    }));
  const unknownReconcile = [...unknownRuns, ...unknownIntents, ...unknownReservations];
  const pendingGatesTotal = approvals.length + memoryProposals.length + rulings.length + unknownReconcile.length;

  // 4. Shared lares://asset/... URIs (ACL-filtered, denylist-filtered, lock-redacted).
  const assetMap = new Map<string, { uri: string; kind: string; title: string }>();
  for (const item of governance.listAccessibleAssetDigests(viewerActor, allowedUriSet)) {
    assetMap.set(item.uri, item);
  }
  const activeGoalRefs = new Set(activeGoals.map((g) => g.goal_ref));
  for (const art of store.artifacts.values()) {
    if (art.owner_ref !== owner || art.trashed_at) continue;
    const uri = formatLaresAssetUri(art.artifact_ref);
    if (assetMap.has(uri)) continue;
    if (allowedUriSet && !allowedUriSet.has(uri)) continue;
    if (isSensitivePathDenied(art.title)) continue;
    if (locked && isArtifactSensitive(art)) continue;
    // If governed ACL entries exist for this asset URI, enforce strict ACL membership.
    if (governance.hasAclEntries(owner, workspaceRef, uri)) {
      if (!governance.canReadUri(viewerActor, uri)) continue;
    } else if (viewerBotRef) {
      // Without explicit ACL grant, bots only see artifacts scoped to their teams, active goals, or themselves.
      const teamScoped = Boolean(art.team_ref && activeTeamRefs.has(art.team_ref));
      const goalScoped = Boolean(art.goal_ref && activeGoalRefs.has(art.goal_ref));
      const selfScoped = art.bot_ref === viewerBotRef;
      if (!teamScoped && !goalScoped && !selfScoped) continue;
    }
    assetMap.set(uri, {
      uri,
      kind: art.kind,
      title: scrub(art.title, false, 64),
    });
  }
  const sharedAssets = [...assetMap.values()].slice(0, compact ? 4 : 12);

  // 5. Pending cross-bot / team handoff proposals.
  const handoffProposals: HandoffProposal[] = [...store.botHandoffs.values()]
    .filter((h) => h.owner_ref === owner && h.state === 'pending')
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, compact ? 2 : 6)
    .map((h) => ({
      handoff_ref: h.handoff_ref,
      mode: h.mode,
      from_bot_ref: h.from.bot_ref,
      to_kind: h.to.kind,
      to_ref: h.to.ref,
      summary: scrub(h.summary, locked, 80),
      state: h.state,
      created_at: h.created_at,
      updated_at: h.updated_at,
    }));

  // 6. Budget headroom (never zero unknown holds).
  const limits = gatewayBudgetLimits();
  const heldUnknownMinor = reservations.reduce((sum, r) => sum + r.held_unknown_minor, 0);
  const reconcileRequiredCount = reservations.filter((r) => r.reconcile_required > 0).length;
  const botRemainingMinor = viewerBotRef
    ? control.gateway.reservations.memory.remaining(owner, viewerBotRef, limits)
    : (() => {
        const day = new Date(nowMs).toISOString().slice(0, 10);
        const committedToday = reservations
          .filter((r) => r.day === day && r.currency === limits.currency)
          .reduce((sum, r) => sum + (r.state === 'open' ? r.reserved_minor : r.spent_minor + r.held_unknown_minor), 0);
        return Math.max(0, limits.limit_minor - committedToday);
      })();

  const teamCapsMinor: Record<string, number> = {};
  if (limits.caps?.team !== undefined) {
    for (const t of activeTeams) teamCapsMinor[t.team_ref] = limits.caps.team;
  }

  // 7. Fleet pane summary.
  const ownerPanes = [...store.herdrPanes.values()].filter((p) => p.owner_ref === owner);
  const activeThreads = ownerPanes.filter((p) => p.state === 'working').length;
  const blockedPanes = ownerPanes.filter((p) => p.state === 'blocked' || p.state === 'events_lost').length;

  const brief: SwarmSituationalBrief = {
    schema: SWARM_SITUATIONAL_BRIEF_SCHEMA,
    generated_at: new Date(nowMs).toISOString(),
    workspace_ref: workspaceRef,
    compact,
    device_locked: locked,
    redacted: locked,
    token_budget_target: maxTokens,
    estimated_tokens: 0,
    viewer: {
      kind: viewerBotRef ? 'bot' : 'human',
      ref: viewerBotRef ?? owner,
      can_read_memory: canReadMem,
    },
    active_goals: activeGoals,
    active_teams: activeTeams,
    pending_human_gates: {
      approvals: approvals.slice(0, compact ? 2 : 6),
      memory_proposals: memoryProposals.slice(0, compact ? 2 : 6),
      rulings: rulings.slice(0, compact ? 2 : 6),
      unknown_reconcile: unknownReconcile.slice(0, compact ? 2 : 6),
      total: pendingGatesTotal,
    },
    shared_assets: sharedAssets,
    handoff_proposals: handoffProposals,
    budget_headroom: {
      currency: limits.currency,
      bot_limit_minor: limits.limit_minor,
      bot_remaining_minor: botRemainingMinor,
      ...(Object.keys(teamCapsMinor).length > 0 ? { team_caps_minor: teamCapsMinor } : {}),
      held_unknown_minor: heldUnknownMinor,
      reconcile_required_count: reconcileRequiredCount,
      ...(options.dailyTokenBudget
        ? {
            daily_token_budget: options.dailyTokenBudget.limit,
            daily_tokens_remaining: options.dailyTokenBudget.remaining,
          }
        : {}),
    },
    fleet_summary: {
      active_threads: activeThreads,
      blocked_panes: blockedPanes,
    },
  };

  return fitToTokenBudget(brief, maxTokens);
}

/**
 * Helper used by `StewardService.executeReply` to inject situational awareness ONLY for
 * non-incognito, non-leaf-delegation Bots participating in >= 1 active Team.
 */
export function buildBotPromptSituationalBrief(
  control: ControlPlane,
  owner: string,
  botRef: string,
  opts: {
    incognito?: boolean;
    threadKey?: string;
    isLeafDelegation?: boolean;
    canReadMemory?: boolean;
    dailyTokenBudget?: { limit: number; remaining: number };
  } = {},
): SwarmSituationalBrief | null {
  if (opts.incognito === true) return null;
  if (opts.isLeafDelegation === true || isLeafDelegationThread(control, opts.threadKey)) return null;
  if (!botParticipatesInActiveTeam(control, owner, botRef)) return null;
  return projectSwarmSituationalBrief(control, owner, {
    viewerBotRef: botRef,
    compact: false,
    canReadMemory: opts.canReadMemory,
    dailyTokenBudget: opts.dailyTokenBudget,
  });
}

export { projectSwarmSituationalBrief as buildSwarmSituationalBrief };
