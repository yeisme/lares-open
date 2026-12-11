import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import {
  FeishuOfficeAdapter,
  MailCalendarAdapter,
  OfficeStreamHost,
  verifyWebhookSignature,
} from '../src/connectors-office/index.js';
import { ControlPlaneApiError } from '../src/errors.js';

const err = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (error) {
    const e = error as ControlPlaneApiError;
    return `${e.status}:${e.code}`;
  }
  return 'no_error';
};

const hmac = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('hex');

const feishuMessage = (overrides: {
  text?: string;
  messageId?: string;
  eventId?: string;
  chatType?: 'p2p' | 'group';
  mentions?: boolean;
} = {}) => ({
  header: { event_id: overrides.eventId ?? 'evt_1', event_type: 'im.message.receive_v1', create_time: '1700000000' },
  event: {
    sender: { sender_id: { open_id: 'ou_ada' } },
    message: {
      message_id: overrides.messageId ?? 'om_1',
      chat_id: 'oc_group_1',
      chat_type: overrides.chatType ?? 'group',
      message_type: 'text',
      content: JSON.stringify({ text: overrides.text ?? '待办：周五交周报' }),
      ...(overrides.mentions ? { mentions: [{ key: '@_user_1', name: 'PA' }] } : {}),
    },
  },
});

describe('feishu native adapter', () => {
  test('websocket session state never claims connected after failure', () => {
    const adapter = new FeishuOfficeAdapter({ owner: 'alice' });
    expect(adapter.getSession().phase).toBe('idle');
    expect(adapter.connect()).toMatchObject({ phase: 'connected', heartbeat_ok: true, attempts: 1 });
    expect(adapter.heartbeat(false)).toMatchObject({ phase: 'reconnecting', heartbeat_ok: false, attempts: 2 });
    expect(adapter.fail('socket_reset')).toMatchObject({ phase: 'error', heartbeat_ok: false });
    expect(adapter.disconnect()).toMatchObject({ phase: 'closed' });
  });

  test('inbound todo prefix becomes a todo and bot-addressed messages route to a thread', () => {
    const adapter = new FeishuOfficeAdapter({ owner: 'alice', botRefForChat: () => 'bot_ops' });
    const todoBatch = adapter.ingestInbound(feishuMessage({ text: '待办：周五交周报', messageId: 'om_todo' }));
    expect(todoBatch.duplicates).toBe(0);
    expect(todoBatch.routing[0]!.disposition).toEqual({ kind: 'todo', title: '周五交周报' });

    const chatBatch = adapter.ingestInbound(feishuMessage({ text: '帮我整理一下这周的会议', messageId: 'om_chat', mentions: true }));
    expect(chatBatch.routing[0]!.disposition).toMatchObject({ kind: 'bot_thread', bot_ref: 'bot_ops', thread_ref: 'bot:bot_ops' });

    const p2p = adapter.ingestInbound(feishuMessage({ text: '你好', messageId: 'om_p2p', chatType: 'p2p' }));
    expect(p2p.routing[0]!.disposition).toMatchObject({ kind: 'bot_thread' });
  });

  test('duplicate message ids are idempotent and unaddressed group chatter is ignored', () => {
    const adapter = new FeishuOfficeAdapter({ owner: 'alice' });
    adapter.ingestInbound(feishuMessage({ messageId: 'om_dup', text: '你好' }));
    const replay = adapter.ingestInbound(feishuMessage({ messageId: 'om_dup', text: '你好' }));
    expect(replay.duplicates).toBe(1);
    expect(replay.routing[0]!.disposition).toEqual({ kind: 'ignored', reason: 'duplicate' });

    const group = adapter.ingestInbound(feishuMessage({ messageId: 'om_group', text: '随便聊聊' }));
    expect(group.routing[0]!.disposition).toEqual({ kind: 'ignored', reason: 'unaddressed' });
  });

  test('card approval verifies digest and revision and never executes an external write on mismatch', async () => {
    const adapter = new FeishuOfficeAdapter({ owner: 'alice' });
    const target = { intent_ref: 'ai_1', revision: 3, payload_digest: 'sha256:abc', risk_tier: 2 as const, status: 'awaiting_approval' };
    const executed: string[] = [];
    const execute = async (decision: 'approve' | 'reject') => {
      executed.push(decision);
      return { kind: 'ok' as const, effect_ref: 'effect_1' };
    };

    const ok = await adapter.handleCardAction(
      target,
      { action: 'approve', intent_ref: 'ai_1', expected_revision: 3, payload_digest: 'sha256:abc' },
      execute,
    );
    expect(ok.applied).toBe(true);
    expect(ok.external_write_executed).toBe(true);
    expect(ok.card.badge).toBe('approved');

    const staleDigest = await adapter.handleCardAction(
      target,
      { action: 'approve', intent_ref: 'ai_1', expected_revision: 3, payload_digest: 'sha256:drifted' },
      execute,
    );
    expect(staleDigest.applied).toBe(false);
    expect(staleDigest.error).toMatchObject({ status: 409, code: 'approval_digest_mismatch' });
    expect(staleDigest.card.requires_refetch).toBe(true);
    expect(staleDigest.external_write_executed).toBe(false);

    const staleRevision = await adapter.handleCardAction(
      target,
      { action: 'approve', intent_ref: 'ai_1', expected_revision: 2, payload_digest: 'sha256:abc' },
      execute,
    );
    expect(staleRevision.error).toMatchObject({ status: 409, code: 'revision_conflict' });
    // 只有第一次真正执行过
    expect(executed).toEqual(['approve']);
  });

  test('tier 3 approvals are permanently disabled and refresh never executes', async () => {
    const adapter = new FeishuOfficeAdapter({ owner: 'alice' });
    const tier3 = await adapter.handleCardAction(
      { intent_ref: 'ai_3', revision: 1, payload_digest: 'sha256:x', risk_tier: 3, status: 'tier3_disabled' },
      { action: 'approve', intent_ref: 'ai_3', expected_revision: 1, payload_digest: 'sha256:x' },
    );
    expect(tier3.error).toMatchObject({ status: 403, code: 'tier3_disabled' });

    const refresh = await adapter.handleCardAction(
      { intent_ref: 'ai_1', revision: 2, payload_digest: 'sha256:y', risk_tier: 2, status: 'awaiting_approval' },
      { action: 'refresh', intent_ref: 'ai_1', expected_revision: 2, payload_digest: 'sha256:y' },
    );
    expect(refresh.applied).toBe(false);
    expect(refresh.card.requires_refetch).toBe(true);
  });

  test('outbound distinguishes bot vs user identity and maps timeouts to unknown without retry', async () => {
    let calls = 0;
    const adapter = new FeishuOfficeAdapter({
      owner: 'alice',
      credentials: { bot_configured: true, user_identity_configured: false },
      transport: async () => {
        calls += 1;
        return { kind: 'timeout' };
      },
    });

    // 个人任务写入需要 user_identity：未配置 → 503
    expect(
      await err(() => adapter.sendOutbound({ action: 'createTask', identity: 'user_identity', idempotency_key: 'idem_task', task: { summary: '交周报' } })),
    ).toBe('503:writer_unavailable');

    // 允许 dry-run 预览时不写
    const preview = await adapter.sendOutbound(
      { action: 'createCalendarEvent', identity: 'user_identity', idempotency_key: 'idem_cal', calendar: { summary: '评审', starts_at: '2026-01-01T01:00:00Z', ends_at: '2026-01-01T02:00:00Z' } },
      { dry_run: true },
    );
    expect(preview.status).toBe('dry_run');
    expect(preview.status === 'dry_run' && preview.required_identity).toBe('user_identity');

    const sent = await adapter.sendOutbound({ action: 'sendMessage', identity: 'bot_identity', idempotency_key: 'idem_msg', chat_id: 'oc_1', text: 'hi' });
    expect(sent.status).toBe('unknown');
    expect(sent.status === 'unknown' && sent.reconcile_required).toBe(true);

    // 同一 Idempotency-Key 重放：返回缓存结果，不再重复调用传输层
    const replay = await adapter.sendOutbound({ action: 'sendMessage', identity: 'bot_identity', idempotency_key: 'idem_msg', chat_id: 'oc_1', text: 'hi' });
    expect(replay.status).toBe('unknown');
    expect(calls).toBe(1);

    expect(
      await err(() => adapter.sendOutbound({ action: 'sendMessage', identity: 'bot_identity', idempotency_key: 'idem_msg', chat_id: 'oc_1', text: 'different' })),
    ).toBe('409:idempotency_conflict');
  });
});

describe('wecom / dingtalk / slack / webhook streams', () => {
  const secret = 'webhook-secret-value';
  const resolveSecret = () => secret;

  test('HMAC-SHA256 signature verification is constant-time and replay-windowed', async () => {
    const body = JSON.stringify({ message_id: 'w1', text: 'hi' });
    const timestamp = 1_700_000_000;
    const ok = await verifyWebhookSignature({
      platform: 'webhook',
      body,
      signature: `sha256=${hmac(secret, `${timestamp}.${body}`)}`,
      timestamp,
      credential_ref: 'cred_webhook',
      resolveSecret,
      now_ms: timestamp * 1000,
    });
    expect(ok.ok).toBe(true);

    const tampered = await verifyWebhookSignature({
      platform: 'webhook',
      body: JSON.stringify({ message_id: 'w1', text: 'tampered' }),
      signature: `sha256=${hmac(secret, `${timestamp}.${body}`)}`,
      timestamp,
      credential_ref: 'cred_webhook',
      resolveSecret,
      now_ms: timestamp * 1000,
    });
    expect(tampered).toMatchObject({ ok: false, reason: 'signature_mismatch' });

    const stale = await verifyWebhookSignature({
      platform: 'webhook',
      body,
      signature: `sha256=${hmac(secret, `${timestamp}.${body}`)}`,
      timestamp,
      credential_ref: 'cred_webhook',
      resolveSecret,
      now_ms: timestamp * 1000 + 10 * 60 * 1000,
    });
    expect(stale).toMatchObject({ ok: false, reason: 'stale_timestamp' });

    const missing = await verifyWebhookSignature({ platform: 'webhook', body, signature: null, timestamp, credential_ref: 'c', resolveSecret });
    expect(missing).toMatchObject({ ok: false, reason: 'missing_signature' });

    const unknownCred = await verifyWebhookSignature({
      platform: 'webhook',
      body,
      signature: `sha256=${hmac(secret, `${timestamp}.${body}`)}`,
      timestamp,
      credential_ref: 'cred_missing',
      resolveSecret: () => undefined,
      now_ms: timestamp * 1000,
    });
    expect(unknownCred).toMatchObject({ ok: false, reason: 'unknown_credential' });
    // 失败原因里绝不含密钥本体
    expect(JSON.stringify(unknownCred)).not.toContain(secret);
  });

  test('inbound normalization per platform and duplicate rejection', () => {
    const host = new OfficeStreamHost();
    const wecom = host.normalizeInbound('pa_native_wecom', 'cn_wecom', { MsgId: 'm1', ChatId: 'chat1', From: { UserName: 'ada' }, Content: '待办：报税' });
    expect(wecom).toMatchObject({ schema: 'assistant.connector_inbound.v1', driver: 'pa_native_wecom', message_id: 'm1', conversation_ref: 'chat1' });
    expect(await_sync(() => host.normalizeInbound('pa_native_wecom', 'cn_wecom', { MsgId: 'm1' }))).toBe('409:duplicate_inbound');

    const slack = host.normalizeInbound('pa_native_slack', 'cn_slack', { event_id: 'Ev1', event: { channel: 'C1', user: 'U1', text: '<@UBOT> hi' } });
    expect(slack.mentions_bot).toBe(true);

    const dingtalk = host.normalizeInbound('pa_native_dingtalk', 'cn_ding', { msgId: 'd1', conversationId: 'cid', text: { content: '早会' }, isInAtList: true });
    expect(dingtalk.mentions_bot).toBe(true);

    expect(await_sync(() => host.normalizeInbound('webhook', 'cn_hook', { text: 'no id' }))).toBe('400:invalid_payload');
  });

  test('governed outbound receipts gate on the approval digest and never blind-retry timeouts', async () => {
    let calls = 0;
    const host = new OfficeStreamHost({
      transport: async () => {
        calls += 1;
        return { kind: 'timeout' };
      },
    });
    const base = { connector_ref: 'cn_wecom', platform: 'pa_native_wecom' as const, idempotency_key: 'idem_1', conversation_ref: 'chat1', text: '明天评审' };
    const digest = OfficeStreamHost.payloadDigest(base);

    const noApproval = await host.sendGoverned(base);
    expect(noApproval).toMatchObject({ status: 'denied', reason: 'tier2_approval_required' });

    expect(
      await err(() => host.sendGoverned({ ...base, approval: { expected_revision: 1, payload_digest: 'sha256:wrong', confirmed: true } })),
    ).toBe('409:approval_digest_mismatch');

    const unknown = await host.sendGoverned({ ...base, approval: { expected_revision: 1, payload_digest: digest, confirmed: true } });
    expect(unknown).toMatchObject({ status: 'unknown', reconcile_required: true });

    const replay = await host.sendGoverned({ ...base, approval: { expected_revision: 1, payload_digest: digest, confirmed: true } });
    expect(replay.status).toBe('unknown');
    expect(calls).toBe(1);
  });
});

describe('mail and calendar adapter', () => {
  const build = (send: () => Promise<{ kind: 'ok' } | { kind: 'timeout' }>) =>
    new MailCalendarAdapter({
      account_ref: 'primary',
      readMailbox: async () => ({
        messages: [
          { message_ref: 'm1', subject: '季度评审', from: 'Ada <ada@example.com>', received_at: new Date().toISOString(), unread: true },
          { message_ref: 'm2', subject: '已读', from: 'bob@example.com', received_at: new Date().toISOString(), unread: false },
        ],
      }),
      readCalendar: async () => ({
        events: [
          { event_ref: 'e1', summary: '评审 A', starts_at: '2026-01-01T01:00:00Z', ends_at: '2026-01-01T02:00:00Z', attendee_refs: ['a'] },
          { event_ref: 'e2', summary: '评审 B', starts_at: '2026-01-01T01:30:00Z', ends_at: '2026-01-01T03:00:00Z' },
        ],
      }),
      send,
    });

  test('digest surfaces unread mail, upcoming events and conflicts without leaking addresses', async () => {
    const adapter = build(async () => ({ kind: 'ok' }));
    const digest = await adapter.digest();
    expect(digest.unread_count).toBe(1);
    expect(digest.unread_messages[0]).toMatchObject({ subject: '季度评审', from_label: 'example.com' });
    expect(digest.conflicts).toHaveLength(1);
    expect(digest.conflicts[0]!.event_refs).toEqual(['e1', 'e2']);
    expect(JSON.stringify(digest)).not.toContain('ada@example.com');
  });

  test('drafts are tier 1 and sending requires the confirmation digest', async () => {
    const adapter = build(async () => ({ kind: 'ok' }));
    const draft = adapter.createDraft({ kind: 'mail', subject: '周报', body: '本周进展', to_refs: ['team@example.com'] });
    expect(draft.tier).toBe(1);
    expect(draft.requires_approval).toBe(false);

    expect(await err(() => adapter.sendDraft(draft.draft_ref, {}))).toBe('428:precondition_required');
    expect(await err(() => adapter.sendDraft(draft.draft_ref, { confirmed: true, payload_digest: 'sha256:nope' }))).toBe(
      '409:approval_digest_mismatch',
    );
    const sent = await adapter.sendDraft(draft.draft_ref, { confirmed: true, payload_digest: draft.payload_digest, expected_revision: 1 });
    expect(sent.status).toBe('sent');
  });

  test('SMTP timeout is unknown, not a silent failure', async () => {
    const adapter = build(async () => ({ kind: 'timeout' }));
    const draft = adapter.createDraft({ kind: 'calendar_invite', subject: '评审', body: '邀请', starts_at: '2026-01-01T01:00:00Z', ends_at: '2026-01-01T02:00:00Z' });
    const result = await adapter.sendDraft(draft.draft_ref, { confirmed: true, payload_digest: draft.payload_digest });
    expect(result).toMatchObject({ status: 'unknown', reconcile_required: true });
  });
});

/** 同步捕获抛错，便于断言错误码。 */
function await_sync(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    const e = error as ControlPlaneApiError;
    return `${e.status}:${e.code}`;
  }
  return 'no_error';
}
