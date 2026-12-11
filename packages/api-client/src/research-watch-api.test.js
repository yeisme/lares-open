import { expect, test } from 'bun:test'
import { createLaresApiClient } from './index'
test('research SDK preserves mutation keys, escaped references, request defaults and HTTP errors', async () => {
  const calls = []
  const api = createLaresApiClient({
    fetch: async (url, init) => {
      calls.push({
        url,
        method: init.method,
        key: init.headers.get('idempotency-key'),
        body: init.body && JSON.parse(init.body),
      })
      return Response.json({ error: { code: 'device_locked', message: 'Unlock the device.' } }, { status: 423 })
    },
  }).researchWatch
  for (
    const act of [
      () => api.batchIngest({ urls: ['https://example.org'] }, { idempotencyKey: 'k' }),
      () => api.opportunityMatrix({ bundle_ref: 'bundle_1' }, { idempotencyKey: 'k' }),
      () =>
        api.createWatch({ kind: 'url_diff', display_name: 'hello', url: 'https://example.org' }, {
          idempotencyKey: 'k',
        }),
      () => api.checkWatch('a/b', { idempotencyKey: 'k' }),
      () => api.toggleWatch('a/b', { idempotencyKey: 'k' }),
      () => api.deleteWatch('a/b', { idempotencyKey: 'k' }),
      () => api.launchVenture({ matrix_ref: 'm', candidate_id: 'c', confirmed: true }, { idempotencyKey: 'k' }),
    ]
  ) await expect(act()).rejects.toMatchObject({ code: 'device_locked', status: 423 })
  expect(calls.every((row) => row.key === 'k')).toBe(true)
  expect(calls[2].body.interval_minutes).toBe(60)
  expect(calls[3].url).toContain('a%2Fb/check')
  expect(calls[5]).toMatchObject({ method: 'DELETE' })
})
test('SDK rejects malformed successful responses and validates inputs before sending', async () => {
  let calls = 0
  const api = createLaresApiClient({
    fetch: async () => {
      calls++
      return Response.json({})
    },
  }).researchWatch
  await expect(api.batchIngest({})).rejects.toThrow()
  expect(calls).toBe(0)
  for (
    const read of [
      api.listMatrices,
      () => api.getMatrix('m'),
      api.listWatchers,
      () => api.getWatch('w'),
      () => api.listWatchReceipts('w'),
      api.listVentures,
      () => api.previewVenture({ matrix_ref: 'm', candidate_id: 'c' }),
    ]
  ) await expect(read()).rejects.toThrow()
})
