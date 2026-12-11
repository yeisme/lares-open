import { describe, expect, test } from 'bun:test'
import {
  AIGORA_AUTH_MODES,
  AIGORA_MEDIA_MODALITIES,
  AigoraMediaCatalogSchema,
  AigoraMediaModelSchema,
  AigoraOAuthConfigSchema,
  AigoraOAuthNotConfiguredSchema,
  AigoraOAuthStartResultSchema,
  AigoraOAuthStatusSchema,
  ONBOARDING_CLI_RUNTIME_IDS,
  OnboardingApplyInputSchema,
  OnboardingApplyResultSchema,
  OnboardingProbeSnapshotSchema,
  TaskCompletionStatsSchema,
  normalizeCapabilities,
} from '../src/index'

describe('aigora onboarding & M3 task stats contracts', () => {
  test('Aigora OAuth config, status, start, and 501 fallback schemas validate cleanly', () => {
    expect(AIGORA_AUTH_MODES).toEqual(['api_key', 'oauth2_pkce'])

    const cfg = AigoraOAuthConfigSchema.parse({
      client_id: 'lares-desktop-client',
      authorize_url: 'https://aigora.example/oauth/authorize',
      token_url: 'https://aigora.example/oauth/token',
    })
    expect(cfg.pkce_method).toBe('S256')
    expect(cfg.scopes.length).toBeGreaterThan(0)

    const status = AigoraOAuthStatusSchema.parse({
      connected: true,
      auth_mode: 'api_key',
      base_url: 'https://api.aigora.example/v1',
      oauth_configured: false,
      key_hint: 'ag-…9f2a',
    })
    expect(status.connected).toBe(true)
    expect(status.auth_mode).toBe('api_key')

    const start = AigoraOAuthStartResultSchema.parse({
      authorize_url: 'https://aigora.example/oauth/authorize?client_id=abc&code_challenge=xyz',
      state: 'st_123456',
      code_challenge: 'challenge_abc',
      code_challenge_method: 'S256',
      scopes: ['openid', 'models:read'],
      expires_at: '2026-11-30T10:30:00.000Z',
    })
    expect(start.code_challenge_method).toBe('S256')

    const notConfigured = AigoraOAuthNotConfiguredSchema.parse({
      code: 'oauth_not_configured',
      message: 'Aigora OAuth 尚未配置',
      fallback: 'api_key',
    })
    expect(notConfigured.fallback).toBe('api_key')
  })

  test('Aigora media modalities and model catalog cover all 6 modalities', () => {
    expect(AIGORA_MEDIA_MODALITIES).toEqual(['llm', 'vision', 'image', 'video', 'audio_tts', 'audio_stt'])
    const models = AIGORA_MEDIA_MODALITIES.map((modality, idx) =>
      AigoraMediaModelSchema.parse({
        id: `aigora/${modality}-model-${idx}`,
        display_name: `Model ${modality}`,
        modality,
        provider: 'aigora',
        capabilities: [modality],
        recommended: idx === 0,
      }),
    )
    const catalog = AigoraMediaCatalogSchema.parse({
      schema: 'aigora.media_catalog.v1',
      base_url: 'https://api.aigora.example/v1',
      models,
      updated_at: '2026-11-30T10:00:00.000Z',
    })
    expect(catalog.models).toHaveLength(6)
    expect(() =>
      AigoraMediaModelSchema.parse({
        id: 'bad/1',
        display_name: 'Bad',
        modality: 'hologram',
        provider: 'aigora',
      }),
    ).toThrow()
  })

  test('OnboardingProbeSnapshotSchema and OnboardingApplyInputSchema validate probes and inputs', () => {
    const snapshot = OnboardingProbeSnapshotSchema.parse({
      probed_at: '2026-11-30T10:00:00.000Z',
      cli_runtimes: ONBOARDING_CLI_RUNTIME_IDS.map((id) => ({
        id,
        display_name: id.toUpperCase(),
        installed: id === 'claude' || id === 'ollama',
        ready: id === 'claude',
        binary_path: id === 'claude' ? '/usr/local/bin/claude' : null,
        version: id === 'claude' ? '1.2.3' : null,
        detail: id === 'claude' ? '已就绪' : '未安装',
      })),
      herdr: {
        available: true,
        socket_detected: true,
        protocol: 'herdr_workspace',
        socket_path: '/Users/dev/.config/herdr/herdr.sock',
        detail: '已检测到本机 Herdr socket，可直接复用。',
      },
      local_hub: {
        ready: false,
        reason: '未找到本机 lares-node 二进制文件。',
        fix_hint: 'cd node && ./build.sh',
      },
      aigora: {
        connected: false,
        auth_mode: null,
        base_url: 'https://api.aigora.ai/v1',
        oauth_configured: false,
        key_hint: null,
      },
      byok_configured: false,
      recommended_provider: 'local_herdr',
    })
    expect(snapshot.schema).toBe('assistant.onboarding_probes.v1')
    expect(snapshot.cli_runtimes).toHaveLength(6)
    expect(snapshot.herdr.available).toBe(true)

    const applyInput = OnboardingApplyInputSchema.parse({
      usage_mode: 'power',
      show_herdr_layer: true,
      provider_kind: 'aigora',
      base_url: 'https://api.aigora.ai/v1',
      api_key: 'ag-test-key-123456',
      default_model: 'aigora/claude-sonnet-4-5',
      reuse_local_herdr: true,
    })
    expect(applyInput.usage_mode).toBe('power')

    expect(() =>
      OnboardingApplyInputSchema.parse({
        usage_mode: 'invalid_mode',
        show_herdr_layer: false,
        provider_kind: 'aigora',
      }),
    ).toThrow()

    const applied = OnboardingApplyResultSchema.parse({
      schema: 'assistant.onboarding_apply.v1',
      applied: true,
      usage_mode: 'simple',
      show_herdr_layer: false,
      provider_kind: 'aigora',
      default_runtime_ref: 'rt_pa_native',
      default_model: 'aigora/claude-sonnet-4-5',
      reuse_local_herdr: false,
      aigora: {
        connected: true,
        auth_mode: 'api_key',
        base_url: 'https://api.aigora.ai/v1',
        oauth_configured: false,
        key_hint: 'ag-…3456',
      },
      applied_at: '2026-11-30T10:05:00.000Z',
    })
    expect(applied.applied).toBe(true)
  })

  test('TaskCompletionStatsSchema preserves nullable cost (null never fabricated as 0) and completion evidence', () => {
    const unknownCostStats = TaskCompletionStatsSchema.parse({
      schema: 'assistant.task_stats.v1',
      task_ref: 'todo_1',
      run_ref: 'run_1',
      goal_ref: 'goal_1',
      completed_at: '2026-11-30T10:10:00.000Z',
      duration: {
        total_ms: 14500,
        llm_ms: 8200,
        tool_ms: 4100,
        approval_wait_ms: 2000,
        queue_ms: 200,
      },
      model_usage: [
        {
          model: 'aigora/claude-sonnet-4-5',
          provider: 'aigora',
          modality: 'llm',
          prompt_tokens: 1800,
          completion_tokens: 650,
          total_tokens: 2450,
          cost_usd: null,
          cost_known: false,
        },
        {
          model: 'aigora/flux-pro-1.1',
          provider: 'aigora',
          modality: 'image',
          media_units: 2,
          media_unit_label: 'images',
          cost_usd: 0.08,
          cost_known: true,
        },
      ],
      total_cost_usd: null,
      tool_calls: {
        total: 5,
        succeeded: 4,
        failed: 1,
        blocked: 0,
        by_tool: { read_file: 3, run_command: 2 },
      },
      outputs: {
        code_lines_added: 120,
        code_lines_deleted: 14,
        files_changed: 3,
        artifacts_produced: 2,
        media_assets_produced: 2,
      },
      governance: {
        approvals_requested: 1,
        approvals_granted: 1,
        approvals_rejected: 0,
        revisions: 2,
      },
      has_completion_evidence: true,
      evidence_refs: ['art_1', 'art_2'],
    })

    expect(unknownCostStats.total_cost_usd).toBeNull()
    expect(unknownCostStats.model_usage[0]!.cost_usd).toBeNull()
    expect(unknownCostStats.model_usage[1]!.cost_usd).toBe(0.08)
    expect(unknownCostStats.has_completion_evidence).toBe(true)

    expect(() =>
      TaskCompletionStatsSchema.parse({
        schema: 'assistant.task_stats.v1',
        task_ref: 'todo_bad',
        completed_at: '2026-11-30T10:10:00.000Z',
        duration: { total_ms: -1, llm_ms: 0, tool_ms: 0, approval_wait_ms: 0 },
        model_usage: [],
        total_cost_usd: null,
        tool_calls: { total: 0, succeeded: 0, failed: 0, by_tool: {} },
        outputs: {},
        governance: {},
        has_completion_evidence: false,
      }),
    ).toThrow()
  })

  test('normalizeCapabilities fail-closes onboarding_wizard_v1 and aigora_native_v1', () => {
    const off = normalizeCapabilities({ features: {} })
    expect(off.features.onboarding_wizard_v1).toBe(false)
    expect(off.features.aigora_native_v1).toBe(false)

    const on = normalizeCapabilities({ features: { onboarding_wizard_v1: true, aigora_native_v1: true } })
    expect(on.features.onboarding_wizard_v1).toBe(true)
    expect(on.features.aigora_native_v1).toBe(true)
  })
})
