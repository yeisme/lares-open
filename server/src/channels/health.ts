import { CONNECTOR_KINDS, type ConnectorRecord } from '../../../packages/contracts/src/connectors-inbox.js';
import {
  CONNECTOR_HEALTH_STATES, connectorRecordToV2, defaultErrorCodeForHealthState, defaultRemediationForHealthState,
  normalizeConnectorHealthState, type ConnectorHealthState, type ConnectorV2Record,
} from '../../../packages/contracts/src/connectors-v2.js';
import type { ConnectorItem } from './legacy-connectors.js';
import type { ManagedConnectorItem } from '../tooling/index.js';
import type { Connector } from './connector-types.js';
import { rateLimited } from './policy.js';
import { uncertain } from './connector-types.js';

export function checkFence(c: Connector, now: number) {
  if (c.probe_pending || c.unknown_delivery_refs?.length) throw uncertain();
  if (c.retry_at && c.retry_at > now) throw rateLimited(c.retry_at - now);
}

export function connectorHealth(c: Connector, now: number): ConnectorHealthState {
  if (!c.enabled) return 'disabled';
  if (c.unknown_delivery_refs?.length || c.probe_pending || c.last_error === 'reconcile_required') return 'reconcile_required';
  if (c.retry_at && c.retry_at > now) return 'rate_limited';
  if (c.last_error === 'rate_limited') return 'unknown'; // cool-down elapsed; next probe decides
  if (c.last_error?.endsWith('_missing')) return 'unconfigured';
  if (c.last_error === 'unauthorized' || c.last_error === 'expired_token') return c.last_error;
  if (c.last_error === 'network_unreachable') return 'unreachable';
  if (c.status === 'disconnected' && !c.last_sync_at) return Object.keys(c.config).length ? 'unknown' : 'unconfigured';
  return normalizeConnectorHealthState(c.status);
}

export function healthRecord(view: ConnectorRecord, state: ConnectorHealthState, at: string): ConnectorV2Record {
  const record = connectorRecordToV2(view, at);
  if (!CONNECTOR_HEALTH_STATES.includes(state)) state = 'unknown';
  record.health_state = state;
  record.diagnostic.error_code = defaultErrorCodeForHealthState(state);
  record.diagnostic.remediation_action = defaultRemediationForHealthState(state);
  record.diagnostic.diagnostic_hint = state;
  if (state !== 'ready' && state !== 'degraded') {
    record.capability_scopes = { inbound: false, outbound: false, sync: false, interactive_form: false, webhook: false };
  }
  return record;
}

export function adapterRecord(item: ConnectorItem | ManagedConnectorItem): ConnectorV2Record | undefined {
  const platform = item.platform;
  const transport = platform === 'mailcalendar' ? 'email' : platform === 'dingtalk' ? 'webhook' : platform === 'lark' ? 'feishu' : platform;
  const kind = CONNECTOR_KINDS.find(k => k === transport);
  if (!kind) return undefined;
  const state = 'health_state' in item && item.health_state ? item.health_state : normalizeConnectorHealthState(item.state);
  const record = healthRecord({ id: item.connector_ref, kind, name: item.display_name, status: 'unconfigured', enabled: state !== 'disabled',
    config_summary: { platform }, routes: [], messages_24h: 0 }, state, item.updated_at);
  if ('revision' in item) record.revision = item.revision;
  if ('capabilities' in item && (state === 'ready' || state === 'degraded')) {
    record.capability_scopes = { inbound: item.capabilities.inbound, outbound: item.capabilities.send, sync: item.capabilities.todo_sync,
      interactive_form: item.driver === 'pa_native_feishu', webhook: item.driver === 'webhook' };
  }
  return record;
}

/** Native stream inventory uses the same verified account probes as the inbox.
 * A shared adapter with mixed account health reports partial availability.
 */
export function streamAccountHealth(record: ConnectorV2Record, accounts: ConnectorV2Record[]) {
  const platforms: Record<string, string> = {
    cn_wecom_stream: 'wecom', cn_slack_socket: 'slack', cn_dingtalk_stream: 'dingtalk', fw_webhook: 'webhook',
  };
  const platform = platforms[record.id];
  if (!platform) return record;
  const matched = accounts.filter(c => (c.config_summary.platform ?? c.kind) === platform &&
    (c.config_summary.signing_secret_configured || c.config_summary.secret_configured));
  if (!matched.length) return record;
  if (matched.length === 1) {
    const account = matched[0];
    return { ...record, enabled: account.enabled, health_state: account.health_state, diagnostic: account.diagnostic,
      capability_scopes: account.capability_scopes, updated_at: account.updated_at };
  }
  const states = new Set(matched.map(c => c.health_state));
  const state = states.size === 1 ? matched[0].health_state : 'degraded';
  const latest = matched.reduce((a, b) => a.updated_at > b.updated_at ? a : b);
  const diag = { ...latest.diagnostic, error_code: defaultErrorCodeForHealthState(state),
    remediation_action: defaultRemediationForHealthState(state), diagnostic_hint: state };
  if (state === 'rate_limited') diag.retry_after_ms = Math.max(...matched.map(c => c.diagnostic.retry_after_ms ?? 1000));
  return { ...record, enabled: matched.some(c => c.enabled), health_state: state, diagnostic: diag, updated_at: latest.updated_at };
}
