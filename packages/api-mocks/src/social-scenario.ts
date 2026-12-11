import {
  parseAppearance,
  parseBlueprint,
  parseOrgPack,
  sealManifest,
  type BlueprintPermission,
  type BotBlueprint,
  type CanvasDiffHunk,
  type GenUiBlock,
  type GroupOrchestration,
  type LiveStage,
  type Mission,
  type ModelTier,
  type OrgArchetype,
  type OrgPack,
  type OrgSpace,
  type RhythmBrief,
  type SoulArchetype,
  type SoulTone,
  type StationProp,
  type TasteRule,
} from '@pa/contracts'
import { diffBlocks, initOrchestration, toOrchestration, rulingMatrix, deriveStage } from '@pa/client-core'

// ---------------------------------------------------------------- mock 场景
type BpSeed = [id: string, name: string, role: string, arch: SoulArchetype, tone: SoulTone, prop: StationProp, spaces: OrgArchetype[], tier: ModelTier, skills: string[], connectors: string[]]
const BP_SEEDS: BpSeed[] = [
  ['cos', '参谋长', 'Chief of Staff', 'strategist', 'executive_concise', 'executive_desk', ['company'], 'balanced_work', ['planning'], ['feishu']],
  ['product_planner', '产品策划', 'Product Planner', 'creator', 'socratic_challenger', 'executive_desk', ['company'], 'balanced_work', ['prd'], []],
  ['fullstack_architect', '全栈架构师', 'Full-stack Architect', 'executor', 'rigorous_analytical', 'coder_dual_screen', ['company'], 'deep_reasoning', ['code_review', 'refactor'], ['gitea']],
  ['qa_auditor', '质量审计', 'QA Auditor', 'guardian', 'rigorous_analytical', 'coder_dual_screen', ['company'], 'balanced_work', ['test_plan'], []],
  ['market_intel', '市场情报', 'Market Intel', 'challenger', 'rigorous_analytical', 'scholar_bookshelf', ['company', 'town'], 'balanced_work', ['research'], ['web_search']],
  ['harsh_reviewer', '毒舌评审', 'Harsh Reviewer', 'challenger', 'socratic_challenger', 'executive_desk', ['company', 'town'], 'deep_reasoning', ['critique'], []],
  ['growth_hacker', '增长黑客', 'Growth Hacker', 'creator', 'executive_concise', 'executive_desk', ['company', 'town'], 'balanced_work', ['growth'], []],
  ['expense_accountant', '记账会计', 'Expense Accountant', 'steward', 'warm_supportive', 'family_bar', ['family', 'company'], 'fast_daily', ['ledger'], []],
  ['family_butler', '家庭管家', 'Family Butler', 'steward', 'warm_supportive', 'family_bar', ['family'], 'fast_daily', ['household'], []],
  ['nutritionist', '营养师', 'Nutritionist', 'guardian', 'warm_supportive', 'family_bar', ['family'], 'fast_daily', ['diet'], []],
  ['study_tutor', '学习导师', 'Study Tutor', 'guardian', 'socratic_challenger', 'scholar_bookshelf', ['family'], 'balanced_work', ['tutoring'], []],
  ['travel_planner', '行程策划', 'Travel & Anniversary Planner', 'creator', 'warm_supportive', 'family_bar', ['family'], 'fast_daily', ['itinerary'], []],
  ['manju_producer', '漫剧制片', 'Manju Producer', 'strategist', 'executive_concise', 'artist_easel', ['town'], 'balanced_work', ['production'], ['scaena']],
  ['hot_topic_catcher', '热点捕手', 'Hot Topic Catcher', 'executor', 'executive_concise', 'town_stall', ['town'], 'fast_daily', ['hotlist'], ['manju_hotlist']],
  ['scriptwriter', '编剧', 'Scriptwriter', 'creator', 'warm_supportive', 'artist_easel', ['town'], 'deep_reasoning', ['screenplay'], ['auctra']],
  ['visual_artist', '视觉美术', 'Visual Artist', 'creator', 'warm_supportive', 'artist_easel', ['town'], 'balanced_work', ['concept_art'], ['eikona']],
  ['storyboard_director', '分镜导演', 'Storyboard Director', 'strategist', 'rigorous_analytical', 'artist_easel', ['town'], 'balanced_work', ['storyboard'], ['scaena']],
  ['research_analyst', '投研分析师', 'Research Analyst', 'strategist', 'rigorous_analytical', 'scholar_bookshelf', ['town'], 'deep_reasoning', ['equity_research'], ['web_search']],
  ['scholar_librarian', '学者馆员', 'Scholar Librarian', 'steward', 'warm_supportive', 'scholar_bookshelf', ['town'], 'balanced_work', ['archive'], ['pinax']],
  ['sop_extractor', 'SOP 萃取师', 'SOP Extractor', 'steward', 'rigorous_analytical', 'executive_desk', ['company', 'town'], 'balanced_work', ['playbook'], []],
]
const BP_DESC: Record<string, string> = {
  "cos": "统筹日程与优先级，把零散事项收成每日简报和待决清单。",
  "product_planner": "把想法拆成需求文档与验收标准，追问到边界条件为止。",
  "fullstack_architect": "评审方案、拆分模块并推进重构，改动只以提案形式给你过目。",
  "qa_auditor": "按需求写测试计划，逐项核对验收，把缺陷整理成可复现清单。",
  "market_intel": "跟踪竞品与行业动态，带来源地给出要点和判断。",
  "harsh_reviewer": "用最挑剔的眼光评审方案与稿件，只指问题、不留客套。",
  "growth_hacker": "围绕指标设计增长实验，复盘每一轮的投入与回报。",
  "expense_accountant": "记录日常开销、按类别汇总，月底对账并提醒超支。",
  "family_butler": "安排家务、采买与账单提醒，让全家的琐事有人盯。",
  "nutritionist": "按口味与目标排一周菜单，列好采买清单并标出热量。",
  "study_tutor": "按进度出题、讲解错题，用提问引导孩子自己想明白。",
  "travel_planner": "规划行程与纪念日安排，预订前先列好预算与备选。",
  "manju_producer": "统筹漫剧从选题到成片的排期，盯进度与各环节交付。",
  "hot_topic_catcher": "盯住热榜与话题趋势，挑出适合改编的选题并附理由。",
  "scriptwriter": "把选题写成分集剧本，保持人物口吻与节奏一致。",
  "visual_artist": "依据剧本出概念图与角色设定，保持整部作品的画风统一。",
  "storyboard_director": "把剧本拆成镜头表，标注景别、运镜和时长。",
  "research_analyst": "做公司与行业研究，数据与结论分开写清、附出处。",
  "scholar_librarian": "整理资料与文献，建立可检索的归档与引用索引。",
  "sop_extractor": "从已完成的工作里萃取可复用流程，沉淀成步骤清单。"
}
const BP_HEADS = ['round', 'box', 'capsule', 'bean'] as const
const BP_EARS = ['none', 'cat', 'bear', 'antenna'] as const
const BP_EYES = ['dots', 'arcs', 'visor', 'bars'] as const
const BP_ACC: Array<string[]> = [[], ['glasses'], ['headset'], ['hat'], ['glasses', 'headset']]
/** 每份蓝图一套互不相同的外观：色相按序号拉开（黄金角），头 / 耳 / 眼 / 配件轮换；先过 parseAppearance 归一，摘要才与客户端重算一致 */
function mockLook(i: number, id: string) {
  const hue = Math.round((i * 137.5 + 24) % 360)
  const raw = {
    v: 1, body: { head: BP_HEADS[(i + (id.length % 2)) % 4], torso: (['capsule', 'pear', 'box'] as const)[i % 3], limbs: 'stub', ears: BP_EARS[(i * 3 + 1) % 4], size: 1, proportions: { head: 1, torso: 1, arm: 1 } },
    palette: { hue, accent_hue: (hue + 150) % 360, tone: 'matte' }, face: { eyes: BP_EYES[(i + 1) % 4], mouth: 'none' },
    accessories: BP_ACC[(i * 2 + 1) % BP_ACC.length], posture: 'seated', actions: [], bindings: {},
  }
  return parseAppearance(raw, hue)
}
const PERMS: BlueprintPermission[] = ['read_memory_scoped', 'join_group_chat', 'propose_writes']

export function buildBlueprints(): BotBlueprint[] {
  return BP_SEEDS.map(([id, name, role, arch, tone, prop, spaces, tier, skills, connectors], i) => {
    const sealed = sealManifest({
      schema: 'assistant.marketplace.v1' as const, kind: 'bot_blueprint' as const, blueprint_id: `bp_${id}`, name, role_title: role,
      summary: BP_DESC[id] ?? `${name}：${role}`, appearance: mockLook(i, id), archetype: arch, tone, station_prop: prop,
      space_archetypes: spaces, model_tier: tier, skill_refs: skills, mcp_tool_scopes: [], connector_refs: connectors, permissions: PERMS,
    })
    const r = parseBlueprint(sealed)
    if (!r.ok) throw new Error(`mock blueprint ${id} invalid: ${r.reason}`)
    return r.value
  })
}
const PACK_SEEDS: Array<[id: string, name: string, arch: OrgArchetype, bps: string[], groups: string[]]> = [
  ['pack_solo_software', '一人独立软件公司', 'company', ['cos', 'product_planner', 'fullstack_architect', 'qa_auditor', 'market_intel'], ['高管总办', '研发交付群', '情报雷达群']],
  ['pack_manju_studio', 'AI 漫剧连载工作室', 'town', ['manju_producer', 'hot_topic_catcher', 'scriptwriter', 'visual_artist', 'storyboard_director', 'harsh_reviewer'], ['跨工坊剧组']],
  ['pack_warm_family', '全能温馨数字家庭', 'family', ['family_butler', 'expense_accountant', 'nutritionist', 'study_tutor', 'travel_planner'], ['客厅一家人', '家庭账本与采购', '健康与日程关怀']],
  ['pack_research_town', '投研与知识探索小镇', 'town', ['research_analyst', 'scholar_librarian', 'market_intel', 'hot_topic_catcher', 'growth_hacker'], ['小镇中心广场']],
]
const PACK_DESC: Record<string, string> = {
  pack_solo_software: '一个人做软件的整套班底：从需求、开发、测试到市场情报，配高管总办与研发交付两个群。',
  pack_manju_studio: '连载漫剧的流水线班子：选题、剧本、美术、分镜到制片统筹，另设毒舌评审把关。',
  pack_warm_family: '一家人的日常管家团：家务、记账、饮食、学习与出行，各有群聊互相照应。',
  pack_research_town: '做投研与知识整理的小镇：研究、馆员、情报与热点，在中心广场碰头。',
}
export function buildOrgPacks(): OrgPack[] {
  return PACK_SEEDS.map(([id, name, archetype, bps, group_names]) => {
    const sealed = sealManifest({
      schema: 'assistant.marketplace.v1' as const, kind: 'org_pack' as const, pack_id: id, name, summary: PACK_DESC[id] ?? `${name}：${bps.length} 位成员的组织包。`,
      archetype, blueprint_refs: bps.map((b) => `bp_${b}`), group_names, permissions: PERMS,
    })
    const r = parseOrgPack(sealed)
    if (!r.ok) throw new Error(`mock pack ${id} invalid: ${r.reason}`)
    return r.value
  })
}

export interface SocialMockScenario {
  spaces: OrgSpace[]
  stages: Record<string, LiveStage>
  orchestrations: GroupOrchestration[]
  genui: GenUiBlock[]
  blueprints: BotBlueprint[]
  org_packs: OrgPack[]
  missions: Mission[]
  brief: RhythmBrief
  taste_rules: TasteRule[]
  canvas_sample: { before: string; after: string; hunks: CanvasDiffHunk[] }
}
const roster = (rows: Array<[string, string]>) => rows.map(([bot_ref, role_title]) => ({ bot_ref, role_title }))
const emptyPanels = (): OrgSpace['panels'] => ({ okr: [], pnl: [], sop: [], fridge_notes: [], care_calendar: [], bounty_board: [] })

export function buildSocialMockScenario(): SocialMockScenario {
  const company: OrgSpace = {
    schema: 'assistant.social_org.v1', space_ref: 'space_company', name: '一人公司', archetype: 'company',
    roster: roster([['bot_cos', '参谋长'], ['bot_product', '产品策划'], ['bot_fullstack', '全栈工程师'], ['bot_qa', 'QA 审计'], ['bot_intel', '市场情报']]),
    group_refs: ['grp_exec', 'grp_delivery', 'grp_radar'], budget_pool: { total_units: 1000, spent_units: 240 },
    daily_serendipity_budget_units: 1, memory_privacy: { default_tier: 'space_board' },
    panels: {
      ...emptyPanels(),
      okr: [{ objective_id: 'o1', title: '本季度上线 v1', progress: 0.45, key_results: ['完成核心流程', '10 位种子用户'] }],
      pnl: [{ department: '研发', spend_units: 180, accepted_deliverables: 6 }, { department: '情报', spend_units: null, accepted_deliverables: 2 }],
      sop: [{ step_id: 's1', title: '需求澄清', owner_ref: 'bot_product' }, { step_id: 's2', title: '实现与自测', owner_ref: 'bot_fullstack' }, { step_id: 's3', title: '验收', owner_ref: 'bot_qa' }],
    },
  }
  const family: OrgSpace = {
    schema: 'assistant.social_org.v1', space_ref: 'space_family', name: '温馨小家', archetype: 'family',
    roster: roster([['bot_butler', '管家'], ['bot_finance', '账本管家'], ['bot_health', '健康饮食顾问'], ['bot_tutor', '学习导师'], ['bot_travel', '旅行纪念日策划']]),
    group_refs: ['grp_living', 'grp_ledger', 'grp_care'], budget_pool: { total_units: 300, spent_units: 40 },
    daily_serendipity_budget_units: 1, memory_privacy: { default_tier: 'personal' },
    panels: {
      ...emptyPanels(),
      fridge_notes: [{ note_id: 'n1', text: '周六大扫除，记得买洗碗块', author_ref: 'bot_butler' }],
      care_calendar: [{ event_id: 'c1', title: '年度体检', kind: 'checkup', due_at: '2026-12-01' }, { event_id: 'c2', title: '水电费', kind: 'bill', due_at: '2026-11-20' }, { event_id: 'c3', title: '结婚纪念日', kind: 'anniversary', due_at: '2026-12-18' }],
    },
  }
  const town: OrgSpace = {
    schema: 'assistant.social_org.v1', space_ref: 'space_town', name: '创作小镇', archetype: 'town',
    roster: roster([['bot_manju_hotlist', 'Manju Hotlist'], ['bot_auctra', 'Auctra'], ['bot_eikona', 'Eikona'], ['bot_scaena', 'Scaena / SoloCut'], ['bot_pinax', 'Pinax']]),
    group_refs: ['grp_plaza', 'grp_bounty', 'grp_crew'], budget_pool: { total_units: 600, spent_units: null },
    daily_serendipity_budget_units: 1, memory_privacy: { default_tier: 'space_board' },
    panels: {
      ...emptyPanels(),
      bounty_board: [{
        bounty_id: 'b1', title: '悬赏：30 秒悬疑短剧预告', status: 'open',
        bids: [
          { bid_id: 'bid1', workshop_ref: 'bot_auctra', pitch: '我来写三幕式脚本，两轮内交付。', estimated_units: 60 },
          { bid_id: 'bid2', workshop_ref: 'bot_scaena', pitch: '先出分镜与镜头表，再配合出片。', estimated_units: null },
        ],
      }],
    },
  }
  const spaces = [company, family, town]
  const statuses: Record<string, Array<[string, string]>> = {
    space_company: [['bot_cos', 'discussing'], ['bot_product', 'discussing'], ['bot_fullstack', 'working'], ['bot_qa', 'needs_you'], ['bot_intel', 'idle']],
    space_family: [['bot_butler', 'idle'], ['bot_finance', 'archiving'], ['bot_health', 'off_duty'], ['bot_tutor', 'idle'], ['bot_travel', 'unknown']],
    space_town: [['bot_manju_hotlist', 'working'], ['bot_auctra', 'working'], ['bot_eikona', 'blocked'], ['bot_scaena', 'needs_you'], ['bot_pinax', 'archiving']],
  }
  const stages: Record<string, LiveStage> = {}
  for (const sp of spaces) {
    stages[sp.space_ref] = deriveStage(sp.space_ref, (statuses[sp.space_ref] ?? []).map(([bot_ref, status]) => ({
      bot_ref, status,
      ...(status === 'working' ? { bubble: { text: '正在改 auth 模块', sensitivity: 'personal' as const, redacted_preview: '工作中 · 已保护' } } : {}),
    })))
  }
  const hunks = diffBlocks('# 方案\n\n第一段原文。\n\n第二段原文。\n\n第三段原文。', '# 方案\n\n第一段改写后。\n\n第二段原文。\n\n第三段原文。\n\n新增结尾。', 'bot_cos')
  return {
    spaces,
    stages,
    orchestrations: ['grp_exec', 'grp_living', 'grp_plaza'].map((g) => toOrchestration(g, initOrchestration(4))),
    genui: [
      rulingMatrix('研发方案分歧：先上线还是先补测试'),
      { type: 'quest_plan', block_id: 'qp1', title: '拆解：发布 v1', quests: [{ quest_id: 'q1', title: '核心流程', depends_on: [], state: 'done' }, { quest_id: 'q2', title: '验收测试', depends_on: ['q1'], state: 'open' }] },
      { type: 'param_form', block_id: 'pf1', title: '周报参数', submit_label: '生成', fields: [{ key: 'range', label: '时间范围', kind: 'select', required: true, options: ['本周', '本月'] }] },
      { type: 'diff_proposal', block_id: 'dp1', title: '改写建议', target_ref: 'canvas_demo', revision: 3, hunks },
      { type: 'budget_receipt', block_id: 'br1', title: '本轮花费', status: 'pending', estimated_units: 30, verified_units: null, pending_units: null },
      { type: 'standup_digest', block_id: 'sd1', title: '站会', done: ['完成登录改造'], in_progress: ['补测试'], blocked: ['等待审批'] },
      { type: 'ecosystem_artifact', block_id: 'ea1', title: '分镜表', owner: 'scaena', artifact_ref: 'scaena://storyboard/ep1', preview_text: 'EP1 共 24 镜', read_only: true },
      { type: 'preference_nudge', block_id: 'pn1', title: '记住偏好？', rule_text: '标题不用感叹号', evidence_hunk_ids: ['h1'] },
    ],
    blueprints: buildBlueprints(),
    org_packs: buildOrgPacks(),
    missions: [
      { schema: 'assistant.mission.v1', mission_id: 'm1', title: '发布 v1', accountable_ref: 'me', contributors: [{ ref: 'bot_cos', kind: 'bot', role: '统筹' }, { ref: 'bot_fullstack', kind: 'bot', role: '实现' }], view: 'kanban', state: 'in_progress', deps: [], lease: { expires_at: '2026-11-11T23:00:00Z', max_uses: 5, used: 1, tier: 1, killed: false } },
      { schema: 'assistant.mission.v1', mission_id: 'm2', title: '验收测试', accountable_ref: 'me', contributors: [{ ref: 'bot_qa', kind: 'bot', role: '验收' }], view: 'dag', state: 'open', deps: ['m1'] },
    ],
    brief: {
      schema: 'assistant.rhythm.v1', brief_id: 'brief_2026-11-11_company', kind: 'morning', space_ref: 'space_company', date: '2026-11-11',
      items: [
        { item_id: 'i1', kind: 'needs_you', text: 'QA 等你批准发布检查单', sensitivity: 'personal', redacted_preview: '有 1 项等你处理' },
        { item_id: 'i2', kind: 'done', text: '昨日完成登录改造', sensitivity: 'public' },
      ],
      sparks: [{ spark_id: 'sp1', bot_refs: ['bot_product', 'bot_intel'], text: '咖啡机旁：产品策划与市场情报聊到竞品的新定价。' }],
    },
    taste_rules: [
      { schema: 'assistant.taste.v1', rule_id: 'tr1', text: '标题不用感叹号', sensitivity: 'public', source: 'canvas_reject', status: 'active' },
      { schema: 'assistant.taste.v1', rule_id: 'tr2', text: '给家人的消息语气更温和', sensitivity: 'personal', redacted_preview: '一条偏好', source: 'correction', status: 'proposed', pinax_promotion: { status: 'proposed' } },
    ],
    canvas_sample: { before: '# 方案\n\n第一段原文。\n\n第二段原文。\n\n第三段原文。', after: '# 方案\n\n第一段改写后。\n\n第二段原文。\n\n第三段原文。\n\n新增结尾。', hunks },
  }
}
