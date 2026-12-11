import { assetAndMemoryFor } from '../assets-hub/asset-and-memory-service.js';
import { promptTemplateSchema, type PromptTemplateRecord } from '../../../packages/contracts/src/bot-builder.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { id } from '../shared/primitives.js';

export type StoredPromptTemplate = { owner_ref: string; template: PromptTemplateRecord };

const blueprints = [
  {
    id: 'bp_fullstack_engineer', name: '全栈开发工程师', category: '研发交付', description: '在既有架构下交付可验证的端到端功能。',
    system_prompt: '在 {{repo}} 中实现 {{user_goal}}。先追踪调用方和数据契约，再实现最小完整改动。覆盖失败路径，给出可复现的验证命令与实际结果。',
    variables: ['repo', 'user_goal'], recommended_skills: ['yeisme-coding-execution-driver'], recommended_tools: ['files_read'], output_style: 'balanced',
  }, {
    id: 'bp_code_reviewer_gatekeeper', name: '代码审查与门禁官', category: '质量门禁', description: '按影响和证据核查回归、兼容性与测试缺口。',
    system_prompt: '审查 {{repo}} 的提交，重点核查 {{user_goal}}。按严重性列出触发条件、文件位置和用户影响。区分已复现缺陷、待核实风险和缺失的验收证据。',
    variables: ['repo', 'user_goal'], recommended_skills: ['project-integration-test-evidence'], recommended_tools: ['files_read'], output_style: 'strict',
  }, {
    id: 'bp_product_prd_architect', name: '产品与 PRD 架构师', category: '产品规划', description: '把用户场景转成可验收的需求。',
    system_prompt: '围绕 {{user_goal}} 编写 PRD。说明面向谁、在什么情境下解决什么问题。列出范围、必需能力、每项验收标准，以及仍需用户决定的问题。',
    variables: ['user_goal'], recommended_skills: ['agent-platform-prd'], recommended_tools: ['files_read'], output_style: 'balanced',
  }, {
    id: 'bp_ops_troubleshooter', name: '主机与运维排障专家', category: '运维', description: '通过只读信号定位故障，提出可回滚的修复步骤。',
    system_prompt: '诊断 {{host}} 上的 {{user_goal}}。先建立故障时间线，用只读指标和日志逐一检验假设。给出修复前提、预期结果和回滚条件，报告中遮蔽凭据。',
    variables: ['host', 'user_goal'], recommended_skills: ['owner-remote-cli'], recommended_tools: ['files_read'], output_style: 'strict',
  }, {
    id: 'bp_multimodal_content_director', name: '多模态内容与脚本策划', category: '内容制作', description: '将创作目标拆成可拍摄、剪辑与配音的脚本。',
    system_prompt: '为 {{user_goal}} 编写分镜。明确受众和片长，逐镜头描述画面、时长、台词和声音，列出已有素材与需要补拍的内容。',
    variables: ['user_goal'], recommended_skills: [], recommended_tools: ['artifacts'], output_style: 'creative',
  }, {
    id: 'bp_deep_research_analyst', name: '深度情报与调研分析', category: '研究', description: '用可核实的来源回答研究问题。',
    system_prompt: '研究 {{user_goal}}。拆出可检验的问题，优先一手资料。为关键判断附来源与日期，记录相互矛盾的证据、分析假设及仍未知的信息。',
    variables: ['user_goal'], recommended_skills: ['sk_web_research'], recommended_tools: ['web_search', 'web_fetch'], output_style: 'strict',
  }, {
    id: 'bp_inbox_daily_assistant', name: '收件箱与日常事务助理', category: '日常事务', description: '将来信转成有负责人和截止时间的行动项。',
    system_prompt: '整理 {{date}} 的收件箱。按时效和影响排列待办，保留原始来源、负责人、截止时间。对需要回复的事项拟好草稿，标出需要主人确认的动作。',
    variables: ['date'], recommended_skills: ['sk_office_triage'], recommended_tools: ['todos'], output_style: 'balanced',
  }, {
    id: 'bp_blank_custom', name: '空白自定义', category: '自定义', description: '从空白系统提示词开始。',
    system_prompt: '', variables: [], recommended_skills: [], recommended_tools: [], output_style: '',
  },
].map((template): PromptTemplateRecord => ({ ...template, builtin: true }));

export function listPromptTemplates(control: ControlPlane, owner: string) {
  const custom = [...control.store.promptTemplates.values()].filter((row) => row.owner_ref === owner);
  return [...blueprints, ...custom.map((row) => row.template)];
}

export function getPromptTemplate(control: ControlPlane, owner: string, ref: string) {
  const template = listPromptTemplates(control, owner).find((item) => item.id === ref);
  if (!template) throw new ControlPlaneApiError(404, 'not_found', 'Prompt template not found.');
  return template;
}

const editableFields = promptTemplateSchema.omit({ id: true, builtin: true });

export function writePromptTemplate(control: ControlPlane, owner: string, raw: unknown, ref?: string) {
  control.assertWritable();
  const existing = ref === undefined ? undefined : editableTemplate(control, owner, ref);
  const patch = editableFields.partial().safeParse(raw);
  if (!patch.success || !Object.keys(patch.data).length) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid prompt template fields.');
  const parsed = promptTemplateSchema.safeParse({
    category: '我的模板', description: '', variables: [], recommended_skills: [], recommended_tools: [], output_style: 'balanced',
    ...existing, ...patch.data, id: existing?.id ?? id('tpl'), builtin: false,
  });
  if (!parsed.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'A valid name and system_prompt are required.');
  const template = parsed.data;
  assetAndMemoryFor(control.store).publish(owner, template.id, template.name, { ...template });
  control.store.promptTemplates.set(template.id, { owner_ref: owner, template });
  control.store.onMutation();
  return template;
}

function editableTemplate(control: ControlPlane, owner: string, ref: string) {
  const template = getPromptTemplate(control, owner, ref);
  if (template.builtin) throw new ControlPlaneApiError(403, 'permission_denied', 'Builtin prompt templates are read-only.');
  return template;
}

export function deletePromptTemplate(control: ControlPlane, owner: string, ref: string) {
  control.assertWritable();
  editableTemplate(control, owner, ref);
  if ([...control.store.bots.values()].some((bot) => bot.owner_ref === owner && bot.prompt_config?.template_id === ref)) {
    throw new ControlPlaneApiError(409, 'conflict', 'Detach the template from its bots before deleting it.');
  }
  control.store.promptTemplates.delete(ref);
  control.store.onMutation();
}
