import type { AgentTeam, ControlPlane } from '../core.js';
import { SocialHub } from '../social/hub.js';
import type { GroupThread, OrgSpace } from './group-thread.js';
import { TeamService } from './agent-team.js';

export type { AgentTeam, GroupThread, OrgSpace };

// SocialRepository timestamps new groups on write and hydrates legacy rows on attach.
type StoredGroup = GroupThread & { created_at: string; updated_at: string };

function teamFromGroup(space: OrgSpace, group: StoredGroup): AgentTeam {
  return {
    schema: 'assistant.agent_team.v1',
    team_ref: group.ref,
    owner_ref: group.owner_ref,
    display_name: `${space.name} · ${group.name}`,
    purpose: group.name,
    state: 'active',
    group_ref: group.ref,
    lead_bot_ref: group.lead_bot_ref,
    members: group.member_bot_refs.map((ref) => ({
      member_ref: ref, kind: 'bot', role: ref === group.lead_bot_ref ? 'lead' : 'member', joined_at: group.created_at,
    })),
    // OrgSpace groups orchestrate turns directly and have no run queue or reserved run budget.
    policy: { max_concurrent_runs: 1, max_queued_runs: 0, approval_tier_ceiling: 1, budget_units: 0, escalation: 'ask_approval' },
    usage: { active_runs: 0, queued_runs: 0, budget_used: 0, budget_reserved: 0, max_queued_runs: 0 },
    revision: group.revision, created_at: group.created_at, updated_at: group.updated_at,
  };
}

export class TeamCollaboration {
  readonly teams: TeamService;
  readonly social: SocialHub;

  constructor(control: ControlPlane) {
    this.teams = new TeamService(control);
    this.social = new SocialHub(control);
  }

  orgTeams(owner: string): AgentTeam[] {
    const svc = this.social.svc;
    const spaces = new Map(svc.listSpaces(owner).map((space) => [space.ref, space]));
    return svc.repo.list<StoredGroup>('group', owner).flatMap((group) => {
      const space = spaces.get(group.space_ref);
      return space ? [teamFromGroup(space, group)] : [];
    });
  }

  listTeams(owner: string): AgentTeam[] {
    return [...this.teams.list(owner), ...this.orgTeams(owner)];
  }

  getTeam(owner: string, ref: string): AgentTeam {
    const group = this.social.svc.repo.get<StoredGroup>('group', ref, owner);
    if (group) return teamFromGroup(this.social.svc.space(owner, group.space_ref), group);
    return this.teams.get(owner, ref);
  }
}

const collaborations = new WeakMap<ControlPlane, TeamCollaboration>();

export function collaborationFor(control: ControlPlane): TeamCollaboration {
  let service = collaborations.get(control);
  if (!service) {
    service = new TeamCollaboration(control);
    collaborations.set(control, service);
  }
  return service;
}

export function teamsFor(control: ControlPlane): TeamService { return collaborationFor(control).teams; }
export function socialHub(control: ControlPlane): SocialHub { return collaborationFor(control).social; }
export function socialTeamProjections(control: ControlPlane, owner: string): AgentTeam[] {
  return collaborationFor(control).orgTeams(owner);
}
