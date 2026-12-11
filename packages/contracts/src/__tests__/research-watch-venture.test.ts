import { describe, expect, it } from 'bun:test'
import {
  DEFAULT_OPPORTUNITY_DIMENSIONS,
  MAX_BATCH_RESEARCH_URLS,
  OPPORTUNITY_MATRIX_SCHEMA,
  OpportunityMatrixSchema,
  ResearchBatchIngestRequestSchema,
  VENTURE_LAUNCH_RECEIPT_SCHEMA,
  VentureLaunchReceiptSchema,
  WATCH_RULE_SCHEMA,
  WatchRuleCreateInputSchema,
  WatchRuleSchema,
  computeWeightedOpportunityScore,
} from '../research-watch-venture'

describe('research-watch-venture shared contracts (DOM-free)', () => {
  it('enforces research batch ingest URL bounds and input requirement', () => {
    expect(() => ResearchBatchIngestRequestSchema.parse({})).toThrow()
    const ok = ResearchBatchIngestRequestSchema.parse({
      raw_text: 'Check https://github.com/sindresorhus/awesome and https://github.com/n8n-io/n8n',
    })
    expect(ok.raw_text).toContain('github.com')

    const tooMany = Array.from({ length: MAX_BATCH_RESEARCH_URLS + 1 }, (_, i) => `https://example.com/${i}`)
    expect(() => ResearchBatchIngestRequestSchema.parse({ urls: tooMany })).toThrow()
  })

  it('computes deterministic weighted scores and validates lares.opportunity_matrix.v1', () => {
    const weighted = computeWeightedOpportunityScore(
      { startup_cost: 5, tech_barrier: 4, monetization_ease: 4.5, personal_fit: 4 },
      DEFAULT_OPPORTUNITY_DIMENSIONS,
    )
    expect(weighted).toBe(4.4)

    const matrix = OpportunityMatrixSchema.parse({
      schema: OPPORTUNITY_MATRIX_SCHEMA,
      matrix_ref: 'mat_demo_01',
      owner_ref: 'yeisme',
      bundle_ref: 'rb_demo_01',
      title: '8 个开源仓库掘金机会评估矩阵',
      prompt: '按启动成本、技术门槛、变现难度排序选出 Top-3',
      scoring_engine: 'gemini_decision_1',
      personalized_with_memory: true,
      deep_mode_used: false,
      dimensions: [...DEFAULT_OPPORTUNITY_DIMENSIONS],
      candidates: [
        {
          candidate_id: 'cand_1',
          rank: 1,
          title: 'n8n 行业自动化工作流模板商店',
          tagline: '低启动成本封装高频垂直自动化模板与托管部署',
          category: '自动化服务',
          scores: { startup_cost: 4.8, tech_barrier: 4.2, monetization_ease: 4.6, personal_fit: 4.5 },
          weighted_score: 4.54,
          confidence: 0.91,
          recommended_for_solo: true,
          rationale: '社区需求强、可复用模板资产化交付',
          risks: ['模板同质化需绑定行业私域'],
          source_urls: ['https://github.com/n8n-io/n8n'],
          github_stars: 68000,
          execution_plan: {
            goal_title: '2 周上线首批 5 套 n8n 商业工作流模板包',
            goal_criteria: '完成 5 套可一键导入模板并拿到首批 3 位付费试用客户',
            suggested_bot_name: '自动化产品经理',
            suggested_bot_role: '拆解客户需求并维护工作流模板',
            suggested_team_name: 'AI 自动化掘金小队',
            milestones: [
              {
                title: '选定 3 个高付费痛点场景',
                description: '调研电商/内容/出海客服自动化需求',
                acceptance_criteria: '输出带报价梯度的场景矩阵文档',
              },
            ],
          },
        },
      ],
      top_pick_ids: ['cand_1'],
      estimated_input_tokens: 18400,
      estimated_output_tokens: 0,
      created_at: '2026-12-08T14:00:00Z',
    })
    expect(matrix.estimated_output_tokens).toBe(0)
    expect(matrix.candidates[0]?.weighted_score).toBe(4.54)
  })

  it('validates lares.watch_rule.v1 and lares.venture_launch_receipt.v1', () => {
    const createInput = WatchRuleCreateInputSchema.parse({
      display_name: 'n8n Release 异动哨兵',
      kind: 'github_release',
      url: 'https://github.com/n8n-io/n8n',
      interval_minutes: 60,
      condition: { operator: 'changed' },
      on_change: { notify_channels: ['feishu'], semantic_filter_prompt: '是否包含重大 AI 节点更新？' },
    })
    expect(createInput.kind).toBe('github_release')

    const rule = WatchRuleSchema.parse({
      schema: WATCH_RULE_SCHEMA,
      watch_ref: 'watch_01',
      owner_ref: 'yeisme',
      display_name: createInput.display_name,
      kind: createInput.kind,
      url: createInput.url,
      state: 'active',
      interval_minutes: 60,
      cooldown_minutes: 30,
      max_checks_per_hour: 6,
      condition: createInput.condition,
      on_change: createInput.on_change,
      tags: ['github'],
      zero_llm_unchanged_count: 14,
      trigger_count: 1,
      revision: 1,
      created_at: '2026-12-08T14:00:00Z',
      updated_at: '2026-12-08T14:00:00Z',
    })
    expect(rule.zero_llm_unchanged_count).toBe(14)

    const receipt = VentureLaunchReceiptSchema.parse({
      schema: VENTURE_LAUNCH_RECEIPT_SCHEMA,
      venture_ref: 'ven_01',
      owner_ref: 'yeisme',
      matrix_ref: 'mat_demo_01',
      candidate_id: 'cand_1',
      candidate_title: 'n8n 行业自动化工作流模板商店',
      idempotency_key: 'idem_launch_01',
      goal_ref: 'goal_01',
      todo_refs: ['todo_01', 'todo_02'],
      bot_ref: 'bot_01',
      team_ref: 'team_01',
      watch_refs: ['watch_01'],
      routine_refs: [],
      artifact_ref: 'art_01',
      launched_at: '2026-12-08T14:10:00Z',
    })
    expect(receipt.todo_refs).toHaveLength(2)
  })
})
