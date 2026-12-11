import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { assetHubFor, attachAssetHubDb, createHttpHandler } from '../src/http/server.js';
import { attachHiringDb, hiringFor } from '../src/hiring/index.js';
import { attachRoutinesDb, routinesFor } from '../src/routines/service.js';
import { attachChannelDb, channelStore } from '../src/channels/store.js';
import { channelsFor } from '../src/channels/service.js';
import { attachTelegramDb, telegramBridgeFor } from '../src/channels/telegram.js';
import { stewardStore } from '../src/steward/store.js';

const OWNER = 'tg-owner-1';
const OTHER_OWNER = 'tg-owner-2';
const RAW_TOKEN = '790123456:AAH_super_secret_bot_token_9876';
const RAW_SECRET = 'whsec_very_secret_token_value_12345';

const tempDirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
const savedAuthMode = process.env.PA_AUTH_MODE;
const savedNodeEnv = process.env.NODE_ENV;

beforeEach(() => {
  channelStore.reset();
  stewardStore.reset();
  process.env.NODE_ENV = 'test';
  process.env.PA_AUTH_MODE = 'dev_owner';
});

afterEach(async () => {
  for (const close of closers.splice(0)) {
    await close().catch(() => undefined);
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  channelStore.reset();
  stewardStore.reset();
  if (savedAuthMode === undefined) delete process.env.PA_AUTH_MODE;
  else process.env.PA_AUTH_MODE = savedAuthMode;
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
});

function makeTempPgDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return join(dir, 'pgdata');
}

async function sendHttp(
  handler: ReturnType<typeof createHttpHandler>,
  method: string,
  path: string,
  opts: { owner?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    ...(opts.owner ? { 'X-User-Ref': opts.owner } : {}),
    ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(opts.headers ?? {}),
  };
  const res = await handler(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
  expect(res).toBeDefined();
  return res!;
}

function createMockTelegramFetch(opts: {
  botUsername?: string;
  sendStatus?: number;
  throwError?: Error;
} = {}) {
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  let nextMsgId = 100;
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', ...(body ? { body } : {}) });

    if (opts.throwError) {
      throw opts.throwError;
    }

    if (url.endsWith('/getMe')) {
      return Response.json({
        ok: true,
        result: { id: 790123456, is_bot: true, first_name: 'Lares Board', username: opts.botUsername ?? 'lares_board_bot' },
      });
    }

    if (url.endsWith('/sendMessage')) {
      if (opts.sendStatus && opts.sendStatus >= 400) {
        return Response.json(
          { ok: false, error_code: opts.sendStatus, description: `HTTP ${opts.sendStatus}` },
          { status: opts.sendStatus },
        );
      }
      nextMsgId += 1;
      return Response.json({
        ok: true,
        result: { message_id: nextMsgId, chat: { id: body?.chat_id }, text: body?.text },
      });
    }

    return Response.json({ ok: false, error_code: 404, description: 'unknown method' }, { status: 404 });
  }) as typeof fetch;

  return { calls, fetchImpl };
}

describe('Wave 11.2: Telegram-First Remote Board IM Bridge', () => {
  test('masks bot_token and webhook_secret on GET/PUT, preserves token on partial PUT, and tests connection', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const bridge = telegramBridgeFor(control);
    const mock = createMockTelegramFetch({ botUsername: 'lares_chief_bot' });
    bridge.setFetchImpl(mock.fetchImpl);
    const handler = createHttpHandler(control);

    // Initial GET is empty and unconfigured
    const initialRes = await sendHttp(handler, 'GET', '/v1/im/telegram', { owner: OWNER });
    expect(initialRes.status).toBe(200);
    const initialJson = (await initialRes.json()) as Record<string, unknown>;
    expect(initialJson.enabled).toBe(false);
    expect(initialJson.has_token).toBe(false);
    expect(initialJson.token_tail).toBeNull();
    expect(initialJson.allowed_chat_ids).toEqual([]);

    // Save config with raw token & secret
    const putRes = await sendHttp(handler, 'PUT', '/v1/im/telegram', {
      owner: OWNER,
      body: {
        enabled: true,
        bot_token: RAW_TOKEN,
        allowed_chat_ids: ['10001', '-100200300'],
        webhook_secret: RAW_SECRET,
        polling_enabled: false,
        quiet_hours_respect: true,
        push_categories: ['approval', 'steward_alert', 'daily_brief'],
      },
    });
    expect(putRes.status).toBe(200);
    const putText = await putRes.text();
    expect(putText).not.toContain(RAW_TOKEN);
    expect(putText).not.toContain(RAW_SECRET);

    const putJson = JSON.parse(putText) as Record<string, unknown>;
    expect(putJson.enabled).toBe(true);
    expect(putJson.has_token).toBe(true);
    expect(putJson.token_tail).toBe('…9876');
    expect(putJson.has_webhook_secret).toBe(true);
    expect(putJson.webhook_secret_tail).toBe('…2345');
    expect(putJson.allowed_chat_ids).toEqual(['10001', '-100200300']);
    expect(putJson.push_categories).toEqual(['approval', 'steward_alert', 'daily_brief']);

    // Partial PUT omitting bot_token preserves stored token
    const patchRes = await sendHttp(handler, 'PUT', '/v1/im/telegram', {
      owner: OWNER,
      body: { polling_enabled: true },
    });
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as Record<string, unknown>;
    expect(patchJson.has_token).toBe(true);
    expect(patchJson.token_tail).toBe('…9876');
    expect(patchJson.polling_enabled).toBe(true);

    // Owner isolation: OTHER_OWNER sees nothing
    const otherRes = await sendHttp(handler, 'GET', '/v1/im/telegram', { owner: OTHER_OWNER });
    const otherJson = (await otherRes.json()) as Record<string, unknown>;
    expect(otherJson.has_token).toBe(false);
    expect(otherJson.allowed_chat_ids).toEqual([]);

    // POST /v1/im/telegram/test performs live getMe + sendMessage to first allowed_chat_id
    const testRes = await sendHttp(handler, 'POST', '/v1/im/telegram/test', {
      owner: OWNER,
      body: {},
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as Record<string, unknown>;
    expect(testJson.ok).toBe(true);
    expect(testJson.bot_username).toBe('lares_chief_bot');
    expect(testJson.chat_id).toBe('10001');
    expect(mock.calls).toHaveLength(2);
    expect(mock.calls[0]!.url).toContain('/getMe');
    expect(mock.calls[1]!.url).toContain('/sendMessage');
    expect(mock.calls[1]!.body?.chat_id).toBe('10001');

    // GET now reflects persisted bot_username and delivery log
    const afterRes = await sendHttp(handler, 'GET', '/v1/im/telegram', { owner: OWNER });
    const afterText = await afterRes.text();
    expect(afterText).not.toContain(RAW_TOKEN);
    const afterJson = JSON.parse(afterText) as { bot_username: string; deliveries: unknown[] };
    expect(afterJson.bot_username).toBe('lares_chief_bot');
    expect(afterJson.deliveries.length).toBeGreaterThanOrEqual(1);
  });

  test('enforces timingSafeEqual webhook secret and allowed_chat_ids rejection (403 + audit) without session cookie', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const bridge = telegramBridgeFor(control);
    const mock = createMockTelegramFetch();
    bridge.setFetchImpl(mock.fetchImpl);
    const handler = createHttpHandler(control);

    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['555001'],
      webhook_secret: RAW_SECRET,
    });

    // Enable strict session mode: webhook route MUST still bypass session auth and enforce webhook_secret!
    process.env.PA_AUTH_MODE = 'session';

    // Protected route without session cookie returns 401
    const unauthGet = await sendHttp(handler, 'GET', '/v1/im/telegram');
    expect(unauthGet.status).toBe(401);

    // Webhook without secret header -> 401
    const noSecret = await sendHttp(handler, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
      body: { update_id: 1, message: { message_id: 1, chat: { id: 555001 }, text: '/status' } },
    });
    expect(noSecret.status).toBe(401);

    // Webhook with wrong secret (different length & same length) -> 401
    const wrongLenSecret = await sendHttp(handler, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'short' },
      body: { update_id: 2, message: { message_id: 2, chat: { id: 555001 }, text: '/status' } },
    });
    expect(wrongLenSecret.status).toBe(401);

    const sameLenWrong = 'X' + RAW_SECRET.slice(1);
    const wrongSameLen = await sendHttp(handler, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': sameLenWrong },
      body: { update_id: 3, message: { message_id: 3, chat: { id: 555001 }, text: '/status' } },
    });
    expect(wrongSameLen.status).toBe(401);

    // Valid secret + unauthorized chat ID -> 403 + audit + denied delivery
    const badChatRes = await sendHttp(handler, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': RAW_SECRET },
      body: { update_id: 4, message: { message_id: 4, chat: { id: 999888 }, text: '/status' } },
    });
    expect(badChatRes.status).toBe(403);
    expect(mock.calls).toHaveLength(0);

    const deliveries = bridge.listDeliveries(OWNER, 10);
    expect(deliveries.some((d) => d.status === 'denied' && d.reason === 'chat_not_allowed' && d.chat_id === '999888')).toBe(true);
    const audit = control.queryAudit(OWNER, { type: 'telegram.inbound_denied' });
    expect(audit.entries.length).toBeGreaterThanOrEqual(1);

    // Valid secret + allowed chat ID -> 200
    const okRes = await sendHttp(handler, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': RAW_SECRET },
      body: { update_id: 5, message: { message_id: 5, chat: { id: 555001 }, text: '/status' } },
    });
    expect(okRes.status).toBe(200);
    expect(mock.calls).toHaveLength(1);
  });

  test('skips outbound notices when device is locked (skipped/device_locked audit) and respects quiet hours unless urgent Hard-Stop', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const bridge = telegramBridgeFor(control);
    const mock = createMockTelegramFetch();
    bridge.setFetchImpl(mock.fetchImpl);

    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['10001'],
      quiet_hours_respect: true,
      push_categories: ['approval', 'steward_alert', 'budget', 'daily_brief'],
    });

    // Lock device -> skipped/device_locked
    control.store.deviceLocked.set(OWNER, true);
    const lockedDelivery = await bridge.sendTelegramNotice(OWNER, 'approval', 'Sensitive approval summary', {
      approvalRef: 'appr_123',
      urgent: true,
    });
    expect(lockedDelivery.status).toBe('skipped');
    expect(lockedDelivery.reason).toBe('device_locked');
    expect(mock.calls).toHaveLength(0);
    const audit = control.queryAudit(OWNER, { type: 'telegram.delivery_skipped' });
    expect(audit.entries.length).toBeGreaterThanOrEqual(1);

    // Unlock device, enable quiet hours around current UTC hour
    control.store.deviceLocked.set(OWNER, false);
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

    // Non-urgent brief is suppressed in quiet hours
    const quietSuppressed = await bridge.sendTelegramNotice(OWNER, 'daily_brief', 'Daily brief ready');
    expect(quietSuppressed.status).toBe('suppressed');
    expect(quietSuppressed.reason).toBe('quiet_hours');
    expect(mock.calls).toHaveLength(0);

    // Urgent Hard-Stop bypasses quiet hours and includes inline_keyboard Approve/Deny
    const urgentSent = await bridge.sendTelegramNotice(OWNER, 'approval', 'Hard-Stop budget approval required', {
      urgent: true,
      hardStop: true,
      approvalRef: 'appr_hard_1',
    });
    expect(urgentSent.status).toBe('sent');
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]!.body?.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: '批准 Approve', callback_data: expect.stringMatching(/^approve\./) },
          { text: '拒绝 Deny', callback_data: expect.stringMatching(/^deny\./) },
        ],
      ],
    });
  });

  test('maps 5xx and network timeout to unknown + reconcile_required with ZERO blind retry', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const bridge = telegramBridgeFor(control);
    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['10001'],
      quiet_hours_respect: false,
    });

    // 503 response -> unknown + reconcile_required, exactly 1 fetch call
    const mock503 = createMockTelegramFetch({ sendStatus: 503 });
    bridge.setFetchImpl(mock503.fetchImpl);
    const res503 = await bridge.sendTelegramNotice(OWNER, 'steward_alert', 'Disk 90% full');
    expect(res503.status).toBe('unknown');
    expect(res503.reconcile_required).toBe(true);
    expect(res503.reason).toBe('telegram_http_503');
    expect(mock503.calls).toHaveLength(1);

    expect((await bridge.sendTelegramNotice(OWNER, 'steward_alert', 'Repeat')).reason).toBe('reconcile_required');
    expect(mock503.calls).toHaveLength(1);
    await channelsFor(control).registry(OWNER).reconcile('channel_telegram', {
      delivery_ref: res503.delivery_id, outcome: 'no_effect_proven', evidence_ref: 'provider-fixture',
    });

    // Network timeout/abort -> unknown + reconcile_required, exactly 1 fetch call
    const abortErr = new Error('The operation timed out');
    abortErr.name = 'TimeoutError';
    const mockTimeout = createMockTelegramFetch({ throwError: abortErr });
    bridge.setFetchImpl(mockTimeout.fetchImpl);
    const resTimeout = await bridge.sendTelegramNotice(OWNER, 'budget', 'Budget 85% consumed');
    expect(resTimeout.status).toBe('unknown');
    expect(resTimeout.reconcile_required).toBe(true);
    expect(resTimeout.reason).toBe('telegram_network_timeout');
    expect(mockTimeout.calls).toHaveLength(1);
  });

  test('handles /status, /brief, /approve, /deny, /ask, callbacks, and plain text end-to-end', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const bridge = telegramBridgeFor(control);
    const mock = createMockTelegramFetch();
    bridge.setFetchImpl(mock.fetchImpl);
    const handler = createHttpHandler(control);

    bridge.updateSettings(OWNER, {
      enabled: true,
      bot_token: RAW_TOKEN,
      allowed_chat_ids: ['777001'],
      webhook_secret: RAW_SECRET,
    });

    // Seed workspace state:
    // 1. Chief of Staff bot + active employee
    const chiefBot = control.createBot(OWNER, { display_name: 'Alice Chief', job: 'chief_of_staff' }, 'chief-seed-1').bot;
    const nowIso = new Date().toISOString();
    hiringFor(control).store.employees.set(chiefBot.bot_ref, {
      bot_ref: chiefBot.bot_ref,
      owner_ref: OWNER,
      candidate_ref: 'cand_1',
      role_id: 'role_chief_of_staff',
      display_name: 'Alice Chief',
      employee_status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    });

    // 2. Active routine
    routinesFor(control).createIdempotent(
      OWNER,
      {
        display_name: 'Morning Check',
        prompt: 'Check status',
        target: { kind: 'bot', ref: chiefBot.bot_ref },
        triggers: [{ kind: 'cron', expr: '0 9 * * *', timezone: 'UTC' }],
        state: 'active',
      },
      'rt-seed-1',
    );

    // 3. Asset warning
    assetHubFor(control).registry.upsert({
      owner_ref: OWNER,
      domain: 'compute_node',
      collector_id: 'fleet_compute_collector',
      external_key: 'node_1',
      display_name: 'Mac Mini',
      health_state: 'warning',
      summary: 'Disk 88%',
    });

    // 4. Running run + pending Run approvals (x2 on distinct runs)
    const goal = control.createGoal(OWNER, { title: 'Release v11', success_criteria: 'Verified' });
    const makeRun = (ref: string) => ({
      ref,
      owner_ref: OWNER,
      goal_ref: goal.ref,
      role: 'lead' as const,
      status: 'running' as const,
      queue_state: 'claimed' as const,
      trigger: 'manual' as const,
      session_authority: 'personal_assistant_api_session' as const,
      idempotency_key: ref,
      summary: 'Running release',
      revision: 1,
      bot_ref: chiefBot.bot_ref,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    control.store.runs.set('run_tg_1', makeRun('run_tg_1'));
    control.store.runs.set('run_tg_2', makeRun('run_tg_2'));
    control.store.runs.set('run_tg_running', makeRun('run_tg_running'));
    const apprApprove = control.requestApproval(OWNER, 'run_tg_1', 'deploy_prod')!;
    const apprDeny = control.requestApproval(OWNER, 'run_tg_2', 'drop_cache')!;

    // 5. Steward CleanupProposals (x2: one to approve via command, one to deny via callback)
    const propApprove = assetHubFor(control).steward.createProposal(OWNER, {
      action_kind: 'delete_cache',
      title: 'Clean old logs',
      summary: 'Free 2GB disk',
      risk_score: 20,
      affected_assets: [{ asset_ref: 'asset_1', domain: 'file_workspace', display_name: 'old.log' }],
      irreversible_note: 'Removes rotated log files',
    });
    const propDeny = assetHubFor(control).steward.createProposal(OWNER, {
      action_kind: 'stop_idle_port',
      title: 'Stop idle port 9090',
      summary: 'Close unused dev server',
      risk_score: 40,
      affected_assets: [{ asset_ref: 'asset_2', domain: 'compute_node', display_name: 'port 9090' }],
      irreversible_note: 'Stops process on port 9090',
    });

    // 6. Chief of Staff plan drafts (x2: one to approve via callback, one to deny via command)
    const planApprove = hiringFor(control).org.createChiefOfStaffPlan(OWNER, { objective: 'Ship Q4 Ops' });
    const planDeny = hiringFor(control).org.createChiefOfStaffPlan(OWNER, { objective: 'Legacy Cleanup' });

    // 7. Todo for /brief
    control.todos.create(OWNER, { title: 'Review Q4 budget', priority: 'p0' }, 'todo-tg-1');

    const callWebhook = async (update: Record<string, unknown>) => {
      const res = await sendHttp(handler, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
        headers: { 'X-Telegram-Bot-Api-Secret-Token': RAW_SECRET },
        body: update,
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        ok: boolean;
        command: string;
        reply_text: string;
        target_kind?: string;
        status_counts?: { pending_approvals: number; running_agents: number; asset_warnings: number; enabled_routines: number };
        bot_ref?: string;
        message_ref?: string;
      };
    };

    // /status
    const statusRes = await callWebhook({
      update_id: 10,
      message: { message_id: 10, chat: { id: 777001 }, text: '/status' },
    });
    expect(statusRes.command).toBe('status');
    expect(statusRes.status_counts).toEqual({
      pending_approvals: 6, // 2 run approvals + 2 steward proposals + 2 plans
      running_agents: 1,
      asset_warnings: 1,
      enabled_routines: 1,
    });
    expect(statusRes.reply_text).toContain('待审批：6');

    // /brief
    const briefRes = await callWebhook({
      update_id: 11,
      message: { message_id: 11, chat: { id: 777001 }, text: '/brief' },
    });
    expect(briefRes.command).toBe('brief');
    expect(briefRes.reply_text).toContain('简报');
    expect(briefRes.reply_text).toContain('Review Q4 budget');
    expect(briefRes.reply_text).toContain('1 项资产处于告警');

    // /approve Steward CleanupProposal (using stored proposal_digest)
    const approvePropRes = await callWebhook({
      update_id: 12,
      message: { message_id: 12, chat: { id: 777001 }, text: `/approve ${propApprove.proposal_ref}` },
    });
    expect(approvePropRes.command).toBe('approve');
    expect(approvePropRes.target_kind).toBe('steward_proposal');
    // Without injected RunKernel executor, StewardPatrolService marks approved execution as `unknown` (fail-closed)
    expect(assetHubFor(control).steward.getProposal(OWNER, propApprove.proposal_ref).status).toBe('unknown');

    // callback deny:<StewardProposal>
    const denyPropRes = await callWebhook({
      update_id: 13,
      callback_query: {
        id: 'cb_1',
        message: { message_id: 13, chat: { id: 777001 } },
        from: { id: 777001 },
        data: (await bridge.approvalButtons(OWNER, '777001', propDeny.proposal_ref)).deny,
      },
    });
    expect(denyPropRes.command).toBe('deny');
    expect(denyPropRes.target_kind).toBe('steward_proposal');
    expect(assetHubFor(control).steward.getProposal(OWNER, propDeny.proposal_ref).status).toBe('rejected');

    // callback approve:<ChiefOfStaffPlan> (using stored approval_digest)
    const approvePlanRes = await callWebhook({
      update_id: 14,
      callback_query: {
        id: 'cb_2',
        message: { message_id: 14, chat: { id: 777001 } },
        from: { id: 777001 },
        data: (await bridge.approvalButtons(OWNER, '777001', planApprove.plan_ref)).approve,
      },
    });
    expect(approvePlanRes.command).toBe('approve');
    expect(approvePlanRes.target_kind).toBe('chief_of_staff_plan');
    expect(hiringFor(control).org.getChiefOfStaffPlan(OWNER, planApprove.plan_ref).status).toBe('approved');

    // /deny <ChiefOfStaffPlan> <reason>
    const denyPlanRes = await callWebhook({
      update_id: 15,
      message: { message_id: 15, chat: { id: 777001 }, text: `/deny ${planDeny.plan_ref} scope too broad` },
    });
    expect(denyPlanRes.command).toBe('deny');
    expect(denyPlanRes.target_kind).toBe('chief_of_staff_plan');
    expect(hiringFor(control).org.getChiefOfStaffPlan(OWNER, planDeny.plan_ref).status).toBe('rejected');
    expect(denyPlanRes.reply_text).toContain('scope too broad');

    // /approve <RunApproval>
    const approveRunRes = await callWebhook({
      update_id: 16,
      message: { message_id: 16, chat: { id: 777001 }, text: `/approve ${apprApprove.ref}` },
    });
    expect(approveRunRes.command).toBe('approve');
    expect(approveRunRes.target_kind).toBe('approval');
    expect(control.store.approvals.get(apprApprove.ref)?.status).toBe('approved');

    // /deny <RunApproval> <reason>
    const denyRunRes = await callWebhook({
      update_id: 17,
      message: { message_id: 17, chat: { id: 777001 }, text: `/deny ${apprDeny.ref} wait until Monday` },
    });
    expect(denyRunRes.command).toBe('deny');
    expect(denyRunRes.target_kind).toBe('approval');
    expect(control.store.approvals.get(apprDeny.ref)?.status).toBe('denied');
    expect(control.store.approvals.get(apprDeny.ref)?.feedback).toBe('wait until Monday');

    // /ask <prompt> -> dispatches to Chief of Staff bot
    const askRes = await callWebhook({
      update_id: 18,
      message: { message_id: 18, chat: { id: 777001 }, text: '/ask Prepare weekly summary' },
    });
    expect(askRes.command).toBe('ask');
    expect(askRes.bot_ref).toBe(chiefBot.bot_ref);
    expect(askRes.message_ref).toBeTruthy();

    // Plain text from allowed chat -> dispatches to Chief of Staff bot
    const plainRes = await callWebhook({
      update_id: 19,
      message: { message_id: 19, chat: { id: 777001 }, text: 'Check deployment readiness' },
    });
    expect(plainRes.command).toBe('ask');
    expect(plainRes.bot_ref).toBe(chiefBot.bot_ref);

    const botMessages = control.store.chatMessages.get(`bot:${chiefBot.bot_ref}`) ?? [];
    expect(botMessages.some((m) => m.body.includes('Prepare weekly summary'))).toBe(true);
    expect(botMessages.some((m) => m.body.includes('Check deployment readiness'))).toBe(true);
  });

  test('persists settings, masked secrets, deliveries, and bot_username across PGlite restart', async () => {
    const pgDir = makeTempPgDir('lares-w11-tg-');

    // Boot 1
    const db1 = await createPgliteAssistantDb(pgDir);
    const store1 = await PostgresStore.open(db1.db, OWNER);
    const control1 = new ControlPlane(store1, new FakeHermesAdapter(), undefined, store1.runtimeRepository);
    await attachChannelDb(db1.db);
    await attachTelegramDb(control1, db1.db);
    await attachAssetHubDb(control1, db1.db);
    await attachHiringDb(control1, db1.db);
    await attachRoutinesDb(control1, db1.db);

    const bridge1 = telegramBridgeFor(control1);
    const mock1 = createMockTelegramFetch({ botUsername: 'lares_persist_bot' });
    bridge1.setFetchImpl(mock1.fetchImpl);

    const handler1 = createHttpHandler(control1);
    await sendHttp(handler1, 'PUT', '/v1/im/telegram', {
      owner: OWNER,
      body: {
        enabled: true,
        bot_token: RAW_TOKEN,
        allowed_chat_ids: ['424242'],
        webhook_secret: RAW_SECRET,
        polling_enabled: true,
        quiet_hours_respect: false,
        push_categories: ['approval', 'budget'],
      },
    });
    await sendHttp(handler1, 'POST', '/v1/im/telegram/test', { owner: OWNER, body: {} });
    await bridge1.settle();
    await store1.flushPersistence();
    await db1.close();

    // Boot 2 against same PGlite directory
    const db2 = await createPgliteAssistantDb(pgDir);
    const store2 = await PostgresStore.open(db2.db, OWNER);
    const control2 = new ControlPlane(store2, new FakeHermesAdapter(), undefined, store2.runtimeRepository);
    await attachTelegramDb(control2, db2.db);
    await attachAssetHubDb(control2, db2.db);
    await attachHiringDb(control2, db2.db);
    await attachRoutinesDb(control2, db2.db);

    closers.push(async () => {
      await telegramBridgeFor(control2).settle();
      await store2.flushPersistence();
      await db2.close();
    });

    const bridge2 = telegramBridgeFor(control2);
    const mock2 = createMockTelegramFetch();
    bridge2.setFetchImpl(mock2.fetchImpl);
    const handler2 = createHttpHandler(control2);

    const viewRes = await sendHttp(handler2, 'GET', '/v1/im/telegram', { owner: OWNER });
    expect(viewRes.status).toBe(200);
    const viewText = await viewRes.text();
    expect(viewText).not.toContain(RAW_TOKEN);
    expect(viewText).not.toContain(RAW_SECRET);

    const view = JSON.parse(viewText) as {
      enabled: boolean;
      has_token: boolean;
      token_tail: string | null;
      allowed_chat_ids: string[];
      has_webhook_secret: boolean;
      polling_enabled: boolean;
      quiet_hours_respect: boolean;
      push_categories: string[];
      bot_username: string | null;
      deliveries: Array<{ status: string }>;
    };
    expect(view.enabled).toBe(true);
    expect(view.has_token).toBe(true);
    expect(view.token_tail).toBe('…9876');
    expect(view.allowed_chat_ids).toEqual(['424242']);
    expect(view.has_webhook_secret).toBe(true);
    expect(view.polling_enabled).toBe(true);
    expect(view.quiet_hours_respect).toBe(false);
    expect(view.push_categories).toEqual(['approval', 'budget']);
    expect(view.bot_username).toBe('lares_persist_bot');
    expect(view.deliveries.some((d) => d.status === 'sent')).toBe(true);

    // Webhook secret & outbound token both survive restart
    const hookRes = await sendHttp(handler2, 'POST', `/v1/im/telegram/webhook/${OWNER}`, {
      headers: { 'X-Telegram-Bot-Api-Secret-Token': RAW_SECRET },
      body: { update_id: 99, message: { message_id: 99, chat: { id: 424242 }, text: '/status' } },
    });
    expect(hookRes.status).toBe(200);
    expect(mock2.calls).toHaveLength(1);
    expect(mock2.calls[0]!.url).toContain(`/bot${RAW_TOKEN}/sendMessage`);
  });
});
