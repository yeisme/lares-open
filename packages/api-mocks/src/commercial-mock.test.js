import { expect, test } from 'bun:test'
import { createLaresApiClient } from '@pa/api-client'
import { loadDevMocks } from './index'

test('the commercial mock handles all six routes, keyed to the bundle and owner', async () => {
  expect(await loadDevMocks({ search: '?mode=live' })).toBeNull()
  const bundle = (await loadDevMocks({ search: '?mode=mock' }))
  const fetch = bundle.createMockFetch()
  const client = (owner) => createLaresApiClient({ fetch, defaultHeaders: { 'X-User-Ref': owner } }).commercial
  const api = client('alice')
  const { items, total } = await api.listPacks()
  expect(total).toBe(items.length)
  const pack = { ...items[0], pack_id: 'team-release', source: 'community' }
  const imported = await api.importPack(pack)
  expect(imported).toMatchObject({ pack_id: pack.pack_id, roles_imported: 1, skills_imported: 1, routines_imported: 1 })
  expect(await api.importPack(pack)).toMatchObject({ roles_skipped: 1, skills_skipped: 1, routines_skipped: 1 })
  expect((await api.listPacks()).items).toContainEqual({ ...pack, installed: true })
  expect(await api.exportPack()).toMatchObject({ source: 'exported', roles: pack.roles, skills: pack.skills, routines: pack.routines })
  expect((await client('bob').listPacks()).total).toBe(total)
  const probes = await api.getOnboardingProbes()
  expect(probes.cli_runtimes.length).toBeGreaterThan(1)
  expect(probes.local_hub.ready).toBe(true)
  expect(probes).toEqual(await api.getOnboardingProbes())
  expect(probes.byok_configured).toBe(false)
  expect(await api.applyOnboarding({ usage_mode: 'power', provider_kind: 'ollama', show_herdr_layer: true }))
    .toMatchObject({ applied: true, default_runtime_ref: 'rt_pa_native', default_model: 'qwen2.5:7b' })
  expect((await api.getOnboardingProbes()).byok_configured).toBe(true)
  const aigora = await api.applyOnboarding({ usage_mode: 'simple', provider_kind: 'aigora', show_herdr_layer: false, api_key: 'demo-wizard-credential' })
  expect(aigora.aigora).toMatchObject({ connected: true, auth_mode: 'api_key' })
  expect(JSON.stringify(aigora)).not.toContain('demo-wizard-credential')
  expect((await api.getOnboardingProbes()).recommended_provider).toBe('aigora')
  expect((await api.getLaresCatalog()).archetypes.length).toBeGreaterThan(0)
  expect((await api.getLaresCatalog()).packs.length).toBeGreaterThan(0)
})

test('mock import returns 201 on new entries, 200 on replay and 400 on an invalid pack', async () => {
  const fetch = (await loadDevMocks({ search: '?mode=mock' })).createMockFetch()
  const { items } = await (await fetch('/v1/packs')).json()
  const post = (body) => fetch(new Request('http://localhost/v1/packs/import', { method: 'POST', body: JSON.stringify(body) }))
  expect((await post({ pack: items[0] })).status).toBe(201)
  expect((await post(items[0])).status).toBe(200)
  expect((await post({})).status).toBe(400)
  expect((await fetch('/v1/packs/import')).status).toBe(405)
  const secret = 'demo-private-data'
  expect((await post({ ...items[0], skills: [{ name: 'check', description: 'QA', markdown: 'api_key=' + secret }],
    asset_rules: { api_key: secret, daily_limit: 4 } })).ok).toBe(true)
  const exported = await (await fetch('/v1/packs/export')).json()
  expect(exported.asset_rules.daily_limit).toBe(4)
  expect(JSON.stringify(exported)).not.toContain(secret)
})
