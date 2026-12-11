import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';

let server: ReturnType<typeof createServer>;

beforeAll(() => {
  const control = createSeededControlPlane(new FakeHermesAdapter(), 'yeisme');
  server = createServer(control, 0);
});

afterAll(() => {
  server.stop();
});

const call = (path: string, init: RequestInit = {}, userRef = 'yeisme') =>
  fetch(`http://localhost:${server.port}${path}`, {
    ...init,
    headers: {
      'x-user-ref': userRef,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });

describe('BFF workbench contract & full-slice integration', () => {
  test('capabilities and seeded ui_snapshot expose all 6 workbench collections', async () => {
    const capRes = await call('/v1/capabilities');
    expect(capRes.status).toBe(200);
    const caps = (await capRes.json()) as {
      spec_version: string;
      contract_version: string;
      web_entry_enabled: boolean;
      features: Record<string, boolean>;
      kill_switches: Record<string, boolean>;
    };
    expect(caps.spec_version).toBe('personal-assistant.v0.1');
    // The shared contract moved to v3; keep this assertion strict so server/client drift is caught.
    expect(caps.contract_version).toBe('assistant.surfaces.v3');
    expect(caps.web_entry_enabled).toBe(true);
    expect(caps.features.approvals).toBe(true);
    expect(caps.features.commitments).toBe(true);
    expect(caps.features.archive).toBe(true);

    const snapRes = await call('/v1/ui/snapshot');
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as {
      goals: unknown[];
      action_intents: unknown[];
      commitment_loops: unknown[];
      runs: unknown[];
      bots: unknown[];
      herdr_panes: unknown[];
      notifications: unknown[];
      transcripts: unknown[];
      devices: unknown[];
      wake_records: unknown[];
    };
    expect(snap.goals.length).toBeGreaterThanOrEqual(3);
    expect(snap.action_intents.length).toBeGreaterThanOrEqual(4);
    expect(snap.commitment_loops.length).toBeGreaterThanOrEqual(3);
    expect(snap.runs.length).toBeGreaterThanOrEqual(3);
    expect(snap.bots.length).toBeGreaterThanOrEqual(3);
    expect(snap.herdr_panes.length).toBeGreaterThanOrEqual(2);
    expect(snap.notifications.length).toBeGreaterThanOrEqual(3);
    expect(snap.transcripts.length).toBeGreaterThanOrEqual(2);
    expect(snap.devices.length).toBeGreaterThanOrEqual(3);
    expect(snap.wake_records.length).toBeGreaterThanOrEqual(1);
  });

  test('rejects unknown entry_point fail-closed and classifies Tier 1, Tier 2, Tier 3 intents deterministically', async () => {
    const badEp = await call('/api/v1/action-intents', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_bad_ep' },
      body: JSON.stringify({
        entry_point: {
          surface: 'smartwatch',
          mechanism: 'app_button',
          interaction: 'typed',
          client_instance_ref: 'c1',
        },
        payload: { summary: 'test' },
      }),
    });
    expect(badEp.status).toBe(400);
    const badEpBody = (await badEp.json()) as { error: { code: string } };
    expect(badEpBody.error.code).toBe('unsupported_entry_point');

    // Tier 1 explicit personal task -> succeeded
    const t1Res = await call('/api/v1/action-intents', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_t1_ok' },
      body: JSON.stringify({
        entry_point: {
          surface: 'web',
          mechanism: 'app_button',
          interaction: 'typed',
          client_instance_ref: 'web_1',
        },
        payload: { summary: '明天 16:00 复盘周报指标' },
      }),
    });
    expect(t1Res.status).toBe(201);
    const t1Body = (await t1Res.json()) as { intent: { risk_tier: number; status: string } };
    expect(t1Body.intent.risk_tier).toBe(1);
    expect(t1Body.intent.status).toBe('succeeded');

    // Idempotency conflict with same key but different payload
    const conflictRes = await call('/api/v1/action-intents', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_t1_ok' },
      body: JSON.stringify({
        payload: { summary: '完全不同的任务内容' },
      }),
    });
    expect(conflictRes.status).toBe(409);
    expect(((await conflictRes.json()) as { error: { code: string } }).error.code).toBe('idempotency_conflict');

    // Tier 2 cross-person message -> awaiting_approval
    const t2Res = await call('/api/v1/action-intents', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_t2_ok' },
      body: JSON.stringify({
        payload: { summary: '向产品评审群发送周报汇总' },
      }),
    });
    expect(t2Res.status).toBe(201);
    const t2Body = (await t2Res.json()) as { intent: { risk_tier: number; status: string; payload_digest: string } };
    expect(t2Body.intent.risk_tier).toBe(2);
    expect(t2Body.intent.status).toBe('awaiting_approval');
    expect(t2Body.intent.payload_digest.startsWith('sha256:')).toBe(true);

    // Tier 3 credential export -> tier3_disabled
    const t3Res = await call('/api/v1/action-intents', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_t3_ok' },
      body: JSON.stringify({
        payload: { summary: '导出密钥并删除全部备份' },
      }),
    });
    expect(t3Res.status).toBe(201);
    const t3Body = (await t3Res.json()) as { intent: { risk_tier: number; status: string } };
    expect(t3Body.intent.risk_tier).toBe(3);
    expect(t3Body.intent.status).toBe('tier3_disabled');
  });

  test('enforces Tier 2 approval digest & revision binding, commitment revision guard, reconcile, bot chat & transcript tombstone', async () => {
    // Digest mismatch on pai_tier2_msg_01 -> 409 approval_digest_mismatch
    const mismatchRes = await call('/api/v1/action-intents/pai_tier2_msg_01/approve', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_app_mismatch', 'If-Match': '3' },
      body: JSON.stringify({
        intent_revision: 3,
        payload_digest: 'sha256:wrong_digest',
        decision: 'approve',
        authentication: { method: 'device_unlock', proof_ref: 'proof_1' },
      }),
    });
    expect(mismatchRes.status).toBe(409);
    expect(((await mismatchRes.json()) as { error: { code: string } }).error.code).toBe('approval_digest_mismatch');

    // Correct digest & revision -> succeeded
    const okApprove = await call('/api/v1/action-intents/pai_tier2_msg_01/approve', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_app_ok', 'If-Match': '3' },
      body: JSON.stringify({
        intent_revision: 3,
        payload_digest: 'sha256:8f94e2c17a09b311',
        decision: 'approve',
        authentication: { method: 'device_unlock', proof_ref: 'proof_1' },
      }),
    });
    expect(okApprove.status).toBe(200);
    expect(((await okApprove.json()) as { intent: { status: string } }).intent.status).toBe('succeeded');

    // Reconcile unknown intent & run without auto-completing Goal
    const recIntent = await call('/api/v1/reconcile/intent/pai_unknown_cal_02', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_rec_intent' },
    });
    expect(recIntent.status).toBe(200);
    expect(((await recIntent.json()) as { outcome: string }).outcome).toBe('confirmed_succeeded');

    const recRun = await call('/v1/runs/run_unknown_02/reconcile', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_rec_run' },
    });
    expect(recRun.status).toBe(200);
    const recRunBody = (await recRun.json()) as { status: string; outcome: string };
    expect(recRunBody.status).toBe('completed');
    expect(recRunBody.outcome).toBe('confirmed_succeeded');

    // CommitmentLoop revision conflict & completion
    const loopConflict = await call('/api/v1/commitment-loops/loop_weekly_report_01/actions', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_loop_conflict', 'If-Match': '99' },
      body: JSON.stringify({ action: 'complete', expected_revision: 99 }),
    });
    expect(loopConflict.status).toBe(409);
    expect(((await loopConflict.json()) as { error: { code: string } }).error.code).toBe('revision_conflict');

    const loopComplete = await call('/api/v1/commitment-loops/loop_weekly_report_01/actions', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_loop_ok', 'If-Match': '5' },
      body: JSON.stringify({ action: 'complete', expected_revision: 5 }),
    });
    expect(loopComplete.status).toBe(200);
    expect(((await loopComplete.json()) as { loop: { status: string } }).loop.status).toBe('completed');

    // Bot message: busy external session -> 409 permission_denied; active bot -> queued
    const busyBot = await call('/v1/bot-chats/bot_external_cli_guard/messages', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_bot_busy' },
      body: JSON.stringify({ body: '请接管', message_ref: 'sealed_1', idempotency_key: 'idem_bot_busy' }),
    });
    expect(busyBot.status).toBe(409);
    expect(((await busyBot.json()) as { error: { code: string } }).error.code).toBe('permission_denied');

    const okBot = await call('/v1/bot-chats/bot_hermes_steward/messages', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_bot_ok' },
      body: JSON.stringify({ body: '你好', message_ref: 'sealed_2', idempotency_key: 'idem_bot_ok' }),
    });
    expect(okBot.status).toBe(200);
    expect(((await okBot.json()) as { bot: { delivery_state: string } }).bot.delivery_state).toBe('queued');

    // Transcript delete -> tombstoned with empty summary & source_refs
    const delTr = await call('/api/v1/transcripts/tr_session_901/delete', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'idem_del_tr' },
      body: JSON.stringify({ authentication: { method: 'device_unlock', proof_ref: 'proof_del' } }),
    });
    expect(delTr.status).toBe(200);
    const delSnap = (await delTr.json()) as {
      snapshot: {
        transcripts: Array<{ transcript_id: string; status: string; summary: string; source_refs: string[]; tombstone?: { digest: string } }>;
      };
    };
    const tombstoned = delSnap.snapshot.transcripts.find((t) => t.transcript_id === 'tr_session_901');
    expect(tombstoned?.status).toBe('tombstoned');
    expect(tombstoned?.summary).toBe('');
    expect(tombstoned?.source_refs).toEqual([]);
    expect(tombstoned?.tombstone?.digest).toContain('sha256:tombstone_tr_session_901');
  });

  test('serves static Web workbench HTML at / without requiring X-User-Ref header', async () => {
    const res = await fetch(`http://localhost:${server.port}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<div id="root">');
  });
});
