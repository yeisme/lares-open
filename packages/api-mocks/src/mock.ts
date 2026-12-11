import type {
  BotFallbackPolicy,
  BotFallbackStep,
  BotModelTier,
  BotProfileItem,
  GoalItem,
  TodoCommentItem,
  TodoItem,
} from '@pa/contracts'
import type { MockTodoLedger } from './mock-todos'

export const DEMO_LAUNCH_GOAL_REF = 'goal_q4_launch_04'

export const DEMO_LAUNCH_GOAL: GoalItem = {
  ref: DEMO_LAUNCH_GOAL_REF,
  owner_ref: 'yeisme',
  revision: 3,
  digest: 'sha256:q4launch04a1b2',
  title: 'Q4 产品发布与宣发',
  success_criteria: '完成产品发布说明、60 秒宣发短片、全量门禁验收并经 Tier 2 审批后外发公告。',
  status: 'active',
  next_check_at: '2026-11-08T09:00:00Z',
  budget_remaining: 40,
  created_at: '2026-11-05T08:00:00Z',
  updated_at: '2026-11-08T02:05:00Z',
}

export interface DemoBotModelPreset {
  role_summary?: string
  model_tier: BotModelTier
  model_override?: { provider_id?: string; model: string }
  fallback_chain: BotFallbackStep[]
  fallback_policy: BotFallbackPolicy
}

export const DEMO_BOT_MODEL_CONFIGS: Record<string, DemoBotModelPreset> = {
  bot_hermes_steward: {
    role_summary: '日常总管与发布统筹：盯紧 Q4 发布节奏、晨报与 Tier 2 外发审批。',
    model_tier: 'balanced_work',
    fallback_chain: [
      { kind: 'model', model_tier: 'fast_daily', on_error: ['rate_limit', 'timeout', 'unavailable'] },
      { kind: 'runtime', runtime_ref: 'rt_pa_native', on_error: ['unavailable'] },
    ],
    fallback_policy: { max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: true },
  },
  bot_pinax_archivist: {
    role_summary: 'Pinax 归档与物料整理助手：沉淀会议纪要、复盘证据与演示素材。',
    model_tier: 'fast_daily',
    fallback_chain: [
      { kind: 'model', model_tier: 'router_chat', on_error: ['rate_limit', 'timeout'] },
    ],
    fallback_policy: { max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: false },
  },
  bot_research_lead: {
    role_summary: '深度调研与技术审校组长：拆解架构评审、QA 门禁与竞品分析。',
    model_tier: 'deep_reasoning',
    fallback_chain: [
      { kind: 'model', model_tier: 'balanced_work', on_error: ['rate_limit', 'timeout', 'unavailable'] },
      { kind: 'model', model_tier: 'fast_daily', on_error: ['any'] },
    ],
    fallback_policy: { max_hops: 3, fail_closed_on_exhausted: true, notify_in_chat: true },
  },
  bot_drama_writer: {
    role_summary: '剧本与分镜编导：负责短剧分镜脚本、旁白台词与宣发故事线。',
    model_tier: 'balanced_work',
    fallback_chain: [
      { kind: 'model', model_tier: 'fast_daily', on_error: ['rate_limit', 'timeout'] },
    ],
    fallback_policy: { max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: true },
  },
  bot_media_producer: {
    role_summary: '音视频制作助手：调度 Sonora 配音、Eikona 关键帧与宣发片合成。',
    model_tier: 'balanced_work',
    fallback_chain: [
      { kind: 'model', model_tier: 'fast_daily', on_error: ['rate_limit', 'unavailable'] },
    ],
    fallback_policy: { max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: true },
  },
}

export function enrichMockBotsWithModelConfig(bots: BotProfileItem[]): BotProfileItem[] {
  return bots.map((b) => {
    const preset = DEMO_BOT_MODEL_CONFIGS[b.bot_ref]
    if (!preset) return b
    return {
      ...b,
      ...(preset.role_summary && !b.role_summary ? { role_summary: preset.role_summary } : {}),
      ...(b.model_tier ? {} : { model_tier: preset.model_tier }),
      ...(b.model_override ? {} : preset.model_override ? { model_override: preset.model_override } : {}),
      ...(b.fallback_chain ? {} : { fallback_chain: structuredClone(preset.fallback_chain) }),
      ...(b.fallback_policy ? {} : { fallback_policy: structuredClone(preset.fallback_policy) }),
    }
  })
}

function makeComment(
  ref: string,
  authorKind: TodoCommentItem['author_kind'],
  body: string,
  createdAt: string,
  authorRef?: string,
): TodoCommentItem {
  return {
    comment_ref: ref,
    author_kind: authorKind,
    ...(authorRef ? { author_ref: authorRef } : {}),
    body,
    created_at: createdAt,
  }
}

/**
 * 在 MockTodoLedger 中写入 6 个归属「Q4 产品发布与宣发」目标的 DAG 关联任务（无环）：
 * 1. 定稿发布规格与卖点 (done)
 * 2. 撰写中英文 Release Notes (doing, blocked_by #1)
 * 3. 制作 60 秒宣发短片物料 (doing, blocked_by #1)
 * 4. 全量门禁与回归验收 (open, pending_confirm draft, blocked_by #2)
 * 5. 打包新闻稿与外发审批预览 (open, pending_confirm draft, blocked_by #2 & #3)
 * 6. 执行发布公告与复盘归档 (blocked, blocked_by #4 & #5)
 */
export function seedDemoLaunchDagTodos(ledger: MockTodoLedger): TodoItem[] {
  if (!ledger.enabled) return []
  const created: TodoItem[] = []

  const t1 = ledger.create(
    {
      title: '定稿 Q4 产品发布规格与核心卖点',
      body: '对齐多栏分屏工作台、DAG 依赖规划与模型故障降级链的核心演示口径。',
      priority: 'p0',
      assignee: { kind: 'bot', ref: 'bot_research_lead' },
      goal_ref: DEMO_LAUNCH_GOAL_REF,
      tags: ['Q4发布', '规格'],
      due_at: '2026-11-08T10:00:00Z',
      start_at: '2026-11-06T02:00:00Z',
    },
    'demo_q4_1_spec',
    {
      status: 'done',
      source: 'bot',
      worktree_branch: 'lares/q4-launch-spec',
      acceptance_criteria: '完成发布范围冻结、卖点对照表与评审签字。',
      usage_rollup: {
        total_tokens: 18420,
        prompt_tokens: 12100,
        completion_tokens: 6320,
        cost_minor: 14,
        currency: 'USD',
        model_ref: 'claude-sonnet-4-5',
        run_count: 2,
      },
      comments: [
        makeComment('cmt_q4_1', 'user', '核心卖点已确认，重点突出零黑盒和原生工具门禁。', '2026-11-07T14:20:00Z'),
      ],
      status_note: '你已确认完成（不代表 Goal 完成）。',
    },
  ).todo
  created.push(t1)

  const t2 = ledger.create(
    {
      title: '撰写 Q4 Release Notes 与 CLI 迁移指南',
      body: '整理新能力变更摘要、配置迁移示例及已知限制说明。',
      priority: 'p0',
      assignee: { kind: 'bot', ref: 'bot_hermes_steward' },
      goal_ref: DEMO_LAUNCH_GOAL_REF,
      blocked_by: [t1.todo_ref],
      tags: ['Q4发布', '文档'],
      due_at: '2026-11-09T04:00:00Z',
      start_at: '2026-11-07T04:00:00Z',
    },
    'demo_q4_2_notes',
    {
      status: 'doing',
      source: 'bot',
      worktree_branch: 'lares/q4-release-notes',
      acceptance_criteria: '中英文 Release Notes 无断链，CLI 示例全部实测可执行。',
      usage_rollup: {
        total_tokens: 9640,
        prompt_tokens: 6200,
        completion_tokens: 3440,
        cost_minor: 8,
        currency: 'USD',
        model_ref: 'gpt-4o',
        run_count: 1,
      },
      comments: [
        makeComment('cmt_q4_2', 'bot', '中文初稿已完成，正在校验 lares-node 升级命令行片段。', '2026-11-08T01:30:00Z', 'bot_hermes_steward'),
      ],
      review_needed: true,
      status_note: '初稿待审阅，可留言返工或确认。',
    },
  ).todo
  created.push(t2)

  const t3 = ledger.create(
    {
      title: '制作 60 秒宣发短片脚本与关键帧截图包',
      body: '串联多栏拖拽分屏、DAG 视图与资产预览器演示画面。',
      priority: 'p1',
      assignee: { kind: 'bot', ref: 'bot_pinax_archivist' },
      goal_ref: DEMO_LAUNCH_GOAL_REF,
      blocked_by: [t1.todo_ref],
      tags: ['Q4发布', '宣发'],
      due_at: '2026-11-09T08:00:00Z',
      start_at: '2026-11-07T08:00:00Z',
    },
    'demo_q4_3_video',
    {
      status: 'doing',
      source: 'bot',
      worktree_branch: 'lares/q4-demo-assets',
      acceptance_criteria: '产出 1080p 关键帧包、配音台词脚本与字幕轨文件。',
      usage_rollup: {
        total_tokens: 5120,
        prompt_tokens: 3400,
        completion_tokens: 1720,
        cost_minor: 4,
        currency: 'USD',
        model_ref: 'gpt-4o-mini',
        run_count: 1,
      },
      comments: [
        makeComment('cmt_q4_3', 'user', '第 25 秒记得切到 DAG 规划图，展示阻塞边高亮效果。', '2026-11-08T01:48:00Z'),
      ],
    },
  ).todo
  created.push(t3)

  const t4 = ledger.create(
    {
      title: '执行全量门禁检查与发布候选回归验证',
      body: '运行 typecheck、前后端单测、UI 选择器门禁与桌面构建核验。',
      priority: 'p0',
      assignee: { kind: 'team', ref: 'team_research_cell' },
      goal_ref: DEMO_LAUNCH_GOAL_REF,
      blocked_by: [t2.todo_ref],
      tags: ['Q4发布', 'QA'],
      due_at: '2026-11-10T02:00:00Z',
      start_at: '2026-11-09T02:00:00Z',
    },
    'demo_q4_4_qa',
    {
      status: 'open',
      source: 'bot',
      draft_status: 'pending_confirm',
      use_worktree: true,
      worktree_branch: 'lares/q4-qa-gate',
      acceptance_criteria: 'typecheck、vitest、bun test 与 check-ui-selectors 全部零失败通过。',
      usage_rollup: {
        total_tokens: null,
        prompt_tokens: null,
        completion_tokens: null,
        cost_minor: null,
        run_count: 0,
      },
      comments: [
        makeComment('cmt_q4_4', 'system', '由总管 Bot 提议的隔离任务草稿，确认后将在独立 worktree 中派发。', '2026-11-08T01:55:00Z'),
      ],
    },
  ).todo
  created.push(t4)

  const t5 = ledger.create(
    {
      title: '打包媒体新闻稿与飞书群外发审批预览',
      body: '整合 Release Notes 与短片物料，生成 Tier 2 审批预览包。',
      priority: 'p1',
      assignee: { kind: 'bot', ref: 'bot_hermes_steward' },
      goal_ref: DEMO_LAUNCH_GOAL_REF,
      blocked_by: [t2.todo_ref, t3.todo_ref],
      tags: ['Q4发布', '审批'],
      due_at: '2026-11-10T06:00:00Z',
      start_at: '2026-11-09T06:00:00Z',
    },
    'demo_q4_5_press',
    {
      status: 'open',
      source: 'bot',
      draft_status: 'pending_confirm',
      use_worktree: true,
      worktree_branch: 'lares/q4-press-kit',
      acceptance_criteria: '新闻稿定稿入库并生成可核对的 Tier 2 群发摘要预览。',
      usage_rollup: {
        total_tokens: null,
        prompt_tokens: null,
        completion_tokens: null,
        cost_minor: null,
        run_count: 0,
      },
      comments: [
        makeComment('cmt_q4_5', 'user', '新闻稿请补充 0 token 本地直达的实测延迟数字。', '2026-11-08T02:02:00Z'),
      ],
    },
  ).todo
  created.push(t5)

  const t6 = ledger.create(
    {
      title: '触发正式发布公告并归档 Q4 发布复盘',
      body: '等待 QA 验收和新闻稿审批就绪后，执行受控公告发布与成果归档。',
      priority: 'p0',
      assignee: { kind: 'bot', ref: 'bot_hermes_steward' },
      goal_ref: DEMO_LAUNCH_GOAL_REF,
      blocked_by: [t4.todo_ref, t5.todo_ref],
      tags: ['Q4发布', '上线'],
      due_at: '2026-11-11T08:00:00Z',
      start_at: '2026-11-10T08:00:00Z',
    },
    'demo_q4_6_ship',
    {
      status: 'blocked',
      source: 'manual',
      worktree_branch: 'lares/q4-ship-launch',
      acceptance_criteria: '拿到正式公告回执并完成 Q4 发布复盘归档（需人类点击确认 Goal 完成）。',
      usage_rollup: {
        total_tokens: null,
        prompt_tokens: null,
        completion_tokens: null,
        cost_minor: null,
        run_count: 0,
      },
      comments: [
        makeComment('cmt_q4_6', 'user', '必须等 QA 门禁与新闻稿审批都通过后再解锁本节点。', '2026-11-08T02:06:00Z'),
      ],
      status_note: '等待前置门禁验收与新闻稿草稿确认。',
    },
  ).todo
  created.push(t6)

  return created
}
