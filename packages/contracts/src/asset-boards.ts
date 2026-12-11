import { z } from 'zod'
import { artRefSchema } from './asset-library.js'
import { hasForbiddenHostPathDeep, parseWithSchema } from './asset-uri.js'

export const ASSET_LIBRARY_M3_CAPABILITY_FLAGS = ['asset_library_v2_boards'] as const
export const ASSET_BOARD_SCHEMA = 'lares.asset_board.v1' as const
export const ASSET_BOARD_LIST_SCHEMA = 'lares.asset_board_list.v1' as const
export const ASSET_BOARD_NAME_MAX_CHARS = 60
export const ASSET_BOARD_MAX_REGIONS = 200
export const ASSET_BOARD_MAX_PATCH_ITEMS = 500

export const boardRefSchema = z.string().regex(/^brd_[A-Za-z0-9_-]{8,40}$/)
export const regionRefSchema = z.string().regex(/^reg_[A-Za-z0-9_-]{4,40}$/)
const cleanName = z.string().trim().min(1).max(ASSET_BOARD_NAME_MAX_CHARS).refine((value) => !hasForbiddenHostPathDeep(value))
const finite = z.number().finite()

export const assetBoardCameraSchema = z.object({ x: finite, y: finite, zoom: finite.min(0.05).max(8) }).strict()
export const assetBoardRegionSchema = z.object({
  region_ref: regionRefSchema, name: cleanName, x: z.number().int(), y: z.number().int(),
  w: z.number().int().positive(), h: z.number().int().positive(), hue: z.number().int().min(0).max(359).optional(),
}).strict()
export const assetBoardDataSchema = z.object({
  regions: z.array(assetBoardRegionSchema).max(ASSET_BOARD_MAX_REGIONS).optional(),
  camera: assetBoardCameraSchema.optional(), show_lineage: z.boolean().optional(), snap_enabled: z.boolean().optional(),
}).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBoardItemSchema = z.object({
  board_ref: boardRefSchema, artifact_ref: artRefSchema, x: z.number().int(), y: z.number().int(),
  w: z.number().int().positive(), h: z.number().int().positive(), z: z.number().int().min(-100000).max(100000),
  region_ref: regionRefSchema.nullable().optional(), updated_at: z.string(),
}).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBoardSummarySchema = z.object({
  schema: z.literal(ASSET_BOARD_SCHEMA), board_ref: boardRefSchema, name: cleanName,
  revision: z.number().int().positive(), data: assetBoardDataSchema, item_count: z.number().int().nonnegative(),
  created_at: z.string(), updated_at: z.string(), archived_at: z.string().optional(),
}).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBoardDetailSchema = assetBoardSummarySchema.extend({ items: z.array(assetBoardItemSchema) }).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBoardListSchema = z.object({ schema: z.literal(ASSET_BOARD_LIST_SCHEMA), items: z.array(assetBoardSummarySchema), total: z.number().int().nonnegative() }).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBoardCreateRequestSchema = z.object({ name: cleanName, data: assetBoardDataSchema.optional() }).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBoardPatchRequestSchema = z.object({ name: cleanName.optional(), data: assetBoardDataSchema.optional(), archived: z.boolean().optional() }).strict().refine((value) => Object.values(value).some((entry) => entry !== undefined), 'at least one field is required').refine((value) => !hasForbiddenHostPathDeep(value))
const boardItemPatchSchema = z.object({ artifact_ref: artRefSchema, x: z.number().int(), y: z.number().int(), w: z.number().int().positive(), h: z.number().int().positive(), z: z.number().int().min(-100000).max(100000).optional(), region_ref: regionRefSchema.nullable().optional() }).strict()
export const assetBoardItemsPatchRequestSchema = z.object({
  upserts: z.array(boardItemPatchSchema).max(ASSET_BOARD_MAX_PATCH_ITEMS).optional(),
  removes: z.array(artRefSchema).max(ASSET_BOARD_MAX_PATCH_ITEMS).optional(),
}).strict().refine((value) => (value.upserts?.length ?? 0) + (value.removes?.length ?? 0) > 0, 'upserts or removes is required').refine((value) => !hasForbiddenHostPathDeep(value))

export type AssetBoardData = z.infer<typeof assetBoardDataSchema>
export type AssetBoardItem = z.infer<typeof assetBoardItemSchema>
export type AssetBoardSummary = z.infer<typeof assetBoardSummarySchema>
export type AssetBoardDetail = z.infer<typeof assetBoardDetailSchema>
export type AssetBoardList = z.infer<typeof assetBoardListSchema>
export type AssetBoardCreateRequest = z.infer<typeof assetBoardCreateRequestSchema>
export type AssetBoardPatchRequest = z.infer<typeof assetBoardPatchRequestSchema>
export type AssetBoardItemsPatchRequest = z.infer<typeof assetBoardItemsPatchRequestSchema>
export const parseAssetBoardCreateRequest = (raw: unknown) => parseWithSchema(assetBoardCreateRequestSchema, raw)
export const parseAssetBoardPatchRequest = (raw: unknown) => parseWithSchema(assetBoardPatchRequestSchema, raw)
export const parseAssetBoardItemsPatchRequest = (raw: unknown) => parseWithSchema(assetBoardItemsPatchRequestSchema, raw)
export const parseAssetBoardSummary = (raw: unknown) => parseWithSchema(assetBoardSummarySchema, raw)
export const parseAssetBoardDetail = (raw: unknown) => parseWithSchema(assetBoardDetailSchema, raw)
export const parseAssetBoardList = (raw: unknown) => parseWithSchema(assetBoardListSchema, raw)

export function formatBoardEtag(revision: number): string { return '"r' + revision + '"' }
export function parseBoardIfMatch(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null
  const match = raw.trim().match(/^(?:W\/)?"?r?(\d+)"?$/i)
  return match ? Number(match[1]) : null
}
