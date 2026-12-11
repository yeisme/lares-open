import { expect, test } from 'bun:test'
import { createLaresApiClient } from '@pa/api-client'
import {
  createCommercialGrowthMock,
  MOCK_FOUNDING_LICENSE,
  MockCommercialGrowthClient,
} from './commercial-growth-mock'
import { createDevMocks } from './dev-mocks'

test('growth mock requires explicit mode; free limits, replay keys and founding license match the live contract', async () => {
  expect(await createCommercialGrowthMock('')('/v1/commercial/license')).toBeUndefined()
  expect(() => new MockCommercialGrowthClient('')).toThrow()
  expect((await new MockCommercialGrowthClient('?mode=mock').getLicense()).plan).toBe('free')
  const api = createLaresApiClient({ fetch: createDevMocks('?mode=mock').createMockFetch() }).commercialGrowth
  const pack = 'pack_indie_saas_opc'
  expect((await api.getLicense()).plan).toBe('free')
  for (let n = 1; n <= 3; n++) {
    const opts = { idempotencyKey: 'trial-' + n }
    expect((await api.runPackTrial(pack, {}, opts)).trial_runs_used).toBe(n)
    expect((await api.runPackTrial(pack, {}, opts)).trial_runs_used).toBe(n)
  }
  await expect(api.runPackTrial(pack)).rejects.toMatchObject({ status: 403 })
  expect((await api.activateLicense({ license_key: MOCK_FOUNDING_LICENSE })).founding_seat).toBe(1)
  expect((await api.runPackTrial(pack)).unlimited).toBe(true)
  expect(
    (await api.updateWhiteLabel({ enabled: true, hide_powered_by: true, app_name: 'Acme' })).whitelabel.app_name,
  ).toBe('Acme')
  const made = await api.createShare({ kind: 'opportunity_matrix', source_ref: 'example' })
  expect(made.standalone_html).toContain('type="range"')
  expect(made.dlp_report.categories.email).toBe(1)
  expect(made.powered_by_visible).toBe(false)
  expect(await api.getPublicShare(made.slug)).toBe(made.standalone_html)
  expect(await api.getShare(made.share_ref)).toEqual(made)
  expect((await api.listShares()).items[0].standalone_html).toBeUndefined()
  expect((await api.revokeShare(made.share_ref)).revoked_at).toBeTruthy()
  await expect(api.getPublicShare(made.slug)).rejects.toMatchObject({ status: 410 })
  expect((await api.getRoiLedger(7)).daily_series).toHaveLength(7)
  expect((await api.getProcurementKit()).audit_chain_valid).toBe(true)
  expect((await api.deactivateLicense()).data_preserved_on_expiry).toBe(true)
})
