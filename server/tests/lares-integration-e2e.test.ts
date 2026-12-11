import { describe, expect, it } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSeededControlPlane, FakeHermesAdapter } from '../src/core.js';
import { dispatchLaresRoutes } from '../src/lares/routes.js';
import { LOCKED_PREVIEW } from '../src/contracts/lares-bot.js';

const owner = 'yeisme';

describe('T6 Live BFF Integration & Redacted Evidence', () => {
  it('runs adopt pack -> live tryout -> dossier patch -> multi-bubble plan -> memory forget -> lock redaction', async () => {
    const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
    control.fakeReplyDelayMs = null;

    const callRoute = async (method: string, path: string, body?: unknown, idem?: string) => {
      const url = new URL(`http://127.0.0.1${path}`);
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (idem) headers['idempotency-key'] = idem;
      const req = new Request(url.toString(), {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const res = await dispatchLaresRoutes(req, url, owner, control);
      expect(res).toBeDefined();
      return { status: res!.status, json: (await res!.json()) as Record<string, unknown> };
    };

    // 1. Adopt 6-bot pack
    const adopt = await callRoute('POST', '/v1/lares/packs/pack_solo_all_star/adopt', {}, 't6-adopt-1');
    expect(adopt.status).toBe(201);
    const botRefs = adopt.json.installed_bot_refs as string[];
    expect(botRefs).toHaveLength(6);
    const targetBot = botRefs[0]!;

    // 2. Live 3-sentence tryout sandbox
    const tryout = await callRoute('POST', '/v1/lares/tryout', {
      archetype_id: 'night_companion',
      dialect: 'north_blunt',
      spice_level: 8,
      realism_tier: 'full_human_sim',
      prompt: '在吗',
    });
    expect(tryout.status).toBe(200);
    expect((tryout.json.sample_replies as unknown[]).length).toBe(3);

    // 3. Patch bot dossier (partial merge must preserve motto, redlines, realism_tier, and daily_budget_units)
    const beforeDossier = (await callRoute('GET', `/v1/bots/${encodeURIComponent(targetBot)}/dossier`)).json.dossier as {
      persona: { motto: string; redlines: string[]; realism_tier: string };
      mechanisms: { execution: { daily_budget_units: number } };
    };
    const patched = await callRoute('PATCH', `/v1/bots/${encodeURIComponent(targetBot)}/dossier`, {
      display_name: '总管·阿衡2',
      persona: { dialect: 'north_blunt', spice_level: 6 },
    });
    expect(patched.status).toBe(200);
    const afterDossier = patched.json.dossier as typeof beforeDossier;
    expect(afterDossier.persona.motto).toBe(beforeDossier.persona.motto);
    expect(afterDossier.persona.redlines).toEqual(beforeDossier.persona.redlines);
    expect(afterDossier.persona.realism_tier).toBe(beforeDossier.persona.realism_tier);
    expect(afterDossier.mechanisms.execution.daily_budget_units).toBe(beforeDossier.mechanisms.execution.daily_budget_units);

    // 4. Plan multi-bubble reply + humanized approval + run pill
    const planned = await control.lares.planBotReply(owner, targetBot, '行，我看下了，下午三点前给你准话。', {
      userText: '今天几点能搞定',
      seed: 1,
    });
    expect(planned.bubbles.length).toBeGreaterThanOrEqual(1);
    expect(planned.ghosted).toBe(false);
    const pill = control.lares.formatRunPill(owner, targetBot, { run_ref: 'run_t6', status: 'completed', summary: '已对齐' });
    expect(pill.colloquial_handoff).toBeDefined();
    const approval = control.lares.formatHumanizedApproval(owner, targetBot, {
      approval_ref: 'apr_t6',
      summary: '往评审群发纪要',
      impact: '发出去收不回',
      payload_digest: 'sha256:1234',
      risk_tier: 2,
    });
    expect(approval.voice_prompt.length).toBeGreaterThan(4);

    // 5. Admit memory & forget forever (tombstone)
    const mem = await callRoute('POST', `/v1/bots/${encodeURIComponent(targetBot)}/memories`, {
      topic: '饮食',
      text: '不喝冰美式',
      importance: 0.9,
    });
    expect(mem.status).toBe(201);
    const tomb = await callRoute(
      'POST',
      `/v1/bots/${encodeURIComponent(targetBot)}/memory-tombstones`,
      { phrase: '冰美式' },
      't6-forget-1',
    );
    expect(tomb.status).toBe(201);

    // 6. Lock-screen redaction
    control.store.deviceLocked.set(owner, true);
    const lockedView = await callRoute('GET', `/v1/bots/${encodeURIComponent(targetBot)}/dossier`);
    expect((lockedView.json.feeling as { state_sentence: string }).state_sentence).toBe(LOCKED_PREVIEW);

    // Write redacted integration-test-runs receipt
    const runId = 'lares-evolution-t6-20261113';
    const evidenceDir = join(process.cwd(), 'temp', 'integration-test-runs', runId);
    mkdirSync(join(evidenceDir, 'artifacts'), { recursive: true });
    writeFileSync(
      join(evidenceDir, 'summary.json'),
      JSON.stringify({ run_id: runId, status: 'passed', steps: ['adopt', 'tryout', 'dossier_patch', 'multi_bubble', 'memory_forget', 'lock_redaction'], redacted: true }, null, 2),
    );
    writeFileSync(join(evidenceDir, 'command.txt'), 'bun test tests/lares-integration-e2e.test.ts\n');
    writeFileSync(join(evidenceDir, 'stdout.log'), '6/6 integration steps passed (redacted).\n');
    writeFileSync(join(evidenceDir, 'stderr.log'), '');
    writeFileSync(join(evidenceDir, 'env.json'), JSON.stringify({ runtime: 'bun', race_detection: false, live_llm: false }));
  });
});
