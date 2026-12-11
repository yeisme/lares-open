import type { AssetActor } from '../assets-hub/asset-and-memory-service.js';
import { ControlPlaneApiError } from '../errors.js';
import { evaluateChildExecution, reconcileChildObservation, type ChildExecution } from '../subagents/execution.js';
import { collaborationFor } from './collaboration.js';
import type { ControlPlane } from '../core.js';
import { teamsFor } from './service.js';
import { projectSwarmSituationalBrief } from './situational-brief.js';
import { postSwarmBoardMessage, projectSwarmView, type SwarmBoardPostInput } from './swarm-board.js';

const decode = (s: string | undefined) => decodeURIComponent(s ?? '');

/**
 * Team 世界的 HTTP 入口：`/v1/agent-teams*`、`/v1/teams/playbooks`、`/v1/teams/:ref/swarm-view`、
 * `/v1/teams/:ref/swarm-board/post`、`/v1/swarm/situational-brief`。
 * 路径、状态码与 JSON 形状保持不变（见 server/tests/bots-teams-split.test.ts 快照）。
 */
export async function dispatchTeamRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
  actor?: AssetActor,
): Promise<Response | undefined> {
  const path = url.pathname;
  if (!path.startsWith('/v1/agent-teams') && !path.startsWith('/v1/teams/') && path !== '/v1/swarm/situational-brief') {
    return undefined;
  }
  // The response helpers reference the HTTP composition root. Load them after route selection.
  const { asyncAdmissionResponse, jsonWithCors, jsonWithWeakEtag, projectionResponse, projectionVersion } = await import('../http/responses.js');
  const method = request.method;
  const body = async () => await request.json().catch(() => ({}));
  const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
  const ifMatch = request.headers.get('if-match') ?? undefined;

  if (method === 'GET' && path === '/v1/swarm/situational-brief') {
    const compactRaw = (url.searchParams.get('compact') ?? '').trim().toLowerCase();
    const compact = compactRaw === '1' || compactRaw === 'true';
    const teamRef = url.searchParams.get('team_ref')?.trim() || undefined;
    const viewerBotRef = url.searchParams.get('bot_ref')?.trim() || undefined;
    const brief = projectSwarmSituationalBrief(control, owner, {
      compact,
      teamRef,
      viewerBotRef,
      actor,
    });
    return jsonWithWeakEtag(request, brief, {
      gzip: true,
      stripVolatileTimestamps: true,
      headers: { 'x-projection-version': projectionVersion(control, owner, 'swarm_situational_brief') },
    });
  }

  const execution = /^\/v1\/teams\/executions\/([^/]+)(\/reconcile)?$/.exec(path);
  if (execution && method === 'GET') {
    const run: ChildExecution | undefined = control.store.runs.get(decode(execution[1]));
    if (!run?.delegation_packet || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Delegated execution not found.');
    const sla = evaluateChildExecution(control.store, run);
    if (execution[2] && sla?.reconcile_required && !reconcileChildObservation(control.store, run)) {
      await control.reconcile(owner, run.ref);
    }
    return jsonWithCors({ run_ref: run.ref, status: run.status, reconcile_required: !!run.reconcile_required, execution_sla: sla });
  }
  // 剧本目录必须先于 `/v1/agent-teams/:ref`，否则 `playbooks` 会被当成 team_ref
  if (method === 'GET' && (path === '/v1/teams/playbooks' || path === '/v1/agent-teams/playbooks')) {
    return jsonWithCors({ playbooks: control.listPlaybooks() });
  }
  const swarmViewMatch = path.match(/^\/v1\/teams\/([^/]+)\/swarm-view$/);
  if (swarmViewMatch && method === 'GET') {
    const teamRef = decode(swarmViewMatch[1]);
    return jsonWithWeakEtag(request, projectSwarmView(control, owner, teamRef), {
      gzip: true,
      stripVolatileTimestamps: true,
      headers: { 'x-projection-version': projectionVersion(control, owner, `swarm-view:${teamRef}`) },
    });
  }
  const swarmBoardPostMatch = path.match(/^\/v1\/teams\/([^/]+)\/swarm-board\/post$/);
  if (swarmBoardPostMatch && method === 'POST') {
    const teamRef = decode(swarmBoardPostMatch[1]);
    const result = await postSwarmBoardMessage(
      control,
      owner,
      teamRef,
      (await body()) as SwarmBoardPostInput,
      idempotencyKey,
    );
    return jsonWithCors(result, { status: (result as { replayed?: boolean }).replayed ? 200 : 201 });
  }
  if (method === 'GET' && path === '/v1/agent-teams') {
    return jsonWithCors(collaborationFor(control).listTeams(owner));
  }
  if (method === 'POST' && path === '/v1/agent-teams') {
    return jsonWithCors(control.createTeam(owner, await body(), idempotencyKey), { status: 201 });
  }
  const teamMatch = path.match(/^\/v1\/agent-teams\/([^/]+)$/);
  if (teamMatch && method === 'GET') {
    return jsonWithCors(collaborationFor(control).getTeam(owner, decode(teamMatch[1])));
  }
  if (teamMatch && method === 'PATCH') {
    return jsonWithCors(control.updateTeam(owner, decode(teamMatch[1]), await body(), ifMatch));
  }
  const membersMatch = path.match(/^\/v1\/agent-teams\/([^/]+)\/members$/);
  if (membersMatch && method === 'POST') {
    return jsonWithCors(control.upsertTeamMember(owner, decode(membersMatch[1]), await body(), ifMatch));
  }
  const memberMatch = path.match(/^\/v1\/agent-teams\/([^/]+)\/members\/([^/]+)$/);
  if (memberMatch && method === 'DELETE') {
    return jsonWithCors(control.removeTeamMember(owner, decode(memberMatch[1]), decode(memberMatch[2]), ifMatch));
  }
  const stateMatch = path.match(/^\/v1\/agent-teams\/([^/]+)\/(pause|resume)$/);
  if (stateMatch && method === 'POST') {
    return jsonWithCors(control.setTeamState(owner, decode(stateMatch[1]), stateMatch[2] === 'pause' ? 'paused' : 'active', ifMatch));
  }
  const dispatchMatch = path.match(/^\/v1\/agent-teams\/([^/]+)\/dispatch$/);
  if (dispatchMatch && method === 'POST') {
    const result = await control.dispatchToTeam(owner, decode(dispatchMatch[1]), await body(), idempotencyKey);
    return asyncAdmissionResponse(request, control, owner, result, { team: result.team });
  }
  const statusMatch = path.match(/^\/v1\/agent-teams\/([^/]+)\/status$/);
  if (statusMatch && method === 'GET') {
    const teamRef = decode(statusMatch[1]);
    const status = teamsFor(control).status(owner, teamRef);
    if (!status) return jsonWithCors({ error: 'not_found' }, { status: 404 });
    return projectionResponse(request, `agent-team-status:${teamRef}`, projectionVersion(control, owner, `agent-team-status:${teamRef}`), status);
  }
  const msgMatch = path.match(/^\/v1\/agent-teams\/([^/]+)\/messages$/);
  if (msgMatch && method === 'GET') {
    const after = url.searchParams.has('after_seq') ? Number(url.searchParams.get('after_seq')) : undefined;
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined;
    return jsonWithCors(control.listTeamMessages(owner, decode(msgMatch[1]), after, limit));
  }
  if (msgMatch && method === 'POST') {
    const result = control.sendTeamMessage(owner, decode(msgMatch[1]), await body(), idempotencyKey);
    return jsonWithCors({ message: result.message, team: result.team, snapshot: result.snapshot }, { status: result.replayed ? 200 : 201 });
  }
  return undefined;
}
