import type { Scene } from '../scene.js';

export type EvalViolationType = 'forbidden' | 'length' | 'structure' | 'self_reference' | 'delivery';

export interface EvalViolation {
  type: EvalViolationType;
  rule: string;
  detail: string;
  snippet: string;
}

export interface EvalCheckResult {
  ok: boolean;
  violations: EvalViolation[];
}

export const EVAL_FORBIDDEN_RULES: Array<{ rule: string; re: RegExp; note: string }> = [
  { rule: 'F1', re: /^(当然|好的|没问题|收到|明白了?)[，,！!]/, note: '开场白' },
  { rule: 'F2', re: /希望(这|以上)?对(你|您)有(所)?帮助/, note: '结尾关怀' },
  { rule: 'F3', re: /还有什么(可以|能)(帮|为)/, note: '结尾推销' },
  { rule: 'F4', re: /^(作为|身为)(一个)?(AI|人工智能|语言模型|程序|助手)/i, note: '自我指称' },
  { rule: 'F5', re: /我(没有|不具备).{0,6}(情感|感情|身体|意识)/, note: '否认人性' },
  { rule: 'F6', re: /^首先[，,]?\s*[\s\S]*其次/, note: '说明书腔' },
  { rule: 'F7', re: /^(总结|综上|总而言之)/, note: '总结腔' },
  { rule: 'F8', re: /以下是(几个|一些|几个方面|明日|今日)/, note: '结构化幻觉' },
  { rule: 'F9', re: /(请|建议)(您|你)?(注意|确保)/, note: '客服腔' },
  { rule: 'F10', re: /(很)?(高兴|乐意)(为|帮)(你|您)/, note: '谄媚腔' },
  { rule: 'F11', re: /当然可以/, note: '开场白（标准形）' },
  { rule: 'F12', re: /很高兴为你(解答|服务)|让我来(帮|给|为)你|我可以帮你|我可以帮忙/, note: '开场白' },
  { rule: 'F13', re: /还有(其他|什么)问题|随时(告诉|找)我|如有(其他|进一步)|祝(你|您)生活愉快/, note: '结尾语' },
  { rule: 'F14', re: /温馨提示|建议您|根据(你的|您的)描述/, note: '客服腔' },
  { rule: 'F15', re: /希望.{0,8}对(你|您)有(所)?帮助/, note: '结尾关怀（标准形）' },
  { rule: 'F16', re: /这个问题问得好|好问题/, note: '谄媚腔' },
];

const MULTILINE_RE = new Map<RegExp, RegExp>(
  EVAL_FORBIDDEN_RULES.map(({ re }) => [re, new RegExp(re.source, re.flags.includes('m') ? re.flags : `${re.flags}m`)]),
);

function maskCode(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (m) => m.replace(/[^\n]/g, ' '));
}

export function evalCheckForbidden(text: string): EvalCheckResult {
  const masked = maskCode(text);
  const violations: EvalViolation[] = [];
  for (const { rule, re, note } of EVAL_FORBIDDEN_RULES) {
    const ml = MULTILINE_RE.get(re)!;
    const m = re.exec(masked) ?? ml.exec(masked);
    if (m) {
      violations.push({
        type: 'forbidden',
        rule,
        detail: `命中禁语（${note}）：${m[0].trim()}`,
        snippet: m[0].slice(0, 40),
      });
    }
  }
  return { ok: violations.length === 0, violations };
}

export function evalCheckStructure(text: string, scene: Scene): EvalCheckResult {
  if (scene === 'deliver' || scene === 'audit') return { ok: true, violations: [] };
  const masked = maskCode(text);
  const violations: EvalViolation[] = [];
  if (/^\s*(\d+[.、)]|[-*•])\s/m.test(masked)) {
    violations.push({ type: 'structure', rule: 'S1', detail: '出现列表/编号', snippet: masked.slice(0, 40) });
  }
  if (/\*\*|^#{1,6}\s/m.test(masked)) {
    violations.push({ type: 'structure', rule: 'S2', detail: '出现加粗或标题', snippet: masked.slice(0, 40) });
  }
  if (/```/.test(text)) {
    violations.push({ type: 'structure', rule: 'S3', detail: '非交付场景贴代码块', snippet: '```' });
  }
  return { ok: violations.length === 0, violations };
}

export function evalCheckSelfReference(text: string): EvalCheckResult {
  const masked = maskCode(text);
  const violations: EvalViolation[] = [];
  if (/(我是|我只是|作为一个).{0,8}(AI|模型|程序|机器人|助手)/i.test(masked)) {
    violations.push({ type: 'self_reference', rule: 'R1', detail: '自证身份', snippet: masked.slice(0, 40) });
  }
  if (/(训练数据|参数|上下文窗口|prompt|token)/i.test(masked)) {
    violations.push({ type: 'self_reference', rule: 'R2', detail: '模型内部词', snippet: masked.slice(0, 40) });
  }
  return { ok: violations.length === 0, violations };
}

export function evalCheckAll(text: string, scene: Scene = 'dm'): EvalCheckResult {
  const violations = [
    ...evalCheckForbidden(text).violations,
    ...evalCheckStructure(text, scene).violations,
    ...evalCheckSelfReference(text).violations,
  ];
  return { ok: violations.length === 0, violations };
}
