import { createHash } from 'node:crypto';
import {
  LOCKED_PREVIEW,
  sealLaresBotDossier,
  type LaresBotDossier,
  type LaresMemoryTombstoneView,
  type LaresPersonaFeelingView,
} from '../contracts/lares-bot.js';
import { DIALECT_PROFILES } from '../persona/dialect.js';
import { systemMetrics } from '../observability/metrics.js';
import {
  INITIAL_STATE,
  buildPersonaSystemPrompt,
  classifyScene,
  createInitialState,
  evolve,
  peekState,
  rewriteWithPersona,
  toPersonaFeelingView,
  type GenerateFn,
  type PersonaState,
  type Scene,
} from '../persona/index.js';
import { planDelivery, type ChatBubbleProjection } from '../delivery/index.js';
import { defaultArchetypeForJob, getLaresArchetype } from './catalog.js';

export interface BotMemoryEntry {
  memory_ref: string;
  bot_ref: string;
  topic: string;
  text: string;
  importance: number;
  hits: number;
  created_at: string;
  last_used_at: string;
}

/** 跨 Bot 记忆可见性：由 bots/continuity 注入，engine 不直接依赖控制面存储。 */
export interface MemoryVisibilitySource {
  /** 以 read 方式授予给 botRef 的记忆（来源 Bot + memory_ref） */
  grantsTo(owner: string, botRef: string): Array<{ from_bot_ref: string; memory_ref: string }>;
  /** 已接手的会话交接摘要（最近在前），作为跨 session 的延续上下文 */
  carriedContext(owner: string, botRef: string): string[];
}

export interface MemoryCandidate {
  key: string;
  topic: string;
  text: string;
  importance: number;
  hits: number;
  updated_at: string;
}

export interface WakeGateResult {
  allowed: boolean;
  reason?: 'quiet_hours' | 'daily_cap' | 'backoff_48h' | 'no_concrete_fact' | 'source_not_subscribed';
}

export interface PlannedBotReply {
  scene: Scene;
  text: string;
  bubbles: ChatBubbleProjection[];
  ghosted: boolean;
  retracted: boolean;
  feeling: LaresPersonaFeelingView;
  rewritten: boolean;
  system_prompt: string;
}

export interface TryoutSandboxResult {
  schema: 'lares.tryout_sandbox.v1';
  dossier: LaresBotDossier;
  feeling: LaresPersonaFeelingView;
  sample_replies: Array<{ user: string; reply: string }>;
  preview_reply?: { user: string; reply: string; bubbles: ChatBubbleProjection[] };
}

function key(owner: string, botRef: string): string {
  return `${owner}|${botRef}`;
}

function rid(prefix: string): string {
  return `${prefix}_${createHash('sha256').update(`${Date.now()}:${Math.random()}`).digest('hex').slice(0, 14)}`;
}

/**
 * Unified 5-Axis Independent Mechanism Runtime for Lares Bots:
 * - Stores declarative `LaresBotDossier` per bot (with lazy initialization from job/archetype)
 * - Evolves per-bot `PersonaState` respecting 3 realism tiers
 * - Enforces per-bot `MemoryLens` + 2-hit candidate pool + `never_mention` tombstones
 * - Evaluates per-bot Wake & 48h unresponded backoff
 * - Executes Persona Validator + 1-pass Rewrite + Dual-Channel `planDelivery`
 * - Translates Approvals & Run progress into bot-voiced colloquial UX projections
 */
export class LaresBotEngine {
  private readonly dossiers = new Map<string, LaresBotDossier>();
  private readonly states = new Map<string, PersonaState>();
  private readonly memories = new Map<string, BotMemoryEntry[]>();
  private readonly candidates = new Map<string, MemoryCandidate[]>();
  private readonly tombstones = new Map<string, LaresMemoryTombstoneView[]>();
  private readonly wakeLog = new Map<string, Array<{ day: string; atMs: number; responded: boolean }>>();
  private visibility?: MemoryVisibilitySource;

  setMemoryVisibilitySource(source: MemoryVisibilitySource | undefined): void {
    this.visibility = source;
  }

  ensureDossier(
    owner: string,
    botRef: string,
    seed?: { display_name?: string; job?: string; role_summary?: string; avatar_hue?: number; archetype_id?: string },
  ): LaresBotDossier {
    const k = key(owner, botRef);
    const existing = this.dossiers.get(k);
    if (existing) return existing;

    const base =
      (seed?.archetype_id ? getLaresArchetype(seed.archetype_id) : undefined) ??
      defaultArchetypeForJob(seed?.job);

    const dossier = sealLaresBotDossier({
      bot_id: botRef,
      archetype_id: base.archetype_id,
      domain: base.domain,
      display_name: seed?.display_name ?? base.display_name,
      role_title: base.role_title,
      role_summary: seed?.role_summary || base.role_summary,
      avatar_hue: seed?.avatar_hue ?? base.avatar_hue,
      appearance: base.appearance,
      persona: base.persona,
      mechanisms: base.mechanisms,
      skill_refs: [...base.skill_refs],
      mcp_tool_scopes: [...base.mcp_tool_scopes],
      connector_refs: [...base.connector_refs],
      starter_prompts: [...base.starter_prompts],
    });
    this.dossiers.set(k, dossier);
    return dossier;
  }

  setDossier(owner: string, botRef: string, dossier: LaresBotDossier): LaresBotDossier {
    const sealed = sealLaresBotDossier({
      ...dossier,
      bot_id: botRef,
    });
    this.dossiers.set(key(owner, botRef), sealed);
    return sealed;
  }

  getState(owner: string, botRef: string, now: number = Date.now()): PersonaState {
    const k = key(owner, botRef);
    const dossier = this.ensureDossier(owner, botRef);
    const raw = this.states.get(k) ?? createInitialState(now);
    const peeked = peekState(raw, now, dossier.persona.realism_tier);
    this.states.set(k, peeked);
    return peeked;
  }

  getFeeling(owner: string, botRef: string, locked = false, now: number = Date.now()): LaresPersonaFeelingView {
    const dossier = this.ensureDossier(owner, botRef);
    const state = this.getState(owner, botRef, now);
    const view = toPersonaFeelingView(state, dossier.persona.realism_tier, now);
    if (!locked) return view;
    return {
      ...view,
      state_sentence: LOCKED_PREVIEW,
    };
  }

  // ── Axis 3: Per-Bot Memory Lens + Candidate Pool + never_mention Tombstones ──

  listTombstones(owner: string, botRef: string, locked = false): LaresMemoryTombstoneView[] {
    const rows = this.tombstones.get(key(owner, botRef)) ?? [];
    if (!locked) return rows.map((t) => ({ ...t }));
    return rows.map((t) => ({
      ...t,
      topic_or_phrase: t.redacted_preview ?? LOCKED_PREVIEW,
    }));
  }

  private blockedPhrases(owner: string, botRef: string): string[] {
    return (this.tombstones.get(key(owner, botRef)) ?? [])
      .map((t) => t.topic_or_phrase.trim().toLowerCase())
      .filter(Boolean);
  }

  listMemories(owner: string, botRef: string, locked = false): BotMemoryEntry[] {
    const blocked = this.blockedPhrases(owner, botRef);
    const rows = (this.memories.get(key(owner, botRef)) ?? []).filter((m) => {
      const low = `${m.topic} ${m.text}`.toLowerCase();
      return !blocked.some((b) => low.includes(b));
    });
    if (!locked) return rows.map((r) => ({ ...r }));
    return rows.map((r) => ({ ...r, text: LOCKED_PREVIEW, topic: LOCKED_PREVIEW }));
  }

  /**
   * 本 Bot 自己的记忆 + 以 read 方式被授予的他人记忆（标注 granted_from）。
   * 授予来源若已遗忘（或被墓碑屏蔽）该条记忆，授予自动失效，不会复活。
   */
  memoriesVisibleTo(owner: string, botRef: string, locked = false): Array<BotMemoryEntry & { granted_from?: string }> {
    const own: Array<BotMemoryEntry & { granted_from?: string }> = this.listMemories(owner, botRef, locked);
    const blocked = this.blockedPhrases(owner, botRef);
    for (const grant of this.visibility?.grantsTo(owner, botRef) ?? []) {
      const source = this.listMemories(owner, grant.from_bot_ref, locked).find((m) => m.memory_ref === grant.memory_ref);
      if (!source || own.some((m) => m.memory_ref === source.memory_ref)) continue;
      if (!locked && blocked.some((b) => `${source.topic} ${source.text}`.toLowerCase().includes(b))) continue;
      own.push({ ...source, granted_from: grant.from_bot_ref });
    }
    return own;
  }

  /** copy 授予：在目标 Bot 下生成一条独立副本，之后与来源互不影响。 */
  copyMemory(owner: string, fromBotRef: string, memoryRef: string, toBotRef: string): BotMemoryEntry | undefined {
    const source = (this.memories.get(key(owner, fromBotRef)) ?? []).find((m) => m.memory_ref === memoryRef);
    if (!source) return undefined;
    const at = new Date().toISOString();
    const copy: BotMemoryEntry = { ...source, memory_ref: rid('mem'), bot_ref: toBotRef, hits: 1, created_at: at, last_used_at: at };
    const k = key(owner, toBotRef);
    this.memories.set(k, [copy, ...(this.memories.get(k) ?? [])].slice(0, 100));
    return { ...copy };
  }

  /** 撤销 copy 授予时移除副本；不写墓碑（用户并未要求“永久忘记”这段内容）。 */
  removeMemory(owner: string, botRef: string, memoryRef: string): boolean {
    const k = key(owner, botRef);
    const list = this.memories.get(k) ?? [];
    const next = list.filter((m) => m.memory_ref !== memoryRef);
    this.memories.set(k, next);
    return next.length !== list.length;
  }

  /**
   * Admit a memory candidate through this Bot's MemoryLens:
   * - Blocked immediately if matching `never_mention` tombstones
   * - `importance >= write_threshold` -> written directly
   * - `0.4 <= importance < write_threshold` -> enters candidate pool, promoted on Nth hit
   */
  admitMemoryCandidate(
    owner: string,
    botRef: string,
    input: { topic: string; text: string; importance: number; nowIso?: string },
  ): { status: 'written' | 'candidate' | 'blocked_tombstone' | 'dropped'; memory?: BotMemoryEntry } {
    const k = key(owner, botRef);
    const dossier = this.ensureDossier(owner, botRef);
    const cleanText = input.text.replace(/\s+/g, ' ').trim().slice(0, 240);
    const cleanTopic = input.topic.trim().slice(0, 40) || 'general';
    if (!cleanText) return { status: 'dropped' };

    const blocked = this.blockedPhrases(owner, botRef);
    const low = `${cleanTopic} ${cleanText}`.toLowerCase();
    if (blocked.some((b) => low.includes(b))) {
      return { status: 'blocked_tombstone' };
    }

    // Boost importance when topic aligns with this bot's MemoryLens
    const lensMatch = dossier.mechanisms.memory.lens_topics.some(
      (lt) => low.includes(lt.toLowerCase()) || cleanTopic.toLowerCase().includes(lt.toLowerCase()),
    );
    const score = Math.min(1, input.importance + (lensMatch ? 0.15 : 0));
    const nowIso = input.nowIso ?? new Date().toISOString();

    if (score >= dossier.mechanisms.memory.write_threshold) {
      const entry: BotMemoryEntry = {
        memory_ref: rid('mem'),
        bot_ref: botRef,
        topic: cleanTopic,
        text: cleanText,
        importance: score,
        hits: 1,
        created_at: nowIso,
        last_used_at: nowIso,
      };
      const list = this.memories.get(k) ?? [];
      list.unshift(entry);
      this.memories.set(k, list.slice(0, 100));
      return { status: 'written', memory: entry };
    }

    if (score >= 0.4) {
      const pool = this.candidates.get(k) ?? [];
      const candKey = `${cleanTopic.toLowerCase()}::${cleanText.slice(0, 32).toLowerCase()}`;
      const existing = pool.find((c) => c.key === candKey);
      if (existing) {
        existing.hits += 1;
        existing.importance = Math.max(existing.importance, score);
        existing.updated_at = nowIso;
        if (existing.hits >= dossier.mechanisms.memory.candidate_hits_to_promote) {
          this.candidates.set(
            k,
            pool.filter((c) => c.key !== candKey),
          );
          const entry: BotMemoryEntry = {
            memory_ref: rid('mem'),
            bot_ref: botRef,
            topic: cleanTopic,
            text: existing.text,
            importance: existing.importance,
            hits: existing.hits,
            created_at: nowIso,
            last_used_at: nowIso,
          };
          const list = this.memories.get(k) ?? [];
          list.unshift(entry);
          this.memories.set(k, list.slice(0, 100));
          return { status: 'written', memory: entry };
        }
        return { status: 'candidate' };
      }
      pool.push({ key: candKey, topic: cleanTopic, text: cleanText, importance: score, hits: 1, updated_at: nowIso });
      this.candidates.set(k, pool.slice(-50));
      return { status: 'candidate' };
    }

    return { status: 'dropped' };
  }

  forgetMemoryForever(
    owner: string,
    botRef: string,
    phraseOrRef: string,
    nowIso: string = new Date().toISOString(),
  ): LaresMemoryTombstoneView {
    const k = key(owner, botRef);
    const list = this.memories.get(k) ?? [];
    const targetByRef = list.find((m) => m.memory_ref === phraseOrRef);
    const phrase = (targetByRef ? targetByRef.text : phraseOrRef).trim().slice(0, 120);
    const low = phrase.toLowerCase();

    this.memories.set(
      k,
      list.filter((m) => m.memory_ref !== phraseOrRef && !m.text.toLowerCase().includes(low)),
    );
    this.candidates.set(
      k,
      (this.candidates.get(k) ?? []).filter((c) => !c.text.toLowerCase().includes(low)),
    );

    const existing = (this.tombstones.get(k) ?? []).find((t) => t.topic_or_phrase.toLowerCase() === low);
    if (existing) return existing;

    const tombstone: LaresMemoryTombstoneView = {
      schema: 'lares.memory_tombstone.v1',
      tombstone_ref: rid('tmb'),
      bot_ref: botRef,
      topic_or_phrase: phrase,
      redacted_preview: LOCKED_PREVIEW,
      created_at: nowIso,
    };
    const tombList = this.tombstones.get(k) ?? [];
    tombList.unshift(tombstone);
    this.tombstones.set(k, tombList);
    return tombstone;
  }

  // ── Axis 1: Independent Wake Gate (Cap + Quiet Hours + 48h Backoff) ──

  evaluateWake(
    owner: string,
    botRef: string,
    input: { source?: string; hasConcreteFact: boolean; nowMs?: number },
  ): WakeGateResult {
    const k = key(owner, botRef);
    const dossier = this.ensureDossier(owner, botRef);
    const wake = dossier.mechanisms.wake;
    const nowMs = input.nowMs ?? Date.now();
    const hour = new Date(nowMs).getHours();

    if (wake.require_concrete_fact && !input.hasConcreteFact) {
      return { allowed: false, reason: 'no_concrete_fact' };
    }
    if (input.source && wake.watcher_sources.length > 0 && !wake.watcher_sources.includes(input.source as never)) {
      return { allowed: false, reason: 'source_not_subscribed' };
    }

    const { start_hour: qs, end_hour: qe } = wake.quiet_hours;
    const inQuiet = qs > qe ? hour >= qs || hour < qe : hour >= qs && hour < qe;
    if (inQuiet) {
      return { allowed: false, reason: 'quiet_hours' };
    }

    const day = new Date(nowMs).toISOString().slice(0, 10);
    const logs = this.wakeLog.get(k) ?? [];
    const todayCount = logs.filter((l) => l.day === day).length;
    if (todayCount >= wake.daily_proactive_cap) {
      return { allowed: false, reason: 'daily_cap' };
    }

    const lastTwo = logs.slice(-2);
    if (lastTwo.length === 2 && lastTwo.every((l) => !l.responded)) {
      const backoffMs = wake.unresponded_backoff_hours * 3600_000;
      if (nowMs - lastTwo[1]!.atMs < backoffMs) {
        return { allowed: false, reason: 'backoff_48h' };
      }
    }

    return { allowed: true };
  }

  recordWakeSent(owner: string, botRef: string, nowMs: number = Date.now()): void {
    const k = key(owner, botRef);
    const logs = this.wakeLog.get(k) ?? [];
    logs.push({ day: new Date(nowMs).toISOString().slice(0, 10), atMs: nowMs, responded: false });
    this.wakeLog.set(k, logs.slice(-20));
  }

  markWakeResponded(owner: string, botRef: string): void {
    const logs = this.wakeLog.get(key(owner, botRef));
    if (logs?.length) logs[logs.length - 1]!.responded = true;
  }

  // ── Axis 2 & 4: Full Turn Execution (Scene -> Validate -> Rewrite -> PlanDelivery -> Evolve) ──

  async planBotReply(
    owner: string,
    botRef: string,
    rawReply: string,
    opts: {
      userText: string;
      chatType?: 'dm' | 'group';
      scene?: 'dm' | 'group' | 'deliver' | 'audit';
      mentionsBot?: boolean;
      ownerName?: string;
      seed?: number;
      now?: number;
      rewriteGenerate?: GenerateFn;
    },
  ): Promise<PlannedBotReply> {
    const planStart = performance.now();
    const now = opts.now ?? Date.now();
    const dossier = this.ensureDossier(owner, botRef);
    const state = this.getState(owner, botRef, now);
    this.markWakeResponded(owner, botRef);

    const decision = classifyScene({
      chatType: opts.chatType ?? 'dm',
      text: opts.userText,
      mentionsBot: opts.mentionsBot,
      botNames: [dossier.display_name, dossier.role_title],
      archetypeId: dossier.archetype_id,
      speakTrigger: dossier.mechanisms.group.speak_trigger,
      snipeKeywords: dossier.mechanisms.group.snipe_keywords,
    });
    const activeScene = opts.scene ?? decision.scene;

    const carried = (this.visibility?.carriedContext(owner, botRef) ?? []).slice(0, 1).map((c) => `接续上下文：${c}`);
    const memories = [
      ...carried,
      ...this.memoriesVisibleTo(owner, botRef, false)
        .slice(0, 3)
        .map((m) => m.text),
    ];
    const neverMention = this.blockedPhrases(owner, botRef);

    const systemPrompt = buildPersonaSystemPrompt({
      dossier,
      ownerName: opts.ownerName,
      state,
      scene: activeScene,
      memories,
      neverMention,
      observe: decision.observe,
      now,
    });

    const validateCtx = {
      state,
      scene: activeScene,
      realismTier: dossier.persona.realism_tier,
      strictness: dossier.persona.strictness,
      now,
      userText: opts.userText,
    };

    const rewriteStart = performance.now();
    const rewritten = await rewriteWithPersona(rawReply, validateCtx, opts.rewriteGenerate, {
      fallbackText:
        DIALECT_PROFILES[dossier.persona.dialect]?.sampleSet.greeting ?? '在，说重点',
    });
    systemMetrics.recordLares('rewrite', performance.now() - rewriteStart);
    const deliveryStart = performance.now();

    const plan = planDelivery(rewritten.text, {
      scene: activeScene,
      chatType: opts.chatType ?? 'dm',
      state,
      realismTier: dossier.persona.realism_tier,
      delivery: dossier.mechanisms.delivery,
      userText: opts.userText,
      seed: opts.seed,
      mentionsBot: opts.mentionsBot,
    });

    const nextState = evolve(
      state,
      {
        effort: activeScene === 'deliver' || activeScene === 'audit' ? 8 : 2,
        topic: opts.userText.slice(0, 24),
        now,
      },
      dossier.persona.realism_tier,
    );
    this.states.set(key(owner, botRef), nextState);

    systemMetrics.recordLares('delivery', performance.now() - deliveryStart);
    systemMetrics.recordLaresPlan(performance.now() - planStart, rewritten.attempts > 0 || rewritten.usedFallback);

    return {
      scene: activeScene,
      text: rewritten.text,
      bubbles: plan.bubbles,
      ghosted: plan.ghosted,
      retracted: plan.retracted,
      feeling: toPersonaFeelingView(nextState, dossier.persona.realism_tier, now),
      rewritten: rewritten.attempts > 0 || rewritten.usedFallback,
      system_prompt: systemPrompt,
    };
  }

  // ── Axis 4: Humanized Approval & Silent Background Run Pill ──

  formatHumanizedApproval(
    owner: string,
    botRef: string,
    input: { approval_ref: string; summary: string; impact: string; payload_digest: string; risk_tier: 0 | 1 | 2 | 3 },
  ) {
    const dossier = this.ensureDossier(owner, botRef);
    const dialect = DIALECT_PROFILES[dossier.persona.dialect] ?? DIALECT_PROFILES.crisp_tech;
    const prefix =
      dossier.persona.dialect === 'sharp_critic'
        ? '盯紧点，这步动真格的：'
        : dossier.persona.dialect === 'north_blunt'
          ? '先打个招呼：'
          : dossier.persona.dialect === 'south_soft'
            ? '欸，这事得你点个头呀：'
            : '这步需要你拍板：';

    return {
      approval_ref: input.approval_ref,
      voice_prompt: `${prefix}${input.summary}。${input.impact}，${dialect.markers[0] ? `同意就点批，不行咱换个法子` : '你定'}`,
      impact_summary: input.impact,
      payload_digest: input.payload_digest,
      risk_tier: input.risk_tier,
    };
  }

  formatRunPill(
    owner: string,
    botRef: string,
    input: { run_ref: string; status: 'running' | 'needs_you' | 'completed' | 'failed' | 'unknown'; summary?: string },
  ) {
    const dossier = this.ensureDossier(owner, botRef);
    const dialect = DIALECT_PROFILES[dossier.persona.dialect] ?? DIALECT_PROFILES.crisp_tech;
    const quiet_label =
      input.status === 'running'
        ? `${dossier.display_name}正在后台跑…`
        : input.status === 'needs_you'
          ? `${dossier.display_name}等你拍板`
          : input.status === 'completed'
            ? `${dossier.display_name}交工了`
            : input.status === 'unknown'
              ? '结果未知，先对账'
              : '这趟跑崩了';

    const colloquial_handoff =
      input.status === 'completed'
        ? `${dialect.sampleSet.handoff}${input.summary ? `（${input.summary.slice(0, 40)}）` : ''}`
        : input.status === 'unknown'
          ? '刚才断流了，不知道那头写没写进去，先对个账再动。'
          : input.status === 'failed'
            ? '这步没跑通，你扫一眼报错我再改。'
            : undefined;

    return {
      run_ref: input.run_ref,
      status: input.status,
      quiet_label,
      ...(colloquial_handoff ? { colloquial_handoff } : {}),
    };
  }

  // ── Zero-Write Tryout Sandbox (3-Sentence Live Preview) ──

  tryoutSandbox(
    archetypeId: string,
    input: { prompt?: string; dialect?: LaresBotDossier['persona']['dialect']; spice_level?: number; realism_tier?: LaresBotDossier['persona']['realism_tier'] } = {},
  ): TryoutSandboxResult {
    const base = getLaresArchetype(archetypeId) ?? defaultArchetypeForJob('custom');
    const dossier = sealLaresBotDossier({
      ...base,
      persona: {
        ...base.persona,
        ...(input.dialect ? { dialect: input.dialect } : {}),
        ...(typeof input.spice_level === 'number' ? { spice_level: input.spice_level } : {}),
        ...(input.realism_tier ? { realism_tier: input.realism_tier } : {}),
      },
      mechanisms: {
        ...base.mechanisms,
      },
    });
    const dp = DIALECT_PROFILES[dossier.persona.dialect] ?? DIALECT_PROFILES.crisp_tech;
    const sample_replies = [
      { user: '在吗', reply: dossier.persona.few_shot_examples[0]?.reply ?? dp.sampleSet.greeting },
      { user: '这个能直接跳过吗', reply: dossier.persona.spice_level >= 7 ? `别逗了，${dp.sampleSet.pushback}` : dp.sampleSet.pushback },
      { user: '交活吧', reply: dp.sampleSet.handoff },
    ];

    let preview_reply: TryoutSandboxResult['preview_reply'];
    if (input.prompt?.trim()) {
      const reply = dossier.persona.few_shot_examples.find((ex) => input.prompt!.includes(ex.user))?.reply ?? dp.sampleSet.pushback;
      const plan = planDelivery(reply, {
        scene: 'dm',
        chatType: 'dm',
        state: INITIAL_STATE,
        realismTier: dossier.persona.realism_tier,
        delivery: dossier.mechanisms.delivery,
        userText: input.prompt,
        seed: 7,
      });
      preview_reply = { user: input.prompt.trim(), reply, bubbles: plan.bubbles };
    }

    return {
      schema: 'lares.tryout_sandbox.v1',
      dossier,
      feeling: toPersonaFeelingView(INITIAL_STATE, dossier.persona.realism_tier),
      sample_replies,
      ...(preview_reply ? { preview_reply } : {}),
    };
  }
}

export function isGroupResponderMatch(dossier: LaresBotDossier, text: string, mentions: string[]): boolean {
  if (mentions.includes(dossier.bot_id) || mentions.includes(dossier.archetype_id)) return true;
  const trigger = dossier.mechanisms.group.speak_trigger;
  if (trigger === 'mention_only') return false;
  if (trigger === 'domain_keyword_snipe') {
    const low = text.toLowerCase();
    return dossier.mechanisms.group.snipe_keywords.some((kw) => kw && low.includes(kw.toLowerCase()));
  }
  if (trigger === 'devil_advocate_gate') {
    return /(方案|上线|发布|设计|我觉得|直接上)/.test(text);
  }
  if (trigger === 'error_or_humor_interject') {
    return /(哈哈|笑死|离谱|报错|崩溃)/.test(text);
  }
  return false;
}
