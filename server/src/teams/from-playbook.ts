import type { AgentTeam, AgentTeamDependency, AgentTeamMember, ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest } from '../shared/primitives.js';
import { TEAM_PLAYBOOKS, type TeamPlaybook } from '../team-playbooks.js';
import { MAX_TEAM_MEMBERS } from './constants.js';
import { teamsFor } from './service.js';

export interface TeamFromPlaybookInput {
  playbook_id: string;
  display_name: string;
  lead_bot_ref?: string;
  member_bot_refs?: string[];
}

// Existing playbooks keep their capability aliases and reviewer/verifier pairing.
const capabilityAliases = new Map<string, string[]>([
  ['lead', ['planning', 'synthesis']],
  ['researcher', ['research', 'synthesis']],
  ['implementer', ['implementation']],
  ['reviewer', ['review', 'verifier', 'verification']],
]);
const seatOf = (role: string): string => role === 'verifier' ? 'reviewer' : role;
const invalid = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);

/** Non-lead seats a playbook needs, in order of first appearance (verifier shares the reviewer seat). */
export function playbookSeats(playbook: TeamPlaybook): string[] {
  const seats: string[] = [];
  for (const s of [...playbook.stages].sort((a, b) => a.order - b.order)) {
    const seat = seatOf(s.role);
    if (seat !== 'lead' && !seats.includes(seat)) seats.push(seat);
  }
  return seats;
}

/**
 * Member-level dependencies from stage order: the seat holding a stage waits on the seats holding the previous order
 * group. Pure function of the playbook and the seat -> bot assignment (deterministic, deduped, no self edges).
 */
export function derivePlaybookDependencies(playbook: TeamPlaybook, seatBot: Record<string, string | undefined>): AgentTeamDependency[] {
  const groups = new Map<number, Set<string>>();
  for (const s of playbook.stages) {
    const seat = seatOf(s.role);
    const bot = Object.hasOwn(seatBot, seat) ? seatBot[seat] : undefined;
    if (!bot) continue;
    (groups.get(s.order) ?? groups.set(s.order, new Set()).get(s.order)!).add(bot);
  }
  const orders = [...groups.keys()].sort((a, b) => a - b);
  const out: AgentTeamDependency[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < orders.length; i++) {
    for (const waiting of groups.get(orders[i]!)!) {
      for (const blocking of groups.get(orders[i - 1]!)!) {
        const key = `${waiting}\u0000${blocking}`;
        if (waiting === blocking || seen.has(key)) continue;
        seen.add(key);
        out.push({ waiting_member_ref: waiting, blocking_member_ref: blocking });
      }
    }
  }
  return out;
}

/**
 * `POST /v1/agent-teams/from-playbook`. Validates everything before the team exists, then creates and decorates it in
 * one synchronous step, so a failure never leaves a half-configured team behind.
 */
export function createTeamFromPlaybook(control: ControlPlane, owner: string, input: TeamFromPlaybookInput, idempotencyKey?: string): { team: AgentTeam; replayed: boolean } {
  const svc = teamsFor(control);
  const store = control.store;
  control.assertWritable();
  const playbookId = typeof input?.playbook_id === 'string' ? input.playbook_id.trim() : '';
  const playbook = TEAM_PLAYBOOKS.find((p) => p.playbook_id === playbookId);
  if (!playbook) throw invalid(`Unknown playbook_id: ${String(input?.playbook_id)}.`);
  const name = typeof input.display_name === 'string' ? input.display_name.trim() : '';
  if (!name || name.length > 80) throw invalid('display_name is required (1-80 characters).');
  if (input.member_bot_refs !== undefined && (!Array.isArray(input.member_bot_refs) || input.member_bot_refs.some((r) => typeof r !== 'string' || !r))) {
    throw invalid('member_bot_refs must be an array of bot refs.');
  }
  const lead = typeof input.lead_bot_ref === 'string' ? input.lead_bot_ref.trim() : '';
  const members = (input.member_bot_refs ?? []).map((r) => r.trim());
  const seats = playbookSeats(playbook);

  const scope = idempotencyKey ? `${owner}:team-from-playbook:${idempotencyKey}` : undefined;
  const digest = computeDigest(JSON.stringify({ playbookId, name, lead, members }));
  if (scope) {
    const prior = store.mutationIdempotency.get(scope);
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different from-playbook payload.');
      return { team: svc.require(owner, prior.result as string), replayed: true };
    }
  }

  if (!lead) throw new ControlPlaneApiError(400, 'missing_roles', `lead_bot_ref is required for playbook ${playbook.playbook_id}.`, false, 'inspect_status', undefined, { missing_roles: ['lead', ...seats.slice(members.length)] });
  const all = [lead, ...members];
  if (new Set(all).size !== all.length) throw invalid('lead_bot_ref and member_bot_refs must be distinct bots.');
  if (members.length < seats.length) {
    throw new ControlPlaneApiError(400, 'missing_roles', `Playbook ${playbook.playbook_id} needs a bot for: ${seats.slice(members.length).join(', ')}.`, false, 'inspect_status', undefined, { missing_roles: seats.slice(members.length) });
  }
  if (all.length > MAX_TEAM_MEMBERS) throw new ControlPlaneApiError(409, 'team_member_limit', `An agent team can have at most ${MAX_TEAM_MEMBERS} members.`);
  for (const ref of all) {
    const bot = store.bots.get(ref);
    if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', `Team member ${ref} (bot) not found.`);
    if (bot.archived_at) throw new ControlPlaneApiError(409, 'bot_archived', `Bot ${ref} is archived; restore it first.`);
  }

  const assignedSeats: [string, string][] = [['lead', lead], ...seats.map((seat, i): [string, string] => [seat, members[i]!])];
  const seatBot = Object.fromEntries(assignedSeats);

  const created = svc.create(owner, {
    display_name: name,
    purpose: playbook.summary,
    lead_bot_ref: lead,
    members: members.map((ref, i) => ({ member_ref: ref, kind: 'bot' as const, role: seats[i] === 'reviewer' ? ('reviewer' as const) : ('member' as const) })),
    policy: { max_subagent_depth: playbook.recommended_max_depth },
  });
  const team = svc.require(owner, created.team_ref);
  const seatByBot = new Map(assignedSeats.map(([seat, bot]) => [bot, seat]));
  team.members = team.members.map((m: AgentTeamMember) => {
    const seat = seatByBot.get(m.member_ref);
    return seat ? { ...m, capabilities: [seat, ...(capabilityAliases.get(seat) ?? [])], max_concurrent_runs: seat === 'researcher' ? 2 : 1 } : m;
  });
  team.playbook_id = playbook.playbook_id;
  team.dependencies = derivePlaybookDependencies(playbook, seatBot);
  // Handoffs are runtime records created by real runs; nothing is fabricated at setup time.
  team.handoffs = [];
  svc.touch(team, 'team.updated', { playbook_id: playbook.playbook_id, from_playbook: true });
  if (scope) store.mutationIdempotency.set(scope, { digest, result: team.team_ref });
  return { team, replayed: false };
}
