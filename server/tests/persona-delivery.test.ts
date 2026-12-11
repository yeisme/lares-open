import { describe, expect, it } from 'bun:test';
import {
  LARES_DIALECTS,
  type LaresBotDossier,
  type LaresDeliveryMechanism,
} from '../src/contracts/lares-bot.js';
import {
  DIALECT_PROFILES,
  INITIAL_STATE,
  buildPersonaSystemPrompt,
  checkPersona,
  classifyScene,
  createInitialState,
  evolve,
  filterMemories,
  isAsleep,
  lengthLimits,
  rewriteWithPersona,
  stateSentence,
  toPersonaFeelingView,
} from '../src/persona/index.js';
import { planDelivery, splitBubbles } from '../src/delivery/index.js';

function makeDossier(overrides: Partial<LaresBotDossier> = {}): LaresBotDossier {
  return {
    schema: 'lares.bot.v1',
    bot_id: 'bot_test_01',
    archetype_id: 'chief_of_staff',
    domain: 'steward_ops',
    display_name: '阿衡',
    role_title: '私人管家',
    role_summary: '发晨报、盯待办与审批',
    avatar_hue: 168,
    appearance: {
      v: 1,
      body: { head: 'round', torso: 'capsule', limbs: 'stub', ears: 'none', size: 1, proportions: { head: 1, torso: 1, arm: 1 } },
      palette: { hue: 168, accent_hue: 318, tone: 'matte' },
      face: { eyes: 'arcs', mouth: 'smile' },
      accessories: [],
      posture: 'seated',
      actions: [],
      bindings: {},
    },
    persona: {
      dialect: 'warm_hearth',
      realism_tier: 'honest_partner',
      gender: 'female',
      age_feel: '三十上下',
      spice_level: 3,
      strictness: 'default',
      motto: '只报要紧事',
      catchphrases: ['好嘞'],
      redlines: ['不经批准对外发消息'],
      few_shot_examples: [{ user: '在吗', reply: '在呢，啥事' }],
    },
    mechanisms: {
      wake: {
        cron_specs: ['30 8 * * *'],
        watcher_sources: ['mail', 'calendar'],
        daily_proactive_cap: 3,
        quiet_hours: { start_hour: 22, end_hour: 7 },
        unresponded_backoff_hours: 48,
        require_concrete_fact: true,
      },
      delivery: {
        debounce_ms: 400,
        interrupt_policy: 'abort_and_keep_partial',
        max_bubbles: 3,
        max_bubble_chars: 40,
        web_pacing: 'fast_split',
        im_pacing: 'human_delay',
        allow_ghost: true, // even if true in input, honest_partner must force 0 ghost/retract
        ghost_rate_pct: 12,
        allow_retract: true,
        retract_rate_pct: 8,
      },
      memory: {
        lens_topics: ['待办承诺', '截止时间'],
        write_threshold: 0.55,
        candidate_hits_to_promote: 2,
        scopes: ['bot_private', 'space_board'],
        sleep_consolidation: true,
        honor_never_mention: true,
      },
      execution: {
        default_runtime_ref: 'rt_pa_native',
        chat_model_tier: 'fast_daily',
        deliver_model_tier: 'balanced_work',
        worktree_isolation: 'none',
        autonomy_ceiling: 1,
        daily_budget_units: 60,
        over_budget_policy: 'pause_and_ask',
        silent_background_runs: true,
        colloquial_approval_ask: true,
      },
      group: {
        speak_trigger: 'mention_only',
        snipe_keywords: [],
        max_group_sentences: 1,
        friction_targets: [],
        privacy_firewall: 'strict',
      },
    },
    skill_refs: [],
    mcp_tool_scopes: [],
    connector_refs: [],
    starter_prompts: [{ title: '晨报', text: '今天有什么要紧事' }],
    manifest_digest: 'sha256:0000',
    ...overrides,
  };
}

describe('T2 Persona Engine & Realism Tiers', () => {
  it('supports all 8 dialects with positive-only instructions and zero Arabic digits in state prompt', () => {
    for (const d of LARES_DIALECTS) {
      expect(DIALECT_PROFILES[d].label.length).toBeGreaterThan(0);
      expect(DIALECT_PROFILES[d].sentence.length).toBeGreaterThan(10);
    }

    const prompt = buildPersonaSystemPrompt({
      dossier: makeDossier(),
      ownerName: '老叶',
      state: { ...INITIAL_STATE, energy: 15, fatigue: 92, valence: 2, closeness: 80, moodReason: '昨天加班3小时' },
      scene: 'dm',
      memories: ['不吃香菜', '周三下午三点评审'],
      neverMention: ['香菜'],
      now: new Date('2026-11-13T01:30:00Z').getTime(),
    });

    // State sentence and prompt state block must not leak Arabic digits or raw field names
    const feeling = toPersonaFeelingView(
      { ...INITIAL_STATE, energy: 15, fatigue: 95, valence: 2 },
      'full_human_sim',
    );
    expect(feeling.sleeping).toBe(true);
    expect(stateSentence({ ...INITIAL_STATE, energy: 15, fatigue: 95 })).not.toMatch(/[0-9]/);
    expect(prompt).not.toContain('valence');
    expect(prompt).not.toContain('fatigue');
    expect(prompt).not.toContain('closeness');
    // neverMention tombstone strips matching memory
    expect(prompt).not.toContain('香菜');
    expect(prompt).toContain('周三下午三点评审');
  });

  it('isolates state bounds across 3 realism tiers', () => {
    const start = createInitialState(1_000_000);
    const honest = evolve(start, { effort: 90, now: 1_005_000 }, 'honest_partner');
    expect(honest.energy).toBeGreaterThanOrEqual(30);
    expect(honest.fatigue).toBeLessThanOrEqual(65);
    expect(isAsleep(honest, 'honest_partner')).toBe(false);

    const sim = evolve(
      { ...start, energy: 20, fatigue: 88 },
      { effort: 20, now: 1_005_000 },
      'full_human_sim',
    );
    expect(sim.fatigue).toBeGreaterThan(90);
    expect(isAsleep(sim, 'full_human_sim')).toBe(true);
  });

  it('masks code blocks and exempts quoted user terms in deliver/audit', () => {
    const codeReply = '行，你看这个：\n```ts\nconst msg = "当然可以！希望这对你有帮助";\nconst prompt = "test";\n```\n先跑下试试';
    const violations = checkPersona(codeReply, {
      state: INITIAL_STATE,
      scene: 'deliver',
      realismTier: 'full_human_sim',
      userText: '帮我改下 prompt 参数',
    });
    expect(violations).toEqual([]);

    const quoteReply = '行，我把 prompt 和 token 上限调高了，你再试';
    expect(
      checkPersona(quoteReply, {
        state: INITIAL_STATE,
        scene: 'deliver',
        realismTier: 'full_human_sim',
        userText: '帮我看下 prompt 和 token 限制',
      }),
    ).toEqual([]);
  });

  it('enforces at most 1 rewrite pass and degrades cleanly on persistent violations', async () => {
    let calls = 0;
    const res = await rewriteWithPersona(
      '当然可以！很高兴为您服务。希望以上内容对您有所帮助！',
      { state: INITIAL_STATE, scene: 'dm', realismTier: 'full_human_sim' },
      async () => {
        calls += 1;
        return '好的，我明白了！还有什么可以帮您的吗？';
      },
    );
    expect(calls).toBe(1);
    expect(res.attempts).toBe(1);
    expect(res.usedFallback).toBe(true);
    expect(res.violations).toEqual([]);
  });

  it('routes group keyword snipe & audit scenes deterministically', () => {
    const groupHit = classifyScene({
      chatType: 'group',
      text: '这个报错谁看下，预算好像超了',
      mentionsBot: false,
      speakTrigger: 'domain_keyword_snipe',
      snipeKeywords: ['预算', '报销'],
    });
    expect(groupHit.deliver).toBe(true);
    expect(groupHit.rule).toBe('group-keyword-snipe');

    const auditHit = classifyScene({
      chatType: 'dm',
      text: '帮我评审下这个架构方案',
      archetypeId: 'harsh_reviewer',
    });
    expect(auditHit.scene).toBe('audit');
  });
});

describe('T2 Delivery Physics & Dual-Channel Pacing', () => {
  it('enforces honest_partner ghost=0 and retract=0 across 200 seeds', () => {
    const delivery: LaresDeliveryMechanism = {
      debounce_ms: 400,
      interrupt_policy: 'abort_and_keep_partial',
      max_bubbles: 3,
      max_bubble_chars: 40,
      web_pacing: 'fast_split',
      im_pacing: 'human_delay',
      allow_ghost: true,
      ghost_rate_pct: 15,
      allow_retract: true,
      retract_rate_pct: 10,
    };

    for (let seed = 1; seed <= 200; seed += 1) {
      const plan = planDelivery('在呢，刚把你要的材料理好了，你看一眼对不对', {
        scene: 'dm',
        chatType: 'dm',
        state: { energy: 10 },
        realismTier: 'honest_partner',
        delivery,
        userText: '在吗',
        seed,
      });
      expect(plan.ghosted).toBe(false);
      expect(plan.retracted).toBe(false);
      expect(plan.bubbles.length).toBeGreaterThanOrEqual(1);
      expect(plan.bubbles[0]!.delay_ms).toBeGreaterThanOrEqual(700);
      expect(plan.bubbles[0]!.web_delay_ms).toBeGreaterThanOrEqual(400);
      expect(plan.bubbles[0]!.web_delay_ms).toBeLessThanOrEqual(700);
    }
  });

  it('produces realistic ghosting (~5-12%) and retract in full_human_sim dm without touching deliver', () => {
    const delivery: LaresDeliveryMechanism = {
      debounce_ms: 900,
      interrupt_policy: 'abort_and_keep_partial',
      max_bubbles: 3,
      max_bubble_chars: 40,
      web_pacing: 'fast_split',
      im_pacing: 'human_delay',
      allow_ghost: true,
      ghost_rate_pct: 8,
      allow_retract: true,
      retract_rate_pct: 5,
    };

    let ghostedCount = 0;
    let retractedCount = 0;
    const samples = ['在吗', '哈哈哈哈', '今天好累啊', '明天去看电影吧', '你在干嘛呢'];
    for (let seed = 1; seed <= 300; seed += 1) {
      const userText = samples[seed % samples.length]!;
      const plan = planDelivery('我刚才本来想说算了，后来想想还是别折腾了', {
        scene: 'dm',
        chatType: 'dm',
        state: { energy: 50 },
        realismTier: 'full_human_sim',
        delivery,
        userText,
        seed,
      });
      if (plan.ghosted) ghostedCount += 1;
      if (plan.retracted) retractedCount += 1;
    }
    expect(ghostedCount).toBeGreaterThan(5);
    expect(retractedCount).toBeGreaterThan(0);

    // deliver scene: intact single bubble, web_delay_ms = 0, never ghost/retract
    const deliverPlan = planDelivery('行，我看下。\n1. 先清缓存\n2. 重跑测试\n先跑这个，不行再喊我', {
      scene: 'deliver',
      chatType: 'dm',
      state: { energy: 10 },
      realismTier: 'full_human_sim',
      delivery,
      seed: 42,
    });
    expect(deliverPlan.ghosted).toBe(false);
    expect(deliverPlan.retracted).toBe(false);
    expect(deliverPlan.bubbles).toHaveLength(1);
    expect(deliverPlan.bubbles[0]!.web_delay_ms).toBe(0);
  });

  it('splits bubbles at semantic boundaries without tearing quotes or code', () => {
    const bubbles = splitBubbles('他说「好。我们明天再看。」那行，你先忙着吧！顺便记得喝水。', {
      scene: 'dm',
      maxBubbles: 3,
      maxLen: 24,
    });
    expect(bubbles.length).toBeGreaterThanOrEqual(2);
    expect(bubbles[0]).toContain('「好。我们明天再看。」');
  });

  it('shrinks length limits under sleepy/low-energy state and strips neverMention phrases', () => {
    const limits = lengthLimits('dm', { ...INITIAL_STATE, fatigue: 95 });
    expect(limits.maxChars).toBeLessThanOrEqual(6);
    expect(filterMemories(['不吃香菜', '喜欢美式咖啡'], ['香菜'])).toEqual(['喜欢美式咖啡']);
  });
});
