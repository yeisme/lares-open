import { describe, expect, it } from 'bun:test';
import {
  LARES_BOT_ARCHETYPE_IDS,
  LARES_BOT_PACK_IDS,
  LOCKED_PREVIEW,
  sealLaresBotDossier,
  verifyLaresBotDossier,
} from '../src/contracts/lares-bot.js';
import { createSeededControlPlane, FakeHermesAdapter } from '../src/core.js';
import { executeCliArgs } from '../src/cli.js';
import { FeishuOfficeAdapter, deliverFeishuBubbles } from '../src/connectors-office/feishu.js';
import { isGroupResponderMatch, listLaresArchetypes, listLaresPacks } from '../src/lares/index.js';

const owner = 'yeisme';

describe('T3 Full-Spectrum 24-Bot Catalog & 6 Packs', () => {
  it('provides all 24 archetypes and 6 packs with deterministic valid digests', () => {
    const archetypes = listLaresArchetypes();
    const packs = listLaresPacks();
    expect(archetypes).toHaveLength(24);
    expect(packs).toHaveLength(6);

    const archIds = new Set(archetypes.map((a) => a.archetype_id));
    for (const expected of LARES_BOT_ARCHETYPE_IDS) {
      expect(archIds.has(expected)).toBe(true);
    }

    const packIds = new Set(packs.map((p) => p.pack_id));
    for (const expected of LARES_BOT_PACK_IDS) {
      expect(packIds.has(expected)).toBe(true);
    }

    // Export -> import roundtrip digest match for every archetype
    for (const a of archetypes) {
      const cloned = JSON.parse(JSON.stringify(a));
      const verified = verifyLaresBotDossier(cloned);
      expect(verified.ok).toBe(true);
      if (verified.ok) {
        const resealed = sealLaresBotDossier(verified.value);
        expect(resealed.manifest_digest).toBe(a.manifest_digest);
      }
    }
  });

  it('supports independent memory lens, 2-hit promotion, never_mention tombstone & lock redaction', () => {
    const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
    const botRef = 'bot_hermes_steward';

    // Candidate pool: 0.45 enters pool on 1st hit, promoted on 2nd hit
    const hit1 = control.lares.admitMemoryCandidate(owner, botRef, {
      topic: '饮食',
      text: '不吃香菜和折耳根',
      importance: 0.45,
    });
    expect(hit1.status).toBe('candidate');

    const hit2 = control.lares.admitMemoryCandidate(owner, botRef, {
      topic: '饮食',
      text: '不吃香菜和折耳根',
      importance: 0.45,
    });
    expect(hit2.status).toBe('written');
    expect(control.lares.listMemories(owner, botRef, false).some((m) => m.text.includes('香菜'))).toBe(true);

    // Forget forever creates tombstone, removes memory, and blocks re-admission
    const tomb = control.lares.forgetMemoryForever(owner, botRef, '香菜');
    expect(tomb.schema).toBe('lares.memory_tombstone.v1');
    expect(control.lares.listMemories(owner, botRef, false).some((m) => m.text.includes('香菜'))).toBe(false);

    const blocked = control.lares.admitMemoryCandidate(owner, botRef, {
      topic: '饮食',
      text: '今天点菜记得别放香菜',
      importance: 0.9,
    });
    expect(blocked.status).toBe('blocked_tombstone');

    // Locked mode redacts memories, tombstones, and feeling state_sentence
    expect(control.lares.listTombstones(owner, botRef, true)[0]!.topic_or_phrase).toBe(LOCKED_PREVIEW);
    expect(control.lares.getFeeling(owner, botRef, true).state_sentence).toBe(LOCKED_PREVIEW);
  });

  it('enforces per-bot wake quiet hours, daily cap, and 48h unresponded backoff', () => {
    const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
    const botRef = 'bot_hermes_steward';
    const dayAt10 = new Date(2026, 10, 13, 10, 0, 0).getTime();
    const nightAt2 = new Date(2026, 10, 13, 2, 0, 0).getTime();

    expect(control.lares.evaluateWake(owner, botRef, { hasConcreteFact: false, nowMs: dayAt10 }).reason).toBe(
      'no_concrete_fact',
    );
    expect(control.lares.evaluateWake(owner, botRef, { hasConcreteFact: true, nowMs: nightAt2 }).reason).toBe(
      'quiet_hours',
    );
    expect(control.lares.evaluateWake(owner, botRef, { hasConcreteFact: true, nowMs: dayAt10 }).allowed).toBe(true);

    // Two unresponded wakes trigger 48h backoff
    control.lares.recordWakeSent(owner, botRef, dayAt10);
    control.lares.recordWakeSent(owner, botRef, dayAt10 + 3600_000);
    const backedOff = control.lares.evaluateWake(owner, botRef, {
      hasConcreteFact: true,
      nowMs: dayAt10 + 5 * 3600_000,
    });
    expect(backedOff.allowed).toBe(false);
    expect(backedOff.reason).toBe('backoff_48h');
  });

  it('matches group responders by independent keyword snipe & devil_advocate_gate', () => {
    const expense = listLaresArchetypes().find((a) => a.archetype_id === 'expense_auditor')!;
    const reviewer = listLaresArchetypes().find((a) => a.archetype_id === 'harsh_reviewer')!;
    expect(isGroupResponderMatch(expense, '这笔预算好像超了', [])).toBe(true);
    expect(isGroupResponderMatch(expense, '中午吃啥面', [])).toBe(false);
    expect(isGroupResponderMatch(reviewer, '我觉得可以直接上线了', [])).toBe(true);
  });

  it('delivers Feishu IM bubbles honoring cumulative delay_ms', async () => {
    const slept: number[] = [];
    const sent: string[] = [];
    const adapter = new FeishuOfficeAdapter({
      owner,
      credentials: { bot_configured: true, user_identity_configured: true },
      transport: async ({ payload }) => {
        sent.push(String(payload.text));
        return { kind: 'ok' };
      },
    });
    const res = await deliverFeishuBubbles(
      adapter,
      'chat_1',
      [
        { bubble_id: 'b1', text: '在呢', delay_ms: 850 },
        { bubble_id: 'b2', text: '啥事', delay_ms: 1750 },
      ],
      'feishu_k1',
      async (ms) => {
        slept.push(ms);
      },
    );
    expect(res).toHaveLength(2);
    expect(sent).toEqual(['在呢', '啥事']);
    expect(slept).toEqual([850, 900]);
  });

  it('exposes CLI 5 output modes for bot catalog / feeling / forget / eval', async () => {
    for (const modeFlag of ['--json', '--agent', '--events', '--explain']) {
      const res = await executeCliArgs(['bot', 'catalog', modeFlag]);
      expect(res.exitCode).toBe(0);
      expect(res.stdout.length).toBeGreaterThan(10);
    }
    const evalRes = await executeCliArgs(['bot', 'eval', '--json']);
    expect(evalRes.exitCode).toBe(0);
    expect(evalRes.envelope?.status).toBe('success');
  });
});
