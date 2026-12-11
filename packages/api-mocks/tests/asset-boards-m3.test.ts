import { describe, expect, test } from 'bun:test'
import { MockPersonalAssistantTransport } from '@pa/api-mocks'

describe('asset board M3 mock transport', () => {
  test('isolates board capability and exposes demo board', async () => {
    const v2 = new MockPersonalAssistantTransport('asset_v2')
    const normal = new MockPersonalAssistantTransport('normal')
    expect((await v2.probeAndLoad()).capabilities.features.asset_library_v2_boards).toBe(true)
    expect((await v2.getAssetBoard!('brd_asset_demo_01')).item_count).toBe(2)
    await expect(normal.listAssetBoards!()).rejects.toMatchObject({ code: 'unsupported_contract' })
  })
  test('enforces CAS, names, idempotency and lock-screen writes', async () => {
    const transport = new MockPersonalAssistantTransport('asset_v2')
    await expect(transport.createAssetBoard!({ name: '新画板' }, { idempotencyKey: 'board_create_1' })).resolves.toMatchObject({ name: '新画板', revision: 1 })
    await expect(transport.createAssetBoard!({ name: '新画板' }, { idempotencyKey: 'board_create_2' })).rejects.toMatchObject({ code: 'name_taken', status: 409 })
    const detail = await transport.getAssetBoard!('brd_asset_demo_01')
    await expect(transport.patchAssetBoard!('brd_asset_demo_01', { name: '新名称' }, { idempotencyKey: 'board_patch_1', ifMatch: detail.revision })).resolves.toMatchObject({ revision: 2 })
    await expect(transport.patchAssetBoard!('brd_asset_demo_01', { name: '过期' }, { idempotencyKey: 'board_patch_2', ifMatch: detail.revision })).rejects.toMatchObject({ code: 'revision_conflict', status: 409 })
    transport.setAssetLibraryLocked(true)
    await expect(transport.patchAssetBoard!('brd_asset_demo_01', { name: '锁屏' }, { idempotencyKey: 'board_patch_3', ifMatch: 2 })).rejects.toMatchObject({ code: 'device_locked', status: 423 })
  })
})
