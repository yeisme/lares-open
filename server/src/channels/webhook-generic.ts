import { checkProviderResponse, transportFailure } from './policy.js';
import { createHmac, createPublicKey, verify } from 'node:crypto';
import type { ConnectorKind } from '../../../packages/contracts/src/connectors-inbox.js';
import { OfficeStreamHost, verifyWebhookSignature } from '../connectors-office/streams.js';
import { assertSafeOutboundUrl, isPrivateEgressAllowed, pinnedOutboundRequest, type PinnedRequestInit } from './egress.js';
import { conflict, denied, digest, equalSecret, invalid, object, parseObject, providerFailed, str, uncertain, type Config, type InboxEntry, type WebhookEvent } from './connector-types.js';

export function validateWebhook(c: Config) {
  if (c.public_key && !/^[\da-f]{64}$/i.test(c.public_key)) throw invalid('Invalid Ed25519 public key.');
  if (c.url) {
    try {
      const u = assertSafeOutboundUrl(c.url, { allowPrivate: isPrivateEgressAllowed() });
      if (u.protocol !== 'https:' && !isPrivateEgressAllowed()) throw new Error();
    } catch { throw invalid('Invalid outbound URL.'); }
  }
}
export async function genericWebhook(kind: ConnectorKind, c: Config, raw: string, headers: Headers): Promise<WebhookEvent> {
  const secret = c.signing_secret || c.secret;
  if (kind === 'github' || kind === 'gitea') {
    const signature = kind === 'github' ? headers.get('x-hub-signature-256')?.replace(/^sha256=/, '') : headers.get('x-gitea-signature');
    if (!secret || !equalSecret(createHmac('sha256', secret).update(raw).digest('hex'), signature)) throw denied();
  } else if (kind === 'discord') {
    const ts = headers.get('x-signature-timestamp') || '';
    const sig = headers.get('x-signature-ed25519') || '';
    if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - +ts) > 300 || !/^[\da-f]{128}$/i.test(sig) || !c.public_key) throw denied();
    const key = createPublicKey({ key: Buffer.from('302a300506032b6570032100' + c.public_key, 'hex'), format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from(ts + raw), key, Buffer.from(sig, 'hex'))) throw denied();
  } else if (kind === 'telegram') {
    if (!equalSecret(c.webhook_secret, headers.get('x-telegram-bot-api-secret-token'))) throw denied();
  } else {
    const slack = kind === 'slack';
    const result = await verifyWebhookSignature({ platform: slack ? 'pa_native_slack' : kind === 'wecom' ? 'pa_native_wecom' : 'webhook', body: raw,
      signature: headers.get(slack ? 'x-slack-signature' : 'x-lares-signature'), timestamp: headers.get(slack ? 'x-slack-request-timestamp' : 'x-lares-timestamp'),
      credential_ref: kind, resolveSecret: () => secret });
    if (!result.ok) throw denied();
  }
  const p = parseObject(raw);
  if (kind === 'discord' && p.type === 1) return { acknowledgment: { type: 1 } };
  if (kind === 'slack' && p.type === 'url_verification') return { acknowledgment: { challenge: str(p.challenge) } };
  if (kind === 'github' && headers.get('x-github-event') === 'ping') return { acknowledgment: { ok: true } };
  if (kind === 'webhook' && p.type === 'approval_card') {
    return { acknowledgment: { ok: true }, message: {
      event_id: digest(raw), sender: str(p.actor), thread_ref: str(p.thread_ref),
      callback_token: str(p.callback_token), card: true, approval: true, subject: '', body: '',
    } };
  }
  if (c.platform === 'dingtalk' || (kind === 'wecom' && (p.MsgId || p.msg_id))) {
    const platform = c.platform === 'dingtalk' ? 'pa_native_dingtalk' : 'pa_native_wecom';
    const msg = new OfficeStreamHost().normalizeInbound(platform, kind, p);
    return { acknowledgment: { ok: true }, message: {
      event_id: msg.message_id, sender: msg.sender_ref, subject: msg.text.slice(0, 200), body: msg.text,
      thread_ref: msg.conversation_ref, reply_to: msg.conversation_ref,
    } };
  }
  const e = object(p.event || p.message || p);
  const issue = object(p.issue || p.pull_request);
  const comment = object(p.comment);
  const user = object(p.sender || e.from || object(p.member).user || p.user);
  const discord = object(p.data);
  const text = str(e.text || e.body || p.content || comment.body || issue.body || discord.name || p.text || p.subject || issue.title);
  const chat = object(e.chat).id;
  const thread = str(e.channel || p.thread_ref || p.channel_id || object(p.repository).full_name) || (chat !== undefined ? String(chat) : '');
  const repoEvent = kind === 'github' || kind === 'gitea';
  // GitHub/Gitea delivery headers are outside the signature. Bind dedupe to signed contents.
  const id = repoEvent ? digest(raw) : str(p.event_id || p.id || e.ts || p.message_id) || digest(raw);
  const subject = str(p.subject || issue.title || p.action) || text.slice(0, 200) || kind + ' event';
  return { acknowledgment: kind === 'discord' ? { type: 4, data: { content: 'Received', flags: 64 } } : { ok: true }, message: {
    event_id: id, subject, body: text || subject,
    sender: str(user.login || user.username || user.first_name || e.user || p.sender || p.sender_ref) || kind,
    thread_ref: thread, reply_to: repoEvent ? String(issue.number || '') : thread,
  } };
}

type Transport = Pick<PinnedRequestInit, 'testFetch' | 'lookupFn' | 'beforeSend'>;
export async function sendWebhook(kind: ConnectorKind, c: Config, item: InboxEntry | undefined, text: string, deps: Transport) {
  let url = c.url;
  const probing = !item;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  let body: unknown = { text, ...(item ? { thread_ref: item.thread_ref } : {}) };
  let method = 'POST';
  if (kind === 'telegram') {
    if (!c.bot_token || !/^\d+:[\w-]+$/.test(c.bot_token)) throw conflict('telegram_credentials_missing');
    url = 'https://api.telegram.org/bot' + c.bot_token + '/' + (probing ? 'getMe' : 'sendMessage');
    body = probing ? {} : { chat_id: item.reply_to, text };
  } else if (kind === 'github' || kind === 'gitea') {
    if (!url && kind === 'github') url = 'https://api.github.com';
    if (!url || !c.token || !/^[\w.-]+\/[\w.-]+$/.test(c.repo || '') || c.repo.split('/').some(s => s === '.' || s === '..')) throw conflict('repository_credentials_missing');
    if (item && (item.thread_ref !== c.repo || !/^\d+$/.test(item.reply_to || ''))) throw conflict('issue_target_missing');
    url = url.replace(/\/$/, '') + (kind === 'gitea' ? '/api/v1' : '') + '/repos/' + c.repo + (item ? '/issues/' + item.reply_to + '/comments' : '');
    headers.authorization = (kind === 'github' ? 'Bearer ' : 'token ') + c.token;
    headers['user-agent'] = 'Lares';
    if (probing) method = 'GET';
    body = { body: text };
  } else {
    if (!url) throw conflict('webhook_url_missing');
    if (kind === 'discord') {
      if (item?.binding && item.thread_ref) {
        const target = new URL(url);
        target.searchParams.set('thread_id', item.thread_ref);
        url = target.toString();
      }
      body = { content: text, allowed_mentions: { parse: [] } };
    }
    if (kind === 'slack' && item?.binding) body = { channel: item.thread_ref, text };
    if (kind === 'wecom' || c.platform === 'dingtalk') body = { msgtype: 'text', text: { content: text } };
    if (kind === 'webhook' && (c.secret || c.signing_secret)) {
      const ts = String(Math.floor(Date.now() / 1000));
      headers['x-lares-timestamp'] = ts;
      headers['x-lares-signature'] = 'sha256=' + createHmac('sha256', c.secret || c.signing_secret).update(ts + '.' + JSON.stringify(body)).digest('hex');
    }
  }
  let response: Response;
  try { response = await pinnedOutboundRequest(url, { ...deps, allowPrivate: isPrivateEgressAllowed(), method, headers, body: method === 'GET' ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000) }); }
  catch (e) { throw transportFailure(e, !probing || method !== 'GET'); }
  checkProviderResponse(response);
  if (!response.ok) throw providerFailed();
  if (kind === 'wecom' || c.platform === 'dingtalk' || kind === 'telegram') {
    const result = object(await response.json().catch(() => undefined));
    if (kind !== 'telegram' ? typeof result.errcode !== 'number' : typeof result.ok !== 'boolean') throw uncertain();
    if (kind !== 'telegram' ? result.errcode !== 0 : result.ok !== true) throw providerFailed();
  }
}
