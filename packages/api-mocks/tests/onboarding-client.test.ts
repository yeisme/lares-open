import { describe, expect, test } from 'bun:test'
import { MockOnboardingTransport } from '@pa/api-mocks'

describe('onboarding mock transport', () => {
  test('MockOnboardingTransport supports probes, apply, auth status, oauth 501 fallback, and media models', async () => {
    const client = new MockOnboardingTransport()
    const probes = await client.getOnboardingProbes()
    expect(probes.cli_runtimes.length).toBe(6)
    expect(probes.herdr.available).toBe(true)
    expect(probes.aigora.connected).toBe(false)

    const applied = await client.applyOnboarding({
      usage_mode: 'simple',
      show_herdr_layer: false,
      provider_kind: 'aigora',
      base_url: 'https://api.aigora.ai/v1',
      api_key: 'ag-mock-key-9876',
      default_model: 'aigora/claude-sonnet-4-5',
    })
    expect(applied.applied).toBe(true)
    expect(applied.aigora.connected).toBe(true)
    expect(applied.aigora.key_hint).toBe('ag-…9876')

    const status = await client.getAigoraAuthStatus()
    expect(status.connected).toBe(true)

    const oauth = await client.startAigoraOAuth()
    expect(oauth.configured).toBe(false)
    if (!oauth.configured) {
      expect(oauth.code).toBe('oauth_not_configured')
      expect(oauth.fallback).toBe('api_key')
    }

    const catalog = await client.getAigoraMediaModels()
    expect(catalog.schema).toBe('aigora.media_catalog.v1')
    expect(new Set(catalog.models.map((m) => m.modality)).size).toBe(6)
  })
})
