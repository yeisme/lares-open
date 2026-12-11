import { describe, expect, test } from 'bun:test'
import { MockPersonalAssistantTransport } from '@pa/api-mocks'

describe('asset library M2 mock transport', () => {
  test('advertises independent M2 capabilities only in M2 scenarios', async () => {
    const v2 = new MockPersonalAssistantTransport('asset_v2')
    const normal = new MockPersonalAssistantTransport('normal')
    expect((await v2.probeAndLoad()).capabilities.features.asset_library_v2_piles).toBe(true)
    expect((await v2.probeAndLoad()).capabilities.features.asset_library_v2_dedupe).toBe(true)
    expect((await normal.probeAndLoad()).capabilities.features.asset_library_v2_piles).toBe(false)
    expect((await normal.probeAndLoad()).capabilities.features.asset_library_v2_dedupe).toBe(false)
  })
  test('creates duplicate cleanup proposal and checks current members', async () => {
    const transport = new MockPersonalAssistantTransport('asset_v2')
    const proposal = await transport.proposeDuplicateCleanup!([{ dup_group: 'dup_ee17fe1621f84d0c', keep_ref: 'art_library_poster', member_refs: ['art_library_poster', 'art_library_poster_copy'] }], { idempotencyKey: 'dedupe_test_1' })
    expect(proposal).toMatchObject({ action_kind: 'archive_artifact', estimated_reclaim_bytes: 0 })
    await expect(transport.proposeDuplicateCleanup!([{ dup_group: 'dup_ee17fe1621f84d0c', keep_ref: 'art_library_poster', member_refs: ['art_library_poster', 'art_other'] }], { idempotencyKey: 'dedupe_test_2' })).rejects.toMatchObject({ code: 'group_changed', status: 409 })
  })
  test('rejects pile writes with no unique cover', async () => {
    const transport = new MockPersonalAssistantTransport('asset_v2')
    await expect(transport.batchUpdateArtifacts({ schema: 'lares.asset_batch.v1', intent: 'pile', atomic: true, ops: [{ artifact_ref: 'art_library_poster', expect: { pile_cover: true }, set: { pile_cover: false } }, { artifact_ref: 'art_library_poster_copy', expect: { pile_cover: false }, set: { pile_cover: false } }] }, { idempotencyKey: 'pile_test_1' })).rejects.toMatchObject({ code: 'pile_invariant', status: 409 })
  })
})
