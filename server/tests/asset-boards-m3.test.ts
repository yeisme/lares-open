import { afterEach, describe, expect, test } from 'bun:test'
import { ControlPlane, createServer } from '../src/core.js'
import { assetLibraryM3Enabled } from '../src/core.js'

const owner = 'board-owner'
const base = (port: number, path: string, init: RequestInit = {}) => fetch('http://127.0.0.1:' + port + path, { ...init, headers: { 'x-user-ref': owner, ...(init.headers ?? {}) } })
const json = (response: Response) => response.json() as Promise<any>
const servers: ReturnType<typeof createServer>[] = []
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); delete process.env.LARES_ASSET_LIBRARY_V2_BOARDS })

describe('asset boards M3', () => {
  test('supports C1-C4 with ETags, idempotency, and conflicts', async () => {
    const server = createServer(new ControlPlane(), 0, '127.0.0.1'); servers.push(server)
    expect((await base(server.port!, '/v1/asset-boards')).status).toBe(200)
    const created = await base(server.port!, '/v1/asset-boards', { method: 'POST', headers: { 'idempotency-key': 'create-1', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Canvas' }) })
    expect(created.status).toBe(201); expect(created.headers.get('etag')).toBe('"r1"'); const board = await json(created)
    const replay = await base(server.port!, '/v1/asset-boards', { method: 'POST', headers: { 'idempotency-key': 'create-1', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Canvas' }) })
    expect(replay.status).toBe(201); expect((await json(replay)).board_ref).toBe(board.board_ref)
    const missing = await base(server.port!, '/v1/asset-boards/' + board.board_ref, { method: 'PATCH', headers: { 'idempotency-key': 'patch-1', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Renamed' }) })
    expect(missing.status).toBe(428)
    const patched = await base(server.port!, '/v1/asset-boards/' + board.board_ref, { method: 'PATCH', headers: { 'idempotency-key': 'patch-2', 'if-match': '"r1"', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Renamed' }) })
    expect(patched.status).toBe(200); expect(patched.headers.get('etag')).toBe('"r2"')
    const stale = await base(server.port!, '/v1/asset-boards/' + board.board_ref, { method: 'PATCH', headers: { 'idempotency-key': 'patch-3', 'if-match': '"r1"', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Again' }) })
    expect(stale.status).toBe(409); expect((await json(stale)).error.code).toBe('revision_conflict')
  })
  test('locks writes, preserves reads, and fails closed when disabled', async () => {
    const control = new ControlPlane(); control.store.deviceLocked.set(owner, true); const server = createServer(control, 0, '127.0.0.1'); servers.push(server)
    expect((await base(server.port!, '/v1/asset-boards')).status).toBe(200)
    const locked = await base(server.port!, '/v1/asset-boards', { method: 'POST', headers: { 'idempotency-key': 'locked', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Nope' }) })
    expect(locked.status).toBe(423)
    process.env.LARES_ASSET_LIBRARY_V2_BOARDS = 'false'; expect(assetLibraryM3Enabled('boards')).toBe(false)
    expect((await base(server.port!, '/v1/asset-boards')).status).toBe(404)
  })
})
