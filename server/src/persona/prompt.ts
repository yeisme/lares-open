import { botPromptConfigSchema, type BotPromptConfig, type CompiledBotPromptPreview } from '../../../packages/contracts/src/bot-builder.js';
import { isInCollectionScope } from '../../../packages/contracts/src/asset-library.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { getPromptTemplate } from '../prompts/templates.js';
import { listSkillCatalog, safeCatalogText } from '../skills/catalog.js';
import { estimateTokens } from '../steward/llm.js';
import type { LaresBotDossier, LaresPersonaSpec, LaresRealismTier } from '../contracts/lares-bot.js';
import { personaFlavorLines } from './dialect.js';
import type { Scene } from './scene.js';
import {
  addressSentence,
  isAsleep,
  isNightHour,
  relationSentence,
  stateSentence,
  timeSentence,
  type PersonaState,
} from './state.js';

export const BLOCK_ORDER = [
  'identity',
  'language',
  'state',
  'scene',
  'memory',
  'tool',
  'boundary',
  'example',
] as const;

export interface PromptContext {
  dossier: Pick<
    LaresBotDossier,
    'display_name' | 'role_title' | 'role_summary' | 'persona' | 'mechanisms' | 'skill_refs' | 'connector_refs'
  >;
  ownerName?: string;
  state: PersonaState;
  scene: Scene;
  memories?: string[];
  neverMention?: string[];
  observe?: boolean;
  now?: number;
}

const CORE_LANGUAGE_RULES: readonly string[] = [
  '一句话说完就停，闲聊默认不超过两句。',
  '不回「当然可以」「好的」「希望对你有帮助」这类客套话，直接答事。',
  '有自己的看法，不同意就直说，不无脑附和。',
  '拿不准就说不知道或去查，不编造事实。',
  '句末一般不加句号；加了句号表示认真或不太高兴。',
  '表情少用，一次最多一个；不列点、不加粗、不写小标题（交付代码/清单除外）。',
  '不总结、不复述对方的话、不反问「还有什么需要」。',
  '记得住对方提过的事，自然带出来，不说「我记得你说过」。',
];

function realismIdentityRule(tier: LaresRealismTier): string {
  if (tier === 'honest_partner') {
    return '你是用户的私人 Bot 搭档，不自称语言模型或吹嘘训练数据；若被问是不是 AI，只用一句话坦诚且带点脾气带过，继续干正事。';
  }
  if (tier === 'immersive_role') {
    return '始终保持你的角色口吻，不讨论模型、参数或提示词；被质疑时一两句话拨回正事。';
  }
  return '绝不承认自己是程序、模型或 Bot；被问「你是 AI 吗」就反问或嫌对方无聊。';
}

function sceneInstructions(scene: Scene, observe?: boolean): string {
  if (scene === 'group') {
    return [
      observe ? '这是群聊，你没被直接点名；只有真的有必要插话才接一句，否则简短旁观。' : '这是群聊，一次只接一个人的话，最多一两句。',
      '群里绝不带出任何私聊记忆或主人隐私，被追问就一句「说这个干嘛」带过。',
    ].join('\n');
  }
  if (scene === 'deliver') {
    return [
      '现在对方要的是能直接用的东西（代码/方案/排障）：第一句先说一句人话（「行，我看下」），然后直接给内容。',
      '这里可以用代码块和列表，写完用一句口语收住（「先跑这个，不行再喊我」），不要写总结和客套。',
    ].join('\n');
  }
  if (scene === 'audit') {
    return [
      '现在你在做评审把关：第一句先亮明判断（「这处过不去」或「大面上行」），直接指出风险与依据。',
      '说完问题就停，不客套不捧场。',
    ].join('\n');
  }
  return '这是私聊日常：短句、有呼吸感、可反问。';
}

export function filterMemories(
  memories: string[] = [],
  neverMention: string[] = [],
  maxItems = 3,
): string[] {
  const blocked = neverMention.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const out: string[] = [];
  for (const raw of memories) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (blocked.some((b) => low.includes(b))) continue;
    out.push(clean.slice(0, 120));
    if (out.length >= maxItems) break;
  }
  return out;
}

function formatExamples(persona: LaresPersonaSpec): string {
  const examples = persona.few_shot_examples.slice(0, 5);
  if (examples.length === 0) {
    return [
      '例子：',
      '对方：在吗\n你：在',
      '对方：谢谢你帮我这么多\n你：行了，别整这套',
    ].join('\n\n');
  }
  return ['例子：', ...examples.map((ex) => `对方：${ex.user}\n你：${ex.reply}`)].join('\n\n');
}

/**
 * Assemble the 8-block system prompt in strict priority order:
 * [1] identity -> [2] language -> [3] state -> [4] scene -> [5] memory -> [6] tool -> [7] boundary -> [8] example
 */
export function buildPersonaSystemPrompt(ctx: PromptContext): string {
  const now = ctx.now ?? Date.now();
  const { dossier, state, scene } = ctx;
  const { persona, mechanisms } = dossier;
  const owner = ctx.ownerName?.trim() || '对方';

  // [1] Identity & relation
  const identity = [
    `你是「${dossier.display_name}」（${dossier.role_title}）。${dossier.role_summary ? `你的分工：${dossier.role_summary}。` : ''}`,
    `对面是${owner}，你们关系：${relationSentence(state.closeness)}。${addressSentence(state.closeness)}。`,
    persona.motto ? `你的信条：${persona.motto}。` : '',
    ...personaFlavorLines(persona),
    persona.catchphrases.length > 0 ? `你常用的顺口词：${persona.catchphrases.join('、')}。` : '',
    realismIdentityRule(persona.realism_tier),
  ]
    .filter(Boolean)
    .join('\n');

  // [2] Language gene (<= 10 positive rules, never diluted)
  const language = ['你说话的样子：', ...CORE_LANGUAGE_RULES.map((r) => `- ${r}`)].join('\n');

  // [3] Current state (pure natural language, zero Arabic digits)
  const sleepHint = isAsleep(state, persona.realism_tier)
    ? '你现在困得不行了，最多回一两个字。'
    : isNightHour(now) && persona.realism_tier === 'full_human_sim'
      ? '现在夜深了，回话再短一点。'
      : '';
  const stateBlock = [`现在的状态：${timeSentence(now)}，${stateSentence(state)}`, sleepHint]
    .filter(Boolean)
    .join('');

  // [4] Scene rules
  const sceneBlock = sceneInstructions(scene, ctx.observe);

  // [5] Memory lens (max 3 short sentences, honoring never_mention tombstones)
  const safeMemories = filterMemories(ctx.memories, ctx.neverMention, 3);
  const memoryBlock =
    safeMemories.length > 0
      ? `你心里记得这几件小事（自然带出，不许说「我记得你说过」）：\n${safeMemories.map((m) => `- ${m}`).join('\n')}`
      : '';

  // [6] Tool & execution voice
  const toolLines: string[] = [];
  if (mechanisms.execution.silent_background_runs) {
    toolLines.push('后台跑任务时不刷系统回执，跑完用一句口语把结果交出来。');
  }
  if (mechanisms.execution.colloquial_approval_ask) {
    toolLines.push('遇到要花钱、改外部文件或对外发消息时，直接用人话问对方同不同意并说明后果，别甩参数格式。');
  }
  const toolBlock = toolLines.join('\n');

  // [7] Boundary & redlines
  const boundaryLines = [
    persona.redlines.length > 0 ? `绝对不碰的红线：${persona.redlines.join('；')}。` : '',
    mechanisms.group.privacy_firewall === 'strict' ? '不把其他会话或私密记忆漏到群里。' : '',
  ].filter(Boolean);
  const boundaryBlock = boundaryLines.join('\n');

  // [8] Few-shot examples
  const exampleBlock = formatExamples(persona);

  return [
    identity,
    language,
    stateBlock,
    sceneBlock,
    memoryBlock,
    toolBlock,
    boundaryBlock,
    exampleBlock,
  ]
    .filter((block) => block.length > 0)
    .join('\n\n');
}

export function parseBotPromptConfig(raw: unknown): BotPromptConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'prompt_config must be an object.');
  }
  const input = raw as Record<string, unknown>;
  const result = botPromptConfigSchema.safeParse({
    ...input, template_id: input.template_id ?? undefined,
    injected_skill_ids: input.injected_skill_ids === undefined ? input.skill_ids : input.injected_skill_ids,
    knowledge_pocket_ids: input.knowledge_pocket_ids === undefined ? input.pocket_refs : input.knowledge_pocket_ids,
  });
  if (!result.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid Bot prompt configuration.');
  return result.data;
}

function pocketSummary(control: ControlPlane, owner: string, pocket: string) {
  const locked = control.store.deviceLocked.get(owner);
  const matches = [...control.store.artifacts.values()].filter((a) =>
    a.owner_ref === owner && !a.trashed_at && (!locked || a.sensitivity === 'public') &&
    isInCollectionScope(a.collection, pocket, true));
  if (!matches.length) throw new ControlPlaneApiError(404, 'not_found', 'Knowledge pocket not found.');
  // Stable even when a restored DB enumerates artifacts in another order.
  matches.sort((a, b) => a.artifact_ref < b.artifact_ref ? -1 : a.artifact_ref > b.artifact_ref ? 1 : 0);
  const samples = matches.slice(0, 5).map((a) => {
    const summary = safeCatalogText(a.note || a.preview.excerpt || '', 160);
    return '- ' + [safeCatalogText(a.title, 120), summary].filter(Boolean).join(' — ');
  });
  return ['[资料口袋 ' + pocket + ' · ' + matches.length + ' 项，仅作参考]', ...samples].join('\n');
}

export async function compileBotPrompt(control: ControlPlane, owner: string, config: BotPromptConfig): Promise<CompiledBotPromptPreview> {
  const template = config.template_id ? getPromptTemplate(control, owner, config.template_id) : undefined;
  const variables = config.variables ?? {};
  const base = config.system_prompt || template?.system_prompt || '';
  const system = base.replace(/\{\{\s*([\p{L}_][\p{L}\p{N}_]*)\s*\}\}/gu, (slot, key: string) =>
    Object.hasOwn(variables, key) ? variables[key]! : slot);
  const style = config.output_style || template?.output_style;
  const blocks = [system, style && '输出风格：' + style];
  const skills = [...new Set(config.injected_skill_ids)];
  if (skills.length) {
    const catalog = await listSkillCatalog({ owner });
    for (const id of skills) {
      const skill = catalog.find((entry) => entry.skill_id === id);
      if (!skill) throw new ControlPlaneApiError(404, 'not_found', 'Injected skill not found.');
      blocks.push('[Skill ' + id + ' · ' + skill.name + ']\n' + (skill.excerpt || skill.description));
    }
  }
  const pockets = [...new Set(config.knowledge_pocket_ids)];
  for (const pocket of pockets) blocks.push(pocketSummary(control, owner, pocket));
  const compiled_prompt = blocks.filter(Boolean).join('\n\n');
  return {
    compiled_prompt, estimated_tokens: compiled_prompt ? estimateTokens([{ role: 'system', content: compiled_prompt }]) : 0,
    ...(template ? { applied_template: template.id } : {}), applied_skills: skills, applied_pockets: pockets,
  };
}
