/**
 * 会话线程键的唯一来源。Bot 与 Team 是两个独立世界，但共用同一个 chatMessages 存储，
 * 键形如 `bot:<ref>` / `team:<ref>`（持久化与线缆格式，不可改）。
 */
export type ThreadKind = 'bot' | 'team';
export interface ThreadRef { kind: ThreadKind; ref: string }

export const threadKey = (kind: ThreadKind, ref: string) => `${kind}:${ref}`;

/** 拆出前缀；无前缀（或前缀为空）时按 Bot 处理，兼容旧客户端只传 bot_ref。 */
export function splitThreadKey(raw: string): { head: string; ref: string } {
  const i = raw.indexOf(':');
  return i > 0 ? { head: raw.slice(0, i), ref: raw.slice(i + 1) } : { head: 'bot', ref: raw };
}

/** 解析 `bot:x` / `team:x`；未知前缀返回 undefined，由调用方决定报错码。 */
export function parseThreadKey(raw: string): ThreadRef | undefined {
  const { head, ref } = splitThreadKey(raw);
  return head === 'bot' || head === 'team' ? { kind: head, ref } : undefined;
}
