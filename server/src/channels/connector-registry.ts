import { CONNECTOR_V2_SCHEMA, type ConnectorV2DeliveryLog as ConnectorDeliveryLog, type ConnectorV2ListResponse } from '../../../packages/contracts/src/connectors-v2.js';
import { adapterRecord, checkFence, connectorHealth, healthRecord, streamAccountHealth } from './health.js';
import { outboundText, parseDlpMode } from './policy.js';
import { approvalGuards, issueCard, consumeCard } from './approval-cards.js';
import { createOfficeConnectorHost } from './office-adapters.js';
import { fakeConnector } from './legacy-connectors.js';
import { CONNECTOR_ROUTE_TARGET_KINDS, type ConnectorKind, type ConnectorRecord, type ConnectorRouteRule } from '../../../packages/contracts/src/connectors-inbox.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { stewardFor } from '../steward/service.js';
import { residentFor, type InboxItem } from '../resident/service.js';
import { telegramBridgeFor } from './telegram.js';
import { channelsFor } from './service.js';
import { validateEmail, probeEmail, replyEmail, syncEmail } from './email.js';
import { feishuToken, replyFeishu } from './feishu.js';
import { sendWebhook, validateWebhook } from './webhook-generic.js';
import { conflict, denied, digest, invalid, missing, object, providerFailed, required, uncertain, type ChannelBinding, type Config, type Connector, type Inbound, type InboxEntry } from './connector-types.js';
import type { ConnectorRows } from './connector-store.js';

const iso = () => new Date().toISOString();
const configKeys: Record<ConnectorKind, string[]> = {
  email: ['imap_host', 'imap_port', 'imap_username', 'imap_password', 'smtp_host', 'smtp_port', 'smtp_username', 'smtp_password', 'username', 'password', 'from'],
  feishu: ['app_id', 'app_secret', 'encrypt_key', 'verification_token'], telegram: ['bot_token', 'webhook_secret'],
  slack: ['signing_secret', 'url'], discord: ['public_key', 'url'], wecom: ['signing_secret', 'url'],
  github: ['secret', 'signing_secret', 'url', 'repo', 'token'], gitea: ['secret', 'signing_secret', 'url', 'repo', 'token'], webhook: ['secret', 'signing_secret', 'url', 'platform'],
};
function patchConnector(c: Connector, input: Record<string, unknown>) {
  if ('dlp_mode' in input) c.dlp_mode = parseDlpMode(input.dlp_mode);
  if ('kind' in input && input.kind !== c.kind) throw invalid('Connector kind is immutable.');
  if ('name' in input) c.name = required(input.name, 'name', 160);
  if ('enabled' in input) {
    if (typeof input.enabled !== 'boolean') throw invalid('Invalid enabled flag.');
    if (input.enabled !== c.enabled) c.status = 'disconnected';
    c.enabled = input.enabled;
  }
  if ('config' in input) {
    if (!input.config || typeof input.config !== 'object' || Array.isArray(input.config)) throw invalid('Invalid config.');
    const config: Config = { ...c.config };
    for (const [k, v] of Object.entries(object(input.config))) {
      if (!configKeys[c.kind].includes(k)) throw invalid('Unknown connector config field.');
      if (v === null || v === '') { delete config[k]; continue; }
      const value = k.endsWith('_port') && Number.isInteger(v) ? String(v) : v;
      if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw invalid('Invalid config value.');
      config[k] = value;
    }
    if (config.platform && config.platform !== 'dingtalk') throw invalid('Unknown webhook adapter platform.');
    if (c.kind === 'email') validateEmail(config);
    else validateWebhook(config);
    c.config = config;
    c.status = Object.keys(config).length ? 'disconnected' : 'unconfigured';
    delete c.last_error;
  }
  return c;
}
function connectorView(c: Connector, counts: Map<string, number>): ConnectorRecord {
  const { id, kind, name, status, enabled, routes, last_sync_at, last_error, config } = c;
  const config_summary = Object.fromEntries(configKeys[c.kind].map(k => [k + '_configured', !!config[k]]));
  return { id, kind, name, status, enabled, routes, last_sync_at, last_error, config_summary: { ...config_summary, dlp_mode: c.dlp_mode ?? 'count_only', ...(config.platform ? { platform: config.platform } : {}) }, messages_24h: counts.get(id) ?? 0 };
}
function rules(control: ControlPlane, owner: string, raw: unknown): ConnectorRouteRule[] {
  if (!Array.isArray(raw) || raw.length > 100) throw invalid('Expected up to 100 routes.');
  const seen = new Set<string>();
  return raw.map(value => {
    const r = object(value);
    const id = required(r.id, 'rule id');
    if (seen.has(id) || typeof r.enabled !== 'boolean' || !CONNECTOR_ROUTE_TARGET_KINDS.some(k => k === r.target_kind)) throw invalid('Invalid or duplicate route.');
    seen.add(id);
    const target_kind = r.target_kind as ConnectorRouteRule['target_kind'];
    let target_ref = target_kind === 'inbox' && !r.target_ref ? 'default-inbox' : required(r.target_ref, 'target_ref');
    if (target_kind === 'bot') {
      if (target_ref === 'bot-steward') target_ref = stewardFor(control).stewardBotRef(owner) || target_ref;
      control.requireBot(owner, target_ref);
    }
    if (target_kind === 'task_template' && target_ref !== 'tpl-triage') control.todos.get(owner, target_ref);
    const rule: ConnectorRouteRule = { id, enabled: r.enabled, target_kind, target_ref, target_label: required(r.target_label ?? (target_ref || 'Inbox'), 'target_label') };
    for (const key of ['match_channel', 'match_sender', 'match_keyword'] as const) {
      if (r[key] !== undefined && r[key] !== '') rule[key] = required(r[key], key);
    }
    return rule;
  });
}
export function itemView(entry: InboxEntry) {
  const { reply_to, card, pending_reply, unknown_reply, replies, ...view } = entry;
  if (view.status === 'snoozed' && Date.parse(view.snooze_until || '') <= Date.now()) { view.status = 'unread'; delete view.snooze_until; }
  return view;
}
function residentItem(r: InboxItem): InboxEntry {
  return { id: r.item_id, channel: r.kind === 'approval' ? 'approval' : 'system', sender: r.bot_ref || 'Lares', subject: r.title, preview: r.summary, body: r.summary, status: r.read ? 'settled' : 'unread', created_at: r.created_at };
}
function record(c: Connector, direction: ConnectorDeliveryLog['direction'], summary: string, error?: string): ConnectorDeliveryLog {
  return { id: crypto.randomUUID(), connector_id: c.id, direction, status: error === 'reconcile_required' ? 'unknown' : error ? 'failed' : 'ok', summary, created_at: iso(), ...(error ? { error } : {}) };
}
function noteOutcome(c: Connector, delivery: ConnectorDeliveryLog, failure?: ControlPlaneApiError) {
  if (failure?.code === 'rate_limited') {
    c.retry_at = Math.max(c.retry_at ?? 0, Date.now() + Number(failure.details?.retry_after_ms ?? 60_000));
  }
  if (delivery.status === 'unknown') (c.unknown_delivery_refs ??= []).push(delivery.id);
  c.last_error = failure?.code;
  c.updated_at = delivery.created_at;
}

type BoundTarget = { connector: string; workspace_ref: string; target_kind: string; target_ref: string; external_thread_id?: string };
const matchesTarget = (b: ChannelBinding | undefined, target: BoundTarget) => b?.workspace_ref === target.workspace_ref &&
  b.target_ref === target.target_ref && b.target_kind === target.target_kind && (!target.external_thread_id || b.external_thread_id === target.external_thread_id);

export class ConnectorRegistry {
  constructor(private control: ControlPlane, readonly owner: string, private channels = channelsFor(control)) {}
  get store() { return this.channels.store.center; }
  private get deps() { return { testFetch: this.channels.testFetch, lookupFn: this.channels.dnsLookup }; }
  private writable() { this.control.assertWritable(); }
  private egress() { this.writable(); if (this.control.store.killSwitches.notification) throw conflict('outbound_disabled'); }
  async get(id: string, rows = this.store.read(this.owner)) {
    const c = await rows.get('connector', id);
    if (!c) throw missing();
    return c;
  }
  async list(): Promise<ConnectorV2ListResponse> {
    const rows = this.store.read(this.owner);
    const now = Date.now();
    const stats = await rows.stats24h(now);
    const items = (await rows.list('connector')).map(c => {
      const state = connectorHealth(c, now);
      const at = c.updated_at ?? c.last_sync_at ?? iso();
      const row = healthRecord(connectorView(c, new Map()), state, at);
      row.revision = c.revision ?? 1;
      row.updated_at = at;
      if (stats.has(c.id)) row.stats_24h = stats.get(c.id)!;
      if (state === 'rate_limited') row.diagnostic.retry_after_ms = Math.max(1000, c.retry_at! - now);
      if (c.unknown_delivery_refs?.length) row.diagnostic.unknown_delivery_refs = c.unknown_delivery_refs;
      return row;
    });
    const office = this.control.office;
    const ownedFrameworks = await rows.frameworkIds();
    for (const event of office.audit.list(Infinity)) {
      if (event.event_type === 'connector.created' && event.actor.ref === this.owner) ownedFrameworks.add(event.aggregate_ref);
    }
    const adapters = [
      ...office.tooling.listConnectors(this.owner).connectors.filter(c => ownedFrameworks.has(c.connector_ref)),
      ...Array.from(this.control.store.customConnectors).filter(([key]) => key.startsWith(this.owner + '/')).map(([, item]) => item),
      ...(office.connectors.owner === this.owner ? office.connectors : createOfficeConnectorHost({ owner: this.owner })).connectorItems(),
      ...(this.control.fakeConnectors ? [fakeConnector()] : []),
    ];
    const accounts = items.slice();
    for (const adapter of adapters) {
      const row = adapterRecord(adapter);
      if (row) items.push(streamAccountHealth(row, accounts));
    }
    items.push(...await this.channels.notificationRecords(this.owner), await telegramBridgeFor(this.control).connectorRecord(this.owner));
    const unique = [...new Map(items.map(item => [item.id, item])).values()];
    return { schema: CONNECTOR_V2_SCHEMA, items: unique, total: unique.length };
  }
  async save(id: string | undefined, input: Record<string, unknown>, kind?: ConnectorKind) {
    this.writable();
    return this.store.write(this.owner, async rows => {
      const c: Connector = id ? await this.get(id, rows) : { id: 'conn_' + crypto.randomUUID(), kind: kind!, name: required(input.name, 'name', 160), status: 'unconfigured', enabled: true, config: {}, routes: [] } satisfies Connector;
      patchConnector(c, input);
      c.revision = (c.revision ?? 0) + 1;
      c.updated_at = iso();
      if ('routes' in input) c.routes = rules(this.control, this.owner, input.routes);
      await rows.put('connector', c);
      return connectorView(c, await rows.messageCounts());
    });
  }
  async bindings(id: string) { return (await this.get(id)).channel_bindings ?? []; }

  async bind(id: string, input: Record<string, unknown>) {
    this.writable();
    return this.store.write(this.owner, async rows => {
      const c = await this.get(id, rows);
      const target = required(input.target_ref, 'target_ref');
      if (input.target_kind === 'bot') this.control.requireBot(this.owner, target);
      else if (input.target_kind === 'team') this.control.getTeam(this.owner, target);
      else throw invalid('Expected bot or team binding.');
      const channelKind = c.config.platform === 'dingtalk' ? 'dingtalk' : c.kind;
      const binding: ChannelBinding = { channel_kind: channelKind, external_account_id: c.id,
        external_thread_id: required(input.external_thread_id, 'external_thread_id'), workspace_ref: required(input.workspace_ref, 'workspace_ref'),
        target_kind: input.target_kind, target_ref: target };
      if ((input.external_account_id !== undefined && input.external_account_id !== c.id) ||
          (input.channel_kind !== undefined && input.channel_kind !== channelKind)) throw invalid('Binding account mismatch.');
      c.channel_bindings = [...(c.channel_bindings ?? []).filter(b => b.external_thread_id !== binding.external_thread_id), binding];
      await rows.put('connector', c);
      return binding;
    });
  }

  async issueApproval(id: string, input: Record<string, unknown>) {
    this.writable();
    return this.store.write(this.owner, async rows => {
      const c = await this.get(id, rows);
      const thread = required(input.external_thread_id, 'external_thread_id');
      const binding = c.channel_bindings?.find(b => b.external_thread_id === thread);
      if (!c.enabled || !binding) throw denied();
      const ref = required(input.approval_ref, 'approval_ref');
      const approval = this.control.store.approvals.get(ref);
      if (!approval || approval.owner_ref !== this.owner || approval.status !== 'pending') throw missing();
      const guards = approvalGuards(this.control, this.owner, ref);
      return issueCard(rows, this.cardKey(c), { connector_id: c.id, thread, actor: required(input.actor, 'actor'),
        ref, revision: approval.revision, binding_digest: digest(JSON.stringify(binding)), ...guards }, Date.now());
    });
  }
  private cardKey(c: Connector) {
    if (c.kind === 'feishu') return c.config.encrypt_key;
    if (c.kind === 'webhook') return c.config.signing_secret || c.config.secret;
    throw invalid('This connector has no signed card callback adapter.');
  }
  private async applyCallback(source: Connector, msg: Inbound) {
    const { card, action } = await this.store.write(this.owner, async rows => {
      const c = await this.get(source.id, rows);
      const binding = c.channel_bindings?.find(b => b.external_thread_id === msg.thread_ref);
      if (!c.enabled || !binding || JSON.stringify(c.config) !== JSON.stringify(source.config)) throw denied();
      return consumeCard(rows, this.cardKey(c), { connector_id: c.id, thread: msg.thread_ref ?? '', actor: msg.sender, binding_digest: digest(JSON.stringify(binding)) }, msg.callback_token!, Date.now());
    });
    const approval = this.control.store.approvals.get(card.ref);
    if (!approval || approval.owner_ref !== this.owner || approval.revision !== card.revision) throw conflict('revision_conflict');
    if (!this.control.decideApproval(this.owner, card.ref, action === 'approve' ? 'approved' : 'denied', undefined,
      { expected_digest: card.expected_digest, expected_revision: card.expected_revision, idempotencyKey: 'card:' + card.id })) throw conflict('resource_terminal');
  }

  async remove(id: string) {
    this.writable();
    await this.store.write(this.owner, async rows => { await this.get(id, rows); await rows.removeConnector(id); });
  }
  async reconcile(id: string, input: Record<string, unknown>) {
    this.writable();
    const outcome = input.outcome;
    if (outcome !== 'effect_confirmed' && outcome !== 'no_effect_proven') throw uncertain();
    const ref = required(input.delivery_ref, 'delivery_ref');
    const evidence = required(input.evidence_ref, 'evidence_ref');
    await this.store.write(this.owner, async rows => {
      const previous = await rows.get('resolution', ref);
      if (previous) {
        if (previous.connector_id !== id || previous.outcome !== outcome || previous.evidence_ref !== evidence) throw conflict('reconciliation_conflict');
        return;
      }
      const native = id === 'channel_feishu' || id === 'channel_webhook' || id === 'channel_telegram';
      const connector = native ? undefined : await this.get(id, rows);
      const c = connector ?? await rows.get('fence', id);
      if (!c?.unknown_delivery_refs?.includes(ref)) throw missing();
      c.unknown_delivery_refs = c.unknown_delivery_refs.filter(r => r !== ref);
      if (connector) {
        const log = await rows.get('delivery', ref);
        if (!log || log.status !== 'unknown') throw uncertain();
        for (const kind of ['inbox', 'conversation'] as const) {
          for (const item of await rows.list(kind)) {
            if (item.connector_id !== id || item.unknown_reply?.delivery_id !== ref || !item.pending_reply) continue;
            if (outcome === 'effect_confirmed') {
              (item.replies ??= {})[item.pending_reply] = { digest: item.unknown_reply.digest, delivery_id: ref };
            }
            delete item.pending_reply;
            delete item.unknown_reply;
            await rows.put(kind, item);
          }
        }
        if (log.summary === 'Connectivity test' || log.summary === 'Configuration changed during probe') delete connector.probe_pending;
        log.status = outcome === 'effect_confirmed' ? 'ok' : 'failed';
        delete log.error;
        await rows.put('delivery', log);
        connector.status = 'degraded'; // reconciliation is not a fresh provider probe
        delete connector.last_error;
        await rows.put('connector', connector);
      } else await rows.put('fence', c);
      await rows.put('resolution', { id: ref, connector_id: id, outcome, evidence_ref: evidence });
    });
    const connector = (await this.list()).items.find(c => c.id === id);
    return { ok: true, connector, reconciled_count: 1 };
  }

  async deliveries(id: string) {
    await this.get(id);
    return this.store.read(this.owner).deliveries(id);
  }
  private linkTask(item: InboxEntry, template?: string) {
    if (item.linked_task_ref) return;
    const t = template && template !== 'tpl-triage' ? this.control.todos.get(this.owner, template) : undefined;
    const result = this.control.todos.create(this.owner, { source: 'connector', connector_ref: item.connector_id, title: item.subject.slice(0, 200), body: [t?.body, item.body].filter(Boolean).join('\n\n').slice(0, 4000), priority: t?.priority, tags: template === 'tpl-triage' ? ['triage'] : t?.tags, assignee: t?.assignee, project_ref: t?.project_ref, acceptance_criteria: t?.acceptance_criteria }, 'inbox:' + item.id);
    item.linked_task_ref = result.todo.todo_ref;
  }
  private linkBot(item: InboxEntry, ref: string) {
    if (item.linked_bot_ref === ref) return;
    if (item.linked_bot_ref) throw conflict('already_dispatched');
    this.control.sendBotMessage(this.owner, ref, { body: (item.subject + '\n\n' + (item.body || '')).slice(0, 4000) }, 'inbox:' + item.id);
    item.linked_bot_ref = ref;
  }
  async ingest(source: Connector, msg: Inbound) {
    this.writable();
    if (msg.callback_token !== undefined) return this.applyCallback(source, msg);
    return this.store.write(this.owner, async rows => {
      const c = await this.get(source.id, rows);
      if (!c.enabled || JSON.stringify(c.config) !== JSON.stringify(source.config)) throw denied();
      const id = 'inbox_' + digest(c.id + '\0' + msg.event_id);
      const existing = await rows.get('inbox', id);
      if (existing) return itemView(existing);
      const item: InboxEntry = { id, channel: msg.approval ? 'approval' : c.kind, connector_id: c.id, sender: msg.sender.slice(0, 256), subject: (msg.subject || c.name).slice(0, 200), body: msg.body.slice(0, 65536), preview: msg.body.slice(0, 240), status: 'unread', created_at: iso(), thread_ref: msg.thread_ref, reply_to: msg.reply_to, card: msg.card };
      const binding = c.channel_bindings?.find(b => b.external_thread_id === msg.thread_ref);
      item.binding = binding;
      const rule = binding ? undefined : c.routes.find(r => r.enabled && (!r.match_channel || [msg.thread_ref, c.kind, item.channel].includes(r.match_channel)) && (!r.match_sender || item.sender === r.match_sender) && (!r.match_keyword || (item.subject + '\n' + item.body).toLowerCase().includes(r.match_keyword.toLowerCase())));
      let routeError: string | undefined;
      try {
        if (binding?.target_kind === 'bot') this.linkBot(item, binding.target_ref);
        if (binding?.target_kind === 'team') this.control.sendTeamMessage(this.owner, binding.target_ref,
          { body: (item.body || item.subject).slice(0, 4000) }, 'inbox:' + item.id);
        if (rule?.target_kind === 'task_template') this.linkTask(item, rule.target_ref);
        if (rule?.target_kind === 'bot') this.linkBot(item, rule.target_ref);
      } catch { routeError = 'route_target_failed'; }
      await rows.put('inbox', item);
      await rows.put('delivery', record(c, 'inbound', 'Message received'));
      if (routeError) await rows.put('delivery', record(c, 'inbound', 'Routing failed', routeError));
      c.last_sync_at = item.created_at;
      c.status = routeError ? 'degraded' : 'connected';
      c.last_error = routeError;
      await rows.put('connector', c);
      return itemView(item);
    });
  }
  async test(id: string, sync: boolean) {
    this.egress();
    const c = await this.store.write(this.owner, async rows => {
      const current = await this.get(id, rows);
      if (!current.enabled) throw conflict('connector_disabled');
      checkFence(current, Date.now());
      // These providers test connectivity by sending a fixed message. Reserve before going on the wire.
      if (!sync && ['webhook', 'wecom', 'discord', 'slack'].includes(current.kind)) {
        current.probe_pending = true;
        await rows.put('connector', current);
      }
      return current;
    });
    if (sync && c.kind !== 'email') throw invalid('Sync requires an email connector.');
    let failure: ControlPlaneApiError | undefined;
    let scanned: number | undefined;
    try {
      if (sync) scanned = await syncEmail(c.config, async m => { await this.ingest(c, m); });
      else if (c.kind === 'email') await probeEmail(c.config);
      else if (c.kind === 'feishu') await feishuToken(c.config, this.deps);
      else await sendWebhook(c.kind, c.config, undefined, 'Lares connectivity test', this.deps);
    } catch (e) { failure = e instanceof ControlPlaneApiError ? e : providerFailed(); }
    const connector = await this.store.write(this.owner, async rows => {
      const cur = await this.get(id, rows);
      const changed = !cur.enabled || JSON.stringify(c.config) !== JSON.stringify(cur.config);
      if (c.probe_pending && failure?.code !== 'reconcile_required') delete cur.probe_pending;
      if (changed) {
        const log = record(c, 'outbound', 'Configuration changed during probe', failure?.code);
        if (failure) noteOutcome(cur, log, failure);
        await rows.put('delivery', log);
        await rows.put('connector', cur);
        failure = conflict('connector_changed');
        return connectorView(cur, await rows.messageCounts());
      }
      const log = record(c, 'outbound', sync ? 'Mailbox synchronization' : 'Connectivity test', failure?.code);
      noteOutcome(cur, log, failure);
      cur.status = failure ? 'degraded' : 'connected';
      if (!failure) cur.last_sync_at = iso();
      await rows.put('connector', cur);
      await rows.put('delivery', log);
      return connectorView(cur, await rows.messageCounts());
    });
    if (failure) throw failure;
    return { ok: true, connector, ...(sync ? { scanned } : {}) };
  }
  async inbox(q: URLSearchParams) {
    const rows = await this.store.read(this.owner).list('inbox');
    const overlay = new Map(rows.map(r => [r.id, r]));
    const resident = residentFor(this.control).inbox(this.owner, { state: 'all', kind: q.get('kind') || undefined, limit: 200 });
    const external = q.has('kind') ? [] : rows.filter(r => r.connector_id).map(r => {
      const item = itemView(r);
      return { ...item, item_id: r.id, schema: 'lares.inbox_item.v1', title: r.subject, summary: r.preview, kind: 'connector', severity: 'info', read: item.status === 'settled', needs_decision: false, target: { kind: 'connector', ref: r.connector_id }, url: '#/inbox' };
    });
    const internal = resident.items.map(r => {
      const value = residentItem(r);
      const prior = overlay.get(r.item_id);
      if (prior) {
        value.linked_task_ref = prior.linked_task_ref;
        value.linked_bot_ref = prior.linked_bot_ref;
        if (prior.status === 'snoozed' && !r.read) { value.status = 'snoozed'; value.snooze_until = prior.snooze_until; }
      }
      return { ...r, ...itemView(value) };
    });
    const all = [...external, ...internal].filter(r => (!q.get('channel') || r.channel === q.get('channel')) && (!q.get('status') || r.status === q.get('status')));
    const shown = all.filter(r => q.get('state') !== 'unread' || r.status === 'unread').sort((a,b) => b.created_at.localeCompare(a.created_at));
    const limit = Number(q.get('limit') || 50);
    if (!Number.isInteger(limit) || limit < 1) throw invalid('Invalid limit.');
    const filtered = q.has('channel') || q.has('status') || q.has('kind');
    const unread = all.filter(r => r.status === 'unread');
    const byKind: Record<string, number> = filtered ? {} : { ...resident.by_kind };
    if (filtered) for (const item of unread) byKind[item.kind] = (byKind[item.kind] || 0) + 1;
    else byKind.connector = external.filter(r => r.status === 'unread').length;
    return { items: shown.slice(0, Math.min(limit, 200)), unread: filtered ? unread.length : resident.unread - internal.filter(r => !r.read && r.status === 'snoozed').length + byKind.connector, by_kind: byKind, total: filtered ? all.length : resident.total + external.length };
  }
  async markExternal(ids: string[], read: boolean) {
    this.writable();
    return this.store.write(this.owner, async rows => {
      const marked: string[] = [];
      const skipped: { item_id: string; reason: string }[] = [];
      for (const id of new Set(ids)) {
        const item = await rows.get('inbox', id);
        if (!item?.connector_id) { skipped.push({ item_id: id, reason: 'unknown_item' }); continue; }
        item.status = read ? 'settled' : 'unread';
        delete item.snooze_until;
        await rows.put('inbox', item);
        marked.push(id);
      }
      return { marked, skipped };
    });
  }
  private async item(rows: ConnectorRows, id: string) {
    const stored = await rows.get('inbox', id);
    if (stored?.connector_id) return stored;
    const native = residentFor(this.control).inbox(this.owner, { state: 'all', limit: 200 }).items.find(r => r.item_id === id);
    if (!native) throw missing();
    return stored || residentItem(native);
  }
  async triage(id: string, action: string, input: Record<string, unknown>) {
    this.writable();
    return this.store.write(this.owner, async rows => {
      const item = await this.item(rows, id);
      if (action === 'settle') {
        if (!item.connector_id) {
          const result = await residentFor(this.control).markInbox(this.owner, { item_ids: [id] });
          if (result.skipped.length) throw conflict('needs_decision');
        }
        item.status = 'settled'; delete item.snooze_until;
      } else if (action === 'snooze') {
        const time = Date.parse(required(input.snooze_until ?? input.until, 'snooze_until'));
        if (!Number.isFinite(time) || time <= Date.now()) throw invalid('Snooze time must be in the future.');
        item.status = 'snoozed'; item.snooze_until = new Date(time).toISOString();
      } else if (action === 'convert-to-task') this.linkTask(item);
      else this.linkBot(item, required(input.bot_ref ?? input.agent_ref, 'bot_ref'));
      await rows.put('inbox', item);
      return itemView(item);
    });
  }
  async reply(id: string | undefined, text: string, key: string, target?: BoundTarget) {
    this.egress();
    const hash = digest(text);
    const storage = id ? 'inbox' : 'conversation';
    const claim = await this.store.write(this.owner, async rows => {
      let item: InboxEntry;
      if (id) item = await this.item(rows, id);
      else {
        if (!target) throw invalid('Missing reply target.');
        const c = await this.get(target.connector, rows);
        const bindings = c.channel_bindings?.filter(b => matchesTarget(b, target)) ?? [];
        if (bindings.length !== 1) throw conflict(bindings.length ? 'ambiguous_channel_binding' : 'channel_binding_missing');
        const binding = bindings[0];
        const thread = binding.external_thread_id;
        const ref = 'binding_' + digest(JSON.stringify(binding));
        item = await rows.get('conversation', ref) ?? { id: ref, channel: c.kind, connector_id: c.id,
          sender: '', subject: c.name, preview: '', binding, status: 'unread', created_at: iso(), thread_ref: thread, reply_to: thread };
      }
      if (target) {
        if (target.connector !== item.connector_id || !matchesTarget(item.binding, target)) throw denied();
        const c = await this.get(target.connector, rows);
        const current = c.channel_bindings?.find(b => b.external_thread_id === item.thread_ref);
        if (!matchesTarget(current, target)) throw denied();
      }
      const previous = item.replies?.[key];
      if (previous) {
        if (previous.digest !== hash) throw conflict('idempotency_conflict');
        return { replay: { item: itemView(item), delivery: await rows.get('delivery', previous.delivery_id) } };
      }
      if (item.pending_reply) throw uncertain();
      if (!item.connector_id) throw conflict('reply_unavailable');
      const c = await this.get(item.connector_id, rows);
      if (!c.enabled) throw conflict('connector_disabled');
      checkFence(c, Date.now());
      item.pending_reply = key;
      await rows.put(storage, item);
      return { c, item };
    });
    if (claim.replay) return claim.replay;
    const { c, item } = claim;
    let failure: ControlPlaneApiError | undefined;
    const locked = this.control.store.deviceLocked.get(this.owner) === true;
    try {
      const mode = c.dlp_mode ?? 'count_only';
      text = outboundText(mode, locked, '1 message', text, text);
      const beforeSend = () => {
        this.egress();
        if (!locked && mode !== 'count_only' && this.control.store.deviceLocked.get(this.owner)) throw conflict('device_locked');
      };
      const deps = { ...this.deps, beforeSend };
      if (c.kind === 'email') await replyEmail(c.config, { ...item, subject: outboundText(mode, locked, 'Notification', item.subject) }, text, beforeSend);
      else if (c.kind === 'feishu') await replyFeishu(c.config, item, text, deps);
      else await sendWebhook(c.kind, c.config, item, text, deps);
    } catch (e) { failure = e instanceof ControlPlaneApiError ? e : providerFailed(); }
    const result = await this.store.write(this.owner, async rows => {
      const current = await rows.get(storage, item.id);
      if (!current) throw missing();
      const delivery = record(c, 'outbound', locked ? 'Inbox reply (locked, count_only)' : 'Inbox reply', failure?.code);
      const connector = await this.get(c.id, rows);
      noteOutcome(connector, delivery, failure);
      if (failure) connector.status = 'degraded';
      await rows.put('connector', connector);
      if (delivery.status === 'unknown') current.unknown_reply = { delivery_id: delivery.id, digest: hash };
      else delete current.pending_reply;
      if (!failure) {
        (current.replies ??= {})[key] = { digest: hash, delivery_id: delivery.id };
        if (current.status === item.status && current.snooze_until === item.snooze_until) {
          current.status = 'settled'; delete current.snooze_until;
        }
      }
      await rows.put('delivery', delivery);
      await rows.put(storage, current);
      return { item: itemView(current), delivery };
    });
    if (failure) throw failure;
    return result;
  }
}
