import { CapabilityTagsSchema } from '../../../packages/contracts/src/dag-triage.js';
import type {
  AgentTeam,
  AgentTeamMember,
  AgentTeamMemberRole,
  AgentTeamPolicy,
  ControlPlane,
} from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { TEAM_PLAYBOOKS } from '../team-playbooks.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import {
  evaluateRunAdmission,
  holdsActiveSlot,
  isUnknownReservation,
  projectTeamReservations,
} from '../queue/admission-boundary.js';
import { threadKey } from '../shared/threads.js';
import {
  DEFAULT_MAX_QUEUED_RUNS,
  MAX_SUBAGENT_DEPTH_CEILING,
  MAX_TEAM_MEMBERS,
  TEAM_COLLABORATION_MODES,
  type TeamCollaborationMode,
} from './constants.js';
import { SEEDED_TEAM_PROJECTIONS } from './seed.js';

export type TeamCreateInput = {
  display_name?: string;
  purpose?: string;
  lead_bot_ref?: string;
  goal_ref?: string;
  group_ref?: string;
  members?: { member_ref: string; kind: AgentTeamMember['kind']; role?: AgentTeamMemberRole; capabilities?: string[] }[];
  policy?: Partial<AgentTeamPolicy>;
};

export type TeamUpdateInput = {
  display_name?: string;
  purpose?: string;
  goal_ref?: string;
  group_ref?: string | null;
  policy?: Partial<AgentTeamPolicy>;
  playbook_id?: unknown;
  collaboration_mode?: unknown;
  expected_revision?: number;
};

export type TeamMemberInput = { member_ref?: string; kind?: AgentTeamMember['kind']; role?: AgentTeamMemberRole; capabilities?: string[]; expected_revision?: number };

function memberCapabilities(tags: string[] | undefined) {
  if (tags === undefined) return {};
  const parsed = CapabilityTagsSchema.safeParse(tags);
  if (!parsed.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid team member capabilities.');
  return { capabilities: parsed.data };
}

/**
 * Team 世界：多 Bot 编队的名册、治理策略（并发/队列/预算/审批上限）与状态。
 * 派发（dispatchToTeam / 子 Agent）仍在 core.ts，因为它与异步受理、outbox 回执脊柱耦合；
 * 这里只持有编队本身的规则，core.ts 保留同签名的一行委托。
 */
export class TeamService {
  constructor(private readonly cp: ControlPlane) {}

  private get store() {
    return this.cp.store;
  }

  activeRuns(teamRef: string) {
    return projectTeamReservations(this.store, teamRef).active_runs;
  }

  queuedRuns(teamRef: string) {
    return projectTeamReservations(this.store, teamRef).queued_runs;
  }

  private budgetReserved(teamRef: string) {
    return projectTeamReservations(this.store, teamRef).budget_reserved;
  }

  project(team: AgentTeam): AgentTeam {
    const reservations = projectTeamReservations(this.store, team.team_ref);
    const seeded = SEEDED_TEAM_PROJECTIONS[team.team_ref];
    return {
      ...team,
      members: team.members.map((m) => {
        const seededMember = seeded?.members[m.member_ref];
        const capabilities = m.capabilities;
        return {
          ...m,
          ...(capabilities === null
            ? { capabilities: null }
            : capabilities !== undefined
              ? { capabilities: [...capabilities] }
              : seededMember?.capabilities !== undefined
                ? { capabilities: [...seededMember.capabilities] }
                : {}),
          ...(m.max_concurrent_runs !== undefined
            ? { max_concurrent_runs: m.max_concurrent_runs }
            : seededMember?.max_concurrent_runs !== undefined
              ? { max_concurrent_runs: seededMember.max_concurrent_runs }
              : {}),
        };
      }),
      policy: { ...team.policy },
      ...(team.dependencies === null
        ? { dependencies: null }
        : team.dependencies !== undefined
          ? { dependencies: team.dependencies.map((dependency) => ({ ...dependency })) }
          : seeded?.dependencies !== undefined
            ? { dependencies: seeded.dependencies.map((dependency) => ({ ...dependency })) }
            : {}),
      ...(team.handoffs === null
        ? { handoffs: null }
        : team.handoffs !== undefined
          ? { handoffs: team.handoffs.map((handoff) => ({ ...handoff })) }
          : seeded?.handoffs !== undefined
            ? { handoffs: seeded.handoffs.map((handoff) => ({ ...handoff })) }
            : {}),
      usage: {
        ...team.usage,
        active_runs: reservations.active_runs,
        queued_runs: reservations.queued_runs,
        budget_reserved: reservations.budget_reserved,
        max_queued_runs: team.policy.max_queued_runs ?? DEFAULT_MAX_QUEUED_RUNS,
      },
    };
  }

  require(owner: string, teamRef: string) {
    const team = this.store.agentTeams.get(teamRef);
    if (!team || team.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Agent team not found.');
    }
    return team;
  }

  checkRevision(team: AgentTeam, ifMatch?: string, expected?: number) {
    const expectedRevision = expected ?? (ifMatch ? Number(ifMatch) : undefined);
    if (expectedRevision !== undefined && expectedRevision !== team.revision) {
      throw new ControlPlaneApiError(
        409,
        'revision_conflict',
        'Agent team revision changed on another surface; refresh snapshot before retrying.',
        true,
        'fetch_latest_and_repreview',
      );
    }
  }

  touch(team: AgentTeam, eventType: string, data: Record<string, unknown> = {}) {
    team.revision++;
    team.updated_at = now();
    this.store.emit(
      eventType,
      team.team_ref,
      { team_ref: team.team_ref, owner_ref: team.owner_ref, ...(team.goal_ref ? { goal_ref: team.goal_ref } : {}) },
      { state: team.state, ...data },
      team.revision,
    );
    return this.project(team);
  }

  resolveMember(owner: string, memberRef: string, kind: AgentTeamMember['kind']) {
    const exists =
      kind === 'bot'
        ? this.store.bots.get(memberRef)?.owner_ref === owner
        : this.store.herdrPanes.get(memberRef)?.owner_ref === owner;
    if (!exists) {
      throw new ControlPlaneApiError(404, 'not_found', `Team member ${memberRef} (${kind}) not found.`);
    }
  }

  normalizePolicy(input: Partial<AgentTeamPolicy> | undefined, base: AgentTeamPolicy): AgentTeamPolicy {
    const policy = { ...base, ...(input ?? {}) };
    if (
      !Number.isInteger(policy.max_concurrent_runs) ||
      policy.max_concurrent_runs < 1 ||
      policy.max_concurrent_runs > 16 ||
      (policy.max_queued_runs !== undefined && (!Number.isInteger(policy.max_queued_runs) || policy.max_queued_runs < 0 || policy.max_queued_runs > 128)) ||
      ![0, 1, 2].includes(policy.approval_tier_ceiling) ||
      !Number.isInteger(policy.budget_units) ||
      policy.budget_units < 0 ||
      (policy.escalation !== 'notify' && policy.escalation !== 'ask_approval') ||
      (policy.max_fanout !== undefined && (!Number.isSafeInteger(policy.max_fanout) || policy.max_fanout < 1 || policy.max_fanout > 64)) ||
      (policy.max_subagent_depth !== undefined &&
        (!Number.isInteger(policy.max_subagent_depth) ||
          policy.max_subagent_depth < 1 ||
          policy.max_subagent_depth > MAX_SUBAGENT_DEPTH_CEILING))
    ) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Agent team policy is out of range.');
    }
    return policy;
  }

  list(owner: string) {
    return [...this.store.agentTeams.values()].filter((t) => t.owner_ref === owner).map((t) => this.project(t));
  }

  get(owner: string, teamRef: string) {
    return this.project(this.require(owner, teamRef));
  }

  /** 某个 Bot 在哪些编队里、担任什么席位（Bot 世界只读引用 Team 世界）。 */
  membershipsOf(owner: string, botRef: string) {
    return [...this.store.agentTeams.values()]
      .filter((t) => t.owner_ref === owner && t.state !== 'archived')
      .flatMap((t) => {
        const member = t.members.find((m) => m.kind === 'bot' && m.member_ref === botRef);
        return member ? [{ team_ref: t.team_ref, display_name: t.display_name, role: member.role, state: t.state }] : [];
      });
  }

  create(owner: string, input: TeamCreateInput, idempotencyKey?: string) {
    this.cp.assertWritable();
    if (!input.display_name?.trim() || !input.lead_bot_ref) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Agent team display_name and lead_bot_ref are required.');
    }
    const idemScope = idempotencyKey ? `${owner}:team:${idempotencyKey}` : undefined;
    const digest = computeDigest(JSON.stringify(input));
    if (idemScope) {
      const existing = this.store.mutationIdempotency.get(idemScope);
      if (existing) {
        if (existing.digest !== digest) {
          throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different team payload.');
        }
        return this.get(owner, (existing.result as AgentTeam).team_ref);
      }
    }
    this.resolveMember(owner, input.lead_bot_ref, 'bot');
    if (input.goal_ref && !this.cp.getGoal(owner, input.goal_ref)) {
      throw new ControlPlaneApiError(404, 'not_found', 'Goal not found.');
    }
    const joined_at = now();
    const members: AgentTeamMember[] = [{ member_ref: input.lead_bot_ref, kind: 'bot', role: 'lead', joined_at }];
    for (const m of input.members ?? []) {
      if (m.member_ref === input.lead_bot_ref) { Object.assign(members[0]!, memberCapabilities(m.capabilities)); continue; }
      this.resolveMember(owner, m.member_ref, m.kind);
      if (members.some((x) => x.member_ref === m.member_ref)) continue;
      members.push({ member_ref: m.member_ref, kind: m.kind, ...memberCapabilities(m.capabilities), role: m.role === 'reviewer' ? 'reviewer' : 'member', joined_at });
    }
    if (members.length > MAX_TEAM_MEMBERS) {
      throw new ControlPlaneApiError(409, 'team_member_limit', `An agent team can have at most ${MAX_TEAM_MEMBERS} members.`);
    }
    const team: AgentTeam = {
      schema: 'assistant.agent_team.v1',
      team_ref: id('team'),
      owner_ref: owner,
      display_name: input.display_name.trim(),
      purpose: input.purpose?.trim() ?? '',
      state: 'active',
      ...(input.goal_ref ? { goal_ref: input.goal_ref } : {}),
      ...(typeof input.group_ref === 'string' && input.group_ref.trim() ? { group_ref: input.group_ref.trim() } : {}),
      lead_bot_ref: input.lead_bot_ref,
      members,
      policy: this.normalizePolicy(input.policy, {
        max_concurrent_runs: 2,
        max_queued_runs: DEFAULT_MAX_QUEUED_RUNS,
        approval_tier_ceiling: 1,
        budget_units: 20,
        escalation: 'ask_approval',
      }),
      usage: { active_runs: 0, queued_runs: 0, budget_used: 0, budget_reserved: 0, max_queued_runs: (input.policy?.max_queued_runs ?? DEFAULT_MAX_QUEUED_RUNS) },
      revision: 0,
      created_at: joined_at,
      updated_at: joined_at,
    };
    this.store.agentTeams.set(team.team_ref, team);
    const projected = this.touch(team, 'team.created', { member_count: members.length });
    if (idemScope) this.store.mutationIdempotency.set(idemScope, { digest, result: team });
    return projected;
  }

  update(owner: string, teamRef: string, input: TeamUpdateInput, ifMatch?: string) {
    this.cp.assertWritable();
    const team = this.require(owner, teamRef);
    this.checkRevision(team, ifMatch, input.expected_revision);
    // 先校验剧本与协作方式，失败时编队不变
    const playbook = input.playbook_id === undefined ? undefined : typeof input.playbook_id === 'string' ? input.playbook_id.trim() : null;
    if (playbook === null || (playbook && !TEAM_PLAYBOOKS.some((p) => p.playbook_id === playbook))) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown playbook_id: ${String(input.playbook_id)}.`);
    }
    const mode = input.collaboration_mode;
    if (mode !== undefined && !TEAM_COLLABORATION_MODES.includes(mode as TeamCollaborationMode)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown collaboration_mode: ${String(mode)}.`);
    }
    if (input.display_name !== undefined) {
      if (!input.display_name.trim()) throw new ControlPlaneApiError(400, 'invalid_argument', 'display_name is required.');
      team.display_name = input.display_name.trim();
    }
    if (input.purpose !== undefined) team.purpose = input.purpose.trim();
    if (input.goal_ref !== undefined) {
      if (!this.cp.getGoal(owner, input.goal_ref)) throw new ControlPlaneApiError(404, 'not_found', 'Goal not found.');
      team.goal_ref = input.goal_ref;
    }
    if (input.group_ref !== undefined) {
      if (input.group_ref === null || input.group_ref === '') delete team.group_ref;
      else if (typeof input.group_ref === 'string') team.group_ref = input.group_ref.trim();
    }
    if (input.policy) team.policy = this.normalizePolicy(input.policy, team.policy);
    if (playbook !== undefined) {
      if (playbook) team.playbook_id = playbook;
      else delete team.playbook_id;
    }
    if (mode !== undefined) team.collaboration_mode = mode as TeamCollaborationMode;
    return this.touch(team, 'team.updated');
  }

  upsertMember(owner: string, teamRef: string, input: TeamMemberInput, ifMatch?: string) {
    this.cp.assertWritable();
    const team = this.require(owner, teamRef);
    this.checkRevision(team, ifMatch, input.expected_revision);
    const kind = input.kind === 'herdr_agent' ? 'herdr_agent' : 'bot';
    const role: AgentTeamMemberRole = input.role === 'lead' || input.role === 'reviewer' ? input.role : 'member';
    if (!input.member_ref) throw new ControlPlaneApiError(400, 'invalid_argument', 'member_ref is required.');
    this.resolveMember(owner, input.member_ref, kind);
    if (role === 'lead' && kind !== 'bot') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Team lead must be a bot.');
    }
    const existing = team.members.find((m) => m.member_ref === input.member_ref);
    if (!existing && team.members.length >= MAX_TEAM_MEMBERS) {
      throw new ControlPlaneApiError(409, 'team_member_limit', `An agent team can have at most ${MAX_TEAM_MEMBERS} members.`);
    }
    if (existing?.role === 'lead' && role !== 'lead') {
      throw new ControlPlaneApiError(409, 'lead_required', 'Assign another lead before demoting the current lead.');
    }
    const caps = memberCapabilities(input.capabilities);
    if (role === 'lead') {
      for (const m of team.members) if (m.role === 'lead') m.role = 'member';
      team.lead_bot_ref = input.member_ref;
    }
    if (existing) Object.assign(existing, { role, ...caps });
    else team.members.push({ member_ref: input.member_ref, kind, role, ...caps, joined_at: now() });
    const projected = this.touch(team, 'team.member_added', { member_ref: input.member_ref, role });
    if (!existing) {
      this.cp.postChatEvent(
        owner,
        'team',
        teamRef,
        'member_added',
        `${kind === 'bot' ? this.cp.botName(input.member_ref) : input.member_ref} 加入了编队。`,
        { team_ref: teamRef, ...(kind === 'bot' ? { bot_ref: input.member_ref } : {}) },
      );
    }
    return projected;
  }

  removeMember(owner: string, teamRef: string, memberRef: string, ifMatch?: string) {
    this.cp.assertWritable();
    const team = this.require(owner, teamRef);
    this.checkRevision(team, ifMatch);
    const member = team.members.find((m) => m.member_ref === memberRef);
    if (!member) throw new ControlPlaneApiError(404, 'not_found', 'Team member not found.');
    if (member.role === 'lead') {
      throw new ControlPlaneApiError(409, 'lead_required', 'Assign another lead before removing the current lead.');
    }
    team.members = team.members.filter((m) => m.member_ref !== memberRef);
    const projected = this.touch(team, 'team.member_removed', { member_ref: memberRef });
    this.cp.postChatEvent(
      owner,
      'team',
      teamRef,
      'member_removed',
      `${member.kind === 'bot' ? this.cp.botName(memberRef) : memberRef} 离开了编队。`,
      { team_ref: teamRef, ...(member.kind === 'bot' ? { bot_ref: memberRef } : {}) },
    );
    return projected;
  }

  setState(owner: string, teamRef: string, state: 'active'|'paused', ifMatch?: string) {
    this.cp.assertWritable();
    const team = this.require(owner, teamRef);
    this.checkRevision(team, ifMatch);
    if (team.state === 'archived') {
      throw new ControlPlaneApiError(409, 'team_archived', 'Archived teams cannot change state.');
    }
    if (team.state === state) return this.project(team);
    team.state = state;
    const projected = this.touch(team, state === 'paused' ? 'team.paused' : 'team.resumed');
    this.cp.postChatEvent(owner, 'team', teamRef, state === 'paused' ? 'paused' : 'resumed', state === 'paused' ? '编队已暂停，恢复前不再接新活。' : '编队已恢复，可以继续派活。', {
      team_ref: teamRef,
    });
    return projected;
  }

  assertCanRun(team: AgentTeam) {
    const verdict = evaluateRunAdmission(this.store, {
      owner: team.owner_ref,
      team_ref: team.team_ref,
      enforce_limits: true,
    });
    if (verdict.decision === 'reject') {
      throw new ControlPlaneApiError(409, verdict.code, verdict.message, verdict.retryable, verdict.next_action);
    }
  }

  /** 编队群聊状态投影；不属于该 owner 时返回 undefined（路由层回 404）。 */
  status(owner: string, teamRef: string) {
    const team = this.store.agentTeams.get(teamRef);
    if (!team || team.owner_ref !== owner) return undefined;
    const reservations = projectTeamReservations(this.store, teamRef, owner);
    const activeRuns = [...this.store.runs.values()].filter(
      (run) => run.owner_ref === owner && run.team_ref === teamRef && holdsActiveSlot(run),
    );
    const unknownRuns = activeRuns.filter((run) => isUnknownReservation(run));
    const messages = this.store.chatMessages.get(threadKey('team', teamRef)) ?? [];
    const queuedMessages = messages.filter((message) => message.author.kind === 'user' && message.delivery_state === 'queued').length;
    const status = unknownRuns.length
      ? unknownRuns[0]!.status
      : activeRuns[0]?.status ?? (team.state === 'paused' ? 'paused' : (queuedMessages || reservations.queued_runs) ? 'queued' : 'idle');
    return {
      team_ref: teamRef,
      status,
      state: team.state,
      active_run_refs: activeRuns.map((run) => run.ref),
      queued_message_count: queuedMessages,
      usage: {
        ...team.usage,
        active_runs: reservations.active_runs,
        queued_runs: reservations.queued_runs,
        budget_reserved: reservations.budget_reserved,
        max_queued_runs: team.policy.max_queued_runs ?? DEFAULT_MAX_QUEUED_RUNS,
      },
    };
  }
}
