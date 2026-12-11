import {
  AigoraMediaCatalogSchema,
  AigoraOAuthStatusSchema,
  OnboardingApplyInputSchema,
  OnboardingApplyResultSchema,
  OnboardingProbeSnapshotSchema,
  type AigoraMediaCatalog,
  type AigoraOAuthStatus,
  type OnboardingApplyInput,
  type OnboardingApplyResult,
  type OnboardingProbeSnapshot,
} from '@pa/contracts'
import { type AigoraOAuthStartOutcome, type OnboardingTransport } from '@pa/api-client/onboarding-client'

const DEFAULT_MOCK_AIGORA_MODELS: AigoraMediaCatalog['models'] = [
  {
    id: 'aigora/claude-sonnet-4-5',
    display_name: 'Claude Sonnet 4.5 (Aigora)',
    modality: 'llm',
    provider: 'aigora',
    capabilities: ['chat', 'tools', 'streaming', 'reasoning'],
    context_window: 200_000,
    unit_label: '1M tokens',
    recommended: true,
    description: '日常协作与工程任务默认主力模型',
  },
  {
    id: 'aigora/gemini-2.5-pro-vision',
    display_name: 'Gemini 2.5 Pro Vision',
    modality: 'vision',
    provider: 'aigora',
    capabilities: ['vision', 'ocr', 'document_qa'],
    context_window: 1_000_000,
    unit_label: '1M tokens',
    recommended: true,
    description: '多图与长文档视觉理解',
  },
  {
    id: 'aigora/flux-pro-1.1',
    display_name: 'FLUX Pro 1.1',
    modality: 'image',
    provider: 'aigora',
    capabilities: ['text_to_image', 'high_res'],
    unit_label: 'image',
    recommended: true,
    description: '高保真文生图',
  },
  {
    id: 'aigora/veo-2',
    display_name: 'Veo 2',
    modality: 'video',
    provider: 'aigora',
    capabilities: ['text_to_video', 'image_to_video'],
    unit_label: 'second',
    recommended: true,
    description: '分镜与短视频生成',
  },
  {
    id: 'aigora/gpt-4o-mini-tts',
    display_name: 'GPT-4o Mini TTS',
    modality: 'audio_tts',
    provider: 'aigora',
    capabilities: ['tts', 'streaming_audio'],
    unit_label: '1K chars',
    recommended: true,
    description: '自然语音播报与合成',
  },
  {
    id: 'aigora/whisper-large-v3',
    display_name: 'Whisper Large v3',
    modality: 'audio_stt',
    provider: 'aigora',
    capabilities: ['stt', 'multilingual'],
    unit_label: 'minute',
    recommended: true,
    description: '多语种语音转写',
  },
]

function maskMockKey(key?: string): string | null {
  const trimmed = key?.trim() ?? ''
  if (!trimmed) return null
  if (trimmed.length <= 6) return `…${trimmed.slice(-2)}`
  return `${trimmed.slice(0, 3)}…${trimmed.slice(-4)}`
}

export class MockOnboardingTransport implements OnboardingTransport {
  constructor(private readonly clock = () => new Date().toISOString()) {}

  private aigoraStatus: AigoraOAuthStatus = {
    connected: false,
    auth_mode: null,
    base_url: 'https://api.aigora.ai/v1',
    oauth_configured: false,
    key_hint: null,
  }
  private byokConfigured = false

  async getOnboardingProbes(): Promise<OnboardingProbeSnapshot> {
    return this.probeSnapshot()
  }

  probeSnapshot(): OnboardingProbeSnapshot {
    return OnboardingProbeSnapshotSchema.parse({
      schema: 'assistant.onboarding_probes.v1',
      probed_at: this.clock(),
      cli_runtimes: [
        { id: 'claude', display_name: 'Claude Code', installed: true, ready: true, binary_path: '/usr/local/bin/claude', version: '1.0.40', detail: '已就绪' },
        { id: 'codex', display_name: 'Codex CLI', installed: true, ready: true, binary_path: '/usr/local/bin/codex', version: '0.28.0', detail: '已就绪' },
        { id: 'opencode', display_name: 'OpenCode', installed: false, ready: false, binary_path: null, version: null, detail: '未安装' },
        { id: 'gemini', display_name: 'Gemini CLI', installed: false, ready: false, binary_path: null, version: null, detail: '未安装' },
        { id: 'dsh', display_name: 'dsh', installed: false, ready: false, binary_path: null, version: null, detail: '未安装' },
        { id: 'ollama', display_name: 'Ollama', installed: true, ready: false, binary_path: '/usr/local/bin/ollama', version: '0.6.2', detail: '本地服务未启动' },
      ],
      herdr: {
        available: true,
        socket_detected: true,
        protocol: 'herdr_workspace',
        socket_path: '~/.config/herdr/herdr.sock',
        detail: '已检测到本机 Herdr socket，可直接复用。',
      },
      local_hub: {
        ready: true,
      },
      aigora: { ...this.aigoraStatus },
      byok_configured: this.byokConfigured,
      recommended_provider: this.aigoraStatus.connected ? 'aigora' : 'local_herdr',
    })
  }

  async applyOnboarding(input: OnboardingApplyInput): Promise<OnboardingApplyResult> {
    const validated = OnboardingApplyInputSchema.parse(input)
    if (validated.provider_kind === 'aigora') {
      this.aigoraStatus = {
        connected: Boolean(validated.api_key || this.aigoraStatus.connected),
        auth_mode: validated.api_key ? 'api_key' : this.aigoraStatus.auth_mode,
        base_url: validated.base_url ?? this.aigoraStatus.base_url,
        oauth_configured: this.aigoraStatus.oauth_configured,
        key_hint: validated.api_key ? maskMockKey(validated.api_key) : this.aigoraStatus.key_hint,
      }
      this.byokConfigured ||= this.aigoraStatus.connected
    } else if (validated.provider_kind === 'byok' || validated.provider_kind === 'ollama') {
      this.byokConfigured = true
    }

    const defaultRuntime =
      validated.default_runtime_ref ??
      (validated.provider_kind === 'local_herdr'
        ? 'rt_herdr_core'
        : validated.provider_kind === 'local_cli'
          ? 'rt_claude_code'
          : 'rt_pa_native')

    return OnboardingApplyResultSchema.parse({
      schema: 'assistant.onboarding_apply.v1',
      applied: true,
      usage_mode: validated.usage_mode,
      show_herdr_layer: validated.show_herdr_layer,
      provider_kind: validated.provider_kind,
      default_runtime_ref: defaultRuntime,
      default_model: validated.default_model ?? ({
        aigora: 'aigora/claude-sonnet-4-5', byok: 'gpt-4o-mini', ollama: 'qwen2.5:7b', local_cli: null, local_herdr: null,
      }[validated.provider_kind]),
      reuse_local_herdr: validated.reuse_local_herdr ?? validated.provider_kind === 'local_herdr',
      aigora: { ...this.aigoraStatus },
      applied_at: this.clock(),
    })
  }

  async getAigoraAuthStatus(): Promise<AigoraOAuthStatus> {
    return AigoraOAuthStatusSchema.parse({ ...this.aigoraStatus })
  }

  async startAigoraOAuth(): Promise<AigoraOAuthStartOutcome> {
    return {
      configured: false,
      code: 'oauth_not_configured',
      message: '当前环境未配置 Aigora OAuth 凭据，请使用 API Key 快速接入。',
      fallback: 'api_key',
    }
  }

  async getAigoraMediaModels(): Promise<AigoraMediaCatalog> {
    return AigoraMediaCatalogSchema.parse({
      schema: 'aigora.media_catalog.v1',
      base_url: this.aigoraStatus.base_url,
      models: DEFAULT_MOCK_AIGORA_MODELS,
      updated_at: new Date().toISOString(),
    })
  }
}
