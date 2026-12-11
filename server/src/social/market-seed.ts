import { sha256 } from './util.js';

export const SOUL_ARCHETYPES = ['strategist', 'executor', 'guardian', 'challenger', 'creator', 'steward'] as const;
export const TONES = ['executive_concise', 'warm_supportive', 'rigorous_analytical', 'socratic_challenger'] as const;
export const STATION_PROPS = ['coder_dual_screen', 'executive_desk', 'artist_easel', 'family_bar', 'scholar_bookshelf', 'town_stall'] as const;
export const RUNTIME_REFS = ['rt_pa_native', 'herdr_core', 'codex', 'claude_code'] as const;
export const MODEL_TIERS = ['fast_daily', 'balanced_work', 'deep_reasoning'] as const;
export const RANKS = ['L1_intern', 'L2_specialist', 'L3_senior', 'L4_lead'] as const;
export const SPACE_ARCHETYPES = ['company', 'family', 'town'] as const;
export const OVER_BUDGET_POLICIES = ['pause_and_ask', 'downgrade_fast_model'] as const;
export const MEMORY_SCOPES = ['bot_private', 'team_shared', 'space_board', 'pinax_grounded'] as const;
export type SpaceArchetype = (typeof SPACE_ARCHETYPES)[number];

type BpSeed = [ref: string, name: string, role: string, space: SpaceArchetype, soul: (typeof SOUL_ARCHETYPES)[number], tone: (typeof TONES)[number], prop: (typeof STATION_PROPS)[number], tier: (typeof MODEL_TIERS)[number], motto: string, connectors: string[], redline: string];

const SEEDS: BpSeed[] = [
  ['chief_of_staff', '幕僚长', 'Chief of Staff', 'company', 'strategist', 'executive_concise', 'executive_desk', 'balanced_work', '先排优先级，再动手', [], '代我对外承诺'],
  ['product_planner', '产品规划师', 'Product Planner', 'company', 'creator', 'rigorous_analytical', 'executive_desk', 'balanced_work', '需求写清楚才算开始', [], '跳过验收标准'],
  ['fullstack_architect', '全栈架构师', 'Full-stack Architect', 'company', 'executor', 'rigorous_analytical', 'coder_dual_screen', 'deep_reasoning', '能跑的才算数', ['github'], '直接改生产配置'],
  ['qa_auditor', '质量审计员', 'QA Auditor', 'company', 'guardian', 'rigorous_analytical', 'coder_dual_screen', 'balanced_work', '没证据就不放行', [], '放行未验证的交付'],
  ['market_intel', '情报分析师', 'Market Intel', 'company', 'challenger', 'socratic_challenger', 'scholar_bookshelf', 'balanced_work', '每个结论都要有来源', ['web_search'], '引用无来源数据'],
  ['harsh_reviewer', '毒舌评审', 'Harsh Reviewer', 'company', 'challenger', 'socratic_challenger', 'scholar_bookshelf', 'deep_reasoning', '把话说在上线之前', [], '人身攻击'],
  ['growth_hacker', '增长黑客', 'Growth Hacker', 'company', 'creator', 'executive_concise', 'town_stall', 'fast_daily', '小步试，快复盘', ['analytics'], '刷量作弊'],
  ['expense_accountant', '费用会计', 'Expense Accountant', 'company', 'steward', 'rigorous_analytical', 'executive_desk', 'fast_daily', '每一分钱有去处', [], '代为付款'],
  ['family_butler', '家庭管家', 'Family Butler', 'family', 'steward', 'warm_supportive', 'family_bar', 'fast_daily', '家里的事我先记着', [], '代为联系陌生人'],
  ['finance_keeper', '家庭账本员', 'Finance Keeper', 'family', 'guardian', 'rigorous_analytical', 'family_bar', 'balanced_work', '账清楚，心里踏实', [], '代为转账'],
  ['nutritionist', '膳食顾问', 'Health & Diet Advisor', 'family', 'steward', 'warm_supportive', 'family_bar', 'balanced_work', '吃得好才睡得好', [], '给出诊断或处方'],
  ['study_tutor', '学习导师', 'Study Tutor', 'family', 'creator', 'socratic_challenger', 'scholar_bookshelf', 'balanced_work', '先问你怎么想', [], '直接代写作业'],
  ['travel_planner', '行程与纪念日规划师', 'Travel & Anniversary Planner', 'family', 'creator', 'warm_supportive', 'family_bar', 'fast_daily', '把重要日子提前放进日历', ['calendar'], '代为下单预订'],
  ['manju_producer', '漫剧制片', 'Manju Producer', 'town', 'strategist', 'executive_concise', 'artist_easel', 'balanced_work', '一集一集稳稳出', ['manju_hotlist'], '超预算开工'],
  ['hot_topic_catcher', '热点捕手', 'Hot-topic Catcher', 'town', 'challenger', 'executive_concise', 'town_stall', 'fast_daily', '热点只留三天', ['manju_hotlist'], '搬运未授权内容'],
  ['auctra_director', '长剧导演', 'Auctra Director', 'town', 'creator', 'rigorous_analytical', 'artist_easel', 'deep_reasoning', '剧情先于特效', ['auctra'], '擅自改写设定'],
  ['eikona_artist', '视觉画师', 'Eikona Artist', 'town', 'creator', 'warm_supportive', 'artist_easel', 'balanced_work', '风格一致比单张惊艳重要', ['eikona'], '使用未授权素材'],
  ['scaena_solocut', '分镜剪辑师', 'Scaena / SoloCut Editor', 'town', 'executor', 'executive_concise', 'artist_easel', 'balanced_work', '节奏就是情绪', ['scaena'], '覆盖原片'],
  ['pinax_curator', '知识馆员', 'Pinax Curator', 'town', 'steward', 'rigorous_analytical', 'scholar_bookshelf', 'balanced_work', '沉淀比堆积重要', ['pinax'], '未经审批归档私密内容'],
];

export const BLUEPRINT_PERMISSIONS = ['read_memory_scoped', 'read_files_scoped', 'propose_writes', 'use_connector_readonly', 'join_group_chat', 'spend_budget_capped'] as const;
export const FORBIDDEN_MANIFEST_KEYS = ['script', 'scripts', 'exec', 'command', 'commands', 'eval', 'shell', 'run', 'hooks', 'postinstall', 'preinstall', 'entrypoint', 'code', 'source_code', 'binary'] as const;

/** Wire shape matches client contracts `assistant.marketplace.v1` (digest = sha256 over canonical JSON without manifest_digest). */
export interface BlueprintManifest {
  schema: 'assistant.marketplace.v1'; kind: 'bot_blueprint'; blueprint_id: string; name: string; role_title: string; summary: string;
  archetype: string; tone: string; station_prop: string; space_archetypes: SpaceArchetype[]; model_tier: string;
  appearance?: Record<string, unknown>; skill_refs: string[]; mcp_tool_scopes: string[]; connector_refs: string[]; permissions: string[]; manifest_digest: string;
}
export interface OrgPackManifest {
  schema: 'assistant.marketplace.v1'; kind: 'org_pack'; pack_id: string; name: string; summary: string; archetype: SpaceArchetype;
  blueprint_refs: string[]; group_names: string[]; permissions: string[]; manifest_digest: string;
}
export const FLAVOR = new Map<string, { motto: string; redline: string }>();

export function seal<T extends Record<string, unknown>>(draft: T): T & { manifest_digest: string } {
  const { manifest_digest: _d, ...body } = draft as Record<string, unknown>;
  void _d;
  return { ...(body as T), manifest_digest: sha256(body) };
}

function buildBlueprint(s: BpSeed): BlueprintManifest {
  const [ref, name, role, space, soul, tone, prop, tier, motto, connectors, redline] = s;
  const id = `bp_${ref}`;
  FLAVOR.set(id, { motto, redline });
  return seal({
    schema: 'assistant.marketplace.v1' as const, kind: 'bot_blueprint' as const, blueprint_id: id, name, role_title: role.slice(0, 40), summary: motto,
    archetype: soul, tone, station_prop: prop, space_archetypes: [space], model_tier: tier,
    skill_refs: [] as string[], mcp_tool_scopes: [] as string[], connector_refs: connectors,
    permissions: ['read_memory_scoped', 'propose_writes', 'join_group_chat', 'spend_budget_capped', ...(connectors.length ? ['use_connector_readonly'] : [])],
  });
}

export const BLUEPRINTS = SEEDS.map(buildBlueprint);
export const blueprintByRef = (ref: string) => BLUEPRINTS.find((b) => b.blueprint_id === ref);
export const bpRef = (k: string) => `bp_${k}`;

export type GroupSeed = { name: string; members: 'all' | string[] };
const COMPANY = ['chief_of_staff', 'product_planner', 'fullstack_architect', 'qa_auditor', 'market_intel'].map(bpRef);
const FAMILY = ['family_butler', 'finance_keeper', 'nutritionist', 'study_tutor', 'travel_planner'].map(bpRef);
const TOWN = ['hot_topic_catcher', 'auctra_director', 'eikona_artist', 'scaena_solocut', 'pinax_curator'].map(bpRef);
export const DEFAULT_ROSTER: Record<SpaceArchetype, string[]> = { company: COMPANY, family: FAMILY, town: TOWN };
const names = (a: string[]): GroupSeed[] => a.map((name) => ({ name, members: 'all' as const }));
export const DEFAULT_GROUPS: Record<SpaceArchetype, GroupSeed[]> = {
  company: names(['高管总办', '研发交付群', '情报雷达群']),
  family: names(['客厅一家人', '家庭账本与采购', '健康与日程关怀']),
  town: names(['小镇中心广场', '悬赏揭榜大厅', '跨工坊剧组']),
};

function pack(id: string, name: string, summary: string, archetype: SpaceArchetype, roster: string[], groups: string[]): OrgPackManifest {
  const bps = roster.map((r) => blueprintByRef(r)!);
  const perms = [...new Set(bps.flatMap((b) => b.permissions))].sort();
  return seal({ schema: 'assistant.marketplace.v1' as const, kind: 'org_pack' as const, pack_id: id, name, summary, archetype, blueprint_refs: roster, group_names: groups, permissions: perms });
}

export const ORG_PACKS: OrgPackManifest[] = [
  pack('pack_solo_software_company', '一人独立软件公司', '幕僚长、产品、全栈、质检、情报，一人撑起一家软件公司。', 'company', COMPANY, DEFAULT_GROUPS.company.map((g) => g.name)),
  pack('pack_manju_serial_studio', 'AI 漫剧连载工作室', '制片、热点、导演、画师、剪辑与毒舌评审的连载流水线。', 'company', ['manju_producer', 'hot_topic_catcher', 'auctra_director', 'eikona_artist', 'scaena_solocut', 'harsh_reviewer'].map(bpRef), ['制片会', '分镜评审']),
  pack('pack_warm_digital_family', '全能温馨数字家庭', '管家、账本、膳食、学习、行程，一家人的数字助手。', 'family', FAMILY, DEFAULT_GROUPS.family.map((g) => g.name)),
  pack('pack_research_knowledge_town', '投研与知识探索小镇', '情报、知识馆员、热点与导师、评审的研究小镇。', 'town', ['market_intel', 'pinax_curator', 'hot_topic_catcher', 'study_tutor', 'harsh_reviewer'].map(bpRef), ['小镇中心广场', '研报评审室']),
];
export const packByRef = (ref: string) => ORG_PACKS.find((p) => p.pack_id === ref);
export function connectorsOf(roster: string[], resolve: (ref: string) => BlueprintManifest | undefined = blueprintByRef): string[] {
  return [...new Set(roster.flatMap((r) => resolve(r)?.connector_refs ?? []))].sort();
}
