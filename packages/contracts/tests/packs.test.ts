import { describe, expect, test } from 'bun:test'
import {
  HIRING_ROLE_TEMPLATE_SCHEMA,
  LARES_PACK_IMPORT_RESULT_SCHEMA,
  LARES_PACK_SCHEMA,
  LaresPackSchema,
  PACKS_API,
  PackImportResultSchema,
  PackListResponseSchema,
  isValidPackCronExpression,
  type LaresPack,
} from '../src'

function makeValidPack(overrides: Partial<LaresPack> = {}): LaresPack {
  return {
    schema: LARES_PACK_SCHEMA,
    pack_id: 'pack_indie_saas_opc',
    name: 'Indie SaaS 一人公司包',
    version: '1.0.0',
    author: 'Lares Official',
    description: '涵盖幕僚长、全栈开发、QA 验收与个人资产管家的全套一人公司配置。',
    tags: ['saas', 'opc', 'release'],
    roles: [
      {
        schema: HIRING_ROLE_TEMPLATE_SCHEMA,
        role_id: 'role_fullstack_eng',
        display_name: '全栈工程师',
        title: 'Full-Stack Engineer',
        summary: '负责前后端与自动化测试',
        job_description: '按契约推进前后端功能并补齐回归验证',
        source: 'builtin',
        recommended_adapter_kind: 'claude_code',
        default_budget: { runs_per_day: 20, tokens_per_day: 200_000, warn_ratio: 0.8 },
        tags: ['fullstack', 'typescript'],
      },
    ],
    skills: [
      {
        name: 'release-preflight',
        description: '发版前全仓门禁检查清单',
        markdown: '# Release Preflight\n\n- Run typecheck, lint, test, build.',
      },
    ],
    routines: [
      {
        title: '每周发版巡检',
        cron: '0 9 * * 1',
        prompt: '检查未合并 PR 与本周测试报告并生成发版摘要。',
        role_id: 'role_fullstack_eng',
      },
    ],
    asset_rules: {
      stale_workspace_days: 30,
      subscription_warn_days: 7,
    },
    ...overrides,
  }
}

describe('packs contract', () => {
  test('PACKS_API route constants are frozen', () => {
    expect(PACKS_API).toEqual({
      list: '/v1/packs',
      import: '/v1/packs/import',
      export: '/v1/packs/export',
    })
    expect(LARES_PACK_SCHEMA).toBe('lares.pack.v1')
    expect(LARES_PACK_IMPORT_RESULT_SCHEMA).toBe('lares.pack_import_result.v1')
  })

  test('validates a complete LaresPack payload with and without asset_rules', () => {
    const valid = makeValidPack()
    const parsed = LaresPackSchema.parse(valid)
    expect(parsed.pack_id).toBe('pack_indie_saas_opc')
    expect(parsed.roles).toHaveLength(1)
    expect(parsed.skills).toHaveLength(1)
    expect(parsed.routines).toHaveLength(1)

    const { asset_rules: _omitted, ...withoutAssetRules } = valid
    const parsedNoRules = LaresPackSchema.parse(withoutAssetRules)
    expect(parsedNoRules.asset_rules).toBeUndefined()
  })

  test('validates 5-field cron expressions and rejects invalid crons', () => {
    expect(isValidPackCronExpression('0 9 * * 1')).toBe(true)
    expect(isValidPackCronExpression('*/15 * * * *')).toBe(true)
    expect(isValidPackCronExpression('30 8 * * 1-5')).toBe(true)
    expect(isValidPackCronExpression('0 2 * * sun')).toBe(true)
    expect(isValidPackCronExpression('0 0 1 jan,jun *')).toBe(true)

    const invalidCrons = [
      '',
      '   ',
      'invalid-cron',
      '* * *',
      '* * * * * *',
      '60 * * * *',
      '0 24 * * *',
      '0 9 0 * *',
      '0 9 32 * *',
      '0 9 * 13 *',
      '0 9 * * 8',
      '0 9 * * 5-1',
      '*/0 * * * *',
    ]

    for (const badCron of invalidCrons) {
      expect(isValidPackCronExpression(badCron)).toBe(false)
      const res = LaresPackSchema.safeParse(
        makeValidPack({
          routines: [
            {
              title: 'Bad Routine',
              cron: badCron,
              prompt: 'Should fail validation',
              role_id: 'role_fullstack_eng',
            },
          ],
        }),
      )
      expect(res.success).toBe(false)
    }
  })

  test('rejects missing or malformed required fields', () => {
    const valid = makeValidPack()

    expect(LaresPackSchema.safeParse({ ...valid, schema: 'lares.pack.v2' }).success).toBe(false)
    expect(LaresPackSchema.safeParse({ ...valid, pack_id: '   ' }).success).toBe(false)

    const { name: _noName, ...missingName } = valid
    expect(LaresPackSchema.safeParse(missingName).success).toBe(false)

    const { routines: _noRoutines, ...missingRoutines } = valid
    expect(LaresPackSchema.safeParse(missingRoutines).success).toBe(false)

    const { skills: _noSkills, ...missingSkills } = valid
    expect(LaresPackSchema.safeParse(missingSkills).success).toBe(false)

    const badSkill = LaresPackSchema.safeParse(
      makeValidPack({
        skills: [{ name: '', description: 'desc', markdown: '# md' }],
      }),
    )
    expect(badSkill.success).toBe(false)

    const badRole = LaresPackSchema.safeParse(
      makeValidPack({
        roles: [{ ...valid.roles[0]!, role_id: '' }],
      }),
    )
    expect(badRole.success).toBe(false)
  })

  test('validates PackListResponseSchema and PackImportResultSchema', () => {
    const pack = makeValidPack({ source: 'official', installed: false })
    const list = PackListResponseSchema.parse({
      items: [pack],
      total: 1,
    })
    expect(list.total).toBe(1)
    expect(list.items[0]?.pack_id).toBe('pack_indie_saas_opc')

    expect(PackListResponseSchema.safeParse({ items: [pack], total: -1 }).success).toBe(false)
    expect(PackListResponseSchema.safeParse({ items: [{ bad: true }], total: 1 }).success).toBe(false)

    const resultMinimal = PackImportResultSchema.parse({
      pack_id: 'pack_indie_saas_opc',
      roles_imported: 1,
      skills_imported: 1,
      routines_imported: 1,
      imported_at: '2026-11-27T10:50:00Z',
    })
    expect(resultMinimal.schema).toBe(LARES_PACK_IMPORT_RESULT_SCHEMA)
    expect(resultMinimal.roles_skipped).toBe(0)
    expect(resultMinimal.idempotent).toBe(true)

    expect(
      PackImportResultSchema.safeParse({
        pack_id: 'pack_indie_saas_opc',
        roles_imported: -1,
        skills_imported: 0,
        routines_imported: 0,
        imported_at: '2026-11-27T10:50:00Z',
      }).success,
    ).toBe(false)
  })
})
