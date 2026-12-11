import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { ensureByokTables } from '../db/migrate.js';
import { assistantByokProviders } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { probeLocalOllama } from '../runtime/drivers.js';
import { resolveLlmProtocol, type LlmConfig, type LlmProtocol } from './llm.js';

export const BYOK_PRESET_IDS = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'openrouter',
  'ollama',
  'custom',
] as const;

export type ByokProviderId = (typeof BYOK_PRESET_IDS)[number];

export type LlmModelTier = 'fast_daily' | 'balanced_work' | 'deep_reasoning' | 'router_chat';

export type ByokTierModels = Partial<Record<LlmModelTier, string>>;

export interface ByokPresetSpec {
  id: ByokProviderId;
  label: string;
  base_url: string;
  default_model: string;
  default_tier_models: ByokTierModels;
  requires_key: boolean;
  env_key?: string;
  env_base_url?: string;
}

export const BYOK_PRESETS: Record<ByokProviderId, ByokPresetSpec> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    default_model: 'gpt-4o-mini',
    default_tier_models: {
      fast_daily: 'gpt-4o-mini',
      balanced_work: 'gpt-4o',
      deep_reasoning: 'o3-mini',
    },
    requires_key: true,
    env_key: 'OPENAI_API_KEY',
    env_base_url: 'OPENAI_BASE_URL',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    base_url: 'https://api.anthropic.com/v1',
    default_model: 'claude-sonnet-4-5',
    default_tier_models: {
      fast_daily: 'claude-3-5-haiku-latest',
      balanced_work: 'claude-sonnet-4-5',
      deep_reasoning: 'claude-opus-4-1',
    },
    requires_key: true,
    env_key: 'ANTHROPIC_API_KEY',
    env_base_url: 'ANTHROPIC_BASE_URL',
  },
  google: {
    id: 'google',
    label: 'Google Gemini',
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    default_model: 'gemini-2.5-flash',
    default_tier_models: {
      fast_daily: 'gemini-2.5-flash',
      balanced_work: 'gemini-2.5-pro',
      deep_reasoning: 'gemini-2.5-pro',
    },
    requires_key: true,
    env_key: 'GEMINI_API_KEY',
    env_base_url: 'GEMINI_BASE_URL',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    base_url: 'https://api.deepseek.com/v1',
    default_model: 'deepseek-chat',
    default_tier_models: {
      fast_daily: 'deepseek-chat',
      balanced_work: 'deepseek-chat',
      deep_reasoning: 'deepseek-reasoner',
    },
    requires_key: true,
    env_key: 'DEEPSEEK_API_KEY',
    env_base_url: 'DEEPSEEK_BASE_URL',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    base_url: 'https://openrouter.ai/api/v1',
    default_model: 'openrouter/auto',
    default_tier_models: {
      fast_daily: 'openai/gpt-4o-mini',
      balanced_work: 'anthropic/claude-sonnet-4-5',
      deep_reasoning: 'deepseek/deepseek-r1',
    },
    requires_key: true,
    env_key: 'OPENROUTER_API_KEY',
    env_base_url: 'OPENROUTER_BASE_URL',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (Local)',
    base_url: 'http://127.0.0.1:11434/v1',
    default_model: 'qwen2.5:7b',
    default_tier_models: {
      fast_daily: 'qwen2.5:7b',
      balanced_work: 'qwen2.5:14b',
      deep_reasoning: 'deepseek-r1:14b',
    },
    requires_key: false,
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    base_url: '',
    default_model: '',
    default_tier_models: {},
    requires_key: true,
  },
};

export interface StoredByokProvider {
  owner_ref: string;
  provider_id: ByokProviderId;
  base_url: string;
  api_key: string;
  model: string;
  tier_models_json: ByokTierModels;
  enabled: boolean;
  updated_at: string;
}

export interface ByokProviderView {
  id: ByokProviderId;
  label: string;
  base_url: string;
  model: string;
  tier_models: ByokTierModels;
  tier_models_json: ByokTierModels;
  router_chat: string | null;
  enabled: boolean;
  has_key: boolean;
  key_masked: string | null;
  requires_key: boolean;
  updated_at: string | null;
}

export type ActiveLlmSource = 'byok' | 'env' | 'ollama' | 'none';

export interface ResolvedLlmConfig extends LlmConfig {
  provider_id: ByokProviderId;
  source: Exclude<ActiveLlmSource, 'none'>;
  protocol: LlmProtocol;
}

function protocolForProvider(providerId: ByokProviderId, baseUrl: string): LlmProtocol {
  if (providerId === 'anthropic') return 'anthropic';
  if (providerId === 'google') return 'google';
  return resolveLlmProtocol({ base_url: baseUrl });
}

const ENV_FALLBACK_ORDER: readonly ByokProviderId[] = [
  'openai',
  'deepseek',
  'openrouter',
  'anthropic',
  'google',
];

export function isByokProviderId(value: string): value is ByokProviderId {
  return (BYOK_PRESET_IDS as readonly string[]).includes(value);
}

/** Mask API keys so raw secrets never leave the server (e.g. `sk-…1234`). */
export function maskApiKey(key?: string | null): string | null {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length <= 6) return `…${trimmed.slice(-2)}`;
  const prefix = trimmed.slice(0, 3);
  const suffix = trimmed.slice(-4);
  return `${prefix}…${suffix}`;
}

function validateBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'base_url must be a string.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 300) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'base_url is too long.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'base_url must be a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'base_url must use http or https.');
  }
  if (parsed.username || parsed.password) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Put credentials in api_key, not in base_url.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function normalizeTierModels(raw: unknown): ByokTierModels {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: ByokTierModels = {};
  for (const tier of ['fast_daily', 'balanced_work', 'deep_reasoning', 'router_chat'] as const) {
    const v = obj[tier];
    if (typeof v === 'string' && v.trim()) {
      out[tier] = v.trim().slice(0, 120);
    }
  }
  return out;
}

function pickModelForTier(
  tier: LlmModelTier | undefined,
  tierModels: ByokTierModels,
  model: string,
  preset: ByokPresetSpec,
): string {
  if (tier) {
    const direct = tierModels[tier]?.trim();
    if (direct) return direct;
  }
  if (model.trim()) return model.trim();
  if (tier && preset.default_tier_models[tier]) return preset.default_tier_models[tier]!;
  return preset.default_model;
}

export class ByokStore {
  private rows = new Map<string, StoredByokProvider>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];

  private key(owner: string, providerId: ByokProviderId): string {
    return `${owner}|${providerId}`;
  }

  async attach(db: AssistantDb): Promise<void> {
    await ensureByokTables(db);
    this.db = db;
    const loaded = await db.select().from(assistantByokProviders);
    for (const r of loaded) {
      if (!isByokProviderId(r.providerId)) continue;
      const tierRaw = typeof r.tierModelsJson === 'string' ? JSON.parse(r.tierModelsJson) : r.tierModelsJson;
      this.rows.set(this.key(r.ownerRef, r.providerId), {
        owner_ref: r.ownerRef,
        provider_id: r.providerId,
        base_url: r.baseUrl,
        api_key: r.apiKey,
        model: r.model,
        tier_models_json: normalizeTierModels(tierRaw),
        enabled: r.enabled === 1,
        updated_at: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
      });
    }
  }

  reset(): void {
    this.rows.clear();
    this.db = undefined;
    this.pending = [];
  }

  async settle(): Promise<void> {
    const p = this.pending;
    this.pending = [];
    await Promise.all(p);
  }

  getRaw(owner: string, providerId: ByokProviderId): StoredByokProvider | undefined {
    return this.rows.get(this.key(owner, providerId));
  }

  private toView(providerId: ByokProviderId, stored?: StoredByokProvider): ByokProviderView {
    const preset = BYOK_PRESETS[providerId];
    const tierModels = stored
      ? { ...preset.default_tier_models, ...stored.tier_models_json }
      : { ...preset.default_tier_models };
    const rawKey = stored?.api_key ?? '';
    return {
      id: providerId,
      label: preset.label,
      base_url: stored?.base_url ?? preset.base_url,
      model: stored?.model || preset.default_model,
      tier_models: tierModels,
      tier_models_json: tierModels,
      router_chat: tierModels.router_chat ?? null,
      enabled: stored?.enabled ?? false,
      has_key: rawKey.trim().length > 0,
      key_masked: maskApiKey(rawKey),
      requires_key: preset.requires_key,
      updated_at: stored?.updated_at ?? null,
    };
  }

  list(owner: string): ByokProviderView[] {
    return BYOK_PRESET_IDS.map((id) => this.toView(id, this.getRaw(owner, id)));
  }

  get(owner: string, providerId: ByokProviderId): ByokProviderView {
    return this.toView(providerId, this.getRaw(owner, providerId));
  }

  upsert(owner: string, providerId: string, input: Record<string, unknown>): ByokProviderView {
    if (!isByokProviderId(providerId)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown BYOK provider preset: ${providerId}`);
    }
    const preset = BYOK_PRESETS[providerId];
    const existing = this.getRaw(owner, providerId);

    const baseUrl =
      'base_url' in input
        ? validateBaseUrl(input.base_url)
        : (existing?.base_url ?? preset.base_url);

    let apiKey = existing?.api_key ?? '';
    if ('api_key' in input) {
      if (input.api_key === null || input.api_key === '') {
        apiKey = '';
      } else if (typeof input.api_key === 'string') {
        const t = input.api_key.trim();
        if (t.length > 512) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'api_key is too long.');
        }
        apiKey = t;
      } else {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'api_key must be a string or null.');
      }
    }

    let model = existing?.model ?? preset.default_model;
    if ('model' in input) {
      if (typeof input.model !== 'string') {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'model must be a string.');
      }
      model = input.model.trim().slice(0, 120);
    }

    const tierInput = 'tier_models_json' in input ? input.tier_models_json : input.tier_models;
    const tierModels =
      tierInput !== undefined
        ? normalizeTierModels(tierInput)
        : { ...(existing?.tier_models_json ?? preset.default_tier_models) };
    if ('router_chat' in input) {
      if (input.router_chat === null || input.router_chat === '') {
        delete tierModels.router_chat;
      } else if (typeof input.router_chat === 'string') {
        const trimmedRouter = input.router_chat.trim().slice(0, 120);
        if (trimmedRouter) tierModels.router_chat = trimmedRouter;
        else delete tierModels.router_chat;
      } else {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'router_chat must be a string or null.');
      }
    }

    let enabled = existing?.enabled ?? false;
    if ('enabled' in input) {
      if (typeof input.enabled !== 'boolean') {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'enabled must be a boolean.');
      }
      enabled = input.enabled;
    }

    const nowDate = new Date();
    const record: StoredByokProvider = {
      owner_ref: owner,
      provider_id: providerId,
      base_url: baseUrl,
      api_key: apiKey,
      model,
      tier_models_json: tierModels,
      enabled,
      updated_at: nowDate.toISOString(),
    };

    this.rows.set(this.key(owner, providerId), record);

    if (this.db) {
      this.pending.push(
        this.db
          .insert(assistantByokProviders)
          .values({
            ownerRef: owner,
            providerId,
            baseUrl: record.base_url,
            apiKey: record.api_key,
            model: record.model,
            tierModelsJson: record.tier_models_json,
            enabled: record.enabled ? 1 : 0,
            updatedAt: nowDate,
          })
          .onConflictDoUpdate({
            target: [assistantByokProviders.ownerRef, assistantByokProviders.providerId],
            set: {
              baseUrl: sql`excluded.base_url`,
              apiKey: sql`excluded.api_key`,
              model: sql`excluded.model`,
              tierModelsJson: sql`excluded.tier_models_json`,
              enabled: sql`excluded.enabled`,
              updatedAt: sql`excluded.updated_at`,
            },
          }),
      );
    }

    return this.toView(providerId, record);
  }

  /** Resolve a single provider's concrete LlmConfig for live connection testing. */
  resolveProviderForTest(
    owner: string,
    providerId: ByokProviderId,
    tier?: LlmModelTier,
  ): LlmConfig | null {
    const preset = BYOK_PRESETS[providerId];
    const stored = this.getRaw(owner, providerId);
    const baseUrl = stored?.base_url || (preset.env_base_url ? process.env[preset.env_base_url]?.trim() : undefined) || preset.base_url;
    const rawKey =
      stored?.api_key?.trim() ||
      (preset.env_key ? process.env[preset.env_key]?.trim() : undefined) ||
      (providerId === 'ollama' ? 'ollama' : '');
    const model = pickModelForTier(tier, stored?.tier_models_json ?? {}, stored?.model ?? '', preset);
    if (!baseUrl || !model || (preset.requires_key && !rawKey)) return null;
    return {
      base_url: baseUrl,
      api_key: rawKey || 'ollama',
      model,
      protocol: protocolForProvider(providerId, baseUrl),
    };
  }
}

export const byokStore = new ByokStore();

export async function attachByokDb(db: AssistantDb): Promise<void> {
  await byokStore.attach(db);
}

/**
 * Resolution chain:
 * 1) Owner's saved enabled BYOK provider
 * 2) Host env vars (OPENAI_API_KEY, DEEPSEEK_API_KEY, OPENROUTER_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY)
 * 3) Live local Ollama probe (http://127.0.0.1:11434/v1)
 */
export async function resolveActiveLlmConfig(
  owner: string,
  tier?: LlmModelTier,
  opts: {
    store?: ByokStore;
    env?: NodeJS.ProcessEnv;
    ollamaFetch?: typeof fetch;
    skipOllamaProbe?: boolean;
  } = {},
): Promise<ResolvedLlmConfig | null> {
  const store = opts.store ?? byokStore;
  const envMap = opts.env ?? process.env;

  // 1) Owner's saved enabled BYOK providers (most recently updated first)
  const enabledSaved = BYOK_PRESET_IDS
    .map((id) => store.getRaw(owner, id))
    .filter((r): r is StoredByokProvider => Boolean(r && r.enabled))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  for (const row of enabledSaved) {
    const preset = BYOK_PRESETS[row.provider_id];
    const baseUrl = row.base_url || preset.base_url;
    const apiKey = row.api_key.trim() || (row.provider_id === 'ollama' ? 'ollama' : '');
    const model = pickModelForTier(tier, row.tier_models_json, row.model, preset);
    if (!baseUrl || !model) continue;
    if (preset.requires_key && !apiKey) continue;
    return {
      provider_id: row.provider_id,
      source: 'byok',
      base_url: baseUrl,
      api_key: apiKey || 'ollama',
      model,
      protocol: protocolForProvider(row.provider_id, baseUrl),
    };
  }

  // 2) Host environment variables
  for (const id of ENV_FALLBACK_ORDER) {
    const preset = BYOK_PRESETS[id];
    const envKey = preset.env_key ? envMap[preset.env_key]?.trim() : undefined;
    if (!envKey) continue;
    const baseUrl = (preset.env_base_url ? envMap[preset.env_base_url]?.trim() : undefined) || preset.base_url;
    const model = pickModelForTier(tier, {}, '', preset);
    return {
      provider_id: id,
      source: 'env',
      base_url: baseUrl,
      api_key: envKey,
      model,
      protocol: protocolForProvider(id, baseUrl),
    };
  }

  // 3) Live local Ollama probe (http://127.0.0.1:11434/v1)
  if (opts.skipOllamaProbe || envMap.LARES_SKIP_OLLAMA_PROBE === '1') {
    return null;
  }
  const ollamaHost = envMap.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434';
  const probe = await probeLocalOllama(ollamaHost, opts.ollamaFetch ?? fetch, 800);
  if (probe.state === 'ready') {
    const preset = BYOK_PRESETS.ollama;
    const normalizedHost = ollamaHost.replace(/\/+$/, '');
    const baseUrl = normalizedHost.endsWith('/v1') ? normalizedHost : `${normalizedHost}/v1`;
    const model = pickModelForTier(tier, {}, '', preset);
    return {
      provider_id: 'ollama',
      source: 'ollama',
      base_url: baseUrl,
      api_key: 'ollama',
      model,
      protocol: 'openai',
    };
  }

  return null;
}

/**
 * Resolve the model config used for conversational alignment / management chat.
 * Priority: configured `router_chat` -> local `ollama` fast model -> `fast_daily` -> default BYOK config.
 */
export async function resolveRouterLlmConfig(
  owner: string,
  opts: {
    store?: ByokStore;
    env?: NodeJS.ProcessEnv;
    ollamaFetch?: typeof fetch;
    skipOllamaProbe?: boolean;
  } = {},
): Promise<ResolvedLlmConfig | null> {
  const store = opts.store ?? byokStore;
  const envMap = opts.env ?? process.env;

  const enabledSaved = BYOK_PRESET_IDS
    .map((id) => store.getRaw(owner, id))
    .filter((r): r is StoredByokProvider => Boolean(r && r.enabled))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  // 1) Explicit `router_chat` configured on any enabled BYOK provider
  for (const row of enabledSaved) {
    const routerModel = row.tier_models_json.router_chat?.trim();
    if (!routerModel) continue;
    const preset = BYOK_PRESETS[row.provider_id];
    const baseUrl = row.base_url || preset.base_url;
    const apiKey = row.api_key.trim() || (row.provider_id === 'ollama' ? 'ollama' : '');
    if (!baseUrl) continue;
    if (preset.requires_key && !apiKey) continue;
    return {
      provider_id: row.provider_id,
      source: 'byok',
      base_url: baseUrl,
      api_key: apiKey || 'ollama',
      model: routerModel,
      protocol: protocolForProvider(row.provider_id, baseUrl),
    };
  }

  // 2) Local Ollama fast model (saved enabled ollama OR live local probe)
  const savedOllama = store.getRaw(owner, 'ollama');
  if (savedOllama?.enabled) {
    const preset = BYOK_PRESETS.ollama;
    const baseUrl = savedOllama.base_url || preset.base_url;
    const model = pickModelForTier('fast_daily', savedOllama.tier_models_json, savedOllama.model, preset);
    if (baseUrl && model) {
      return {
        provider_id: 'ollama',
        source: 'byok',
        base_url: baseUrl,
        api_key: savedOllama.api_key.trim() || 'ollama',
        model,
        protocol: 'openai',
      };
    }
  }
  const shouldSkipOllamaProbe =
    opts.skipOllamaProbe === true ||
    (opts.skipOllamaProbe === undefined && envMap.LARES_SKIP_OLLAMA_PROBE === '1');
  if (!shouldSkipOllamaProbe) {
    const ollamaHost = envMap.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434';
    const probe = await probeLocalOllama(ollamaHost, opts.ollamaFetch ?? fetch, 800);
    if (probe.state === 'ready') {
      const preset = BYOK_PRESETS.ollama;
      const normalizedHost = ollamaHost.replace(/\/+$/, '');
      const baseUrl = normalizedHost.endsWith('/v1') ? normalizedHost : `${normalizedHost}/v1`;
      const model = pickModelForTier('fast_daily', {}, '', preset);
      return {
        provider_id: 'ollama',
        source: 'ollama',
        base_url: baseUrl,
        api_key: 'ollama',
        model,
        protocol: 'openai',
      };
    }
  }

  // 3) `fast_daily` -> default BYOK config -> env fallback
  return resolveActiveLlmConfig(owner, 'fast_daily', {
    ...opts,
    skipOllamaProbe: true,
  });
}
