import {
  ASSET_BOARD_LIST_SCHEMA,
  parseAssetBoardCreateRequest,
  parseAssetBoardItemsPatchRequest,
  parseAssetBoardPatchRequest,
  parseBoardIfMatch,
  type AssetBoardCreateRequest,
  type AssetBoardDetail,
  type AssetBoardItemsPatchRequest,
  type AssetBoardList,
  type AssetBoardPatchRequest,
} from '@pa/contracts'
import type { AssetLibraryWriteOptions } from '@pa/api-client/asset-library'
import {
  type AssetBoardsTransport,
  boardFailure,
  boardRef,
  key,
  parse,
} from '@pa/api-client/asset-boards'


interface BoardStore { locked: () => boolean; now?: () => string }
export class MockAssetBoards implements AssetBoardsTransport {
  private readonly boards = new Map<string, AssetBoardDetail>()
  private readonly receipts = new Map<string, { digest: string; detail: AssetBoardDetail }>()
  private seq = 1
  constructor(private readonly store: BoardStore) {
    const now = store.now?.() ?? '2026-11-29T00:00:00.000Z'
    this.boards.set('brd_asset_demo_01', {
      schema: 'lares.asset_board.v1', board_ref: 'brd_asset_demo_01', name: '灵感情绪板', revision: 1,
      data: { regions: [{ region_ref: 'reg_demo_01', name: '主视觉', x: 0, y: 0, w: 960, h: 720, hue: 215 }], camera: { x: 0, y: 0, zoom: 1 }, show_lineage: true, snap_enabled: true },
      item_count: 2, created_at: now, updated_at: now,
      items: [
        { board_ref: 'brd_asset_demo_01', artifact_ref: 'art_library_poster', x: 80, y: 100, w: 320, h: 240, z: 1, region_ref: 'reg_demo_01', updated_at: now },
        { board_ref: 'brd_asset_demo_01', artifact_ref: 'art_library_poster_copy', x: 460, y: 100, w: 320, h: 240, z: 2, region_ref: 'reg_demo_01', updated_at: now },
      ],
    })
  }
  private ensureWrite(options: AssetLibraryWriteOptions, revision?: number): string {
    if (this.store.locked()) throw boardFailure(423, 'device_locked', 'Device is locked.')
    const id = key(options)
    if (revision !== undefined && revision < 1) throw boardFailure(428, 'precondition_required', 'If-Match is required.')
    return id
  }
  private detail(boardRefValue: string): AssetBoardDetail { const board = this.boards.get(boardRefValue); if (!board) throw boardFailure(404, 'not_found', 'Asset board not found.'); return structuredClone(board) }
  private receipt(id: string, body: unknown, execute: () => AssetBoardDetail): AssetBoardDetail {
    const digest = JSON.stringify(body); const old = this.receipts.get(id); if (old) { if (old.digest !== digest) throw boardFailure(409, 'idempotency_conflict', 'Idempotency-Key was reused for a different request.'); return structuredClone(old.detail) }
    const detail = execute(); this.receipts.set(id, { digest, detail: structuredClone(detail) }); return detail
  }
  async listAssetBoards(): Promise<AssetBoardList> { const items = [...this.boards.values()].filter((board) => !board.archived_at).map((board) => { const { items: _items, ...summary } = board; return summary }); return { schema: ASSET_BOARD_LIST_SCHEMA, items: structuredClone(items), total: items.length } }
  async getAssetBoard(boardRefValue: string): Promise<AssetBoardDetail> { boardRef(boardRefValue); return this.detail(boardRefValue) }
  async createAssetBoard(input: AssetBoardCreateRequest, options: AssetLibraryWriteOptions): Promise<AssetBoardDetail> {
    const body = parse(parseAssetBoardCreateRequest(input)); const id = this.ensureWrite(options); return this.receipt('create:' + id, body, () => { if ([...this.boards.values()].some((board) => board.name === body.name && !board.archived_at)) throw boardFailure(409, 'name_taken', 'Board name is already taken.'); const now = this.store.now?.() ?? new Date().toISOString(); const ref = 'brd_mock_' + String(this.seq++).padStart(8, '0'); const board: AssetBoardDetail = { schema: 'lares.asset_board.v1', board_ref: ref, name: body.name, revision: 1, data: body.data ?? {}, item_count: 0, created_at: now, updated_at: now, items: [] }; this.boards.set(ref, board); return board })
  }
  async patchAssetBoard(boardRefValue: string, input: AssetBoardPatchRequest, options: AssetLibraryWriteOptions & { ifMatch: number | string }): Promise<AssetBoardDetail> {
    const body = parse(parseAssetBoardPatchRequest(input)), revision = typeof options.ifMatch === 'number' ? options.ifMatch : parseBoardIfMatch(options.ifMatch); const id = this.ensureWrite(options, revision ?? undefined); if (!revision) throw boardFailure(428, 'precondition_required', 'If-Match is required.'); return this.receipt('patch:' + boardRefValue + ':' + id, { body, revision }, () => { const board = this.boards.get(boardRefValue); if (!board) throw boardFailure(404, 'not_found', 'Asset board not found.'); if (board.revision !== revision) throw boardFailure(409, 'revision_conflict', 'Asset board revision conflict.'); if (body.name && [...this.boards.values()].some((candidate) => candidate.board_ref !== boardRefValue && candidate.name === body.name && !candidate.archived_at)) throw boardFailure(409, 'name_taken', 'Board name is already taken.'); const next = { ...board, ...(body.name ? { name: body.name } : {}), ...(body.data ? { data: body.data } : {}), ...(body.archived !== undefined ? { archived_at: body.archived ? (this.store.now?.() ?? new Date().toISOString()) : undefined } : {}), revision: board.revision + 1, updated_at: this.store.now?.() ?? new Date().toISOString() }; this.boards.set(boardRefValue, next); return next })
  }
  async patchAssetBoardItems(boardRefValue: string, input: AssetBoardItemsPatchRequest, options: AssetLibraryWriteOptions & { ifMatch: number | string }): Promise<AssetBoardDetail> {
    const body = parse(parseAssetBoardItemsPatchRequest(input)), revision = typeof options.ifMatch === 'number' ? options.ifMatch : parseBoardIfMatch(options.ifMatch); const id = this.ensureWrite(options, revision ?? undefined); if (!revision) throw boardFailure(428, 'precondition_required', 'If-Match is required.'); return this.receipt('items:' + boardRefValue + ':' + id, { body, revision }, () => { const board = this.boards.get(boardRefValue); if (!board) throw boardFailure(404, 'not_found', 'Asset board not found.'); if (board.revision !== revision) throw boardFailure(409, 'revision_conflict', 'Asset board revision conflict.'); const now = this.store.now?.() ?? new Date().toISOString(); const removed = new Set(body.removes ?? []); const current = board.items.filter((item) => !removed.has(item.artifact_ref)); const upserts = new Map(current.map((item) => [item.artifact_ref, item])); for (const row of body.upserts ?? []) upserts.set(row.artifact_ref, { board_ref: boardRefValue, artifact_ref: row.artifact_ref, x: row.x, y: row.y, w: row.w, h: row.h, z: row.z ?? 0, ...(row.region_ref !== undefined ? { region_ref: row.region_ref } : {}), updated_at: now }); const next: AssetBoardDetail = { ...board, items: [...upserts.values()], item_count: upserts.size, revision: board.revision + 1, updated_at: now }; this.boards.set(boardRefValue, next); return next })
  }
}
