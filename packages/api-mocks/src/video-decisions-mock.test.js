import { expect, test } from 'bun:test'
import { ApiHttpClient, createVideoDecisionsApi } from '@pa/api-client'
import { createVideoDecisionsMock, loadDevMocks } from './index'

test('mock handlers activate only when opted in and keep separate owner state', async () => {
  const path = 'http://localhost/v1/media/video-decisions'
  expect(await createVideoDecisionsMock('')(path)).toBeUndefined()
  expect(await loadDevMocks({ search: '?mode=live' })).toBeNull()
  const bundle = await loadDevMocks({ search: '?mode=mock' })
  const forOwner = (owner) =>
    createVideoDecisionsApi(
      new ApiHttpClient({ fetch: bundle.createMockFetch(), defaultHeaders: { 'x-user-ref': owner } }),
    )
  const api = forOwner('alpha')
  expect((await api.status()).ready).toBe(true)
  expect((await api.presets()).presets).toHaveLength(4)
  expect(
    (await api.evaluate({
      input: 'A line.',
      questions: { clear: { type: 'noul', instructions: 'Is the line clear?' } },
    })).usage.candidates_token_count,
  ).toBe(0)
  const initial = (await api.list()).items[0]
  expect(initial.summary).toMatchObject({ auto_keep_count: 5, needs_you_count: 2, auto_cut_count: 3 })
  const fresh = await api.analyze({
    source: { kind: 'local_file', path: 'demo.mp4' },
    preset_id: 'talking_head_tight',
  })
  expect(fresh.plan_ref).not.toBe(initial.plan_ref)
  await expect(forOwner('beta').detail(fresh.plan_ref)).rejects.toMatchObject({ status: 404 })
  const rulings = initial.segments.filter((s) => s.zone === 'needs_you').map((s) => ({
    segment_id: s.segment_id,
    action: 'keep',
  }))
  const opts = { idempotencyKey: 'approve-1', ifMatch: '1' }
  const ruled = await api.ruling(initial.plan_ref, { rulings }, opts)
  expect(ruled.status).toBe('ready')
  expect(await api.ruling(initial.plan_ref, { rulings }, opts)).toEqual(ruled)
  await expect(api.ruling(initial.plan_ref, { rulings }, { ...opts, idempotencyKey: 'stale' })).rejects.toMatchObject(
    { status: 409 },
  )
  await expect(api.execute(initial.plan_ref, { target: 'edl', confirmed: false })).rejects.toMatchObject({
    status: 403,
  })
  for (const target of ['editroom_mcp', 'fcpxml', 'edl', 'ffmpeg_mp4']) {
    const opts = { idempotencyKey: target }
    const receipt = await api.execute(initial.plan_ref, { target, confirmed: true }, opts)
    expect(receipt.status).toBe('succeeded')
    if (target === 'editroom_mcp') expect(receipt.applied_clip_ids).toHaveLength(7)
    if (target === 'fcpxml') expect(receipt.fcpxml_content).toContain('version="1.11"')
    if (target === 'edl') expect(receipt.edl_content).toContain('FCM: NON-DROP FRAME')
    expect(await api.execute(initial.plan_ref, { target, confirmed: true }, opts)).toEqual(receipt)
  }
  expect((await api.detail(initial.plan_ref)).execution_receipts).toHaveLength(4)
  expect((await forOwner('beta').detail(initial.plan_ref)).status).toBe('needs_ruling')
})
