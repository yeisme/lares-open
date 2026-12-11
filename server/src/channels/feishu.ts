import { checkProviderResponse, transportFailure } from './policy.js';
import { ControlPlaneApiError } from '../errors.js';
import { createDecipheriv, createHash } from 'node:crypto';
import { DEFAULT_FEISHU_BASE_URL } from '../connectors-office/feishu-transport.js';
import { pinnedOutboundRequest, type PinnedRequestInit } from './egress.js';
import { conflict, denied, equalSecret, invalid, object, parseObject, providerFailed, required, str, uncertain, type Config, type InboxEntry, type WebhookEvent } from './connector-types.js';

export function feishuWebhook(c: Config, raw: string, headers: Headers): WebhookEvent {
  let data = parseObject(raw);
  const ts = headers.get('x-lark-request-timestamp');
  const nonce = headers.get('x-lark-request-nonce');
  const signature = headers.get('x-lark-signature');
  if (ts || nonce || signature) {
    if (!c.encrypt_key || !ts || !/^\d+$/.test(ts) || !nonce || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw denied();
    const expected = createHash('sha256').update(ts + nonce + c.encrypt_key + raw).digest('hex');
    if (!equalSecret(expected, signature)) throw denied();
  }
  if (typeof data.encrypt === 'string') {
    if (!c.encrypt_key) throw denied();
    try {
      const buf = Buffer.from(data.encrypt, 'base64');
      const aes = createDecipheriv('aes-256-cbc', createHash('sha256').update(c.encrypt_key).digest(), buf.subarray(0, 16));
      data = parseObject(Buffer.concat([aes.update(buf.subarray(16)), aes.final()]).toString());
    } catch { throw denied(); }
  }
  const header = object(data.header);
  if ((header.app_id && header.app_id !== c.app_id) || (data.app_id && data.app_id !== c.app_id)) throw denied();
  if (c.verification_token && !equalSecret(c.verification_token, str(header.token || data.token))) throw denied();
  if (data.type === 'url_verification') {
    if (!signature && !c.verification_token) throw denied();
    return { acknowledgment: { challenge: required(data.challenge, 'challenge', 4096) } };
  }
  if (!signature) throw denied();
  const e = object(data.event);
  const message = object(e.message);
  const action = object(e.action);
  const card = header.event_type === 'card.action.trigger';
  if (!card && header.event_type !== 'im.message.receive_v1') return { acknowledgment: { code: 0 } };
  const context = object(e.context);
  const sender = card ? object(e.operator) : object(object(e.sender).sender_id);
  const replyTo = required(card ? context.open_message_id : message.message_id, 'message_id');
  const content = card ? object(action.value) : parseObject(str(message.content));
  if (card && content.callback_token !== undefined && !str(sender.open_id || sender.user_id)) throw denied();
  const text = str(content.text || content.title || content.action) || (card ? 'Approval card action' : '[' + str(message.message_type) + ']');
  return { acknowledgment: { code: 0 }, message: {
    event_id: required(header.event_id, 'event_id'), sender: str(sender.open_id || sender.user_id) || 'Feishu',
    subject: card ? 'Approval card' : text.slice(0, 200), body: text,
    callback_token: card && content.callback_token !== undefined ? required(content.callback_token, 'callback_token') : undefined,
    thread_ref: str(context.open_chat_id || message.chat_id), reply_to: replyTo, card, approval: card,
  } };
}

type Transport = Pick<PinnedRequestInit, 'testFetch' | 'lookupFn' | 'beforeSend'>;
async function api(path: string, body: unknown, deps: Transport, token?: string, method = 'POST') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  let res: Response;
  try {
    res = await pinnedOutboundRequest(DEFAULT_FEISHU_BASE_URL + '/open-apis/' + path, { ...deps, method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  } catch (e) { throw transportFailure(e, !!token); }
  checkProviderResponse(res, !!token);
  const data = object(await res.json().catch(() => undefined));
  if (res.ok && typeof data.code !== 'number' && token) throw uncertain();
  if (data.code === 99991663 || data.code === 99991664) throw new ControlPlaneApiError(502, 'expired_token', 'Provider token expired.');
  if (!res.ok || data.code !== 0) throw providerFailed();
  return data;
}
export async function feishuToken(c: Config, deps: Transport) {
  if (!c.app_id || !c.app_secret) throw conflict('feishu_credentials_missing');
  const data = await api('auth/v3/tenant_access_token/internal', { app_id: c.app_id, app_secret: c.app_secret }, deps);
  if (!str(data.tenant_access_token)) throw providerFailed();
  return str(data.tenant_access_token);
}
export async function replyFeishu(c: Config, item: InboxEntry, text: string, deps: Transport) {
  if (!item.reply_to) throw invalid('Missing Feishu reply target.');
  const token = await feishuToken(c, deps);
  if (item.id.startsWith('binding_')) {
    await api('im/v1/messages?receive_id_type=chat_id', { receive_id: item.thread_ref, msg_type: 'text', content: JSON.stringify({ text }) }, deps, token);
    return;
  }
  const path = 'im/v1/messages/' + encodeURIComponent(item.reply_to);
  if (item.card) {
    await api(path, { content: JSON.stringify({ elements: [{ tag: 'div', text: { tag: 'plain_text', content: text } }] }) }, deps, token, 'PATCH');
  } else await api(path + '/reply', { msg_type: 'text', content: JSON.stringify({ text }) }, deps, token);
}
