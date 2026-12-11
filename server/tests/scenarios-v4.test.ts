import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { evaluateSensitiveEgress, scenarioServiceFor } from '../src/scenarios/index.js';
import { socialHub } from '../src/social/routes.js';

describe('T3: Scenario Playbooks (Manga-Drama / Screenplay / Office), Partial Slot Reroll, Proactive Guard & Egress Preflight', () => {
  test('registers 3 new crew playbooks and blocks batch episode video render until lead character anchors are frozen, then allows isolated slot reroll', async () => {
    using flag = verticalModuleFlag('1');
    const cp = createSeededControlPlane(undefined, 'yeisme');
    const playbooks = cp.listPlaybooks().map((p) => p.playbook_id);
    expect(playbooks).toContain('manga-drama-crew');
    expect(playbooks).toContain('script-writers-room');
    expect(playbooks).toContain('executive-office-loop');

    const svc = scenarioServiceFor(cp);
    const matrix = svc.listMatrix();
    expect(matrix.length).toBe(3);

    const session = svc.createCrewSession('yeisme', {
      scenario_id: 'lares-scenario-manga-drama',
      title: '第一集：雨夜账本',
      thread_kind: 'team',
      thread_ref: 'team_daily_steward',
    });
    expect(session.character_anchors[0]!.frozen).toBe(false);

    // Hard gate: cannot batch render video before lead character anchor is frozen!
    await expect(svc.renderEpisodeBatch('yeisme', session.session_ref, { confirmed: true })).rejects.toThrow(
      'Cannot batch-render episode video before freezing lead character anchors',
    );

    // Freeze lead anchor with Eikona turnaround artifact URI -> batch render succeeds
    svc.freezeAnchor('yeisme', session.session_ref, 'anchor_lead_1', 'eikona://artifact/lead_turnaround_v1');
    const rendered = await svc.renderEpisodeBatch('yeisme', session.session_ref, { confirmed: true });
    expect(rendered.shots.length).toBe(2);
    const shot1Before = structuredClone(rendered.shots[0]!);
    const shot2Before = structuredClone(rendered.shots[1]!);
    expect(shot1Before.video_artifact_ref).toBeDefined();
    expect(shot2Before.video_artifact_ref).toBeDefined();

    // Slot-level partial reroll on shot_2 video_clip: shot_1 AND shot_2's audio/still/dialogue remain completely untouched!
    const rerolled = await svc.rerollShotSlot('yeisme', session.session_ref, 'shot_2', {
      slot: 'video_clip',
      prompt_override: '镜头拉远到全景，强化雨滴反光',
      confirmed: true,
    });
    const shot1After = rerolled.session.shots[0]!;
    const shot2After = rerolled.rerolled_shot;

    expect(shot1After).toEqual(shot1Before);
    expect(shot2After.still_artifact_ref).toBe(shot2Before.still_artifact_ref);
    expect(shot2After.audio_artifact_ref).toBe(shot2Before.audio_artifact_ref);
    expect(shot2After.dialogue).toBe(shot2Before.dialogue);
    expect(shot2After.video_artifact_ref).not.toBe(shot2Before.video_artifact_ref);
    expect(shot2After.slot_revisions.video_clip).toBe(2);
  });

  test('proactive initiative scanner halts when daily space budget is exhausted and generates pending drafts when budget permits', () => {
    using flag = verticalModuleFlag('1');
    const cp = createSeededControlPlane(undefined, 'yeisme');
    const shub = socialHub(cp);
    const space = shub.svc.createSpace('yeisme', { archetype: 'company', name: '工作室' });
    const svc = scenarioServiceFor(cp);

    // Exhaust space budget
    space.token_budget_pool.spent_units = space.token_budget_pool.total_units;
    shub.svc.repo.put('space', space);

    const exhausted = svc.scanProactiveInitiatives('yeisme', { space_ref: space.ref });
    expect(exhausted.status).toBe('budget_exhausted');
    expect(exhausted.created_drafts.length).toBe(0);

    // Restore budget -> scans open commitments/observations and stages zero-side-effect pending drafts
    space.token_budget_pool.spent_units = 10;
    shub.svc.repo.put('space', space);
    const scanned = svc.scanProactiveInitiatives('yeisme', { space_ref: space.ref });
    expect(scanned.status).toBe('scanned');
    expect(scanned.created_drafts.length).toBeGreaterThan(0);
    expect(scanned.created_drafts[0]!.status).toBe('pending');
  });

  test('sensitive egress preflight catches financial/privacy/secret items and /v1/playbooks/skillify creates declarative SOP + PromptApp + TasteRule', async () => {
    using flag = verticalModuleFlag('1');
    // 1. Clean text -> Tier 1
    expect(evaluateSensitiveEgress('周五下午三点同步产品设计稿。').verdict).toBe('clean');

    // 2. Financial & privacy text -> Tier 2 sanitized_available (Grok Bot slide-6 style)
    const fin = evaluateSensitiveEgress('请把这份 PPT 发给外部代理商，其中第 6 页写了毛利 ¥1,280,000，联系人电话 13812345678。', 'feishu_external');
    expect(fin.verdict).toBe('sanitized_available');
    expect(fin.approval_tier).toBe(2);
    expect(fin.sanitized_text).not.toContain('1,280,000');
    expect(fin.sanitized_text).not.toContain('13812345678');

    // 3. Plaintext secret -> Tier 3 blocked_secret
    const sec = evaluateSensitiveEgress('调试日志 Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(sec.verdict).toBe('blocked_secret');
    expect(sec.approval_tier).toBe(3);
    expect(sec.sanitized_text).toContain('[REDACTED_SECRET]');

    // 4. HTTP /v1/playbooks/skillify end-to-end
    const cp = createSeededControlPlane(undefined, 'yeisme');
    const svc = scenarioServiceFor(cp);
    const crew = svc.createCrewSession('yeisme', { scenario_id: 'lares-scenario-screenplay', title: '悬疑短剧编剧室' });

    const server = createServer(cp, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/v1/playbooks/skillify`, {
        method: 'POST',
        headers: {
          'x-user-ref': 'yeisme',
          'content-type': 'application/json',
          'idempotency-key': 'idem_skillify_1',
        },
        body: JSON.stringify({
          source_kind: 'crew_session',
          source_ref: crew.session_ref,
          name: '三幕反转短剧配方',
          lesson_rule: '开场前 3 秒先抛反常结果，不要铺垫背景设定',
          create_prompt_app: true,
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        executable_code: boolean;
        prompt_app_ref: string;
        taste_rule_ref: string;
        manifest_digest: string;
      };
      expect(body.executable_code).toBe(false);
      expect(body.prompt_app_ref).toBeTruthy();
      expect(body.taste_rule_ref).toBeTruthy();
      expect(body.manifest_digest).toStartWith('sha256:');
    } finally {
      server.stop();
    }
  });
});
