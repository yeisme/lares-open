import { expect, test } from 'bun:test'
import { ApiHttpClient, createLaresApiClient, createVideoDecisionsApi } from './index'

test('decision SDK preserves HTTP errors and sends replay and revision headers', async () => {
  for (const [status, code] of [[501, 'extension_disabled'], [423, 'device_locked'], [409, 'stale_version']]) {
    let request
    const api = createLaresApiClient({
      fetch: async (url, init) => {
        request = { url, init }
        return Response.json({ error: { code, message: 'Rejected' } }, { status })
      },
    }).videoDecisions
    await expect(
      api.ruling('ref/2', { rulings: [{ segment_id: 'one', action: 'keep' }] }, {
        idempotencyKey: 'request-1',
        ifMatch: '"2"',
      }),
    ).rejects.toMatchObject({ status, code })
    expect(request.url).toContain('ref%2F2/ruling')
    expect(request.init.headers.get('if-match')).toBe('"2"')
    expect(request.init.headers.get('idempotency-key')).toBe('request-1')
  }
})

test('malformed and contract-invalid successful responses fail closed on every read', async () => {
  for (const body of ['{', '{}']) {
    const api = createVideoDecisionsApi(new ApiHttpClient({ fetch: async () => new Response(body) }))
    for (const get of [api.status, api.presets, api.list, () => api.detail('one'), () => api.reconcile('one')]) {
      await expect(get()).rejects.toThrow()
    }
  }
})
