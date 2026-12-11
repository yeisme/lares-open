import type { ControlPlane } from '../core.js';
import { jsonWithCors, projectionResponse, projectionVersion } from '../http/responses.js';
import { continuityFor } from './continuity.js';
import { botsFor } from './service.js';

const decode = (s: string | undefined) => decodeURIComponent(s ?? '');

/**
 * Bot 世界的 HTTP 入口：`POST /v1/bots`、`PATCH /v1/bots/:ref`、`/v1/bot-chats/*` 与延续能力
 * （`/v1/bots/:ref/continuity|handoffs|memory-grants`）。只认领自己的路径，其余
 * `/v1/bots/:ref/*`（tools、dossier、memories、resident、queue…）原样落到各自模块。
 * 旧路由的状态码与 JSON 形状保持不变（见 server/tests/bots-teams-split.test.ts 快照）。
 */
export async function dispatchBotRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const path = url.pathname;
  if (!path.startsWith('/v1/bots') && !path.startsWith('/v1/bot-chats/')) return undefined;
  const method = request.method;
  const body = async () => await request.json().catch(() => ({}));
  const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
  const ifMatch = request.headers.get('if-match') ?? undefined;
  const pageParams = () => ({
    after: url.searchParams.has('after_seq') ? Number(url.searchParams.get('after_seq')) : undefined,
    limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined,
  });

  if (method === 'POST' && path === '/v1/bots') {
    const result = control.createBot(owner, await body(), idempotencyKey);
    return jsonWithCors({ bot: result.bot, snapshot: result.snapshot }, { status: result.replayed ? 200 : 201 });
  }
  const botMatch = path.match(/^\/v1\/bots\/([^/]+)$/);
  if (botMatch && method === 'PATCH') {
    return jsonWithCors(control.updateBot(owner, decode(botMatch[1]), await body(), ifMatch));
  }

  // ---- 跨 session 延续 ----
  const continuityMatch = path.match(/^\/v1\/bots\/([^/]+)\/continuity$/);
  if (continuityMatch && method === 'GET') {
    return jsonWithCors(continuityFor(control).digest(owner, decode(continuityMatch[1])));
  }
  const handoffsMatch = path.match(/^\/v1\/bots\/([^/]+)\/handoffs$/);
  if (handoffsMatch && method === 'POST') {
    const result = continuityFor(control).createHandoff(owner, decode(handoffsMatch[1]), await body(), idempotencyKey);
    return jsonWithCors({ handoff: result.handoff }, { status: result.replayed ? 200 : 201 });
  }
  const decideMatch = path.match(/^\/v1\/bots\/([^/]+)\/handoffs\/([^/]+)\/(accept|decline)$/);
  if (decideMatch && method === 'POST') {
    return jsonWithCors(continuityFor(control).decideHandoff(owner, decode(decideMatch[1]), decode(decideMatch[2]), decideMatch[3] as 'accept' | 'decline'));
  }
  const grantsMatch = path.match(/^\/v1\/bots\/([^/]+)\/memory-grants$/);
  if (grantsMatch && method === 'POST') {
    const result = continuityFor(control).grantMemory(owner, decode(grantsMatch[1]), await body(), idempotencyKey);
    return jsonWithCors({ grant: result.grant }, { status: result.replayed ? 200 : 201 });
  }
  const grantMatch = path.match(/^\/v1\/bots\/([^/]+)\/memory-grants\/([^/]+)$/);
  if (grantMatch && method === 'DELETE') {
    return jsonWithCors(continuityFor(control).revokeMemoryGrant(owner, decode(grantMatch[1]), decode(grantMatch[2])));
  }

  // ---- 单聊线程（bot:/team:/connector: 线程键都走这里） ----
  const statusMatch = path.match(/^\/v1\/bot-chats\/([^/]+)\/status$/);
  if (statusMatch && method === 'GET') {
    const botRef = decode(statusMatch[1]);
    const status = botsFor(control).chatStatus(owner, botRef);
    if (!status) return jsonWithCors({ error: 'not_found' }, { status: 404 });
    return projectionResponse(request, `bot-chat-status:${botRef}`, projectionVersion(control, owner, `bot-chat-status:${botRef}`), status);
  }
  // assistant.conversation_control.v1
  const msgActionMatch = path.match(/^\/v1\/bot-chats\/([^/]+)\/messages\/([^/]+)\/(edit|regenerate)$/);
  if (msgActionMatch && method === 'POST') {
    const thread = decode(msgActionMatch[1]);
    const messageRef = decode(msgActionMatch[2]);
    if (msgActionMatch[3] === 'edit') {
      return jsonWithCors(control.editMessage(owner, thread, messageRef, await body(), idempotencyKey));
    }
    return jsonWithCors(control.regenerateMessage(owner, thread, messageRef, idempotencyKey), { status: 202 });
  }
  const forkMatch = path.match(/^\/v1\/bot-chats\/([^/]+)\/fork$/);
  if (forkMatch && method === 'POST') {
    return jsonWithCors(control.forkThread(owner, decode(forkMatch[1]), await body(), idempotencyKey), { status: 201 });
  }
  const sideChatMatch = path.match(/^\/v1\/bot-chats\/([^/]+)\/side-chat$/);
  if (sideChatMatch && method === 'POST') {
    return jsonWithCors(await control.sideChat(owner, decode(sideChatMatch[1]), await body(), idempotencyKey));
  }
  const cmdMatch = path.match(/^\/v1\/bot-chats\/([^/]+)\/commands$/);
  if (cmdMatch && method === 'GET') {
    return jsonWithCors(control.listThreadCommands(owner, decode(cmdMatch[1])));
  }
  if (cmdMatch && method === 'POST') {
    return jsonWithCors(await control.runChatCommand(owner, decode(cmdMatch[1]), await body(), idempotencyKey));
  }
  const connThreadMatch = path.match(/^\/v1\/bot-chats\/connector:([^/]+)\/messages$/);
  if (connThreadMatch && method === 'GET') {
    return jsonWithCors(control.listConnectorMessages(owner, decode(connThreadMatch[1]), pageParams().after));
  }
  const msgMatch = path.match(/^\/v1\/bot-chats\/([^/]+)\/messages$/);
  if (msgMatch && method === 'GET') {
    const { after, limit } = pageParams();
    return jsonWithCors(control.listBotMessages(owner, decode(msgMatch[1]), after, limit));
  }
  if (msgMatch && method === 'POST') {
    return jsonWithCors(control.sendBotMessage(owner, decode(msgMatch[1]), await body(), idempotencyKey));
  }
  return undefined;
}
