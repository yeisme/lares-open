import { createHash, timingSafeEqual } from 'node:crypto';
import type { ConnectorRecord, OmnichannelInboxItem } from '../../../packages/contracts/src/connectors-inbox.js';
import { ControlPlaneApiError } from '../errors.js';

export interface ChannelBinding {
  external_thread_id: string;
  external_account_id: string;
  channel_kind: Connector['kind'] | 'dingtalk';
  workspace_ref: string;
  target_kind: 'bot' | 'team';
  target_ref: string;
}
export type Config = Record<string, string>;
export type Connector = Omit<ConnectorRecord, 'config_summary' | 'messages_24h'> & {
  config: Config;
  probe_pending?: boolean;
  dlp_mode?: import('./policy.js').DlpMode;
  channel_bindings?: ChannelBinding[];
  retry_at?: number;
  unknown_delivery_refs?: string[];
  revision?: number;
  updated_at?: string;
};
export type InboxEntry = OmnichannelInboxItem & {
  binding?: ChannelBinding;
  reply_to?: string;
  card?: boolean;
  pending_reply?: string;
  unknown_reply?: { delivery_id: string; digest: string };
  replies?: Record<string, { digest: string; delivery_id: string }>;
};
export type Inbound = {
  event_id: string;
  sender: string;
  subject: string;
  body: string;
  thread_ref?: string;
  reply_to?: string;
  card?: boolean;
  approval?: boolean;
  callback_token?: string;
};
export const invalid = (message: string) => new ControlPlaneApiError(400, 'invalid_argument', message);
export const denied = () => new ControlPlaneApiError(401, 'invalid_signature', 'Webhook authentication failed.');
export const missing = () => new ControlPlaneApiError(404, 'not_found', 'Resource not found.');
export const conflict = (code: string) => new ControlPlaneApiError(409, code, code.replaceAll('_', ' '));
export const providerFailed = () => new ControlPlaneApiError(502, 'provider_rejected', 'Provider rejected the request.');
export const uncertain = () => new ControlPlaneApiError(409, 'reconcile_required', 'Delivery outcome is unknown. Reconcile before sending again.');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const equalSecret = (expected: string | undefined, given: string | null | undefined) =>
  !!expected && !!given && timingSafeEqual(Buffer.from(digest(expected)), Buffer.from(digest(given)));
export const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
export const str = (v: unknown): string => typeof v === 'string' ? v : '';
export function parseObject(raw: string) {
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return object(v);
  } catch { /* Return the same safe error for all malformed payloads. */ }
  throw invalid('Expected a JSON object.');
}
export function required(v: unknown, field: string, max = 256) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw invalid('Invalid ' + field + '.');
  return v.trim();
}
export type WebhookEvent = { acknowledgment: Record<string, unknown>; message?: Inbound };
