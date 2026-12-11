import { expect, test } from 'bun:test'
import { ApiError, ApiHttpClient, createCommercialApi } from './index'

function respondingWith(body, status = 200) {
  return createCommercialApi(new ApiHttpClient({
    fetch: async () => Response.json(body, { status }),
  }))
}

test('commercial reads fail closed on a malformed successful response', async () => {
  const api = respondingWith({})
  for (const read of [api.listPacks, api.exportPack, api.getOnboardingProbes, api.getLaresCatalog]) {
    await expect(read()).rejects.toThrow()
  }
  const damaged = respondingWith({ schema: 'lares.catalog.v1', archetypes: [{}], packs: [] })
  await expect(damaged.getLaresCatalog()).rejects.toThrow('Invalid Lares catalog archetype')
})

test('onboarding apply preserves 423 and keeps the input out of the error', async () => {
  const api = respondingWith({ error: { code: 'device_locked', message: 'Unlock to apply.' } }, 423)
  const request = api.applyOnboarding({ provider_kind: 'byok', usage_mode: 'power', show_herdr_layer: true })
  await expect(request).rejects.toBeInstanceOf(ApiError)
  await expect(request).rejects.toMatchObject({ status: 423, code: 'device_locked' })
})
