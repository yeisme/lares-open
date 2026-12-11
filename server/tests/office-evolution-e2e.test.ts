import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { describe, expect, test } from 'bun:test';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { ControlPlane, createServer, HermesRunsHttpAdapter } from '../src/core.js';
import { executeCliArgs } from '../src/cli.js';

describe('T9 cross-stack live HTTP + PGlite + CLI integration', () => {
  test('serves full office-agent capabilities, tooling.v1, /v1/office/* BFF routes, Feishu card digest guard, lock-screen redaction, pairing, and plugin CLI', async () => {
    using flag = verticalModuleFlag('1');
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, 'alice');
    const control = new ControlPlane(store, new HermesRunsHttpAdapter(), undefined, store.runtimeRepository);
    control.runtime.persistence = 'pglite';
    const srv = createServer(control, 0, '127.0.0.1');

    const call = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, {
        ...init,
        headers: {
          'x-user-ref': 'alice',
          'content-type': 'application/json',
          ...(init.headers ?? {}),
        },
      });

    try {
      // 1. Capabilities declare all v2 office flags
      const capsRes = await call('/v1/capabilities');
      expect(capsRes.status).toBe(200);
      const caps = (await capsRes.json()) as { features: Record<string, boolean> };
      expect(caps.features).toMatchObject({
        native_harness: true,
        stats_rollup: true,
        skills_registry: true,
        mcp_servers: true,
        bot_tools: true,
        connector_setup: true,
        memory_vault: true,
        prompt_apps: true,
        plugins_v1: true,
        chrome_relay: true,
        realtime_multimodal: true,
        mobile_pairing: true,
        interactive_artifacts: true,
      });

      // 2. Connector frameworks & live connectors exclude openconnector and include first-party Feishu
      const fwRes = await call('/v1/connector-frameworks');
      expect(fwRes.status).toBe(200);
      const { frameworks } = (await fwRes.json()) as { frameworks: Array<{ framework_ref: string; kind: string }> };
      expect(frameworks.some((f) => f.framework_ref === 'fw_feishu_native')).toBe(true);
      expect(frameworks.some((f) => f.kind === 'openconnector' || f.framework_ref.includes('openconnector'))).toBe(false);

      const connRes = await call('/v1/connectors');
      const { items } = (await connRes.json()) as { items: Array<{ id: string; kind: string; schema: string }> };
      expect(items).toContainEqual(expect.objectContaining({ id: 'cn_feishu_native', kind: 'feishu', schema: 'lares.connector.v2' }));

      // 3. Stats rollup excludes unknown from success rate and builds 7x24 heatmap when runs exist
      const gStats = control.createGoal('alice', { title: '统计验证', success_criteria: '确认汇总' }, 'g_stats_1');
      await control.startRun('alice', gStats, 'lead', 'manual', 'r_stats_1');
      const statsRes = await call('/v1/stats/rollup?days=7');
      expect(statsRes.status).toBe(200);
      const rollup = (await statsRes.json()) as { schema: string; days: unknown[]; heatmap?: number[][] };
      expect(rollup.schema).toBe('assistant.stats_rollup.v1');
      expect(rollup.days).toHaveLength(7);
      expect(rollup.heatmap).toHaveLength(7);

      // 4. Web BFF /v1/office/memories + /v1/office/prompt-apps + /v1/office/voice-sessions + lock-screen redaction
      const memSecret = await call('/v1/office/memories', {
        method: 'POST',
        headers: { 'idempotency-key': 'mem_e2e_secret' },
        body: JSON.stringify({
          content: '附带密钥 sk-shouldbescrubbed1234567890',
          tags: ['办公'],
          sensitivity: 'private',
        }),
      });
      expect(memSecret.status).toBe(201);
      const { memory: scrubbedMem } = (await memSecret.json()) as { memory: { content: string; content_redacted: boolean } };
      expect(scrubbedMem.content).toBe('');
      expect(scrubbedMem.content_redacted).toBe(true);

      const memCreate = await call('/v1/office/memories', {
        method: 'POST',
        headers: { 'idempotency-key': 'mem_e2e_1' },
        body: JSON.stringify({
          content: '周五 16:00 发送项目周报',
          tags: ['办公', '周报'],
          sensitivity: 'private',
        }),
      });
      expect(memCreate.status).toBe(201);
      const { memory } = (await memCreate.json()) as { memory: { memory_ref: string; content: string; revision: number } };
      expect(memory.content).toBe('周五 16:00 发送项目周报');

      const appsRes = await call('/v1/office/prompt-apps');
      const { apps } = (await appsRes.json()) as { apps: Array<{ app_ref: string; name: string }> };
      expect(apps.length).toBeGreaterThanOrEqual(1);
      const runAppRes = await call(`/v1/office/prompt-apps/${apps[0]!.app_ref}/runs`, {
        method: 'POST',
        headers: { 'idempotency-key': 'run_app_1' },
        body: JSON.stringify({ inputs: { tone: '正式汇报', highlights: '完成 T1-T9 全链路演进' } }),
      });
      expect(runAppRes.status).toBe(201);

      const voiceRes = await call('/v1/office/voice-sessions', {
        method: 'POST',
        headers: { 'idempotency-key': 'vs_1' },
        body: JSON.stringify({ modality: 'voice' }),
      });
      expect(voiceRes.status).toBe(201);
      const { session: voiceSession } = (await voiceRes.json()) as { session: { session_id: string; state: string; ephemeral_token_ref?: string } };
      expect(voiceSession.state).toBe('listening');
      expect(voiceSession.ephemeral_token_ref?.startsWith('rt_tok_')).toBe(true);

      // Lock device -> mutes active realtime voice sessions & redacts private memories
      await call('/api/v1/safety/device-lock', { method: 'POST', body: JSON.stringify({ locked: true }) });
      const lockedMemRes = await call('/v1/office/memories');
      const lockedMems = (await lockedMemRes.json()) as { memories: Array<{ content: string; content_redacted: boolean }> };
      expect(lockedMems.memories.every((m) => m.content === '' && m.content_redacted === true)).toBe(true);
      expect(control.office.realtime.list('alice')[0]?.state).toBe('muted_locked');
      expect(control.office.realtime.list('alice')[0]?.ephemeral_token_ref).toBeUndefined();

      // Unlock and verify Feishu interactive card digest guard
      await call('/api/v1/safety/device-lock', { method: 'POST', body: JSON.stringify({ locked: false }) });

      // Ecosystem image generation is paid: it must fail closed on missing
      // Idempotency-Key (400), lock screen (423) and writer kill-switch (503).
      const imgBody = JSON.stringify({ prompt: '办公室白板草图', aspect_ratio: '1:1' });
      const imgPost = (headers: Record<string, string> = {}) =>
        call('/v1/ecosystem/image-generate', { method: 'POST', body: imgBody, headers });
      expect((await imgPost()).status).toBe(400);
      await call('/api/v1/safety/device-lock', { method: 'POST', body: JSON.stringify({ locked: true }) });
      const lockedImg = await imgPost({ 'idempotency-key': 'img_lock_1' });
      expect(lockedImg.status).toBe(423);
      expect((((await lockedImg.json()) as { error: { code: string } }).error).code).toBe('device_locked');
      await call('/api/v1/safety/device-lock', { method: 'POST', body: JSON.stringify({ locked: false }) });
      await call('/api/v1/safety/kill-switches', { method: 'POST', body: JSON.stringify({ writer: true }) });
      const killedImg = await imgPost({ 'idempotency-key': 'img_kill_1' });
      expect(killedImg.status).toBe(503);
      expect((((await killedImg.json()) as { error: { code: string } }).error).code).toBe('writer_unavailable');
      await call('/api/v1/safety/kill-switches', { method: 'POST', body: JSON.stringify({ writer: false }) });
      const intentCreated = control.submitActionIntent(
        'alice',
        { effect: 'message.send', explicitness: 'explicit', payload: { summary: '向研发群发送发布通知' } },
        'feishu_card_intent_1',
      );
      const staleCard = await call('/v1/connectors/feishu/card-callback', {
        method: 'POST',
        body: JSON.stringify({
          intent_ref: intentCreated.intent.resource_id,
          action: 'approve',
          expected_revision: intentCreated.intent.revision,
          payload_digest: 'sha256:wrong_digest',
        }),
      });
      expect(staleCard.status).toBe(409);

      const issued = await call('/v1/connectors/feishu/approval-cards', {
        method: 'POST', body: JSON.stringify({ intent_ref: intentCreated.intent.resource_id }),
      });
      expect(issued.status).toBe(200);
      const { approve } = await issued.json() as { approve: string };
      const okCard = await call('/v1/connectors/feishu/card-callback', {
        method: 'POST',
        body: JSON.stringify({
          intent_ref: intentCreated.intent.resource_id,
          action: 'approve',
          expected_revision: intentCreated.intent.revision,
          payload_digest: intentCreated.intent.payload_digest,
          callback_token: approve,
        }),
      });
      expect(okCard.status).toBe(200);
      expect(control.store.actionIntents.get(intentCreated.intent.resource_id)?.status).toBe('succeeded');

      // 5. Plugin CLI across modes
      const cliInstall = await executeCliArgs(
        ['plugin', 'install', '--manifest', JSON.stringify({ id: 'com.yeisme.office-notes', name: 'Office Notes', tier: 'worker_sandbox' }), '--json'],
        control,
        'alice',
      );
      expect(cliInstall.exitCode).toBe(0);
      const cliList = await executeCliArgs(['plugin', 'list', '--agent'], control, 'alice');
      expect(cliList.exitCode).toBe(0);
      expect(cliList.stdout).toContain('fact.plugin_count=1');
    } finally {
      srv.stop();
      control.dispose();
      await store.flushPersistence();
      await opened.close();
    }
  });
});
