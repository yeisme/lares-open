import { canonicalJson } from '../../../packages/contracts/src/social-workos.js';
import { parseBotPromptConfig } from '../persona/prompt.js';
import type { ArtifactService } from '../artifacts.js';
import type { LaresBotEngine } from '../lares/index.js';
import { computeBotVitals } from '../resident/vitals.js';
import { botConcurrencyCap, botQueueLimit } from '../queue/limits.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { ACTIVE_RUN_STATUSES } from '../shared/run-queue.js';
import { validateAppearance } from '../appearance.js';
import type { RuntimeRegistry } from '../runtime/registry.js';
import type { Run } from '../runs/types.js';
import {
  BOT_MODEL_TIERS,
  type BotModelTier,
  BOT_FALLBACK_ERROR_KINDS,
  type BotFallbackErrorKind,
  type BotFallbackStep,
  type BotFallbackPolicy,
  type BotProfile,
  BOT_JOBS,
  type BotJob,
  MAX_BOTS,
  type ChatEventType,
  type ChatMessage,
  type BotLastMessage,
  chatPreview,
  type ProjectedBot,
} from './types.js';
import type { Store } from '../goals/store.js';
import type { ControlSnapshot } from '../goals/snapshot.js';

export interface BotProfilesPorts extends Pick<BotProfiles, 'requireBot'> {
  readonly artifacts: ArtifactService;
  readonly assertWritable: () => void;
  readonly defaultRuntimeRef: 'rt_fake' | 'rt_pa_native';
  readonly lares: LaresBotEngine;
  readonly postChatEvent: (owner: string, kind: 'bot' | 'team', ref: string, type: ChatEventType, body: string, refs?: Record<string, string>) => ChatMessage;
  readonly runtimes: RuntimeRegistry;
  readonly snapshot: ControlSnapshot['snapshot'];
  readonly store: Store;
}

interface BotProfilesHooks {
  readonly botActiveRuns: (botRef: string) => number;
  readonly botQueuedRuns: (botRef: string) => number;
  readonly runBot: (run: Run) => string | undefined;
  readonly materializeBot: (owner: string, botRef: string) => BotProfile | undefined;
  readonly checkPromptTemplate: (owner: string, templateId: string) => void;
  readonly syncGenome: (bot: BotProfile) => void;
}

export class BotProfiles {
  constructor(private readonly ports: BotProfilesPorts, private readonly hooks: BotProfilesHooks) {}

  // ---- Bot hub: bots, chat transcripts, linkage events (assistant.bot_hub.v1) ----

  private lastMessageOf(kind: 'bot'|'team', ref: string): BotLastMessage | undefined {
    const list = this.ports.store.chatMessages.get(`${kind}:${ref}`);
    const last = list?.[list.length - 1];
    if (!last) return undefined;
    return { author_kind: last.author.kind, preview: chatPreview(last.body), at: last.created_at };
  }

  projectBot(bot: BotProfile): ProjectedBot {
    const last = this.lastMessageOf('bot', bot.bot_ref);
    const runs = [...this.ports.store.runs.values()].filter((r) => this.hooks.runBot(r) === bot.bot_ref && ACTIVE_RUN_STATUSES.has(r.status));
    const queue = {
      active_runs: this.hooks.botActiveRuns(bot.bot_ref),
      queued_runs: this.hooks.botQueuedRuns(bot.bot_ref),
      budget_reserved: runs.reduce((sum, run) => sum + (run.queue_budget ?? 1), 0),
      max_queued_runs: botQueueLimit(bot),
      max_concurrent_runs: botConcurrencyCap(bot),
      queue_paused: bot.queue_paused === true,
    };
    const locked = this.ports.store.deviceLocked.get(bot.owner_ref) ?? false;
    const dossier = this.ports.lares.ensureDossier(bot.owner_ref, bot.bot_ref, bot);
    const feeling = this.ports.lares.getFeeling(bot.owner_ref, bot.bot_ref, locked);
    const { prompt_config, ...profile } = bot;
    return {
      ...profile,
      ...(prompt_config && !locked ? { prompt_config } : {}),
      ...computeBotVitals(this.ports.store, bot),
      runtime_ref: bot.runtime_ref ?? this.ports.defaultRuntimeRef,
      queue,
      archetype_id: dossier.archetype_id,
      domain: dossier.domain,
      persona: dossier.persona,
      mechanisms: dossier.mechanisms,
      feeling,
      manifest_digest: dossier.manifest_digest,
      ...(last ? { last_message: last } : {}),
    };
  }

  /** @internal 供 bots/ 服务解析 Bot；外部调用方请走公开 API。 */
  requireBot(owner: string, botRef: string) {
    // 模板市场装进空间的 Bot 先只是 Genome；第一次被用到时落成普通 Bot
    const bot = this.ports.store.bots.get(botRef) ?? this.hooks.materializeBot(owner, botRef);
    if (!bot || bot.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'invalid_argument', 'Bot profile not found.');
    }
    return bot;
  }

  createBot(
    owner: string,
    input: { display_name?: string; job?: string; role_summary?: string; prompt_config?: unknown },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Bot creation requires an Idempotency-Key.');
    }
    const name = typeof input.display_name === 'string' ? input.display_name.trim() : '';
    if (!name || name.length > 80) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Bot display_name is required (1-80 characters).');
    }
    const job = (input.job ?? 'custom') as BotJob;
    if (!BOT_JOBS.includes(job)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown bot job: ${String(input.job)}.`);
    }
    const role = typeof input.role_summary === 'string' ? input.role_summary.trim().slice(0, 300) : '';
    const scope = `${owner}:bot:create:${idempotencyKey}`;
    const config = input.prompt_config === undefined ? undefined : parseBotPromptConfig(input.prompt_config);
    // Preserve receipts issued before prompt_config existed.
    const digest = config ? computeDigest(canonicalJson([name, job, role, config])) : computeDigest(`${name}|${job}|${role}`);
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (existing) {
      if (existing.digest !== digest) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different bot payload.');
      }
      const bot = this.ports.store.bots.get(existing.result as string)!;
      return { replayed: true, bot: this.projectBot(bot), snapshot: this.ports.snapshot(owner) };
    }
    if (config?.template_id) this.hooks.checkPromptTemplate(owner, config.template_id);
    const owned = [...this.ports.store.bots.values()].filter((b) => b.owner_ref === owner).length;
    if (owned >= MAX_BOTS) {
      throw new ControlPlaneApiError(409, 'bot_limit_reached', `At most ${MAX_BOTS} bots are allowed.`);
    }
    const bot_ref = id('bot');
    let hash = 0;
    for (const ch of bot_ref) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const bot: BotProfile = {
      bot_ref,
      owner_ref: owner,
      display_name: name,
      role_summary: role,
      authority: 'product_run_facade',
      canonical_chat_ref: `chat_${bot_ref}`,
      live_owner_state: 'idle',
      delivery_state: 'completed',
      status_note: '新建 Bot，尚无投递。',
      ...(config ? { prompt_config: config } : {}),
      updated_at: now(),
      job,
      avatar_hue: hash % 360,
      revision: 1,
      editable: true,
    };
    this.ports.store.bots.set(bot_ref, bot);
    this.ports.store.mutationIdempotency.set(scope, { digest, result: bot_ref });
    this.ports.store.emit('bot.created', bot_ref, { bot_ref, owner_ref: owner }, { display_name: name, job }, 1);
    return { replayed: false, bot: this.projectBot(bot), snapshot: this.ports.snapshot(owner) };
  }

  updateBot(
    owner: string,
    botRef: string,
    input: {
      display_name?: string;
      role_summary?: string;
      job?: string;
      runtime_ref?: string;
      model_tier?: unknown;
      model_override?: unknown;
      fallback_chain?: unknown;
      fallback_policy?: unknown;
      avatar_hue?: unknown;
      appearance?: unknown;
      prompt_config?: unknown;
      expected_revision?: number;
    },
    ifMatch?: string,
  ) {
    this.ports.assertWritable();
    const bot = this.ports.requireBot(owner, botRef);
    if (bot.editable === false) {
      throw new ControlPlaneApiError(
        409,
        'permission_denied',
        'This bot is held by an external session and cannot be edited here.',
        false,
        'use_gateway_ws_attach',
      );
    }
    const expected = input.expected_revision ?? (ifMatch ? Number(ifMatch) : undefined);
    const revision = bot.revision ?? 1;
    if (expected !== undefined && expected !== revision) {
      throw new ControlPlaneApiError(
        409,
        'revision_conflict',
        'Bot revision changed on another surface; refresh snapshot before retrying.',
        true,
        'fetch_latest_and_repreview',
      );
    }
    let name: string | undefined;
    if (input.display_name !== undefined) {
      name = typeof input.display_name === 'string' ? input.display_name.trim() : '';
      if (!name || name.length > 80) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Bot display_name must be 1-80 characters.');
      }
    }
    if (input.job !== undefined && !BOT_JOBS.includes(input.job as BotJob)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown bot job: ${String(input.job)}.`);
    }
    if (input.runtime_ref !== undefined && !this.ports.runtimes.get(input.runtime_ref)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown runtime: ${String(input.runtime_ref)}.`);
    }
    if (input.role_summary !== undefined && typeof input.role_summary !== 'string') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'role_summary must be a string.');
    }
    if (input.avatar_hue !== undefined && !(typeof input.avatar_hue === 'number' && Number.isInteger(input.avatar_hue) && input.avatar_hue >= 0 && input.avatar_hue <= 359)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'avatar_hue must be an integer in [0, 359].');
    }
    let nextModelTier: BotModelTier | null | undefined = undefined;
    if (input.model_tier !== undefined) {
      if (input.model_tier === null) {
        nextModelTier = null;
      } else if (typeof input.model_tier === 'string' && (BOT_MODEL_TIERS as readonly string[]).includes(input.model_tier)) {
        nextModelTier = input.model_tier as BotModelTier;
      } else {
        throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown model_tier: ${String(input.model_tier)}.`);
      }
    }
    let nextModelOverride: { provider_id?: string; model: string } | null | undefined = undefined;
    if (input.model_override !== undefined) {
      if (input.model_override === null) {
        nextModelOverride = null;
      } else {
        if (!input.model_override || typeof input.model_override !== 'object' || Array.isArray(input.model_override)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'model_override must be an object or null.');
        }
        const ov = input.model_override as Record<string, unknown>;
        const model = typeof ov.model === 'string' ? ov.model.trim() : '';
        if (!model || model.length > 120) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'model_override.model must be 1-120 characters.');
        }
        let provider_id: string | undefined;
        if (ov.provider_id !== undefined) {
          if (typeof ov.provider_id !== 'string' || !ov.provider_id.trim() || ov.provider_id.trim().length > 64) {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'model_override.provider_id must be 1-64 characters.');
          }
          provider_id = ov.provider_id.trim();
        }
        nextModelOverride = { ...(provider_id ? { provider_id } : {}), model };
      }
    }
    let nextFallbackChain: BotFallbackStep[] | null | undefined = undefined;
    if (input.fallback_chain !== undefined) {
      if (input.fallback_chain === null) {
        nextFallbackChain = null;
      } else {
        if (!Array.isArray(input.fallback_chain) || input.fallback_chain.length > 10) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_chain must be an array of at most 10 steps or null.');
        }
        const parsedChain: BotFallbackStep[] = [];
        for (const rawStep of input.fallback_chain) {
          if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'Each fallback_chain step must be an object.');
          }
          const s = rawStep as Record<string, unknown>;
          if (s.kind !== 'model' && s.kind !== 'runtime') {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_chain step kind must be model or runtime.');
          }
          const step: BotFallbackStep = { kind: s.kind };
          if (s.runtime_ref !== undefined) {
            if (typeof s.runtime_ref !== 'string' || !s.runtime_ref.trim() || !this.ports.runtimes.get(s.runtime_ref.trim())) {
              throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown runtime in fallback_chain: ${String(s.runtime_ref)}.`);
            }
            step.runtime_ref = s.runtime_ref.trim();
          }
          if (s.provider_id !== undefined) {
            if (typeof s.provider_id !== 'string' || !s.provider_id.trim() || s.provider_id.trim().length > 64) {
              throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_chain step provider_id must be 1-64 characters.');
            }
            step.provider_id = s.provider_id.trim();
          }
          if (s.model !== undefined) {
            if (typeof s.model !== 'string' || !s.model.trim() || s.model.trim().length > 120) {
              throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_chain step model must be 1-120 characters.');
            }
            step.model = s.model.trim();
          }
          if (s.model_tier !== undefined) {
            if (typeof s.model_tier !== 'string' || !(BOT_MODEL_TIERS as readonly string[]).includes(s.model_tier)) {
              throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown model_tier in fallback_chain: ${String(s.model_tier)}.`);
            }
            step.model_tier = s.model_tier as BotModelTier;
          }
          if (s.on_error !== undefined) {
            if (!Array.isArray(s.on_error) || s.on_error.some((k) => typeof k !== 'string' || !(BOT_FALLBACK_ERROR_KINDS as readonly string[]).includes(k))) {
              throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_chain step on_error contains an unsupported error kind.');
            }
            if (s.on_error.length > 0) step.on_error = [...new Set(s.on_error as BotFallbackErrorKind[])];
          }
          if (step.kind === 'runtime' && !step.runtime_ref) {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'runtime fallback step requires runtime_ref.');
          }
          if (step.kind === 'model' && !step.model && !step.model_tier && !step.provider_id) {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'model fallback step requires model, model_tier, or provider_id.');
          }
          parsedChain.push(step);
        }
        nextFallbackChain = parsedChain;
      }
    }
    let nextFallbackPolicy: BotFallbackPolicy | null | undefined = undefined;
    if (input.fallback_policy !== undefined) {
      if (input.fallback_policy === null) {
        nextFallbackPolicy = null;
      } else {
        if (!input.fallback_policy || typeof input.fallback_policy !== 'object' || Array.isArray(input.fallback_policy)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_policy must be an object or null.');
        }
        const p = input.fallback_policy as Record<string, unknown>;
        const policy: BotFallbackPolicy = {};
        if (p.max_hops !== undefined) {
          if (typeof p.max_hops !== 'number' || !Number.isInteger(p.max_hops) || p.max_hops < 0 || p.max_hops > 10) {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_policy.max_hops must be an integer in [0, 10].');
          }
          policy.max_hops = p.max_hops;
        }
        if (p.fail_closed_on_exhausted !== undefined) {
          if (typeof p.fail_closed_on_exhausted !== 'boolean') {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_policy.fail_closed_on_exhausted must be boolean.');
          }
          policy.fail_closed_on_exhausted = p.fail_closed_on_exhausted;
        }
        if (p.notify_in_chat !== undefined) {
          if (typeof p.notify_in_chat !== 'boolean') {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'fallback_policy.notify_in_chat must be boolean.');
          }
          policy.notify_in_chat = p.notify_in_chat;
        }
        nextFallbackPolicy = policy;
      }
    }
    // null 表示清除外观、回到默认
    const appearance = input.appearance === undefined || input.appearance === null ? input.appearance : validateAppearance(input.appearance);
    if (appearance?.model_ref) {
      // 只能挂自己的 GLB 成果：别人的按不存在处理（404），类型不对按参数错误
      const model = this.ports.artifacts.require(owner, appearance.model_ref);
      if (model.kind !== 'model') throw new ControlPlaneApiError(400, 'invalid_argument', 'appearance: model_ref must reference a kind=model artifact.');
    }
    const config = input.prompt_config == null ? input.prompt_config : parseBotPromptConfig(input.prompt_config);
    const changed: string[] = [];
    if (config?.template_id) this.hooks.checkPromptTemplate(owner, config.template_id);
    if (config === null && bot.prompt_config) {
      delete bot.prompt_config;
      changed.push('prompt_config');
    } else if (config && canonicalJson(config) !== canonicalJson(bot.prompt_config ?? null)) {
      bot.prompt_config = config;
      changed.push('prompt_config');
    }
    const oldName = bot.display_name;
    const oldJob = bot.job;
    if (name !== undefined && name !== bot.display_name) {
      bot.display_name = name;
      changed.push('display_name');
    }
    if (input.role_summary !== undefined && input.role_summary.trim() !== bot.role_summary) {
      bot.role_summary = input.role_summary.trim().slice(0, 300);
      changed.push('role_summary');
    }
    if (input.runtime_ref !== undefined && input.runtime_ref !== (bot.runtime_ref ?? this.ports.defaultRuntimeRef)) {
      bot.runtime_ref = input.runtime_ref;
      changed.push('runtime_ref');
    }
    if (nextModelTier === null && bot.model_tier !== undefined) {
      delete bot.model_tier;
      changed.push('model_tier');
    } else if (nextModelTier && nextModelTier !== bot.model_tier) {
      bot.model_tier = nextModelTier;
      changed.push('model_tier');
    }
    if (nextModelOverride === null && bot.model_override !== undefined) {
      delete bot.model_override;
      changed.push('model_override');
    } else if (nextModelOverride && JSON.stringify(nextModelOverride) !== JSON.stringify(bot.model_override ?? null)) {
      bot.model_override = nextModelOverride;
      changed.push('model_override');
    }
    if (nextFallbackChain === null && bot.fallback_chain !== undefined) {
      delete bot.fallback_chain;
      changed.push('fallback_chain');
    } else if (Array.isArray(nextFallbackChain) && JSON.stringify(nextFallbackChain) !== JSON.stringify(bot.fallback_chain ?? null)) {
      if (nextFallbackChain.length === 0) delete bot.fallback_chain;
      else bot.fallback_chain = nextFallbackChain;
      changed.push('fallback_chain');
    }
    if (nextFallbackPolicy === null && bot.fallback_policy !== undefined) {
      delete bot.fallback_policy;
      changed.push('fallback_policy');
    } else if (nextFallbackPolicy && JSON.stringify(nextFallbackPolicy) !== JSON.stringify(bot.fallback_policy ?? null)) {
      bot.fallback_policy = nextFallbackPolicy;
      changed.push('fallback_policy');
    }
    if (input.job !== undefined && input.job !== bot.job) {
      bot.job = input.job as BotJob;
      changed.push('job');
    }
    if (typeof input.avatar_hue === 'number' && input.avatar_hue !== bot.avatar_hue) {
      bot.avatar_hue = input.avatar_hue;
      changed.push('avatar_hue');
    }
    if (appearance === null && bot.appearance) {
      delete bot.appearance;
      changed.push('appearance');
    } else if (appearance && JSON.stringify(appearance) !== JSON.stringify(bot.appearance ?? null)) {
      bot.appearance = appearance;
      changed.push('appearance');
    }
    if (changed.length) {
      bot.revision = revision + 1;
      bot.updated_at = now();
      this.ports.store.emit(
        'bot.updated',
        botRef,
        { bot_ref: botRef, owner_ref: owner },
        {
          changed,
          revision: bot.revision,
          ...(changed.some((c) => c === 'runtime_ref' || c === 'model_tier' || c === 'model_override' || c === 'fallback_chain' || c === 'fallback_policy')
            ? {
                runtime_ref: bot.runtime_ref ?? this.ports.defaultRuntimeRef,
                ...(bot.model_tier ? { model_tier: bot.model_tier } : {}),
                ...(bot.model_override ? { model_override: bot.model_override } : {}),
                fallback_steps: bot.fallback_chain?.length ?? 0,
              }
            : {}),
        },
        bot.revision,
      );
      if (changed.includes('display_name') || changed.includes('appearance')) this.hooks.syncGenome(bot);
      if (changed.includes('display_name')) {
        this.ports.postChatEvent(owner, 'bot', botRef, 'renamed', `名字改成了「${bot.display_name}」（原来叫「${oldName}」）。`, {
          bot_ref: botRef,
        });
      }
      if (changed.includes('job')) {
        this.ports.postChatEvent(owner, 'bot', botRef, 'job_changed', `工作调整为 ${bot.job}${oldJob ? `（原来是 ${oldJob}）` : ''}。`, {
          bot_ref: botRef,
        });
      }
      const configChanged = changed.filter((c) => c === 'runtime_ref' || c === 'model_tier' || c === 'model_override' || c === 'fallback_chain' || c === 'fallback_policy');
      if (configChanged.length > 0) {
        const parts: string[] = [];
        if (configChanged.includes('runtime_ref')) parts.push(`运行时=${bot.runtime_ref ?? this.ports.defaultRuntimeRef}`);
        if (configChanged.includes('model_tier')) parts.push(`模型档=${bot.model_tier ?? '默认'}`);
        if (configChanged.includes('model_override')) parts.push(bot.model_override ? `指定模型=${bot.model_override.model}` : '清除模型覆盖');
        if (configChanged.includes('fallback_chain') || configChanged.includes('fallback_policy')) {
          parts.push(`降级链=${bot.fallback_chain?.length ?? 0} 步`);
        }
        this.ports.postChatEvent(owner, 'bot', botRef, 'job_changed', `更新了执行配置（${parts.join('，')}）。`, {
          bot_ref: botRef,
        });
      }
    }
    return { bot: this.projectBot(bot), snapshot: this.ports.snapshot(owner) };
  }
}
