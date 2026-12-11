import { afterEach, expect, test } from 'bun:test'
import { sql } from 'drizzle-orm'
import { ControlPlane } from '../src/core.js'
import { createPgliteAssistantDb } from '../src/db/client.js'
import { ASSISTANT_ASSET_BOARDS_SCHEMA_CHECKSUM, ASSISTANT_ASSET_BOARDS_SCHEMA_VERSION, ensureAssistantSchema } from '../src/db/migrate.js'
import { AssetBoardService } from '../src/asset-boards.js'

const opened: Array<{ close: () => Promise<void> }> = []
afterEach(async () => { for (const db of opened.splice(0)) await db.close() })

test('asset board migration and durable transactions are idempotent and recoverable', async () => {
  const first = await createPgliteAssistantDb('memory://'); opened.push(first)
  await ensureAssistantSchema(first.db); await ensureAssistantSchema(first.db)
  const migration = await first.db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_ASSET_BOARDS_SCHEMA_VERSION}`) as unknown as Array<{ checksum: string }>
  expect(migration[0]?.checksum).toBe(ASSISTANT_ASSET_BOARDS_SCHEMA_CHECKSUM)
  const control = new ControlPlane(); const artifact = control.artifacts.webLink('owner-a', 'Poster', 'https://example.com/poster')
  const service = new AssetBoardService(control); await service.attach(first.db)
  const board = await service.create('owner-a', { name: 'Durable' }, 'create-durable', false, () => undefined)
  const patched = await service.patch('owner-a', board.board_ref, { data: { snap_enabled: true } }, '"r1"', 'patch-durable', false, () => undefined)
  const withItems = await service.patchItems('owner-a', board.board_ref, { upserts: [{ artifact_ref: artifact.artifact_ref, x: 1, y: 2, w: 3, h: 4 }] }, '"r2"', 'items-durable', false, () => undefined)
  expect(withItems.revision).toBe(3); expect(withItems.item_count).toBe(1)
  const rows = await first.db.execute(sql`SELECT board_ref, revision FROM assistant_asset_boards WHERE owner_ref = 'owner-a'`) as unknown as Array<{ board_ref: string; revision: number }>
  const itemRows = await first.db.execute(sql`SELECT artifact_ref FROM assistant_asset_board_items WHERE owner_ref = 'owner-a'`) as unknown as Array<{ artifact_ref: string }>
  const receiptRows = await first.db.execute(sql`SELECT scope, idempotency_key FROM assistant_command_receipts WHERE owner_ref = 'owner-a' AND scope LIKE 'asset_board:%'`) as unknown as Array<{ scope: string; idempotency_key: string }>
  expect(rows[0]?.revision).toBe(3); expect(itemRows[0]?.artifact_ref).toBe(artifact.artifact_ref); expect(receiptRows).toHaveLength(3)
  const recovered = new AssetBoardService(control); await recovered.attach(first.db); expect((await recovered.get('owner-a', board.board_ref)).item_count).toBe(1)
  void patched
})
