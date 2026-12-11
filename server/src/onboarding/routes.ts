import { extensionDisabledResponse, resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { createAigoraMediaGatewayAdapter, type MediaJobRecord } from '../media/index.js';
import { probeLocalOllama } from '../runtime/drivers.js';
import { diagnoseLocalHub, probeLocalHerdr, type LocalHerdrProbe, type LocalHubDiagnosis } from '../runtime/herdr-workspace.js';
import { byokStore, maskApiKey } from '../steward/byok-store.js';
import { stewardFor } from '../steward/service.js';

/**
 * Wire-compatible mirror of `@pa/contracts` `aigora-onboarding.ts`.
 * `server` does not depend on `@pa/contracts`; shapes here MUST stay 1:1 wire-compatible.
 */
export type AigoraAuthMode = 'api_key' | 'oauth2_pkce';
export type AigoraMediaModality = 'llm' | 'vision' | 'image' | 'video' | 'audio_tts' | 'audio_stt';
export type OnboardingCliRuntimeId = 'claude' | 'codex' | 'opencode' | 'gemini' | 'dsh' | 'ollama';
export type OnboardingUsageMode = 'simple' | 'power';
export type OnboardingProviderKind = 'aigora' | 'local_cli' | 'local_herdr' | 'byok' | 'ollama';

export interface AigoraOAuthStatus {
  connected: boolean;
  auth_mode: AigoraAuthMode | null;
  base_url: string;
  oauth_configured: boolean;
  key_hint: string | null;
  expires_at?: string;
  scopes?: string[];
}

export interface AigoraOAuthStartResult {
  authorize_url: string;
  state: string;
  code_challenge: string;
  code_challenge_method: 'S256';
  scopes: string[];
  expires_at: string;
}

export interface AigoraMediaModel {
  id: string;
  display_name: string;
  modality: AigoraMediaModality;
  provider: string;
  capabilities: string[];
  context_window?: number;
  unit_label?: string;
  recommended?: boolean;
  description?: string;
}

export interface AigoraMediaCatalog {
  schema: 'aigora.media_catalog.v1';
  base_url: string;
  models: AigoraMediaModel[];
  updated_at: string;
}

export interface OnboardingCliRuntimeProbe {
  id: OnboardingCliRuntimeId;
  display_name: string;
  installed: boolean;
  ready: boolean;
  binary_path?: string | null;
  version?: string | null;
  detail: string;
}

export interface OnboardingProbeSnapshot {
  schema: 'assistant.onboarding_probes.v1';
  probed_at: string;
  cli_runtimes: OnboardingCliRuntimeProbe[];
  herdr: LocalHerdrProbe;
  local_hub: LocalHubDiagnosis;
  aigora: AigoraOAuthStatus;
  byok_configured: boolean;
  recommended_provider?: OnboardingProviderKind;
}

export interface OnboardingApplyInput {
  usage_mode: OnboardingUsageMode;
  show_herdr_layer: boolean;
  provider_kind: OnboardingProviderKind;
  base_url?: string;
  api_key?: string;
  default_model?: string;
  default_runtime_ref?: string;
  reuse_local_herdr?: boolean;
}

export interface OnboardingApplyResult {
  schema: 'assistant.onboarding_apply.v1';
  applied: boolean;
  usage_mode: OnboardingUsageMode;
  show_herdr_layer: boolean;
  provider_kind: OnboardingProviderKind;
  default_runtime_ref: string | null;
  default_model: string | null;
  reuse_local_herdr: boolean;
  aigora: AigoraOAuthStatus;
  applied_at: string;
}

const VALID_MODALITIES = new Set<string>(['llm', 'vision', 'image', 'video', 'audio_tts', 'audio_stt']);
const VALID_USAGE_MODES = new Set<string>(['simple', 'power']);
const VALID_PROVIDER_KINDS = new Set<string>(['aigora', 'local_cli', 'local_herdr', 'byok', 'ollama']);

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

const DEFAULT_AIGORA_BASE_URL = 'https://api.aigora.ai/v1';
const DEFAULT_AIGORA_MODEL = 'aigora/claude-sonnet-4-5';
const DEFAULT_OAUTH_SCOPES = ['openid', 'profile', 'models:read', 'inference:invoke'];
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export const AIGORA_MEDIA_MODELS: readonly AigoraMediaModel[] = [
  {
    id: 'aigora/claude-sonnet-4-5',
    display_name: 'Claude Sonnet 4.5',
    modality: 'llm',
    provider: 'aigora',
    capabilities: ['chat', 'tools', 'streaming', 'reasoning'],
    context_window: 200_000,
    unit_label: '1M tokens',
    recommended: true,
    description: '日常协作、代码与复杂工具调用主力模型',
  },
  {
    id: 'aigora/gpt-4o-mini',
    display_name: 'GPT-4o Mini',
    modality: 'llm',
    provider: 'aigora',
    capabilities: ['chat', 'tools', 'streaming'],
    context_window: 128_000,
    unit_label: '1M tokens',
    recommended: false,
    description: '轻量快速路由与摘要模型',
  },
  {
    id: 'aigora/gemini-2.5-pro-vision',
    display_name: 'Gemini 2.5 Pro Vision',
    modality: 'vision',
    provider: 'aigora',
    capabilities: ['vision', 'ocr', 'document_qa', 'multimodal'],
    context_window: 1_000_000,
    unit_label: '1M tokens',
    recommended: true,
    description: '多图对比、截图审阅与长文档视觉理解',
  },
  {
    id: 'aigora/flux-pro-1.1',
    display_name: 'FLUX Pro 1.1',
    modality: 'image',
    provider: 'aigora',
    capabilities: ['text_to_image', 'high_res'],
    unit_label: 'image',
    recommended: true,
    description: '高保真概念图与营销视觉生成',
  },
  {
    id: 'aigora/veo-2',
    display_name: 'Veo 2',
    modality: 'video',
    provider: 'aigora',
    capabilities: ['text_to_video', 'image_to_video'],
    unit_label: 'second',
    recommended: true,
    description: '分镜视频与动态短片生成',
  },
  {
    id: 'aigora/gpt-4o-mini-tts',
    display_name: 'GPT-4o Mini TTS',
    modality: 'audio_tts',
    provider: 'aigora',
    capabilities: ['tts', 'streaming_audio'],
    unit_label: '1K chars',
    recommended: true,
    description: '自然人声播报与实时语音合成',
  },
  {
    id: 'aigora/whisper-large-v3',
    display_name: 'Whisper Large v3',
    modality: 'audio_stt',
    provider: 'aigora',
    capabilities: ['stt', 'multilingual', 'timestamps'],
    unit_label: 'minute',
    recommended: true,
    description: '高精度多语种语音转写与字幕提取',
  },
];

type StoredOnboardingState = {
  usage_mode: OnboardingUsageMode;
  show_herdr_layer: boolean;
  provider_kind: OnboardingProviderKind;
  default_runtime_ref: string | null;
  default_model: string | null;
  reuse_local_herdr: boolean;
  aigora_base_url?: string;
  aigora_key_hint?: string | null;
  aigora_auth_mode?: AigoraAuthMode | null;
  aigora_connected?: boolean;
  aigora_access_token?: string;
  aigora_expires_at?: string;
  applied_at: string;
};

type AigoraMediaMode = 'image' | 'video_t2v' | 'video_i2v' | 'audio_tts' | 'audio_sfx';
const VALID_AIGORA_MEDIA_MODES = new Set<string>(['image', 'video_t2v', 'video_i2v', 'audio_tts', 'audio_sfx']);

type StoredAigoraMediaJob = {
  job_id: string;
  owner: string;
  mode: AigoraMediaMode;
  prompt: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  outputs: Array<{ url: string; mime?: string; artifact_ref?: string }>;
  upstream_op_ref?: string;
  record: MediaJobRecord;
  created_at: string;
  updated_at: string;
};

const onboardingStateByOwner = new Map<string, StoredOnboardingState>();
const pendingOAuthStates = new Map<string, { owner: string; codeVerifier: string; expiresAt: number }>();
const aigoraMediaJobs = new Map<string, StoredAigoraMediaJob>();

export function resetOnboardingStateForTests(): void {
  onboardingStateByOwner.clear();
  pendingOAuthStates.clear();
  aigoraMediaJobs.clear();
}

export function getOnboardingState(owner: string): StoredOnboardingState | undefined {
  return onboardingStateByOwner.get(owner);
}

function parseOnboardingApplyInput(raw: unknown): OnboardingApplyInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', '引导配置参数必须是 JSON 对象。');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.usage_mode !== 'string' || !VALID_USAGE_MODES.has(obj.usage_mode)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'usage_mode 必须是 simple 或 power。');
  }
  if (typeof obj.show_herdr_layer !== 'boolean') {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'show_herdr_layer 必须是布尔值。');
  }
  if (typeof obj.provider_kind !== 'string' || !VALID_PROVIDER_KINDS.has(obj.provider_kind)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'provider_kind 不受支持。');
  }
  let baseUrl: string | undefined;
  if (obj.base_url !== undefined) {
    if (typeof obj.base_url !== 'string' || !obj.base_url.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'base_url 必须是非空 URL 字符串。');
    }
    try {
      const parsed = new URL(obj.base_url.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('bad protocol');
      }
      if (parsed.username || parsed.password) {
        throw new Error('credentials in url');
      }
      baseUrl = parsed.toString().replace(/\/+$/, '');
    } catch {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'base_url 必须是合法的 http/https 地址，且不得包含凭据。');
    }
  }
  let apiKey: string | undefined;
  if (obj.api_key !== undefined) {
    if (typeof obj.api_key !== 'string' || !obj.api_key.trim() || obj.api_key.trim().length > 512) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'api_key 必须为 1-512 字符的非空字符串。');
    }
    apiKey = obj.api_key.trim();
  }
  let defaultModel: string | undefined;
  if (obj.default_model !== undefined) {
    if (typeof obj.default_model !== 'string' || !obj.default_model.trim() || obj.default_model.trim().length > 160) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'default_model 格式无效。');
    }
    defaultModel = obj.default_model.trim();
  }
  let defaultRuntimeRef: string | undefined;
  if (obj.default_runtime_ref !== undefined) {
    if (typeof obj.default_runtime_ref !== 'string' || !obj.default_runtime_ref.trim() || obj.default_runtime_ref.trim().length > 120) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'default_runtime_ref 格式无效。');
    }
    defaultRuntimeRef = obj.default_runtime_ref.trim();
  }
  let reuseLocalHerdr: boolean | undefined;
  if (obj.reuse_local_herdr !== undefined) {
    if (typeof obj.reuse_local_herdr !== 'boolean') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'reuse_local_herdr 必须是布尔值。');
    }
    reuseLocalHerdr = obj.reuse_local_herdr;
  }

  return {
    usage_mode: obj.usage_mode as OnboardingUsageMode,
    show_herdr_layer: obj.show_herdr_layer,
    provider_kind: obj.provider_kind as OnboardingProviderKind,
    ...(baseUrl ? { base_url: baseUrl } : {}),
    ...(apiKey ? { api_key: apiKey } : {}),
    ...(defaultModel ? { default_model: defaultModel } : {}),
    ...(defaultRuntimeRef ? { default_runtime_ref: defaultRuntimeRef } : {}),
    ...(reuseLocalHerdr !== undefined ? { reuse_local_herdr: reuseLocalHerdr } : {}),
  };
}

const CLI_PROBE_SPECS: ReadonlyArray<{
  id: OnboardingCliRuntimeId;
  display_name: string;
  bin: string;
}> = [
  { id: 'claude', display_name: 'Claude Code', bin: 'claude' },
  { id: 'codex', display_name: 'Codex CLI', bin: 'codex' },
  { id: 'opencode', display_name: 'OpenCode', bin: 'opencode' },
  { id: 'gemini', display_name: 'Gemini CLI', bin: 'gemini' },
  { id: 'dsh', display_name: 'dsh', bin: 'dsh' },
  { id: 'ollama', display_name: 'Ollama', bin: 'ollama' },
];

export async function probeCliRuntimes(opts: {
  which?: (cmd: string) => string | null;
  skipOllamaProbe?: boolean;
} = {}): Promise<OnboardingCliRuntimeProbe[]> {
  const which = opts.which ?? ((cmd: string) => Bun.which(cmd));
  const skipOllama = opts.skipOllamaProbe ?? process.env.LARES_SKIP_OLLAMA_PROBE === '1';

  const results: OnboardingCliRuntimeProbe[] = [];
  for (const spec of CLI_PROBE_SPECS) {
    const binPath = which(spec.bin);
    const installed = Boolean(binPath);
    if (spec.id === 'ollama') {
      if (skipOllama) {
        results.push({
          id: spec.id,
          display_name: spec.display_name,
          installed,
          ready: false,
          binary_path: binPath,
          version: null,
          detail: installed ? '已安装本机 ollama（已跳过服务探活）' : '未安装 ollama',
        });
      } else {
        const ollamaProbe = await probeLocalOllama(undefined, fetch, 1000);
        results.push({
          id: spec.id,
          display_name: spec.display_name,
          installed: installed || ollamaProbe.state === 'ready',
          ready: ollamaProbe.state === 'ready',
          binary_path: binPath,
          version: null,
          detail: ollamaProbe.detail,
        });
      }
      continue;
    }

    results.push({
      id: spec.id,
      display_name: spec.display_name,
      installed,
      ready: installed,
      binary_path: binPath,
      version: null,
      detail: installed ? `已发现本机 ${spec.display_name}（${binPath}）` : `未检测到 ${spec.bin} 命令`,
    });
  }
  return results;
}

function readOAuthEnvConfig(): {
  configured: boolean;
  clientId?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  redirectUri?: string;
  scopes: string[];
} {
  const clientId = process.env.AIGORA_OAUTH_CLIENT_ID?.trim();
  const authorizeUrl = process.env.AIGORA_OAUTH_AUTHORIZE_URL?.trim();
  const tokenUrl = process.env.AIGORA_OAUTH_TOKEN_URL?.trim();
  const redirectUri = process.env.AIGORA_OAUTH_REDIRECT_URI?.trim() || 'http://127.0.0.1:4173/auth/aigora/callback';
  const scopesRaw = process.env.AIGORA_OAUTH_SCOPES?.trim();
  const scopes = scopesRaw
    ? scopesRaw
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [...DEFAULT_OAUTH_SCOPES];

  if (!clientId || !authorizeUrl) {
    return { configured: false, scopes };
  }
  try {
    const parsed = new URL(authorizeUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { configured: false, scopes };
    }
    if (tokenUrl) {
      const parsedToken = new URL(tokenUrl);
      if (parsedToken.protocol !== 'http:' && parsedToken.protocol !== 'https:') {
        return { configured: false, scopes };
      }
    }
  } catch {
    return { configured: false, scopes };
  }
  return { configured: true, clientId, authorizeUrl, ...(tokenUrl ? { tokenUrl } : {}), redirectUri, scopes };
}

function resolveAigoraCredentials(
  owner: string,
  _control: ControlPlane,
): { baseUrl: string; token: string } | null {
  const stored = onboardingStateByOwner.get(owner);
  const envBase = (process.env.AIGORA_BASE_URL ?? process.env.LARES_AIGORA_BASE_URL ?? '').trim() || DEFAULT_AIGORA_BASE_URL;
  const baseUrl = (stored?.aigora_base_url || envBase).replace(/\/+$/, '');

  if (stored?.aigora_access_token?.trim()) {
    const expired = stored.aigora_expires_at ? Date.parse(stored.aigora_expires_at) <= Date.now() : false;
    if (!expired) {
      return { baseUrl, token: stored.aigora_access_token.trim() };
    }
  }

  const byokCustom = byokStore.resolveProviderForTest(owner, 'custom');
  if (byokCustom && byokCustom.api_key && byokCustom.api_key !== 'ollama' && /aigora/i.test(byokCustom.base_url)) {
    return { baseUrl: byokCustom.base_url.replace(/\/+$/, ''), token: byokCustom.api_key.trim() };
  }

  const envKey = (process.env.AIGORA_API_KEY ?? process.env.LARES_AIGORA_API_KEY ?? '').trim();
  if (envKey) {
    return { baseUrl, token: envKey };
  }
  return null;
}

function mimeForAigoraMode(mode: AigoraMediaMode): string {
  if (mode === 'image') return 'image/png';
  if (mode === 'video_t2v' || mode === 'video_i2v') return 'video/mp4';
  return 'audio/mpeg';
}

function defaultModelForAigoraMode(mode: AigoraMediaMode): string {
  if (mode === 'image') return 'aigora/flux-pro-1.1';
  if (mode === 'video_t2v' || mode === 'video_i2v') return 'aigora/veo-2';
  return 'aigora/gpt-4o-mini-tts';
}

export function getAigoraAuthStatus(owner: string, control: ControlPlane): AigoraOAuthStatus {
  const oauth = readOAuthEnvConfig();
  const stored = onboardingStateByOwner.get(owner);
  const envKey = process.env.AIGORA_API_KEY?.trim() || '';
  const envBase = process.env.AIGORA_BASE_URL?.trim() || DEFAULT_AIGORA_BASE_URL;
  const stewardSettings = stewardFor(control).settings(owner);
  const stewardIsAigora = /aigora/i.test(stewardSettings.base_url) && stewardSettings.api_key_set;

  if (stored?.aigora_connected) {
    return {
      connected: true,
      auth_mode: stored.aigora_auth_mode ?? 'api_key',
      base_url: stored.aigora_base_url || envBase,
      oauth_configured: oauth.configured,
      key_hint: stored.aigora_key_hint ?? null,
      ...(oauth.configured ? { scopes: oauth.scopes } : {}),
    };
  }

  if (stewardIsAigora) {
    return {
      connected: true,
      auth_mode: 'api_key',
      base_url: stewardSettings.base_url,
      oauth_configured: oauth.configured,
      key_hint: stewardSettings.api_key_hint ?? null,
      ...(oauth.configured ? { scopes: oauth.scopes } : {}),
    };
  }

  if (envKey) {
    return {
      connected: true,
      auth_mode: 'api_key',
      base_url: envBase,
      oauth_configured: oauth.configured,
      key_hint: maskApiKey(envKey),
      ...(oauth.configured ? { scopes: oauth.scopes } : {}),
    };
  }

  return {
    connected: false,
    auth_mode: null,
    base_url: stored?.aigora_base_url || envBase,
    oauth_configured: oauth.configured,
    key_hint: null,
    ...(oauth.configured ? { scopes: oauth.scopes } : {}),
  };
}

function isByokConfiguredForOwner(owner: string, control: ControlPlane, aigoraConnected: boolean): boolean {
  if (aigoraConnected) return true;
  const providers = byokStore.list(owner);
  if (providers.some((p) => p.enabled && (!p.requires_key || p.has_key))) return true;
  const steward = stewardFor(control).settings(owner);
  return steward.ready && steward.api_key_set;
}

function createPkceStartResult(
  owner: string,
  cfg: { clientId: string; authorizeUrl: string; redirectUri: string; scopes: string[] },
): AigoraOAuthStartResult {
  const state = randomBytes(16).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const expiresAt = Date.now() + OAUTH_STATE_TTL_MS;

  pendingOAuthStates.set(state, { owner, codeVerifier, expiresAt });
  if (pendingOAuthStates.size > 256) {
    const oldestKey = pendingOAuthStates.keys().next().value;
    if (oldestKey) pendingOAuthStates.delete(oldestKey);
  }

  const target = new URL(cfg.authorizeUrl);
  target.searchParams.set('response_type', 'code');
  target.searchParams.set('client_id', cfg.clientId);
  target.searchParams.set('redirect_uri', cfg.redirectUri);
  target.searchParams.set('scope', cfg.scopes.join(' '));
  target.searchParams.set('state', state);
  target.searchParams.set('code_challenge', codeChallenge);
  target.searchParams.set('code_challenge_method', 'S256');

  return {
    authorize_url: target.toString(),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    scopes: cfg.scopes,
    expires_at: new Date(expiresAt).toISOString(),
  };
}

/**
 * Onboarding 与 Aigora 原生网关路由：
 * - GET  /v1/onboarding/probes
 * - POST /v1/onboarding/apply
 * - GET  /v1/aigora/auth/status
 * - POST /v1/aigora/auth/oauth/start
 * - GET  /v1/aigora/models
 */
export async function dispatchOnboardingRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (!p.startsWith('/v1/onboarding/') && !p.startsWith('/v1/aigora/')) return undefined;
  const m = request.method;
  if (m === 'OPTIONS') return undefined;
  if (p.startsWith('/v1/aigora/media/') && !resolveExtensionFlagsFromEnv().vertical_media) {
    const response = extensionDisabledResponse('vertical_media');
    response.headers.set('access-control-allow-origin', '*');
    return response;
  }

  if (m === 'GET' && p === '/v1/onboarding/probes') {
    const [cliRuntimes, herdr, localHub] = await Promise.all([
      probeCliRuntimes(),
      Promise.resolve(probeLocalHerdr()),
      Promise.resolve(diagnoseLocalHub()),
    ]);
    const aigora = getAigoraAuthStatus(owner, control);
    const byokConfigured = isByokConfiguredForOwner(owner, control, aigora.connected);

    const recommended: OnboardingProviderKind = aigora.connected
      ? 'aigora'
      : herdr.available
        ? 'local_herdr'
        : cliRuntimes.some((c) => c.id !== 'ollama' && c.ready)
          ? 'local_cli'
          : cliRuntimes.some((c) => c.id === 'ollama' && c.ready)
            ? 'ollama'
            : 'aigora';

    const snapshot: OnboardingProbeSnapshot = {
      schema: 'assistant.onboarding_probes.v1',
      probed_at: new Date().toISOString(),
      cli_runtimes: cliRuntimes,
      herdr,
      local_hub: localHub,
      aigora,
      byok_configured: byokConfigured,
      recommended_provider: recommended,
    };
    return json(snapshot);
  }

  if (m === 'POST' && p === '/v1/onboarding/apply') {
    const locked = control.store.deviceLocked.get(owner) ?? false;
    if (locked) {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        '设备处于锁屏保护态，请先解锁后再保存引导配置。',
        false,
        'unlock_device',
      );
    }
    control.assertWritable();

    const rawBody: unknown = await request.json().catch(() => null);
    const input = parseOnboardingApplyInput(rawBody);
    const prev = onboardingStateByOwner.get(owner);
    const appliedAt = new Date().toISOString();

    let defaultRuntimeRef =
      input.default_runtime_ref ??
      (input.provider_kind === 'local_herdr'
        ? 'rt_herdr_core'
        : input.provider_kind === 'local_cli'
          ? 'rt_claude_code'
          : 'rt_pa_native');
    let defaultModel = input.default_model ?? null;
    const reuseLocalHerdr = input.reuse_local_herdr ?? input.provider_kind === 'local_herdr';

    let aigoraBaseUrl = prev?.aigora_base_url ?? (process.env.AIGORA_BASE_URL?.trim() || DEFAULT_AIGORA_BASE_URL);
    let aigoraKeyHint = prev?.aigora_key_hint ?? null;
    let aigoraAuthMode = prev?.aigora_auth_mode ?? null;
    let aigoraConnected = prev?.aigora_connected ?? false;

    if (input.provider_kind === 'aigora') {
      aigoraBaseUrl = (input.base_url ?? aigoraBaseUrl).replace(/\/+$/, '');
      defaultModel = input.default_model ?? DEFAULT_AIGORA_MODEL;
      const key = input.api_key?.trim();
      byokStore.upsert(owner, 'custom', {
        base_url: aigoraBaseUrl,
        ...(key ? { api_key: key } : {}),
        model: defaultModel,
        enabled: true,
      });
      await byokStore.settle();

      const svc = stewardFor(control);
      const currentStewardRev = svc.settings(owner).revision;
      svc.updateSettings(
        owner,
        {
          enabled: true,
          base_url: aigoraBaseUrl,
          model: defaultModel,
          ...(key ? { api_key: key } : {}),
        },
        currentStewardRev,
      );
      await svc.store.settle();

      if (key) {
        aigoraConnected = true;
        aigoraAuthMode = 'api_key';
        aigoraKeyHint = maskApiKey(key);
      } else if (process.env.AIGORA_API_KEY?.trim()) {
        aigoraConnected = true;
        aigoraAuthMode = 'api_key';
        aigoraKeyHint = maskApiKey(process.env.AIGORA_API_KEY);
      }
    } else if (input.provider_kind === 'byok') {
      const model = input.default_model ?? 'gpt-4o-mini';
      defaultModel = model;
      byokStore.upsert(owner, 'custom', {
        ...(input.base_url ? { base_url: input.base_url } : {}),
        ...(input.api_key ? { api_key: input.api_key } : {}),
        model,
        enabled: true,
      });
      await byokStore.settle();
    } else if (input.provider_kind === 'ollama') {
      const model = input.default_model ?? 'qwen2.5:7b';
      defaultModel = model;
      byokStore.upsert(owner, 'ollama', {
        ...(input.base_url ? { base_url: input.base_url } : {}),
        model,
        enabled: true,
      });
      await byokStore.settle();
    } else if (input.provider_kind === 'local_herdr') {
      defaultRuntimeRef = input.default_runtime_ref ?? 'rt_herdr_core';
    }

    onboardingStateByOwner.set(owner, {
      usage_mode: input.usage_mode,
      show_herdr_layer: input.show_herdr_layer,
      provider_kind: input.provider_kind,
      default_runtime_ref: defaultRuntimeRef,
      default_model: defaultModel,
      reuse_local_herdr: reuseLocalHerdr,
      aigora_base_url: aigoraBaseUrl,
      aigora_key_hint: aigoraKeyHint,
      aigora_auth_mode: aigoraAuthMode,
      aigora_connected: aigoraConnected,
      applied_at: appliedAt,
    });

    const result: OnboardingApplyResult = {
      schema: 'assistant.onboarding_apply.v1',
      applied: true,
      usage_mode: input.usage_mode,
      show_herdr_layer: input.show_herdr_layer,
      provider_kind: input.provider_kind,
      default_runtime_ref: defaultRuntimeRef,
      default_model: defaultModel,
      reuse_local_herdr: reuseLocalHerdr,
      aigora: getAigoraAuthStatus(owner, control),
      applied_at: appliedAt,
    };
    return json(result);
  }

  if (m === 'GET' && p === '/v1/aigora/auth/status') {
    return json(getAigoraAuthStatus(owner, control));
  }

  if (m === 'POST' && p === '/v1/aigora/auth/oauth/start') {
    const oauth = readOAuthEnvConfig();
    if (!oauth.configured || !oauth.clientId || !oauth.authorizeUrl || !oauth.redirectUri) {
      return json(
        {
          code: 'oauth_not_configured',
          message: '当前控制面未配置 Aigora OAuth 凭据（缺少 AIGORA_OAUTH_CLIENT_ID 或 AIGORA_OAUTH_AUTHORIZE_URL），请先使用 API Key 接入。',
          fallback: 'api_key',
        },
        501,
      );
    }
    const startResult = createPkceStartResult(owner, {
      clientId: oauth.clientId,
      authorizeUrl: oauth.authorizeUrl,
      redirectUri: oauth.redirectUri,
      scopes: oauth.scopes,
    });
    return json(startResult);
  }

  if (m === 'POST' && p === '/v1/aigora/auth/oauth/callback') {
    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const code = typeof rawBody?.code === 'string' ? rawBody.code.trim() : '';
    const state = typeof rawBody?.state === 'string' ? rawBody.state.trim() : '';
    if (!code || !state) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'code 和 state 为必填参数。');
    }
    const pending = pendingOAuthStates.get(state);
    if (!pending || pending.owner !== owner || Date.now() > pending.expiresAt) {
      pendingOAuthStates.delete(state);
      throw new ControlPlaneApiError(400, 'invalid_argument', 'OAuth state 无效或已过期，请重新发起授权。');
    }
    const oauth = readOAuthEnvConfig();
    if (!oauth.configured || !oauth.clientId || !oauth.redirectUri || !oauth.tokenUrl) {
      throw new ControlPlaneApiError(
        503,
        'oauth_not_configured',
        '当前控制面未配置 Aigora OAuth Token 端点（缺少 AIGORA_OAUTH_TOKEN_URL），请使用 API Key 接入。',
      );
    }
    pendingOAuthStates.delete(state);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), 15_000);
    (timer as { unref?: () => void }).unref?.();
    let tokenRes: Response;
    try {
      tokenRes = await fetch(oauth.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: oauth.redirectUri,
          client_id: oauth.clientId,
          code_verifier: pending.codeVerifier,
        }).toString(),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw new ControlPlaneApiError(
        503,
        'upstream_unavailable',
        `Aigora OAuth Token 交换失败：${err instanceof Error ? err.message : String(err)}`,
        true,
        'retry_later',
      );
    }
    clearTimeout(timer);

    if (tokenRes.status === 401 || tokenRes.status === 403 || tokenRes.status === 400) {
      throw new ControlPlaneApiError(401, 'authentication_required', 'Aigora OAuth 授权码无效或已拒绝。');
    }
    if (!tokenRes.ok) {
      throw new ControlPlaneApiError(503, 'upstream_unavailable', `Aigora OAuth Token 端点返回 HTTP ${tokenRes.status}。`, true);
    }
    const tokenPayload = (await tokenRes.json().catch(() => null)) as Record<string, unknown> | null;
    const accessToken = typeof tokenPayload?.access_token === 'string' ? tokenPayload.access_token.trim() : '';
    if (!accessToken) {
      throw new ControlPlaneApiError(503, 'upstream_unavailable', 'Aigora OAuth 响应缺少 access_token，未建立连接。');
    }
    const expiresInSec = typeof tokenPayload?.expires_in === 'number' && Number.isFinite(tokenPayload.expires_in) ? tokenPayload.expires_in : 3600;
    const expiresAt = new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString();
    const prev = onboardingStateByOwner.get(owner);
    const keyHint = maskApiKey(accessToken);
    onboardingStateByOwner.set(owner, {
      usage_mode: prev?.usage_mode ?? 'simple',
      show_herdr_layer: prev?.show_herdr_layer ?? false,
      provider_kind: 'aigora',
      default_runtime_ref: prev?.default_runtime_ref ?? 'rt_pa_native',
      default_model: prev?.default_model ?? DEFAULT_AIGORA_MODEL,
      reuse_local_herdr: prev?.reuse_local_herdr ?? false,
      aigora_base_url: prev?.aigora_base_url ?? (process.env.AIGORA_BASE_URL?.trim() || DEFAULT_AIGORA_BASE_URL),
      aigora_key_hint: keyHint,
      aigora_auth_mode: 'oauth2_pkce',
      aigora_connected: true,
      aigora_access_token: accessToken,
      aigora_expires_at: expiresAt,
      applied_at: new Date().toISOString(),
    });
    return json({ connected: true, auth_mode: 'oauth2_pkce', key_hint: keyHint, expires_at: expiresAt });
  }

  if (m === 'POST' && p === '/v1/aigora/media/generate') {
    if (control.store.deviceLocked.get(owner) ?? false) {
      throw new ControlPlaneApiError(423, 'device_locked', '设备处于锁屏保护态，请先解锁后再生成媒体。', false, 'unlock_device');
    }
    control.assertWritable();
    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const mode = typeof rawBody?.mode === 'string' && VALID_AIGORA_MEDIA_MODES.has(rawBody.mode)
      ? (rawBody.mode as AigoraMediaMode)
      : null;
    const prompt = typeof rawBody?.prompt === 'string' ? rawBody.prompt.trim() : '';
    const refUrl = typeof rawBody?.reference_url === 'string' && rawBody.reference_url.trim()
      ? rawBody.reference_url.trim()
      : undefined;
    if (!mode || !prompt || prompt.length > 4000) {
      throw new ControlPlaneApiError(400, 'invalid_argument', '需要提供合法的 mode 与非空 prompt（<= 4000 字符）。');
    }
    const creds = resolveAigoraCredentials(owner, control);
    if (!creds) {
      throw new ControlPlaneApiError(
        401,
        'authentication_required',
        'Aigora API Key 或 OAuth 凭据未配置，请先在设置中配置 Aigora 凭据。',
        false,
        'configure_aigora',
      );
    }

    const nowIso = new Date().toISOString();
    const jobId = `amj_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const record: MediaJobRecord = {
      ref: jobId,
      owner_ref: owner,
      revision: 1,
      schema: 'assistant.media_job.v1',
      job_ref: jobId,
      kind: mode,
      route: 'aigora_gateway',
      mode: 'single',
      lane: 'fast',
      status: 'queued',
      reconcile_required: false,
      model_ref: typeof rawBody?.model === 'string' && rawBody.model.trim() ? rawBody.model.trim() : defaultModelForAigoraMode(mode),
      prompt,
      size: '1024x1024',
      aspect_ratio: '1:1',
      quality: 'auto',
      reference_uris: refUrl ? [refUrl] : [],
      candidates: [],
      artifact_refs: [],
      credits_charged: 0,
      receipt_ref: `rcpt_${jobId}`,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const gatewayOrigin = creds.baseUrl.replace(/\/v1\/?$/, '');
    const adapter = createAigoraMediaGatewayAdapter({ baseUrl: gatewayOrigin, apiKey: creds.token });
    const outcome = await adapter.submit(record);
    if (outcome.status === 'failed') {
      if (outcome.code === 'AIGORA_UNAUTHORIZED') {
        throw new ControlPlaneApiError(401, 'authentication_required', outcome.message);
      }
      if (outcome.code === 'AIGORA_UNCONFIGURED') {
        throw new ControlPlaneApiError(503, 'service_unavailable', outcome.message);
      }
      throw new ControlPlaneApiError(502, 'upstream_failed', outcome.message);
    }
    if (outcome.status === 'unknown') {
      const storedUnknown: StoredAigoraMediaJob = {
        job_id: jobId,
        owner,
        mode,
        prompt,
        status: 'running',
        outputs: [],
        upstream_op_ref: outcome.upstream_op_ref,
        record: { ...record, status: 'unknown', reconcile_required: true, upstream_op_ref: outcome.upstream_op_ref },
        created_at: nowIso,
        updated_at: new Date().toISOString(),
      };
      aigoraMediaJobs.set(jobId, storedUnknown);
      throw new ControlPlaneApiError(
        503,
        'reconcile_required',
        outcome.message ?? 'Aigora 网关状态未知，请通过任务对账接口核对状态，切勿盲目重试。',
        true,
        'reconcile_job',
        undefined,
        { job_id: jobId },
      );
    }

    const mime = mimeForAigoraMode(mode);
    const outputs =
      outcome.status === 'succeeded'
        ? (outcome.external_uris ?? []).map((u) => ({ url: u, mime }))
        : [];
    const storedJob: StoredAigoraMediaJob = {
      job_id: jobId,
      owner,
      mode,
      prompt,
      status: outcome.status,
      outputs,
      upstream_op_ref: outcome.upstream_op_ref,
      record: { ...record, status: outcome.status, upstream_op_ref: outcome.upstream_op_ref },
      created_at: nowIso,
      updated_at: new Date().toISOString(),
    };
    aigoraMediaJobs.set(jobId, storedJob);
    return json({ job_id: storedJob.job_id, status: storedJob.status, mode: storedJob.mode, outputs: storedJob.outputs }, 201);
  }

  const jobMatch = p.match(/^\/v1\/aigora\/media\/jobs\/([^/]+)$/);
  if (m === 'GET' && jobMatch) {
    const jobId = decodeURIComponent(jobMatch[1]!);
    const job = aigoraMediaJobs.get(jobId);
    if (!job || job.owner !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Aigora media job not found: ${jobId}`);
    }
    if (job.status === 'queued' || job.status === 'running') {
      const creds = resolveAigoraCredentials(owner, control);
      if (creds) {
        const gatewayOrigin = creds.baseUrl.replace(/\/v1\/?$/, '');
    const adapter = createAigoraMediaGatewayAdapter({ baseUrl: gatewayOrigin, apiKey: creds.token });
        const probe = await adapter.probe(job.record);
        if (probe.status === 'settled_succeeded') {
          const mime = mimeForAigoraMode(job.mode);
          job.status = 'succeeded';
          job.outputs = (probe.external_uris ?? []).map((u) => ({ url: u, mime }));
          job.upstream_op_ref = probe.upstream_op_ref;
          job.record.status = 'succeeded';
          job.updated_at = new Date().toISOString();
        } else if (probe.status === 'confirmed_not_applied') {
          job.status = 'failed';
          job.record.status = 'failed';
          job.updated_at = new Date().toISOString();
        }
      }
    }
    return json({ job_id: job.job_id, status: job.status, mode: job.mode, outputs: job.outputs });
  }

  if (m === 'POST' && p === '/v1/aigora/media/archive') {
    if (control.store.deviceLocked.get(owner) ?? false) {
      throw new ControlPlaneApiError(423, 'device_locked', '设备处于锁屏保护态，请先解锁后再归档素材。', false, 'unlock_device');
    }
    control.assertWritable();
    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const jobId = typeof rawBody?.job_id === 'string' ? rawBody.job_id.trim() : '';
    const collection = typeof rawBody?.collection === 'string' && rawBody.collection.trim() ? rawBody.collection.trim().slice(0, 64) : 'AI 创作';
    if (!jobId) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'job_id 为必填参数。');
    }
    const job = aigoraMediaJobs.get(jobId);
    if (!job || job.owner !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Aigora media job not found: ${jobId}`);
    }
    if (job.status !== 'succeeded' || job.outputs.length === 0) {
      throw new ControlPlaneApiError(409, 'invalid_state', '任务尚未产出可归档的成功媒体结果。');
    }

    const artifactRefs: string[] = [];
    for (let i = 0; i < job.outputs.length; i++) {
      const out = job.outputs[i]!;
      if (out.artifact_ref) {
        artifactRefs.push(out.artifact_ref);
        continue;
      }
      const artKind = job.mode === 'image' ? 'image' : job.mode === 'video_t2v' || job.mode === 'video_i2v' ? 'video' : 'audio';
      const art = control.artifacts.createArtifact(owner, {
        kind: artKind,
        title: `${collection} · ${job.prompt.slice(0, 32)}${job.outputs.length > 1 ? ` #${i + 1}` : ''}`,
        mime: out.mime ?? mimeForAigoraMode(job.mode),
        size_bytes: 128_000,
        sensitivity: 'private',
        preview: { url: out.url },
        content: { text: out.url },
      });
      out.artifact_ref = art.artifact_ref;
      artifactRefs.push(art.artifact_ref);
    }
    return json({ job_id: job.job_id, collection, artifact_refs: artifactRefs });
  }

  if (m === 'POST' && p === '/v1/aigora/media/stt') {
    const creds = resolveAigoraCredentials(owner, control);
    if (!creds) {
      throw new ControlPlaneApiError(
        401,
        'authentication_required',
        'Aigora API Key 或 OAuth 凭据未配置，无法执行语音转写。',
        false,
        'configure_aigora',
      );
    }
    const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
    const rawBuf = await request.arrayBuffer();
    if (rawBuf.byteLength === 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', '音频请求体不能为空。');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), 30_000);
    (timer as { unref?: () => void }).unref?.();
    const gatewayOrigin = creds.baseUrl.replace(/\/v1\/?$/, '');
    let sttRes: Response;
    try {
      sttRes = await fetch(`${gatewayOrigin}/v1/audio/transcriptions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${creds.token}`,
          'content-type': contentType || 'audio/webm',
          accept: 'application/json',
        },
        body: rawBuf,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw new ControlPlaneApiError(
        503,
        'upstream_unavailable',
        `Aigora STT 服务不可达：${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
    clearTimeout(timer);

    if (sttRes.status === 401 || sttRes.status === 403) {
      throw new ControlPlaneApiError(401, 'authentication_required', 'Aigora STT 鉴权失败，请检查凭据。');
    }
    if (!sttRes.ok) {
      throw new ControlPlaneApiError(503, 'upstream_unavailable', `Aigora STT 返回 HTTP ${sttRes.status}。`, true);
    }
    const payload = (await sttRes.json().catch(() => null)) as Record<string, unknown> | null;
    const text =
      typeof payload?.text === 'string'
        ? payload.text.trim()
        : typeof payload?.transcript === 'string'
          ? payload.transcript.trim()
          : '';
    if (!text) {
      throw new ControlPlaneApiError(502, 'upstream_invalid_response', 'Aigora STT 未返回有效转写文本。');
    }
    return json({ text });
  }

  if (m === 'GET' && p === '/v1/aigora/models') {
    const modalityFilter = url.searchParams.get('modality')?.trim();
    const validFilter =
      modalityFilter && VALID_MODALITIES.has(modalityFilter)
        ? (modalityFilter as AigoraMediaModality)
        : undefined;
    const models = validFilter
      ? AIGORA_MEDIA_MODELS.filter((item) => item.modality === validFilter)
      : [...AIGORA_MEDIA_MODELS];
    const authStatus = getAigoraAuthStatus(owner, control);
    const catalog: AigoraMediaCatalog = {
      schema: 'aigora.media_catalog.v1',
      base_url: authStatus.base_url,
      models,
      updated_at: new Date().toISOString(),
    };
    return json(catalog);
  }

  throw new ControlPlaneApiError(404, 'not_found', 'Unknown onboarding or Aigora route.');
}
