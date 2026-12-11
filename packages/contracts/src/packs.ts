/**
 * lares.pack.v1
 *
 * Lares 一人公司团队扩展包（Lares Packs）的共享契约：
 * 包含行业角色模板（RoleTemplate）、技能（Skill Markdown）、例行任务（Routine Cron）与可选资产规则，
 * 用于 `/v1/packs`、`/v1/packs/import` 与 `/v1/packs/export` 的前后端契约校验。
 */

import { z } from 'zod'
import { RoleTemplateSchema } from './hiring.js'

// ---------------------------------------------------------------- Schema & 路由常量

export const LARES_PACK_SCHEMA = 'lares.pack.v1' as const
export const LARES_PACK_IMPORT_RESULT_SCHEMA = 'lares.pack_import_result.v1' as const

export const PACKS_API = {
  list: '/v1/packs',
  import: '/v1/packs/import',
  export: '/v1/packs/export',
} as const

export const PACK_SOURCES = ['official', 'imported', 'exported', 'community'] as const
export const PackSourceSchema = z.enum(PACK_SOURCES)
export type PackSource = z.infer<typeof PackSourceSchema>

// ---------------------------------------------------------------- 基础校验原语

const NonEmptyTrimmedString = z
  .string()
  .refine((value) => value.trim().length > 0, { message: 'must be a non-empty string' })

const CRON_MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const
const CRON_DOW_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

function parseCronToken(
  raw: string,
  names: readonly string[] | undefined,
  nameBase: number,
): number | null {
  if (/^\d+$/.test(raw)) return Number(raw)
  if (!names) return null
  const idx = names.indexOf(raw.toLowerCase())
  return idx >= 0 ? idx + nameBase : null
}

function isValidCronField(
  text: string,
  min: number,
  max: number,
  names?: readonly string[],
  nameBase = 0,
): boolean {
  if (!text) return false
  for (const part of text.split(',')) {
    if (!part) return false
    const segments = part.split('/')
    if (segments.length > 2) return false
    const [rangeText, stepText] = segments
    if (!rangeText) return false
    if (stepText !== undefined && (!/^\d+$/.test(stepText) || Number(stepText) < 1)) {
      return false
    }
    if (rangeText === '*') continue
    if (rangeText.includes('-')) {
      const bounds = rangeText.split('-')
      if (bounds.length !== 2 || !bounds[0] || !bounds[1]) return false
      const lo = parseCronToken(bounds[0], names, nameBase)
      const hi = parseCronToken(bounds[1], names, nameBase)
      if (lo === null || hi === null || lo > hi || lo < min || hi > max) return false
    } else {
      const val = parseCronToken(rangeText, names, nameBase)
      if (val === null || val < min || val > max) return false
    }
  }
  return true
}

/** 校验标准 5 段式 Cron 表达式（minute hour day-of-month month day-of-week） */
export function isValidPackCronExpression(expr: string): boolean {
  if (typeof expr !== 'string') return false
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5 || !fields[0]) return false
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string]
  return (
    isValidCronField(minute, 0, 59) &&
    isValidCronField(hour, 0, 23) &&
    isValidCronField(dom, 1, 31) &&
    isValidCronField(month, 1, 12, CRON_MONTH_NAMES, 1) &&
    isValidCronField(dow, 0, 7, CRON_DOW_NAMES, 0)
  )
}

export const PackCronSchema = NonEmptyTrimmedString.refine(isValidPackCronExpression, {
  message: 'cron must be a valid 5-field cron expression',
})

// ---------------------------------------------------------------- Pack 子结构

export const PackSkillSchema = z.object({
  name: NonEmptyTrimmedString,
  description: NonEmptyTrimmedString,
  markdown: NonEmptyTrimmedString,
})
export type PackSkill = z.infer<typeof PackSkillSchema>

export const PackRoutineSchema = z.object({
  title: NonEmptyTrimmedString,
  cron: PackCronSchema,
  prompt: NonEmptyTrimmedString,
  role_id: NonEmptyTrimmedString,
  timezone: NonEmptyTrimmedString.optional(),
})
export type PackRoutine = z.infer<typeof PackRoutineSchema>

export const PackAssetRulesSchema = z.union([
  z.record(z.string(), z.unknown()),
  z.array(z.record(z.string(), z.unknown())),
])
export type PackAssetRules = z.infer<typeof PackAssetRulesSchema>

// ---------------------------------------------------------------- 主 Pack / 列表 / 导入结果 Schema

export const LaresPackSchema = z.object({
  schema: z.literal(LARES_PACK_SCHEMA),
  pack_id: NonEmptyTrimmedString,
  name: NonEmptyTrimmedString,
  version: NonEmptyTrimmedString,
  author: NonEmptyTrimmedString,
  description: NonEmptyTrimmedString,
  tags: z.array(NonEmptyTrimmedString),
  roles: z.array(RoleTemplateSchema),
  skills: z.array(PackSkillSchema),
  routines: z.array(PackRoutineSchema),
  asset_rules: PackAssetRulesSchema.optional(),
  source: PackSourceSchema.optional(),
  installed: z.boolean().optional(),
})
export type LaresPack = z.infer<typeof LaresPackSchema>

export const PackListResponseSchema = z.object({
  items: z.array(LaresPackSchema),
  total: z.number().int().nonnegative(),
})
export type PackListResponse = z.infer<typeof PackListResponseSchema>

export const PackImportResultSchema = z.object({
  schema: z.literal(LARES_PACK_IMPORT_RESULT_SCHEMA).default(LARES_PACK_IMPORT_RESULT_SCHEMA),
  pack_id: NonEmptyTrimmedString,
  name: NonEmptyTrimmedString.optional(),
  version: NonEmptyTrimmedString.optional(),
  roles_imported: z.number().int().nonnegative(),
  roles_skipped: z.number().int().nonnegative().default(0),
  skills_imported: z.number().int().nonnegative(),
  skills_skipped: z.number().int().nonnegative().default(0),
  routines_imported: z.number().int().nonnegative(),
  routines_skipped: z.number().int().nonnegative().default(0),
  idempotent: z.boolean().default(true),
  imported_at: NonEmptyTrimmedString,
})
export type PackImportResult = z.infer<typeof PackImportResultSchema>

export { sanitizePackValue } from './pack-redaction'
