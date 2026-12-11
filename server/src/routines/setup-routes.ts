import type { ControlPlane } from '../core.js';
import { listBotTemplates } from '../bots/templates.js';
import { ControlPlaneApiError } from '../errors.js';
import { createTeamFromPlaybook, type TeamFromPlaybookInput } from '../teams/from-playbook.js';
import { teamsFor } from '../teams/service.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

/**
 *   GET  /v1/bot-templates              -> { items: BotTemplate[], total }
 *   POST /v1/agent-teams/from-playbook  TeamFromPlaybookInput (+ Idempotency-Key) -> 201 { team, team_ref, playbook_id, replayed }
 */
export async function dispatchSetupRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  if (p === '/v1/bot-templates') {
    if (request.method !== 'GET') throw new ControlPlaneApiError(405, 'method_not_allowed', `${request.method} ${p} is not supported.`);
    return json(listBotTemplates());
  }
  if (p === '/v1/agent-teams/from-playbook') {
    if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', `${request.method} ${p} is not supported.`);
    const raw = await request.text();
    let input: unknown = {};
    if (raw.trim()) {
      try { input = JSON.parse(raw); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.'); }
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
    const { team, replayed } = createTeamFromPlaybook(control, owner, input as TeamFromPlaybookInput, request.headers.get('idempotency-key') ?? undefined);
    return json({ team: teamsFor(control).project(team), team_ref: team.team_ref, playbook_id: team.playbook_id, replayed }, replayed ? 200 : 201);
  }
  return undefined;
}
