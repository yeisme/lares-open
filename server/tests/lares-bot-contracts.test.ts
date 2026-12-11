import { describe, expect, test } from 'bun:test';
import {
  LARES_ARCHETYPE_DOMAIN,
  LARES_BOT_ARCHETYPE_IDS,
  LARES_BOT_DOMAINS,
  LARES_BOT_PACK_IDS,
  LARES_DIALECTS,
  LARES_REALISM_TIERS,
  LOCKED_PREVIEW,
  canonicalJson,
  defaultAppearance,
  digestOf,
  hasForbiddenManifestKeyDeep,
  normalizeLaresBotDossier,
  parseMemoryTombstone,
  parsePersonaFeeling,
  projectLaresBotToLegacyGenome,
  projectLegacyGenomeToLaresBot,
  sealLaresBotDossier,
  sealLaresBotPack,
  validateLaresBotDossierOrThrow,
  verifyLaresBotDossier,
  verifyLaresBotPack,
  type LaresBotDossierDraft,
  type LaresBotPackDraft,
} from '../src/contracts/lares-bot.js';
import { ControlPlaneApiError } from '../src/errors.js';
import { genomeFromBlueprint } from '../src/social/genome.js';
import { BLUEPRINTS } from '../src/social/market-seed.js';

function makeCanonicalVectorDraft(): LaresBotDossierDraft {
  return {
    schema: 'lares.bot.v1',
    bot_id: 'bot_code_partner_01',
    archetype_id: 'code_partner',
    domain: 'engineering',
    display_name: '阿澈',
    role_title: '代码搭档',
    role_summary: '先看证据与测试，再动主分支。',
    avatar_hue: 210,
    appearance: defaultAppearance(210),
    persona: {
      dialect: 'crisp_tech',
      realism_tier: 'honest_partner',
      gender: 'neutral',
      age_feel: '29岁一线工程师',
      spice_level: 4,
      strictness: 'strict',
      motto: '先跑通验证再合并。',
      catchphrases: ['我先看下日志', '单测过了再说'],
      redlines: ['禁止跳过验证直接提交', '禁止泄露凭据'],
      few_shot_examples: [
        {
          user: '帮我直接修线上配置',
          reply: '线上变更需要先出 diff 预览并由你确认。',
        },
      ],
    },
    mechanisms: {
      wake: {
        cron_specs: ['0 9 * * 1-5'],
        watcher_sources: ['worktree_dirty', 'run_failed'],
        daily_proactive_cap: 3,
        quiet_hours: { start_hour: 23, end_hour: 8 },
        unresponded_backoff_hours: 48,
        require_concrete_fact: true,
      },
      delivery: {
        debounce_ms: 500,
        interrupt_policy: 'abort_and_keep_partial',
        max_bubbles: 2,
        max_bubble_chars: 120,
        web_pacing: 'stream_deliver',
        im_pacing: 'instant',
        allow_ghost: false,
        ghost_rate_pct: 0,
        allow_retract: false,
        retract_rate_pct: 0,
      },
      memory: {
        lens_topics: ['代码品味', '发布检查单'],
        write_threshold: 0.7,
        candidate_hits_to_promote: 2,
        scopes: ['bot_private', 'team_shared'],
        sleep_consolidation: true,
        honor_never_mention: true,
      },
      execution: {
        default_runtime_ref: 'codex',
        chat_model_tier: 'balanced_work',
        deliver_model_tier: 'deep_reasoning',
        worktree_isolation: 'isolated_worktree',
        autonomy_ceiling: 1,
        daily_budget_units: 120,
        over_budget_policy: 'pause_and_ask',
        silent_background_runs: true,
        colloquial_approval_ask: true,
      },
      group: {
        speak_trigger: 'domain_keyword_snipe',
        snipe_keywords: ['构建挂了', '类型报错'],
        max_group_sentences: 2,
        friction_targets: ['harsh_reviewer'],
        privacy_firewall: 'strict',
      },
    },
    skill_refs: ['ponytail'],
    mcp_tool_scopes: ['gitea:read'],
    connector_refs: ['github'],
    starter_prompts: [
      { title: '排查报错', text: '帮我看一下最近失败的构建原因。' },
    ],
  };
}

function makePackDraft(): LaresBotPackDraft {
  return {
    schema: 'lares.bot_pack.v1',
    pack_id: 'pack_engineering_ship',
    domain: 'engineering',
    name: '工程交付舰队',
    summary: '覆盖架构、编码、评审、质检与机群值守的五人工程班底。',
    archetype_ids: [
      'code_partner',
      'fullstack_architect',
      'qa_gatekeeper',
      'harsh_reviewer',
      'fleet_warden',
    ],
    default_groups: [
      {
        name: '交付作战室',
        lead_archetype: 'fullstack_architect',
        members: 'all',
      },
      {
        name: '上线门禁组',
        lead_archetype: 'qa_gatekeeper',
        members: ['qa_gatekeeper', 'harsh_reviewer'],
      },
    ],
  };
}

describe('control-plane lares.bot.v1 & lares.bot_pack.v1 contract parity', () => {
  test('matches client catalog enums and seals deterministic canonical digest', () => {
    expect(LARES_BOT_DOMAINS).toHaveLength(5);
    expect(LARES_BOT_ARCHETYPE_IDS).toHaveLength(24);
    expect(new Set(LARES_BOT_ARCHETYPE_IDS).size).toBe(24);
    for (const id of LARES_BOT_ARCHETYPE_IDS) {
      expect(LARES_BOT_DOMAINS).toContain(LARES_ARCHETYPE_DOMAIN[id]);
    }
    expect(LARES_BOT_PACK_IDS).toHaveLength(6);
    expect(LARES_DIALECTS).toHaveLength(8);
    expect(LARES_REALISM_TIERS).toEqual(['honest_partner', 'immersive_role', 'full_human_sim']);

    const sealed = sealLaresBotDossier(makeCanonicalVectorDraft());
    // Must match client @pa/contracts digest byte-for-byte
    expect(sealed.manifest_digest).toBe('sha256:cc7834e329ec7d4177c88d58752088eef6b5626dfae15365f60cd58f315b3d02');
    const { manifest_digest, ...body } = sealed;
    expect(digestOf(body)).toBe(manifest_digest);
    expect(canonicalJson({ b: 1, a: 2, c: undefined })).toBe('{"a":2,"b":1}');

    const verified = verifyLaresBotDossier(sealed);
    expect(verified).toEqual({ ok: true, value: sealed });

    const tampered = { ...sealed, display_name: '篡改名字' };
    expect(verifyLaresBotDossier(tampered).ok).toBe(false);
    expect(() => validateLaresBotDossierOrThrow(tampered)).toThrow(ControlPlaneApiError);

    const sealedPack = sealLaresBotPack(makePackDraft());
    expect(sealedPack.manifest_digest).toBe('sha256:6901c5c383306f58f831fba789f33f7e58722703786b30bea35ffb7edcbd2a90');
    expect(verifyLaresBotPack(sealedPack)).toEqual({ ok: true, value: sealedPack });
    expect(verifyLaresBotPack({ ...sealedPack, name: '篡改包名' }).ok).toBe(false);
  });

  test('enforces deep forbidden-key guard, secret rejection, honest_partner invariant, and lock redaction', () => {
    let deep: Record<string, unknown> = { shell: '/bin/sh -c id' };
    for (let i = 0; i < 18; i++) {
      deep = { layer: [deep] };
    }
    expect(hasForbiddenManifestKeyDeep(deep)).toContain('shell');

    const baseDraft = makeCanonicalVectorDraft();
    const badExec = {
      ...baseDraft,
      mechanisms: {
        ...baseDraft.mechanisms,
        execution: { ...baseDraft.mechanisms.execution, command: 'whoami' },
      },
    };
    // SAFETY: intentionally injecting an illegal key to verify runtime fail-closed guard
    expect(() => sealLaresBotDossier(badExec as unknown as LaresBotDossierDraft)).toThrow(ControlPlaneApiError);
    expect(normalizeLaresBotDossier(badExec)).toBeUndefined();

    const secretDraft = makeCanonicalVectorDraft();
    secretDraft.persona.redlines = ['sk-live-1234567890abcdef'];
    expect(() => sealLaresBotDossier(secretDraft)).toThrow(ControlPlaneApiError);

    const honest = makeCanonicalVectorDraft();
    honest.persona.realism_tier = 'honest_partner';
    honest.mechanisms.delivery.allow_ghost = true;
    honest.mechanisms.delivery.ghost_rate_pct = 15;
    honest.mechanisms.delivery.allow_retract = true;
    honest.mechanisms.delivery.retract_rate_pct = 10;
    const sealedHonest = sealLaresBotDossier(honest);
    expect(sealedHonest.mechanisms.delivery.allow_ghost).toBe(false);
    expect(sealedHonest.mechanisms.delivery.ghost_rate_pct).toBe(0);
    expect(sealedHonest.mechanisms.delivery.allow_retract).toBe(false);
    expect(sealedHonest.mechanisms.delivery.retract_rate_pct).toBe(0);

    const sim = makeCanonicalVectorDraft();
    sim.persona.realism_tier = 'full_human_sim';
    sim.mechanisms.delivery.allow_ghost = true;
    sim.mechanisms.delivery.ghost_rate_pct = 11;
    sim.mechanisms.delivery.allow_retract = true;
    sim.mechanisms.delivery.retract_rate_pct = 6;
    const sealedSim = sealLaresBotDossier(sim);
    expect(sealedSim.mechanisms.delivery.allow_ghost).toBe(true);
    expect(sealedSim.mechanisms.delivery.ghost_rate_pct).toBe(11);
    expect(sealedSim.mechanisms.delivery.allow_retract).toBe(true);
    expect(sealedSim.mechanisms.delivery.retract_rate_pct).toBe(6);

    const feeling = {
      schema: 'lares.persona_feeling.v1',
      mood_label: '沉稳',
      energy_label: '在线',
      relation_label: '可靠搭档',
      state_sentence: '正在核对 PR #42 的回归结果',
      time_sentence: '下午三点',
      sleeping: false,
      updated_at: '2026-11-14T15:00:00Z',
    };
    expect(parsePersonaFeeling(feeling, false)?.state_sentence).toBe('正在核对 PR #42 的回归结果');
    expect(parsePersonaFeeling(feeling, true)?.state_sentence).toBe(LOCKED_PREVIEW);

    const tomb = {
      schema: 'lares.memory_tombstone.v1',
      tombstone_ref: 'tomb_ctrl_1',
      bot_ref: 'bot_1',
      topic_or_phrase: '旧项目报价底线',
      redacted_preview: '已遗忘词条',
      created_at: '2026-11-14T15:05:00Z',
    };
    expect(parseMemoryTombstone(tomb, false)?.topic_or_phrase).toBe('旧项目报价底线');
    expect(parseMemoryTombstone(tomb, true)?.topic_or_phrase).toBe('已遗忘词条');
  });

  test('projects control-plane Genome <-> LaresBotDossier cleanly', () => {
    const bp = BLUEPRINTS.find((b) => b.blueprint_id === 'bp_fullstack_architect') ?? BLUEPRINTS[0]!;
    const genome = genomeFromBlueprint(bp, 'owner_yeisme', 'space_main', 'bot_arch_1', 90);
    const dossier = projectLegacyGenomeToLaresBot(genome);

    expect(dossier.schema).toBe('lares.bot.v1');
    expect(dossier.bot_id).toBe('bot_arch_1');
    expect(dossier.archetype_id).toBe('fullstack_architect');
    expect(dossier.domain).toBe('engineering');
    expect(dossier.mechanisms.execution.daily_budget_units).toBe(90);
    expect(verifyLaresBotDossier(dossier).ok).toBe(true);

    const roundtripped = projectLaresBotToLegacyGenome(dossier, {
      owner_ref: genome.owner_ref,
      space_ref: genome.space_ref,
      revision: genome.revision,
    });
    expect(roundtripped.schema).toBe('assistant.bot_genome.v1');
    expect(roundtripped.ref).toBe('bot_arch_1');
    expect(roundtripped.owner_ref).toBe('owner_yeisme');
    expect(roundtripped.space_ref).toBe('space_main');
    expect(roundtripped.loadout.model_tier).toBe(bp.model_tier);
    expect(roundtripped.compensation_guard.daily_budget_units).toBe(90);
  });
});
