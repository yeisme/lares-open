import { CONNECTOR_KINDS, OMNICHANNEL_INBOX_CHANNELS, OMNICHANNEL_INBOX_STATUSES, type ConnectorKind } from '../../../packages/contracts/src/connectors-inbox.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { errorResponse, jsonWithCors } from '../http/responses.js';
import { residentFor } from '../resident/service.js';
import { channelsFor } from './service.js';
import { denied, digest, invalid, parseObject, required, type Connector, type WebhookEvent } from './connector-types.js';
import { feishuWebhook } from './feishu.js';
import { genericWebhook } from './webhook-generic.js';

async function readRaw(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024 * 1024) { await reader.cancel(); throw new ControlPlaneApiError(413, 'payload_too_large', 'Request exceeds one MiB.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)); }
  catch { throw invalid('Expected UTF-8.'); }
}
export async function publicConnectorWebhook(request: Request, url: URL, control: ControlPlane) {
  const match = /^\/v1\/channels\/(feishu|slack|discord|wecom|dingtalk|github|gitea|webhook|telegram)\/webhook$/.exec(url.pathname);
  if (!match) return;
  try {
    if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Expected POST.');
    const kind = match[1] === 'dingtalk' ? 'webhook' : match[1] as ConnectorKind;
    const id = url.searchParams.get('connector_id');
    if (!id && kind !== 'feishu') throw denied();
    const candidates = await channelsFor(control).store.center.callbacks(kind, id);
    const raw = await readRaw(request);
    let found: { owner: string; connector: Connector; event: WebhookEvent } | undefined;
    for (const { owner, connector } of candidates) {
      if ((connector.config.platform === 'dingtalk') !== (match[1] === 'dingtalk')) continue;
      let event: WebhookEvent;
      try { event = kind === 'feishu' ? feishuWebhook(connector.config, raw, request.headers) : await genericWebhook(kind, connector.config, raw, request.headers); }
      catch (e) { if (e instanceof ControlPlaneApiError && e.status === 401) continue; throw e; }
      if (found) throw denied();
      found = { owner, connector, event };
    }
    if (!found) throw denied();
    if (found.event.message) await channelsFor(control).registry(found.owner).ingest(found.connector, found.event.message);
    return jsonWithCors(found.event.acknowledgment);
  } catch (e) { if (e instanceof ControlPlaneApiError) return errorResponse(e); throw e; }
}

export async function connectorInboxRoutes(request: Request, url: URL, owner: string, control: ControlPlane) {
  const path = url.pathname;
  const method = request.method;
  const center = channelsFor(control).registry(owner);
  if (path === '/v1/connectors') {
    if (method === 'GET') {
      return jsonWithCors(await center.list());
    }
    if (method === 'POST') {
      const input = parseObject(await readRaw(request.clone()));
      if ('framework_ref' in input && !('kind' in input)) return;
      if (!CONNECTOR_KINDS.some(k => k === input.kind)) throw invalid('Invalid connector kind.');
      const connector = await center.save(undefined, input, input.kind as ConnectorKind);
      return jsonWithCors({ connector }, { status: 201 });
    }
  }
  if (method === 'POST' && (path === '/v1/connectors/feishu/card-callback' || path === '/v1/connectors/feishu/approval-cards')) {
    const result = await channelsFor(control).feishuIntentCard(owner, parseObject(await readRaw(request)), path.endsWith('/approval-cards'));
    return jsonWithCors(result, { status: 'error' in result ? result.error?.status ?? 200 : 200 });
  }
  const legacy = /^\/v1\/connectors\/([^/]+)\/(probe|test-message|simulate-inbound|messages)$/.exec(path);
  if (legacy) {
    const ref = decodeURIComponent(legacy[1]);
    const action = legacy[2];
    if (action === 'messages' && method === 'GET') return jsonWithCors(control.listConnectorMessages(owner, ref, Number(url.searchParams.get('after_seq'))));
    if (method === 'POST' && action === 'probe') {
      if (ref.startsWith('conn_')) return jsonWithCors(await center.test(ref, false));
      return jsonWithCors({ connector: control.probeConnector(owner, ref) });
    }
    if (method === 'POST' && (action === 'test-message' || action === 'simulate-inbound')) {
      const raw = await readRaw(request);
      const input = raw ? parseObject(raw) : {};
      const key = request.headers.get('idempotency-key') ?? undefined;
      return jsonWithCors(action === 'test-message' ? control.connectorTestMessage(owner, ref, input, key) : control.simulateConnectorInbound(owner, ref, input, key));
    }
  }
  const reconcile = /^\/v1\/connectors\/(conn_[\w-]+|channel_feishu|channel_webhook|channel_telegram)\/reconcile$/.exec(path);
  if (method === 'POST' && reconcile) {
    const raw = await readRaw(request);
    return jsonWithCors(await center.reconcile(reconcile[1], raw ? parseObject(raw) : {}));
  }
  const binding = /^\/v1\/connectors\/(conn_[\w-]+)\/(channel_bindings|approval-cards|bound-reply)$/.exec(path);
  if (binding) {
    const [, id, action] = binding;
    if (action === 'channel_bindings' && method === 'GET') return jsonWithCors({ channel_bindings: await center.bindings(id) });
    if (action === 'channel_bindings' && method === 'PUT') return jsonWithCors({ binding: await center.bind(id, parseObject(await readRaw(request))) });
    if (method === 'POST') {
      const input = parseObject(await readRaw(request));
      if (action === 'approval-cards') return jsonWithCors(await center.issueApproval(id, input));
      if (action === 'bound-reply') {
        const text = required(input.text, 'text', 16000);
        return jsonWithCors(await center.reply(input.inbox_id === undefined ? undefined : required(input.inbox_id, 'inbox_id'), text, digest(request.headers.get('idempotency-key') || text),
          { connector: id, external_thread_id: input.external_thread_id === undefined ? undefined : required(input.external_thread_id, 'external_thread_id'), workspace_ref: required(input.workspace_ref, 'workspace_ref'),
            target_kind: required(input.target_kind, 'target_kind'), target_ref: required(input.target_ref, 'target_ref') }));
      }
    }
  }
  const conn = /^\/v1\/connectors\/(conn_[\w-]+)(?:\/(test|deliveries|routes|sync))?$/.exec(path);
  if (conn) {
    const [, id, action] = conn;
    if (!action && method === 'DELETE') { await center.remove(id); return jsonWithCors({ deleted: true, id }); }
    if (!action && method === 'PATCH') return jsonWithCors({ connector: await center.save(id, parseObject(await readRaw(request))) });
    if ((action === 'sync' || action === 'test') && method === 'POST') return jsonWithCors(await center.test(id, action === 'sync'));
    if (action === 'deliveries' && method === 'GET') { const deliveries = await center.deliveries(id); return jsonWithCors({ deliveries, logs: deliveries, total: deliveries.length }); }
    if (action === 'routes' && method === 'PUT') {
      const { routes } = parseObject(await readRaw(request));
      const connector = await center.save(id, { routes });
      return jsonWithCors({ connector, routes: connector.routes });
    }
  }
  if (path === '/v1/inbox' && method === 'GET') {
    const q = url.searchParams;
    // Existing resident queries keep their sorting, limits, decision and read semantics.
    if ((q.has('state') || q.has('kind')) && !q.has('channel') && !q.has('status')) return;
    if (q.has('channel') && !OMNICHANNEL_INBOX_CHANNELS.some(k => k === q.get('channel'))) throw invalid('Invalid channel.');
    if (q.has('status') && !OMNICHANNEL_INBOX_STATUSES.some(k => k === q.get('status'))) throw invalid('Invalid status.');
    return jsonWithCors(await center.inbox(q));
  }
  if (path === '/v1/inbox/read' && method === 'POST') {
    const input = parseObject(await readRaw(request.clone()));
    const ids = Array.isArray(input.item_ids) ? input.item_ids.filter((id): id is string => typeof id === 'string') : [];
    const external = input.all === true ? (await center.store.read(owner).list('inbox')).filter(r => r.connector_id).map(r => r.id) : ids.filter(id => id.startsWith('inbox_'));
    if (!external.length) return;
    const read = input.read !== false;
    const native = ids.filter(id => !id.startsWith('inbox_'));
    const resident = residentFor(control);
    const result = native.length || input.all === true ? await resident.markInbox(owner, { item_ids: native, all: input.all === true, read }) : { ...resident.inbox(owner, { limit: 1 }), marked: [], skipped: [] };
    const extra = await center.markExternal(external, read);
    return jsonWithCors({ ...result, marked: [...result.marked, ...extra.marked], skipped: [...result.skipped, ...extra.skipped] });
  }
  const inbox = /^\/v1\/inbox\/([^/]+)\/(settle|snooze|reply|convert-to-task|dispatch-agent)$/.exec(path);
  if (inbox && method === 'POST') {
    const raw = await readRaw(request);
    const input = raw ? parseObject(raw) : {};
    const id = decodeURIComponent(inbox[1]);
    if (inbox[2] === 'reply') {
      const text = required(input.text ?? input.body, 'text', 16000);
      const key = digest(request.headers.get('idempotency-key') || text);
      return jsonWithCors(await center.reply(id, text, key));
    }
    return jsonWithCors({ item: await center.triage(id, inbox[2], input) });
  }
}
