import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane, FakeHermesAdapter } from '../src/core.js';
import { assetHubFor, createHttpHandler } from '../src/http/server.js';
import { channelsFor } from '../src/channels/service.js';
import { channelStore } from '../src/channels/store.js';
import { telegramBridgeFor, type TelegramUpdate } from '../src/channels/telegram.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

const OWNER = 'tg-rt-owner';
const RAW_TOKEN = '880011223:AAH_runtime_secret_token_4321';
const RAW_SECRET = 'whsec_runtime_secret_98765';

const activeBridges: Array<ReturnType<typeof telegramBridgeFor>> = [];
const activeControls: ControlPlane[] = [];

function setupControl() {
  const control = new ControlPlane(undefined, new FakeHermesAdapter());
  activeControls.push(control);
  const bridge = telegramBridgeFor(control);
  activeBridges.push(bridge);
  return { control, bridge };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  channelStore.reset();
  stewardStore.reset();
});

afterEach(async () => {
  for (const b of activeBridges.splice(0)) {
    await b.stopRuntime();
    b.reset();
  }
  for (const c of activeControls.splice(0)) {
    c.dispose();
  }
  channelStore.reset();
  stewardStore.reset();
});

describe('Telegram Remote Board local desktop runtime', () => {
  test('long-polling processes /status, callback_query + answerCallbackQuery, advances offset, isolates unauthorized chat, and stops cleanly', async () => {
    const { control, bridge } = setupControl();

    const runApprovalTarget = (() => {
      const goal = control.createGoal(OWNER, { title: 'Ship Runtime', success_criteria: 'Done' });
      control.store.runs.set('run_poll_1', {
        ref: 'run_poll_1',
        owner_ref: OWNER,
        goal_ref: goal.ref,
        role: 'lead',
        status: 'running',
        queue_state: 'claimed',
        trigger: 'manual',
        session_authority: 'personal_assistant_api_session',
        idempotency_key: 'run_poll_1',
        summary: 'Deploy release',
        revision: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return control.requestApproval(OWNER, 'run_poll_1', 'deploy')!;
    })();

    const getUpdatesOffsets: number[] = [];
    const sendCalls: Array<{ chat_id: string; text: string }> = [];
    const callbackAnswers: string[] = [];
    let pollRound = 0;
    let inFlightAborted = false;

    const batch1: TelegramUpdate[] = [
      // Unauthorized chat should be denied + audited without crashing polling loop
      {
        update_id: 100,
        message: { message_id: 1, chat: { id: 999999 }, text: '/status' },
      },
      // Authorized /status (with webhook_secret configured, polling must bypass webhook_secret check)
      {
        update_id: 101,
        message: { message_id: 2, chat: { id: 70001 }, text: '/status' },
      },
    ];
    const batch2: TelegramUpdate[] = [
      // Authorized callback_query approve:<ref>
      {
        update_id: 102,
        callback_query: {
          id: 'cbq_approve_1',
          message: { message_id: 3, chat: { id: 70001 } },
          from: { id: 70001 },
          data: '',
        },
      },
    ];

    const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};

      if (url.endsWith('/getUpdates')) {
        getUpdatesOffsets.push(Number(body.offset ?? 0));
        pollRound += 1;
        if (pollRound === 1) {
          return Response.json({ ok: true, result: batch1 });
        }
        if (pollRound === 2) {
          return Response.json({ ok: true, result: batch2 });
        }
        // Hold 3rd long-poll until aborted by stopRuntime()
        return await new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          const onAbort = () => {
            inFlightAborted = true;
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }

      if (url.endsWith('/sendMessage')) {
        sendCalls.push({ chat_id: String(body.chat_id), text: String(body.text) });
        return Response.json({ ok: true, result: { message_id: 500 + sendCalls.length } });
      }

      if (url.endsWith('/answerCallbackQuery')) {
        callbackAnswers.push(String(body.callback_query_id));
        return Response.json({ ok: true, result: true });
      }

      return Response.json({ ok: false, error_code: 404, description: 'not found' }, { status: 404 });
    }) as typeof fetch;

    bridge.setFetchImpl(fetchImpl);
    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['70001'],
      webhook_secret: RAW_SECRET,
      polling_enabled: true,
    });

    batch2[0]!.callback_query!.data = (await bridge.approvalButtons(OWNER, '70001', runApprovalTarget.ref)).approve;
    bridge.startRuntime(OWNER, { enablePolling: true, pollTimeoutSec: 1, errorBackoffMs: 10, maxBackoffMs: 40 });

    await waitFor(() => callbackAnswers.length === 1 && pollRound >= 3);

    expect(getUpdatesOffsets[0]).toBe(1);
    expect(getUpdatesOffsets[1]).toBe(102);
    expect(getUpdatesOffsets[2]).toBe(103);

    expect(sendCalls).toHaveLength(2);
    expect(sendCalls[0]!.chat_id).toBe('70001');
    expect(sendCalls[0]!.text).toContain('Lares 运行态概览');
    expect(sendCalls[1]!.text).toContain('已批准审批');
    expect(callbackAnswers).toEqual(['cbq_approve_1']);
    expect(control.store.approvals.get(runApprovalTarget.ref)?.status).toBe('approved');

    // Unauthorized chat recorded denied delivery & audit
    expect(bridge.listDeliveries(OWNER, 20).some((d) => d.status === 'denied' && d.chat_id === '999999')).toBe(true);
    expect(control.queryAudit(OWNER, { type: 'telegram.inbound_denied' }).entries.length).toBeGreaterThanOrEqual(1);

    // Overview exposes runtime telemetry without leaking secrets
    const handler = createHttpHandler(control);
    const overviewRes = await handler(
      new Request('http://127.0.0.1/v1/im/telegram', {
        method: 'GET',
        headers: { 'X-User-Ref': OWNER },
      }),
    );
    expect(overviewRes?.status).toBe(200);
    const overviewText = await overviewRes!.text();
    expect(overviewText).not.toContain(RAW_TOKEN);
    expect(overviewText).not.toContain(RAW_SECRET);
    const overviewJson = JSON.parse(overviewText) as {
      runtime: { polling_active: boolean; last_poll_at: string | null; last_poll_error: string | null; last_update_id: number };
    };
    expect(overviewJson.runtime.polling_active).toBe(true);
    expect(overviewJson.runtime.last_poll_at).toBeTruthy();
    expect(overviewJson.runtime.last_poll_error).toBeNull();
    expect(overviewJson.runtime.last_update_id).toBe(102);

    // Stop cancels in-flight getUpdates cleanly without spurious error
    await bridge.stopRuntime();
    expect(inFlightAborted).toBe(true);
    const afterStop = bridge.getOverview(OWNER).runtime;
    expect(afterStop.polling_active).toBe(false);
    expect(afterStop.last_poll_error).toBeNull();
  });

  test('polling records redacted error with backoff on failure and syncs when polling_enabled toggles', async () => {
    const { bridge } = setupControl();
    let attempts = 0;

    const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/getUpdates')) {
        attempts += 1;
        if (attempts <= 2) {
          return Response.json(
            { ok: false, error_code: 502, description: `upstream error with ${RAW_TOKEN}` },
            { status: 502 },
          );
        }
        if (attempts === 3) {
          return Response.json({ ok: true, result: [] });
        }
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        });
      }
      return Response.json({ ok: true, result: {} });
    }) as typeof fetch;

    bridge.setFetchImpl(fetchImpl);
    bridge.startRuntime(OWNER, { enablePolling: true, pollTimeoutSec: 1, errorBackoffMs: 15, maxBackoffMs: 40 });

    // Initially polling_enabled is false -> not polling
    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['70001'],
      polling_enabled: false,
    });
    expect(bridge.getOverview(OWNER).runtime.polling_active).toBe(false);
    expect(attempts).toBe(0);

    // Enable polling -> starts automatically, hits 502, records redacted error, recovers on attempt 3
    bridge.updateSettings(OWNER, { polling_enabled: true });
    await waitFor(() => attempts >= 1 && bridge.getOverview(OWNER).runtime.last_poll_error !== null);
    const errState = bridge.getOverview(OWNER).runtime;
    expect(errState.last_poll_error).toBeTruthy();
    expect(errState.last_poll_error).not.toContain(RAW_TOKEN);

    await waitFor(() => attempts >= 3 && bridge.getOverview(OWNER).runtime.last_poll_error === null);
    expect(bridge.getOverview(OWNER).runtime.polling_active).toBe(true);

    // Disable polling via updateSettings -> stops loop
    bridge.updateSettings(OWNER, { polling_enabled: false });
    expect(bridge.getOverview(OWNER).runtime.polling_active).toBe(false);
  });

  test('event auto-push routes approval, budget, asset_steward proposal, steward alert, daily brief; no-ops when disabled; skips when locked', async () => {
    const { control, bridge } = setupControl();
    const sent: Array<{ chat_id: string; text: string; reply_markup?: unknown }> = [];

    bridge.setFetchImpl((async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      if (url.endsWith('/sendMessage')) {
        sent.push({
          chat_id: String(body.chat_id),
          text: String(body.text),
          ...(body.reply_markup ? { reply_markup: body.reply_markup } : {}),
        });
        return Response.json({ ok: true, result: { message_id: 700 + sent.length } });
      }
      return Response.json({ ok: true, result: {} });
    }) as typeof fetch);

    bridge.startRuntime(OWNER, { enablePolling: false });

    // 1. Disabled/unconfigured owner -> emits MUST NOT spam suppressed deliveries or audit events
    const g0 = control.createGoal(OWNER, { title: 'Disabled Check', success_criteria: 'Ok' });
    control.store.runs.set('run_disabled_1', {
      ref: 'run_disabled_1',
      owner_ref: OWNER,
      goal_ref: g0.ref,
      role: 'lead',
      status: 'running',
      queue_state: 'claimed',
      trigger: 'manual',
      session_authority: 'personal_assistant_api_session',
      idempotency_key: 'run_disabled_1',
      summary: 'Noop run',
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    control.requestApproval(OWNER, 'run_disabled_1', 'noop');
    await bridge.settle();
    expect(sent).toHaveLength(0);
    expect(bridge.listDeliveries(OWNER, 50)).toHaveLength(0);
    expect(control.queryAudit(OWNER, { type: 'telegram.delivery_suppressed' }).entries).toHaveLength(0);

    // 2. Enable Telegram & quiet hours around current UTC hour so only urgent Hard-Stop bypasses quiet hours
    const curHour = new Date().getUTCHours();
    channelsFor(control).updateSettings(
      OWNER,
      {
        quiet_hours: {
          enabled: true,
          start_hour: curHour,
          end_hour: (curHour + 2) % 24,
          timezone: 'UTC',
          bypass_quiet_for_urgent: true,
        },
      },
      0,
    );
    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['80001'],
      quiet_hours_respect: true,
      push_categories: ['approval', 'steward_alert', 'budget', 'daily_brief'],
    });

    // budget.paused bypasses quiet hours (urgent: true, hardStop: true)
    control.store.emit(
      'budget.paused',
      'budget:bot:bot_1',
      { owner_ref: OWNER, bot_ref: 'bot_1' },
      { scope: { kind: 'bot', ref: 'bot_1' }, paused_at: new Date().toISOString() },
    );
    await bridge.settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('预算硬停止');

    // Disable quiet hours for remaining non-urgent event push assertions
    bridge.updateSettings(OWNER, { quiet_hours_respect: false });

    // approval.created -> inline_keyboard Approve/Deny (use a fresh run so requestApproval emits approval.created)
    control.store.runs.set('run_enabled_1', {
      ref: 'run_enabled_1',
      owner_ref: OWNER,
      goal_ref: g0.ref,
      role: 'lead',
      status: 'running',
      queue_state: 'claimed',
      trigger: 'manual',
      session_authority: 'personal_assistant_api_session',
      idempotency_key: 'run_enabled_1',
      summary: 'Deploy prod run',
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const appr = control.requestApproval(OWNER, 'run_enabled_1', 'deploy_prod')!;
    // budget.warning
    control.store.emit(
      'budget.warning',
      'budget:bot:bot_2',
      { owner_ref: OWNER, bot_ref: 'bot_2' },
      { scope: { kind: 'bot', ref: 'bot_2' } },
    );
    // asset_steward.proposal_created via StewardPatrolService
    const proposal = assetHubFor(control).steward.createProposal(OWNER, {
      action_kind: 'delete_cache',
      title: 'Clean stale cache',
      summary: 'Reclaim 1GB',
      risk_score: 60,
      affected_assets: [{ asset_ref: 'ast_1', domain: 'file_workspace', display_name: 'cache' }],
      irreversible_note: 'Deletes cache',
    });
    // steward.alert
    control.store.emit('steward.alert', 'alrt_1', { owner_ref: OWNER }, { summary: '磁盘占用 92%' });
    // steward.daily_brief_sent via StewardService scheduled brief
    await stewardFor(control).generateBrief(OWNER, 'scheduled');

    await bridge.settle();

    expect(sent).toHaveLength(6);
    const apprMsg = sent.find((m) => m.text.includes(appr.ref));
    expect(apprMsg).toBeDefined();
    expect(apprMsg!.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: '批准 Approve', callback_data: expect.stringMatching(/^approve\./) },
          { text: '拒绝 Deny', callback_data: expect.stringMatching(/^deny\./) },
        ],
      ],
    });
    expect(sent.some((m) => m.text.includes('预算预警'))).toBe(true);
    const propMsg = sent.find((m) => m.text.includes(proposal.proposal_ref));
    expect(propMsg).toBeDefined();
    expect(propMsg!.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: '批准 Approve', callback_data: expect.stringMatching(/^approve\./) },
          { text: '拒绝 Deny', callback_data: expect.stringMatching(/^deny\./) },
        ],
      ],
    });
    expect(sent.some((m) => m.text.includes('磁盘占用 92%'))).toBe(true);
    expect(sent.some((m) => m.text.includes('简报'))).toBe(true);

    // 3. Device locked -> fail-closed skipped: device_locked, zero outbound sends
    const beforeLockCount = sent.length;
    control.store.deviceLocked.set(OWNER, true);
    control.store.emit('steward.daily_brief_sent', 'brief_locked', { owner_ref: OWNER }, { summary: 'Secret brief' });
    await bridge.settle();
    expect(sent).toHaveLength(beforeLockCount);
    expect(bridge.listDeliveries(OWNER, 10).some((d) => d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
  });

  test('/ask forwards subsequent bot chat.message_posted reply back to Telegram chatId and skips when deviceLocked', async () => {
    const { control, bridge } = setupControl();
    const sent: Array<{ chat_id: string; text: string }> = [];

    bridge.setFetchImpl((async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      if (url.endsWith('/sendMessage')) {
        sent.push({ chat_id: String(body.chat_id), text: String(body.text) });
        return Response.json({ ok: true, result: { message_id: 900 + sent.length } });
      }
      return Response.json({ ok: true, result: {} });
    }) as typeof fetch);

    const bot = control.createBot(OWNER, { display_name: 'Chief Steward', job: 'chief_of_staff' }, 'ask-bot-1').bot;
    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['60001'],
      quiet_hours_respect: false,
    });
    bridge.startRuntime(OWNER, { enablePolling: false });

    // 1. /ask queues message to bot and sends ack to Telegram
    const askRes = await bridge.handleTelegramUpdate(
      OWNER,
      { update_id: 1, message: { message_id: 1, chat: { id: 60001 }, text: '/ask Summarize today' } },
      null,
      { skipWebhookSecret: true },
    );
    expect(askRes.command).toBe('ask');
    expect(askRes.bot_ref).toBe(bot.bot_ref);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('已转交');

    // A silent_push message (e.g. scheduled brief) must NOT consume the pending /ask reply
    control.postBotMessageAs(OWNER, bot.bot_ref, 'Silent brief text', undefined, { silent_push: true });
    await bridge.settle();
    expect(sent).toHaveLength(1);

    // 2. Real bot reply posted -> forwarded to Telegram chatId with secret redaction and <= 3500 chars
    const longBody = `Here is the summary with sk-supersecretkey1234567890 and ${RAW_TOKEN} ` + 'x'.repeat(3600);
    control.postBotMessageAs(OWNER, bot.bot_ref, longBody);
    await bridge.settle();

    expect(sent).toHaveLength(2);
    expect(sent[1]!.chat_id).toBe('60001');
    expect(sent[1]!.text.length).toBeLessThanOrEqual(3500);
    expect(sent[1]!.text).not.toContain('sk-supersecretkey1234567890');
    expect(sent[1]!.text).not.toContain(RAW_TOKEN);
    expect(sent[1]!.text).toContain('[REDACTED]');

    // 3. Subsequent /ask when device locks before bot replies -> fail-closed skipped: device_locked
    await bridge.handleTelegramUpdate(
      OWNER,
      { update_id: 2, message: { message_id: 2, chat: { id: 60001 }, text: 'Follow up question' } },
      null,
      { skipWebhookSecret: true },
    );
    expect(sent).toHaveLength(3);

    control.store.deviceLocked.set(OWNER, true);
    control.postBotMessageAs(OWNER, bot.bot_ref, 'Confidential answer');
    await bridge.settle();

    expect(sent).toHaveLength(3);
    expect(bridge.listDeliveries(OWNER, 10).some((d) => d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
  });
});
