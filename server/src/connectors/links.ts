import type { ChatMessage, ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';

export type LinkDirection = 'inbound' | 'outbound' | 'both';
export type ConnectorLink = {
  schema: 'lares.connector_link.v1';
  link_id: string;
  owner_ref: string;
  connector_ref: string;
  target: { kind: 'bot' | 'team'; ref: string };
  direction: LinkDirection;
  enabled: boolean;
  created_at: string;
  updated_at: string;
  revision: number;
};

const DIRECTIONS: LinkDirection[] = ['inbound', 'outbound', 'both'];
const MAX_LINKS_PER_OWNER = 200;
const bad = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const notFound = (m: string) => new ControlPlaneApiError(404, 'not_found', m);

const linkId = (owner: string, connector: string, kind: string, ref: string) => `cl:${owner}/${connector}/${kind}:${ref}`;

function targetExists(control: ControlPlane, owner: string, kind: string, ref: string) {
  if (kind === 'bot') return control.store.bots.get(ref)?.owner_ref === owner;
  if (kind === 'team') return control.store.agentTeams.get(ref)?.owner_ref === owner;
  return false;
}

export function listLinks(control: ControlPlane, owner: string, q: { connector_ref?: string | null; target_ref?: string | null } = {}) {
  const links = [...control.store.connectorLinks.values()]
    .filter((l) => l.owner_ref === owner && (!q.connector_ref || l.connector_ref === q.connector_ref) && (!q.target_ref || l.target.ref === q.target_ref))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  return { links };
}

export function createLink(
  control: ControlPlane,
  owner: string,
  input: { connector_ref?: unknown; bot_ref?: unknown; team_ref?: unknown; direction?: unknown; enabled?: unknown },
) {
  control.assertWritable();
  const connector = typeof input.connector_ref === 'string' ? input.connector_ref : '';
  if (!connector) throw bad('connector_ref is required.');
  const botRef = typeof input.bot_ref === 'string' && input.bot_ref ? input.bot_ref : undefined;
  const teamRef = typeof input.team_ref === 'string' && input.team_ref ? input.team_ref : undefined;
  if ((botRef ? 1 : 0) + (teamRef ? 1 : 0) !== 1) throw bad('Provide exactly one of bot_ref or team_ref.');
  const kind = botRef ? 'bot' : 'team';
  const ref = (botRef ?? teamRef)!;
  const direction = (input.direction ?? 'both') as LinkDirection;
  if (!DIRECTIONS.includes(direction)) throw bad(`direction must be one of ${DIRECTIONS.join(', ')}.`);
  if (!control.listConnectors(owner).some((c) => c.connector_ref === connector)) throw notFound('Connector not found.');
  if (!targetExists(control, owner, kind, ref)) throw notFound(`${kind === 'bot' ? 'Bot' : 'Team'} not found.`);
  const id = linkId(owner, connector, kind, ref);
  const prior = control.store.connectorLinks.get(id);
  if (!prior && listLinks(control, owner).links.length >= MAX_LINKS_PER_OWNER) {
    throw new ControlPlaneApiError(409, 'limit_exceeded', `At most ${MAX_LINKS_PER_OWNER} connector links per owner.`);
  }
  const at = new Date().toISOString();
  const link: ConnectorLink = {
    schema: 'lares.connector_link.v1',
    link_id: id,
    owner_ref: owner,
    connector_ref: connector,
    target: { kind, ref },
    direction,
    enabled: input.enabled !== false,
    created_at: prior?.created_at ?? at,
    updated_at: at,
    revision: (prior?.revision ?? 0) + 1,
  };
  control.store.connectorLinks.set(id, link);
  control.store.emit('connector.link_set', id, { connector_ref: connector, owner_ref: owner }, { target_kind: kind, target_ref: ref, direction, enabled: link.enabled }, link.revision, 'connector');
  control.store.onMutation();
  return { link, replaced: Boolean(prior) };
}

export function patchLink(control: ControlPlane, owner: string, id: string, patch: { direction?: unknown; enabled?: unknown }) {
  control.assertWritable();
  const link = control.store.connectorLinks.get(id);
  if (!link || link.owner_ref !== owner) throw notFound('Connector link not found.');
  if (patch.direction !== undefined) {
    if (!DIRECTIONS.includes(patch.direction as LinkDirection)) throw bad(`direction must be one of ${DIRECTIONS.join(', ')}.`);
    link.direction = patch.direction as LinkDirection;
  }
  if (typeof patch.enabled === 'boolean') link.enabled = patch.enabled;
  link.updated_at = new Date().toISOString();
  link.revision += 1;
  control.store.emit('connector.link_set', id, { connector_ref: link.connector_ref, owner_ref: owner }, { target_kind: link.target.kind, target_ref: link.target.ref, direction: link.direction, enabled: link.enabled }, link.revision, 'connector');
  control.store.onMutation();
  return { link: { ...link } };
}

export function deleteLink(control: ControlPlane, owner: string, id: string) {
  control.assertWritable();
  const link = control.store.connectorLinks.get(id);
  if (!link || link.owner_ref !== owner) throw notFound('Connector link not found.');
  control.store.connectorLinks.delete(id);
  control.store.emit('connector.link_removed', id, { connector_ref: link.connector_ref, owner_ref: owner }, { target_kind: link.target.kind, target_ref: link.target.ref }, link.revision + 1, 'connector');
  control.store.onMutation();
  return { deleted: true as const, link_id: id };
}

/** 入站消息按已启用的「入站/双向」绑定，把一条外部消息投到目标 Bot/Team 线程。 */
export function forwardConnectorInbound(control: ControlPlane, owner: string, connectorRef: string, message: ChatMessage) {
  const forwarded: Array<{ kind: string; ref: string; message_ref: string }> = [];
  for (const link of control.store.connectorLinks.values()) {
    if (link.owner_ref !== owner || link.connector_ref !== connectorRef || !link.enabled || link.direction === 'outbound') continue;
    if (!targetExists(control, owner, link.target.kind, link.target.ref)) continue;
    const posted = control.store.addChatMessage(link.target.kind, link.target.ref, {
      author: { kind: 'external', ref: message.author.ref ?? connectorRef },
      kind: 'text',
      body: message.body,
    });
    posted.thread = { kind: link.target.kind, ref: link.target.ref };
    control.store.emit('chat.message_posted', link.target.ref, { [`${link.target.kind}_ref`]: link.target.ref, owner_ref: owner }, {
      message_ref: posted.message_ref,
      seq: posted.seq,
      thread_kind: link.target.kind,
      author_kind: 'external',
      kind: 'text',
      via_connector: connectorRef,
    });
    forwarded.push({ kind: link.target.kind, ref: link.target.ref, message_ref: posted.message_ref });
  }
  return forwarded;
}
