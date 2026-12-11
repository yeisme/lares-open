import { expect, test } from 'bun:test'
import { createLaresApiClient } from './index'
test('growth SDK uses the frozen routes, encodes refs and preserves transport errors', async () => {
  const calls = []
  const api = createLaresApiClient({
    fetch: async (url, init) => {
      calls.push([url, init.method, init.headers.get('idempotency-key')])
      return Response.json({ error: { code: 'device_locked', message: 'Unlock device' } }, { status: 423 })
    },
  }).commercialGrowth
  await expect(api.runPackTrial('a/b', {}, { idempotencyKey: 'idem' })).rejects.toMatchObject({
    status: 423,
    code: 'device_locked',
  })
  expect(calls[0]).toEqual(['/v1/packs/a%2Fb/trial', 'POST', 'idem'])
  await expect(api.activateLicense({ license_key: 'invalid' })).rejects.toThrow()
  expect(calls).toHaveLength(1)
  await expect(createLaresApiClient({ fetch: () => Response.json({}) }).commercialGrowth.getLicense()).rejects
    .toThrow()
})
