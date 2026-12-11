import {
  PACKS_API, LaresPackSchema, PackListResponseSchema, PackImportResultSchema,
  OnboardingApplyInputSchema, OnboardingApplyResultSchema, OnboardingProbeSnapshotSchema,
  verifyLaresBotDossier, verifyLaresBotPack, type LaresPack, type OnboardingApplyInput,
} from '@pa/contracts'
import { createAigoraApi } from './domains/aigora'
import { getDevUserRef } from './dev-user'
import { ApiHttpClient } from './http'

function defaultHttp() {
  return new ApiHttpClient({ defaultHeaders: { 'X-User-Ref': getDevUserRef() } })
}

export async function listPacks(http = defaultHttp()) {
  return PackListResponseSchema.parse(await http.get(PACKS_API.list))
}

export async function importPack(payload: LaresPack, http = defaultHttp()) {
  return PackImportResultSchema.parse(await http.post(PACKS_API.import, LaresPackSchema.parse(payload)))
}

export async function exportPack(http = defaultHttp()) {
  return LaresPackSchema.parse(await http.get(PACKS_API.export))
}

export async function getOnboardingProbes(http = defaultHttp()) {
  return OnboardingProbeSnapshotSchema.parse(await createAigoraApi(http).getOnboardingProbes())
}

export async function applyOnboarding(payload: OnboardingApplyInput, http = defaultHttp()) {
  return OnboardingApplyResultSchema.parse(await createAigoraApi(http).applyOnboarding(OnboardingApplyInputSchema.parse(payload)))
}

export async function getLaresCatalog(http = defaultHttp()) {
  const catalog = await http.get<{ schema?: unknown; archetypes?: unknown; packs?: unknown }>('/v1/lares/catalog')
  if (catalog?.schema !== 'lares.catalog.v1' || !Array.isArray(catalog.archetypes) || !Array.isArray(catalog.packs)) {
    throw new Error('Invalid Lares catalog response.')
  }
  return {
    schema: 'lares.catalog.v1' as const,
    archetypes: catalog.archetypes.map((raw: unknown) => {
      const dossier = verifyLaresBotDossier(raw)
      if (!dossier.ok) throw new Error('Invalid Lares catalog archetype.')
      return dossier.value
    }),
    packs: catalog.packs.map((raw: unknown) => {
      const pack = verifyLaresBotPack(raw)
      if (!pack.ok) throw new Error('Invalid Lares catalog pack.')
      return pack.value
    }),
  }
}

export function createCommercialApi(http: ApiHttpClient) {
  return {
    listPacks: () => listPacks(http),
    importPack: (payload: LaresPack) => importPack(payload, http),
    exportPack: () => exportPack(http),
    getOnboardingProbes: () => getOnboardingProbes(http),
    applyOnboarding: (payload: OnboardingApplyInput) => applyOnboarding(payload, http),
    getLaresCatalog: () => getLaresCatalog(http),
  }
}

export type CommercialApi = ReturnType<typeof createCommercialApi>
