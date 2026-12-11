import type { Scene } from '../persona/scene.js';

export const DEFAULT_MAX_LEN = 40;
export const DEFAULT_MAX_BUBBLES = 3;

export interface SplitOptions {
  scene?: Scene;
  maxLen?: number;
  maxBubbles?: number;
}

const HARD_END = new Set(['。', '！', '？', '!', '?', '；', ';', '…']);
const SOFT_END = new Set(['，', ',', '、', '：', ':', '—', '–', '~', '～']);
const PAIRS = new Map<string, string>([
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['‘', '’'],
  ['（', '）'],
  ['(', ')'],
  ['【', '】'],
  ['[', ']'],
  ['《', '》'],
  ['〈', '〉'],
  ['{', '}'],
]);
const OPENERS = new Set(PAIRS.keys());
const CLOSERS = new Set(PAIRS.values());

function normalize(text: string): string {
  return (text ?? '').replace(/\r\n?/g, '\n').replace(/\u200b/g, '').trim();
}

function len(text: string): number {
  return Array.from(text).length;
}

function splitBy(text: string, ends: Set<string>): string[] {
  const out: string[] = [];
  const n = text.length;
  const stack: string[] = [];
  let start = 0;
  let i = 0;
  let fence = false;
  let inline = false;

  const flush = (end: number): void => {
    const seg = text.slice(start, end).trim();
    if (seg) out.push(seg);
    start = end;
  };

  const tailIsEnd = (from: number, to: number): boolean => {
    for (let k = to - 1; k >= from; k--) {
      const ch = text[k]!;
      if (/\s/.test(ch)) continue;
      if (CLOSERS.has(ch) || ch === '"') continue;
      return ends.has(ch);
    }
    return false;
  };

  const onClose = (): void => {
    if (stack.length === 0 && tailIsEnd(start, i)) flush(i);
  };

  while (i < n) {
    const ch = text[i]!;
    if (fence) {
      if (text.startsWith('```', i)) {
        fence = false;
        i += 3;
      } else {
        i++;
      }
      continue;
    }
    if (inline) {
      if (ch === '`') inline = false;
      i++;
      continue;
    }
    if (text.startsWith('```', i)) {
      fence = true;
      i += 3;
      continue;
    }
    if (ch === '`') {
      inline = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (stack.at(-1) === ch) {
        stack.pop();
        i++;
        onClose();
      } else {
        stack.push(ch);
        i++;
      }
      continue;
    }
    if (OPENERS.has(ch)) {
      stack.push(PAIRS.get(ch)!);
      i++;
      continue;
    }
    if (CLOSERS.has(ch)) {
      if (stack.at(-1) === ch) stack.pop();
      i++;
      onClose();
      continue;
    }
    if (stack.length > 0) {
      i++;
      continue;
    }
    if (ch === '\n') {
      flush(i);
      while (i < n && text[i] === '\n') i++;
      start = i;
      continue;
    }
    if (ends.has(ch)) {
      while (i < n && ends.has(text[i]!)) i++;
      while (i < n && (CLOSERS.has(text[i]!) || text[i] === '"' || text[i] === "'")) {
        if (stack.at(-1) === text[i]) stack.pop();
        i++;
      }
      flush(i);
      continue;
    }
    i++;
  }
  flush(n);
  return out;
}

function mergeSegments(segments: string[], maxBubbles: number, maxLen: number): string[] {
  const out = [...segments];
  while (out.length > maxBubbles) {
    let bestIdx = 0;
    let bestLen = Number.POSITIVE_INFINITY;
    for (let i = 0; i < out.length - 1; i++) {
      const combined = len(out[i]!) + len(out[i + 1]!);
      if (combined < bestLen) {
        bestLen = combined;
        bestIdx = i;
      }
    }
    const merged = `${out[bestIdx]!} ${out[bestIdx + 1]!}`.trim();
    out.splice(bestIdx, 2, merged);
    if (bestLen > maxLen * 2 && out.length <= maxBubbles) break;
  }
  return out;
}

export function splitBubbles(text: string, opts: SplitOptions = {}): string[] {
  const clean = normalize(text);
  if (!clean) return [];
  if (opts.scene === 'deliver' || opts.scene === 'audit') return [clean];

  const maxLen = Math.max(12, opts.maxLen ?? DEFAULT_MAX_LEN);
  const maxBubbles = Math.max(1, Math.min(4, opts.maxBubbles ?? DEFAULT_MAX_BUBBLES));

  const hard = splitBy(clean, HARD_END);
  const refined: string[] = [];
  for (const seg of hard) {
    if (len(seg) <= maxLen) {
      refined.push(seg);
      continue;
    }
    const soft = splitBy(seg, SOFT_END);
    if (soft.length > 1) {
      refined.push(...soft);
    } else {
      refined.push(seg);
    }
  }

  return mergeSegments(refined, maxBubbles, maxLen);
}
