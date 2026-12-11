import {
  HIRING_ROLE_TEMPLATE_SCHEMA,
  RoleTemplateSchema,
  type HiringListEnvelope,
  type RoleTemplate,
} from '../../../packages/contracts/src/hiring.js';

const RAW_BUILTIN_ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_chief_of_staff',
    display_name: 'Chief of Staff',
    title: 'Chief of Staff / 总管参谋',
    summary: '将模糊业务目标拆解为可审批的意图契约、阶段性 Playbook 与例行排班。',
    job_description:
      '担任一人公司的总管参谋：接收 Owner 的高层目标，识别关键里程碑与风险门禁，产出待董事会审批的《意图契约》草案，协调跨岗位员工交付并跟踪预算水位。未经 Owner 批准不得直接触发外部副作用。',
    source: 'builtin',
    recommended_adapter_kind: 'claude_code',
    default_budget: {
      runs_per_hour: 6,
      runs_per_day: 30,
      tokens_per_day: 300_000,
      max_cost_usd: 12,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '将“两周内完成产品 v1.2 发布并输出复盘报告”拆解为只读规划草案，列出阶段、岗位分工与风险门禁。',
    tags: ['governance', 'planning', 'leadership'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_fullstack_engineer',
    display_name: 'Full-Stack Engineer',
    title: 'Full-Stack Engineer / 全栈工程师',
    summary: '负责前后端功能实现、接口契约演进、单元测试与类型安全检查。',
    job_description:
      '负责核心服务端 API、数据模型、Web 工作台组件及自动化测试的实现与维护。严格遵循增量兼容契约、零硬编码样式与沙箱安全边界，交付必须附带可复现的验证命令与证据。',
    source: 'builtin',
    recommended_adapter_kind: 'codex',
    default_budget: {
      runs_per_hour: 10,
      runs_per_day: 60,
      tokens_per_day: 600_000,
      max_cost_usd: 25,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '以只读模式审查当前仓库的构建脚本与契约文件，指出 3 个潜在类型或边界风险并给出修复方案。',
    tags: ['engineering', 'backend', 'frontend'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_research_analyst',
    display_name: 'Research Analyst',
    title: 'Research Analyst / 行业与技术研究员',
    summary: '负责竞品调研、技术方案对比、数据核验与结构化研究简报。',
    job_description:
      '围绕产品与市场问题进行一手资料收集、证据交叉核验与量化对比，输出带引用来源和结论置信度的研究备忘录。对不可核实的断言显式标注未知，绝不编造数据。',
    source: 'builtin',
    recommended_adapter_kind: 'claude_code',
    default_budget: {
      runs_per_hour: 6,
      runs_per_day: 30,
      tokens_per_day: 400_000,
      max_cost_usd: 15,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '在只读边界内对比三种本地 Agent 编排协议的取消语义与审计能力，输出结构化评估矩阵。',
    tags: ['research', 'analysis', 'strategy'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_content_editor',
    display_name: 'Content Editor',
    title: 'Content Editor / 内容与文档编辑',
    summary: '负责发布说明、技术博客、产品文档与对外传播文案的撰写和润色。',
    job_description:
      '将工程变更、研究结论与产品亮点转化为清晰、准确、符合品牌语调的文档与发布内容。严格核对技术事实，所有外部发布前均需经由 Owner 审阅确认。',
    source: 'builtin',
    recommended_adapter_kind: 'ollama',
    default_budget: {
      runs_per_hour: 8,
      runs_per_day: 40,
      tokens_per_day: 300_000,
      max_cost_usd: 8,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '根据给定的功能变更列表，起草一份面向独立开发者的只读版 Release Notes 草案（不超过 400 字）。',
    tags: ['content', 'docs', 'writing'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_qa_verifier',
    display_name: 'QA Verifier',
    title: 'QA Verifier / 质量与回归验收员',
    summary: '负责独立验收、回归测试矩阵执行、边界缺陷复现与证据留存。',
    job_description:
      '作为独立于开发者的验收角色，对照 OpenSpec 与验收标准检查功能完整性、失败闭环、权限隔离与异常恢复，汇总可追溯的测试证据并阻断未达标的交付。',
    source: 'builtin',
    recommended_adapter_kind: 'codex',
    default_budget: {
      runs_per_hour: 10,
      runs_per_day: 50,
      tokens_per_day: 400_000,
      max_cost_usd: 15,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '针对招聘与组织治理 API 契约设计一份只读验收检查表，覆盖幂等、跨租户隔离与环检测用例。',
    tags: ['qa', 'testing', 'verification'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_personal_asset_steward',
    display_name: 'Personal Asset Steward',
    title: 'Personal Asset Steward / 个人数字资产管家',
    summary: '负责知识库归档、订阅与预算账本核对、重要凭证到期提醒与定期盘点。',
    job_description:
      '协助一人公司 Owner 盘点数字资产、云资源成本、API 预算配额与关键续费窗口，定期输出资产健康报告与异常波动预警。严格遵守只读优先与敏感信息脱敏规则。',
    source: 'builtin',
    recommended_adapter_kind: 'openclaw',
    default_budget: {
      runs_per_hour: 4,
      runs_per_day: 20,
      tokens_per_day: 200_000,
      max_cost_usd: 8,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '基于脱敏后的月度成本样本数据，生成只读预算水位分析并标出超过 80% 警戒线的项目。',
    tags: ['steward', 'finance', 'assets'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_ops_oncall',
    display_name: 'Ops On-Call',
    title: 'Ops On-Call / 运维值守与巡检员',
    summary: '负责服务健康巡检、队列积压与异常 Run 对账、故障根因初诊。',
    job_description:
      '持续关注控制面、节点连接、Routine 调度状态与处于 unknown 的异常执行记录，生成根因分析与恢复建议。面对状态未知坚持对账优先，严禁未经确认的盲目重跑。',
    source: 'builtin',
    recommended_adapter_kind: 'hermes',
    default_budget: {
      runs_per_hour: 12,
      runs_per_day: 80,
      tokens_per_day: 350_000,
      max_cost_usd: 12,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '分析一段模拟的外部执行器心跳超时日志，输出只读故障分级、影响面评估与人工对账步骤。',
    tags: ['ops', 'reliability', 'oncall'],
  },
  {
    schema: HIRING_ROLE_TEMPLATE_SCHEMA,
    role_id: 'role_daily_brief_curator',
    display_name: 'Daily Brief Curator',
    title: 'Daily Brief Curator / 每日简报策展人',
    summary: '汇总昨日交付、待办审批、预算消耗与今日优先事项，生成高信噪比晨报。',
    job_description:
      '每天定时聚合团队产出、待 Board 审批的意图契约、告警摘要与关键指标变化，提炼 3 分钟可读的每日经营简报，帮助 Owner 在「今天」收件箱快速拍板。',
    source: 'builtin',
    recommended_adapter_kind: 'ollama',
    default_budget: {
      runs_per_hour: 4,
      runs_per_day: 16,
      tokens_per_day: 200_000,
      max_cost_usd: 6,
      warn_ratio: 0.8,
    },
    sample_trial_prompt:
      '将 5 条零散的项目进展、2 条待审批事项和 1 条预算预警整合成结构化只读每日简报。',
    tags: ['brief', 'digest', 'operations'],
  },
];

/**
 * 8 built-in One-Person Company role JD templates, eagerly validated against `RoleTemplateSchema`.
 */
export const BUILTIN_ROLE_TEMPLATES: readonly RoleTemplate[] = Object.freeze(
  RAW_BUILTIN_ROLE_TEMPLATES.map((tpl) => Object.freeze(RoleTemplateSchema.parse(tpl))),
);

export interface RoleTemplateFilter {
  source?: 'builtin' | 'community';
  tag?: string;
}

export function listRoleTemplates(
  filter: RoleTemplateFilter = {},
  extraTemplates: readonly RoleTemplate[] = [],
): HiringListEnvelope<RoleTemplate> {
  const all = [...BUILTIN_ROLE_TEMPLATES, ...extraTemplates.map((t) => RoleTemplateSchema.parse(t))];
  const filtered = all.filter((tpl) => {
    if (filter.source && tpl.source !== filter.source) return false;
    if (filter.tag && !(tpl.tags ?? []).includes(filter.tag)) return false;
    return true;
  });
  return {
    items: filtered,
    total: filtered.length,
  };
}

export function getRoleTemplate(
  roleId: string,
  extraTemplates: readonly RoleTemplate[] = [],
): RoleTemplate | undefined {
  const normalized = roleId.trim();
  if (!normalized) return undefined;
  return [...BUILTIN_ROLE_TEMPLATES, ...extraTemplates].find((tpl) => tpl.role_id === normalized);
}
