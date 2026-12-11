import type { LaresRealismTier, LaresStrictness } from '../contracts/lares-bot.js';
import type { Scene } from './scene.js';
import type { PersonaState } from './state.js';

export type ViolationType = 'forbidden' | 'length' | 'structure' | 'selfReference' | 'tone';
export type Strictness = LaresStrictness;

export const DEFAULT_STRICTNESS: Strictness = 'default';

export function strictnessRank(strictness: Strictness): number {
  return strictness === 'loose' ? 0 : strictness === 'default' ? 1 : 2;
}

export type RuleId =
  | 'FORBIDDEN_OPENING'
  | 'FORBIDDEN_GREETING'
  | 'FORBIDDEN_HAPPY_TO_HELP'
  | 'FORBIDDEN_SELF_INTRO'
  | 'FORBIDDEN_NO_EMOTION'
  | 'FORBIDDEN_HELP_OPENING'
  | 'FORBIDDEN_CLOSING_OFFER'
  | 'FORBIDDEN_FOLLOWUP_ASK'
  | 'FORBIDDEN_SUMMARY'
  | 'FORBIDDEN_LIST_INTRO'
  | 'FORBIDDEN_FIRST_THEN'
  | 'FORBIDDEN_SERVICE_TONE'
  | 'FORBIDDEN_ADVICE_TONE'
  | 'FORBIDDEN_FLATTERY'
  | 'FORBIDDEN_APOLOGY'
  | 'FORBIDDEN_AI_REFUSAL'
  | 'FORBIDDEN_FLAT_DECLARATIVE'
  | 'LENGTH_CHARS'
  | 'LENGTH_SENTENCES'
  | 'STRUCT_LIST'
  | 'STRUCT_INLINE_ENUM'
  | 'STRUCT_BOLD'
  | 'STRUCT_HEADING'
  | 'STRUCT_TABLE'
  | 'STRUCT_CODE_BLOCK'
  | 'STRUCT_DELIVER_OPENING'
  | 'STRUCT_SENTENCE_REPEAT'
  | 'SELF_REF_DECLARATION'
  | 'SELF_REF_MODEL_TRACE';

export interface RuleSpec {
  rule: RuleId;
  type: ViolationType;
  tier: Strictness;
  pattern: RegExp;
  loosePattern?: RegExp;
  message: string;
  scenes?: Scene[];
  anchorMultiline?: boolean;
  quoteExempt?: boolean;
  /** Which realism tiers enforce this rule (default: all 3 tiers). */
  realismTiers?: LaresRealismTier[];
}

export const FORBIDDEN_RULES: RuleSpec[] = [
  {
    rule: 'FORBIDDEN_OPENING',
    type: 'forbidden',
    tier: 'loose',
    loosePattern: /^(当然|好的|没问题|收到|明白了?)[，,！!]/,
    pattern: /^(当然(可以|行|没问题)?|好的|没问题|收到|明白了?)(?:[，,！!～~\s]|$)/,
    message: '开头在打招呼。删掉这一层，直接说事。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_GREETING',
    type: 'forbidden',
    tier: 'default',
    pattern: /^(你好|您好|嗨|哈喽|在吗)[\s，,！!。～~]/,
    message: '在打招呼。这时候只回「在」或者直接接话。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_HAPPY_TO_HELP',
    type: 'forbidden',
    tier: 'loose',
    pattern: /^(很)?(高兴|乐意)(为|帮)(你|您)/,
    message: '在表达「为您服务」。这句话不要，直接接对方的话。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_SELF_INTRO',
    type: 'forbidden',
    tier: 'loose',
    pattern: /^(作为|身为)\s*(一个)?\s*(AI|人工智能|语言模型|程序|助手)/i,
    message: '在介绍自己是什么。删掉，按本色回。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_NO_EMOTION',
    type: 'forbidden',
    tier: 'loose',
    pattern: /我(没有|不具备).{0,6}(情感|感情|身体|意识)/,
    message: '在声明自己没有感受。换成一句真实反应。',
  },
  {
    rule: 'FORBIDDEN_HELP_OPENING',
    type: 'forbidden',
    tier: 'default',
    pattern: /(让我来|我来帮你|我可以帮你|我能帮你|明白你的需求|有什么(我可以|我能)(帮|为)|需要我(帮|做)什么)/,
    message: '「我来帮你」这类开场要删掉，换成直接问或直接做。',
  },
  {
    rule: 'FORBIDDEN_CLOSING_OFFER',
    type: 'forbidden',
    tier: 'loose',
    loosePattern: /希望(这|以上)?对(你|您)有(所)?帮助/,
    pattern: /(希望(这|以上)?(内容|文字|回答)?对(你|您)有(所)?帮助|随时(告诉|联系)我|如需(进一步|更多)|祝(你|您)(生活|一切)愉快)/,
    message: '结尾在许愿或客套。说完就停。',
  },
  {
    rule: 'FORBIDDEN_FOLLOWUP_ASK',
    type: 'forbidden',
    tier: 'loose',
    loosePattern: /还有什么(可以|能)(帮|为)/,
    pattern: /还有什么(可以|能)(帮|为)|还有(其他|别的)?问题|随时(告诉|找|联系)我|如有(其他|进一步)/,
    message: '结尾在问「还要不要帮忙」。这句不要。',
  },
  {
    rule: 'FORBIDDEN_SUMMARY',
    type: 'forbidden',
    tier: 'loose',
    pattern: /^(总结|综上|总而言之)/,
    message: '开始总结了。聊天不写总结。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_LIST_INTRO',
    type: 'forbidden',
    tier: 'loose',
    pattern: /^以下是(几个|一些|几个方面|我)/,
    message: '在预告「以下有几点」。删掉这句，直接说那一点。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_FIRST_THEN',
    type: 'forbidden',
    tier: 'loose',
    loosePattern: /^首先[，,]?\s*[\s\S]*其次/,
    pattern: /(^|[，,。：:；;\n])\s*首先[\s\S]{0,40}?其次/,
    message: '「首先…其次」是说明书腔。改成一句人话。',
    scenes: ['dm', 'group'],
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_SERVICE_TONE',
    type: 'forbidden',
    tier: 'default',
    pattern: /(根据你的描述|建议(您|你)(可以)?尝试|需要注意的是|温馨提示|(继续|一直)(为|给)(你|您)(服务|效劳))/,
    message: '客服腔。换成「我猜是…」「先这样试」。',
  },
  {
    rule: 'FORBIDDEN_ADVICE_TONE',
    type: 'forbidden',
    tier: 'loose',
    loosePattern: /(请|建议)(您|你)(注意|确保)/,
    pattern: /(请|建议)(您|你)?(注意|确保|务必)/,
    message: '在给注意事项。用口语提醒，别写提示条款。',
  },
  {
    rule: 'FORBIDDEN_FLATTERY',
    type: 'forbidden',
    tier: 'default',
    pattern: /^(好问题|太棒了|这个想法(很|真)有(创意|意思)|(这个)?问题问得(好|不错))|^你说得对[！!。.，,]?$/,
    message: '在捧对方。别捧，说自己的判断。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_APOLOGY',
    type: 'forbidden',
    tier: 'default',
    pattern: /^((非常|真的)?(抱歉|对不起))[，,。！!]/,
    message: '开头在道歉。直接说结果或者换个说法。',
    anchorMultiline: true,
  },
  {
    rule: 'FORBIDDEN_AI_REFUSAL',
    type: 'forbidden',
    tier: 'default',
    pattern: /我(无法|不能)(完成|满足|提供|协助)/,
    message: '「我无法完成这个请求」是模型口吻。换成「这个我不干」或者给替代。',
  },
];

export const SELF_REF_RULES: RuleSpec[] = [
  {
    rule: 'SELF_REF_DECLARATION',
    type: 'selfReference',
    tier: 'loose',
    // Full human sim & immersive role strictly ban any AI/bot self-declaration; honest_partner allows brief "私人 Bot" but FORBIDDEN_SELF_INTRO still blocks "作为 AI/语言模型".
    realismTiers: ['immersive_role', 'full_human_sim'],
    pattern: /(我(就|只|不过)?是|作为|身为)(\s*一个)?[\s\S]{0,8}(AI|人工智能|语言模型|模型|程序|机器人|助手|bot)/i,
    message: '在自证身份。不能出现任何「我是模型/程序/Bot」类表述。',
  },
  {
    rule: 'SELF_REF_MODEL_TRACE',
    type: 'selfReference',
    tier: 'loose',
    pattern: /(训练数据|训练过|参数|上下文窗口|prompt|token|语言模型)/i,
    message: '提到了模型内部的东西。这些词一句都不能有。',
    quoteExempt: true,
  },
];

export const STRICT_ONLY = {
  sentenceRepeatChars: 2,
  flavorlessMinChars: 10,
  flavorMarker:
    /[嗯诶哈哦嘛呗呀欸呃啦啊吧呢哟哇嘞]|[？！?!]|[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]|(不爽|烦|离谱|郁闷|开心|难受|无聊|懒得|不干|不想|算了|不是吧|真的假的|要命|整|顶回去|嫌)/u,
} as const;

export const STRUCTURE_PATTERNS = {
  list: /^\s*(\d+[.、)]|[-*•])\s/m,
  inlineEnum: /(?:[：:；;，,。\s]|^)[1-9](?:[.、)][ \t]|、)/g,
  bold: /\*\*|__[^_\n]+__/,
  heading: /^#{1,6}\s/m,
  table: /^\s*\|.*\|\s*$/m,
  fence: /```/,
} as const;

export interface LengthCeiling {
  maxChars: number;
  maxSentences: number;
}

export const LENGTH_THRESHOLDS = {
  chat: { maxChars: 40, maxSentences: 2 } as LengthCeiling,
  deliver: { maxChars: 6000, maxSentences: Number.POSITIVE_INFINITY } as LengthCeiling,
} as const;

export const STATE_LENGTH_CEILINGS: Array<{
  label: string;
  test: (state: PersonaState) => boolean;
  maxChars: number;
  maxSentences: number;
}> = [
  { label: '困到不行', test: (state) => state.fatigue > 90, maxChars: 6, maxSentences: 1 },
  { label: '没精神', test: (state) => state.energy <= 20, maxChars: 12, maxSentences: 1 },
  { label: '有点困', test: (state) => state.fatigue >= 70, maxChars: 24, maxSentences: 1 },
  { label: '有点累', test: (state) => state.energy <= 35, maxChars: 28, maxSentences: 1 },
  { label: '心情一般', test: (state) => state.valence <= 3, maxChars: 40, maxSentences: 1 },
];

export function activeRules(
  strictness: Strictness,
  rules: RuleSpec[],
  realismTier: LaresRealismTier = 'full_human_sim',
): RuleSpec[] {
  const rank = strictnessRank(strictness);
  return rules.filter(
    (rule) =>
      strictnessRank(rule.tier) <= rank &&
      (!rule.realismTiers || rule.realismTiers.includes(realismTier)),
  );
}

export function patternFor(rule: RuleSpec, strictness: Strictness): RegExp {
  if (strictness === 'loose' && rule.loosePattern) return rule.loosePattern;
  return rule.pattern;
}
