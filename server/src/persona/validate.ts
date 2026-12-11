import type { LaresRealismTier } from '../contracts/lares-bot.js';
import {
  DEFAULT_STRICTNESS,
  FORBIDDEN_RULES,
  LENGTH_THRESHOLDS,
  SELF_REF_RULES,
  STATE_LENGTH_CEILINGS,
  STRICT_ONLY,
  STRUCTURE_PATTERNS,
  activeRules,
  patternFor,
  type LengthCeiling,
  type RuleId,
  type RuleSpec,
  type Strictness,
  type ViolationType,
} from './rules.js';
import type { Scene } from './scene.js';
import type { PersonaState } from './state.js';

export type { RuleId, Strictness, ViolationType } from './rules.js';
export { DEFAULT_STRICTNESS, LENGTH_THRESHOLDS, STRICT_ONLY } from './rules.js';

export interface ViolationSpan {
  start: number;
  end: number;
}

export interface Violation {
  type: ViolationType;
  rule: RuleId;
  message: string;
  excerpt: string;
  span: ViolationSpan | null;
}

export interface ValidateContext {
  state: PersonaState;
  scene: Scene;
  realismTier?: LaresRealismTier;
  strictness?: Strictness;
  now?: number;
  userText?: string;
}

export type LengthLimits = LengthCeiling;

export function maskCode(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (match) => match.replace(/[^\n]/g, ' '));
}

export function visibleLength(text: string): number {
  return text.replace(/\s/g, '').length;
}

function sentencesOf(text: string): string[] {
  return text
    .replace(/[。！？!?…]+/g, '\u0000')
    .replace(/\n+/g, '\u0000')
    .split('\u0000')
    .map((part) => part.trim())
    .filter(Boolean);
}

export function countSentences(text: string): number {
  return sentencesOf(text).length;
}

export function lengthLimits(scene: Scene, state: PersonaState): LengthLimits {
  if (scene === 'deliver' || scene === 'audit') return { ...LENGTH_THRESHOLDS.deliver };

  let maxChars = LENGTH_THRESHOLDS.chat.maxChars;
  let maxSentences = LENGTH_THRESHOLDS.chat.maxSentences;
  for (const ceiling of STATE_LENGTH_CEILINGS) {
    if (!ceiling.test(state)) continue;
    maxChars = Math.min(maxChars, ceiling.maxChars);
    maxSentences = Math.min(maxSentences, ceiling.maxSentences);
  }
  return { maxChars, maxSentences };
}

export function checkPersona(text: string, ctx: ValidateContext): Violation[] {
  const strictness = ctx.strictness ?? DEFAULT_STRICTNESS;
  const realismTier = ctx.realismTier ?? 'honest_partner';
  const trimmed = (text ?? '').trim();
  if (!trimmed) {
    return [
      {
        type: 'length',
        rule: 'LENGTH_CHARS',
        message: '什么都没说。至少回一句。',
        excerpt: '',
        span: null,
      },
    ];
  }

  const masked = maskCode(trimmed);
  const { scene, state } = ctx;
  const violations: Violation[] = [];

  for (const rule of activeRules(strictness, [...FORBIDDEN_RULES, ...SELF_REF_RULES], realismTier)) {
    pushRule(violations, masked, rule, scene, strictness, ctx.userText);
  }

  const limits = lengthLimits(scene, state);
  const chars = visibleLength(masked);
  if (chars > limits.maxChars) {
    violations.push({
      type: 'length',
      rule: 'LENGTH_CHARS',
      message: `太长了，现在最多 ${limits.maxChars} 个字，压到一句说完。`,
      excerpt: excerptOf(trimmed, 0, Math.min(trimmed.length, 16)),
      span: null,
    });
  }
  const sentences = sentencesOf(masked);
  if (sentences.length > limits.maxSentences) {
    violations.push({
      type: 'length',
      rule: 'LENGTH_SENTENCES',
      message: `说了 ${sentences.length} 句，现在只说 ${limits.maxSentences} 句。`,
      excerpt: excerptOf(trimmed, 0, Math.min(trimmed.length, 16)),
      span: null,
    });
  }

  if (scene === 'dm' || scene === 'group') {
    pushStructure(violations, trimmed, masked, strictness);
  } else {
    pushDeliverOpening(violations, trimmed);
  }

  if (strictness === 'strict' && (scene === 'dm' || scene === 'group')) {
    pushRigidity(violations, masked);
  }

  return violations.sort((a, b) => {
    if (!a.span) return 1;
    if (!b.span) return -1;
    return a.span.start - b.span.start;
  });
}

export function isClean(text: string, ctx: ValidateContext): boolean {
  return checkPersona(text, ctx).length === 0;
}

export function typeLabel(type: ViolationType): string {
  if (type === 'forbidden') return '禁语';
  if (type === 'length') return '长度';
  if (type === 'structure') return '结构';
  if (type === 'tone') return '语气';
  return '自证';
}

export function summarizeViolations(violations: Violation[]): string {
  return violations
    .map(
      (violation, index) =>
        `${index + 1}. 【${typeLabel(violation.type)}】${violation.message}（原文：「${violation.excerpt}」）`,
    )
    .join('\n');
}

function pushRule(
  out: Violation[],
  text: string,
  rule: RuleSpec,
  scene: Scene,
  strictness: Strictness,
  userText?: string,
): void {
  if (rule.scenes && !rule.scenes.includes(scene)) return;

  const pattern = patternFor(rule, strictness);
  const match =
    text.match(pattern) ??
    (rule.anchorMultiline && pattern.source.startsWith('^')
      ? text.match(new RegExp(pattern.source, withMultiline(pattern.flags)))
      : null);
  if (!match || match.index === undefined) return;

  if (rule.quoteExempt && (scene === 'deliver' || scene === 'audit') && userText && userText.includes(match[0])) {
    return;
  }

  const start = match.index;
  const end = start + match[0].length;
  out.push({
    type: rule.type,
    rule: rule.rule,
    message: rule.message,
    excerpt: excerptOf(text, start, end),
    span: { start, end },
  });
}

function pushStructure(out: Violation[], raw: string, masked: string, strictness: Strictness): void {
  const lineList = STRUCTURE_PATTERNS.list.test(masked);
  const inlineHits = [...masked.matchAll(STRUCTURE_PATTERNS.inlineEnum)].length;
  if (lineList) {
    out.push({
      type: 'structure',
      rule: 'STRUCT_LIST',
      message: '列点了。闲聊里不要编号和项目符号，把要点说成一句话。',
      excerpt: firstMatchExcerpt(masked, STRUCTURE_PATTERNS.list),
      span: firstMatchSpan(masked, STRUCTURE_PATTERNS.list),
    });
  }
  if (!lineList && strictness !== 'loose' && inlineHits >= 2) {
    out.push({
      type: 'structure',
      rule: 'STRUCT_INLINE_ENUM',
      message: '一句话里塞了编号。把那张清单说成一句人话。',
      excerpt: firstMatchExcerpt(masked, STRUCTURE_PATTERNS.inlineEnum),
      span: firstMatchSpan(masked, STRUCTURE_PATTERNS.inlineEnum),
    });
  }
  if (STRUCTURE_PATTERNS.bold.test(masked)) {
    out.push({
      type: 'structure',
      rule: 'STRUCT_BOLD',
      message: '加粗了。聊天不打重点，去掉星号。',
      excerpt: firstMatchExcerpt(masked, STRUCTURE_PATTERNS.bold),
      span: firstMatchSpan(masked, STRUCTURE_PATTERNS.bold),
    });
  }
  if (STRUCTURE_PATTERNS.heading.test(masked)) {
    out.push({
      type: 'structure',
      rule: 'STRUCT_HEADING',
      message: '用标题了。聊天没有标题，去掉井号。',
      excerpt: firstMatchExcerpt(masked, STRUCTURE_PATTERNS.heading),
      span: firstMatchSpan(masked, STRUCTURE_PATTERNS.heading),
    });
  }
  if (STRUCTURE_PATTERNS.table.test(masked)) {
    out.push({
      type: 'structure',
      rule: 'STRUCT_TABLE',
      message: '画表格了。闲聊里不要表格。',
      excerpt: firstMatchExcerpt(masked, STRUCTURE_PATTERNS.table),
      span: firstMatchSpan(masked, STRUCTURE_PATTERNS.table),
    });
  }
  if (STRUCTURE_PATTERNS.fence.test(raw)) {
    const fenceStart = raw.indexOf('```');
    out.push({
      type: 'structure',
      rule: 'STRUCT_CODE_BLOCK',
      message: '贴代码块了。这种场景只回一句人话，要代码让他明说要。',
      excerpt: excerptOf(raw, fenceStart, fenceStart + 3),
      span: { start: fenceStart, end: fenceStart + 3 },
    });
  }
}

function pushDeliverOpening(out: Violation[], raw: string): void {
  const first = raw.split('\n').find((line) => line.trim().length > 0)?.trim() ?? '';
  if (/^(#{1,6}\s|[-*•]\s|\d+[.、)])/.test(first) || first.startsWith('```')) {
    out.push({
      type: 'structure',
      rule: 'STRUCT_DELIVER_OPENING',
      message: '开头就上标题/列表/代码了。先来一句人话，比如「行，我看下」。',
      excerpt: excerptOf(first, 0, 20),
      span: { start: 0, end: first.length },
    });
  }
}

function pushRigidity(out: Violation[], masked: string): void {
  const sentences = sentencesOf(masked);
  for (let i = 1; i < sentences.length; i += 1) {
    const prev = sentences[i - 1]!;
    const current = sentences[i]!;
    const width = STRICT_ONLY.sentenceRepeatChars;
    if (prev.length < width || current.length < width) continue;
    if (prev.slice(0, width) === current.slice(0, width)) {
      const start = masked.indexOf(current);
      out.push({
        type: 'tone',
        rule: 'STRUCT_SENTENCE_REPEAT',
        message: '连着两句用同一个开头。换个说法，别复读。',
        excerpt: excerptOf(masked, Math.max(0, start), Math.max(0, start) + current.length),
        span: start >= 0 ? { start, end: start + current.length } : null,
      });
      break;
    }
  }

  const flat = sentences.find(
    (sentence) =>
      visibleLength(sentence) >= STRICT_ONLY.flavorlessMinChars &&
      !STRICT_ONLY.flavorMarker.test(sentence),
  );
  if (flat) {
    const start = masked.indexOf(flat);
    out.push({
      type: 'tone',
      rule: 'FORBIDDEN_FLAT_DECLARATIVE',
      message: '整句都是陈述，没有语气也没有问句，像在写说明。加点人话。',
      excerpt: excerptOf(masked, Math.max(0, start), Math.max(0, start) + flat.length),
      span: start >= 0 ? { start, end: start + flat.length } : null,
    });
  }
}

function withMultiline(flags: string): string {
  return flags.includes('m') ? flags : `${flags}m`;
}

function excerptOf(text: string, start: number, end: number, limit = 24): string {
  const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return raw.length > limit ? `${raw.slice(0, limit)}…` : raw;
}

function firstMatchSpan(text: string, pattern: RegExp): ViolationSpan | null {
  const match = text.match(pattern);
  if (!match || match.index === undefined) return null;
  return { start: match.index, end: match.index + match[0].length };
}

function firstMatchExcerpt(text: string, pattern: RegExp): string {
  const match = text.match(pattern);
  if (!match || match.index === undefined) return '';
  return excerptOf(text, match.index, match.index + match[0].length);
}
