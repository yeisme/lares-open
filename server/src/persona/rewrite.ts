import {
  checkPersona,
  lengthLimits,
  summarizeViolations,
  type ValidateContext,
  type Violation,
} from './validate.js';

export type GenerateFn = (prompt: string) => Promise<string>;

export interface RewriteAttempt {
  attempt: number;
  violations: Violation[];
  text: string;
}

export interface RewriteResult {
  text: string;
  violations: Violation[];
  attempts: number;
  usedFallback: boolean;
  history: RewriteAttempt[];
}

export interface RewriteOptions {
  fallbackText?: string;
  onGenerateError?: (error: unknown) => void;
}

export function buildRepairPrompt(original: string, violations: Violation[], ctx: ValidateContext): string {
  const limits = lengthLimits(ctx.scene, ctx.state);
  return [
    '你刚才那句回话不合格。按下面的意见重说一遍，只输出重说后的那一句，不要解释。',
    '',
    '要改的地方：',
    summarizeViolations(violations),
    '',
    `现在整句最多 ${limits.maxChars} 个字、${limits.maxSentences === Number.POSITIVE_INFINITY ? '不限' : `${limits.maxSentences} 句`}。`,
    '',
    '刚才那句是：',
    `「${original.trim()}」`,
    '',
    '重说的时候：像真人随口讲话，短、直接、有态度；说完就停，别加总结，别问对方还要不要。',
  ].join('\n');
}

export function normalizeReply(raw: string): string {
  let text = (raw ?? '').trim();
  const wrapped = text.match(/^[「“"']([\s\S]*)[」”"']$/);
  if (wrapped?.[1]) text = wrapped[1].trim();
  return text;
}

export function stripMarkup(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*|__/g, '')
    .replace(/^\s*(\d+[.、)]|[-*•])\s*/gm, '')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function shortestLegal(text: string, ctx: ValidateContext): string {
  const cleaned = stripMarkup(text);
  if (!cleaned) return '';
  const limits = lengthLimits(ctx.scene, ctx.state);
  const cap = Math.min(limits.maxChars, 40);

  const candidates = new Set<string>();
  const sentences = cleaned
    .split(/[。！？!?…]+|\n/)
    .map((part) => part.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    candidates.add(sentence);
    for (const clause of sentence.split(/[，,；;]/)) {
      const trimmed = clause.trim();
      if (trimmed) candidates.add(trimmed);
    }
  }

  for (const candidate of candidates) {
    if (candidate.length <= cap && checkPersona(candidate, ctx).length === 0) {
      return candidate;
    }
  }

  const head = Array.from(cleaned).slice(0, cap).join('').trim();
  if (head && checkPersona(head, ctx).length === 0) return head;
  return '';
}

/**
 * Validate model output; if violations exist, perform AT MOST ONE rewrite pass.
 * If the rewrite still violates or generation throws, degrade to shortest legal excerpt
 * or a clean, persona-safe fallback utterance.
 */
export async function rewriteWithPersona(
  rawText: string,
  ctx: ValidateContext,
  generate?: GenerateFn,
  options: RewriteOptions = {},
): Promise<RewriteResult> {
  const first = normalizeReply(rawText);
  const initialViolations = checkPersona(first, ctx);
  const history: RewriteAttempt[] = [{ attempt: 0, violations: initialViolations, text: first }];

  if (initialViolations.length === 0) {
    return {
      text: first,
      violations: [],
      attempts: 0,
      usedFallback: false,
      history,
    };
  }

  let candidate = first;
  let attempts = 0;

  if (generate) {
    attempts = 1;
    try {
      const repairedRaw = await generate(buildRepairPrompt(first, initialViolations, ctx));
      const repaired = normalizeReply(repairedRaw);
      const nextViolations = checkPersona(repaired, ctx);
      history.push({ attempt: 1, violations: nextViolations, text: repaired });
      if (nextViolations.length === 0) {
        return {
          text: repaired,
          violations: [],
          attempts,
          usedFallback: false,
          history,
        };
      }
      candidate = repaired;
    } catch (error) {
      options.onGenerateError?.(error);
    }
  }

  const legal = shortestLegal(candidate, ctx) || shortestLegal(first, ctx);
  if (legal) {
    return {
      text: legal,
      violations: [],
      attempts,
      usedFallback: true,
      history,
    };
  }

  const safeDefault = options.fallbackText ?? (ctx.scene === 'deliver' || ctx.scene === 'audit' ? '我看下，先这样跑一遍试试。' : '嗯，说重点');
  return {
    text: safeDefault,
    violations: checkPersona(safeDefault, ctx),
    attempts,
    usedFallback: true,
    history,
  };
}
