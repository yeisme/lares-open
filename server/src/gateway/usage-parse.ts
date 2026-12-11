/** Extract token usage from an upstream response body (JSON or SSE). Missing usage → undefined (never 0). */
export type ParsedUsage = { input?: number; output?: number; cache_read?: number; reasoning?: number };

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);

function fromObject(o: unknown): ParsedUsage | undefined {
  if (!o || typeof o !== 'object') return undefined;
  const rec = o as Record<string, unknown>;
  const u = (rec.usage ?? (rec.response as Record<string, unknown> | undefined)?.usage ?? (rec.message as Record<string, unknown> | undefined)?.usage) as Record<string, unknown> | undefined;
  if (!u || typeof u !== 'object') return undefined;
  // openai-chat: prompt/completion_tokens; responses & anthropic: input/output_tokens
  const input = num(u.input_tokens) ?? num(u.prompt_tokens);
  const output = num(u.output_tokens) ?? num(u.completion_tokens);
  const details = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
  const cache_read = num(u.cache_read_input_tokens) ?? num(details?.cached_tokens);
  const reasoning = num((u.output_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens)
    ?? num((u.completion_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens);
  if (input === undefined && output === undefined) return undefined;
  return { ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}), ...(cache_read !== undefined ? { cache_read } : {}), ...(reasoning !== undefined ? { reasoning } : {}) };
}

export function parseUpstreamUsage(text: string, contentType: string): ParsedUsage | undefined {
  if (contentType.includes('text/event-stream')) {
    // Streams report usage in the final chunk(s); anthropic splits input (message_start) and output (message_delta).
    let merged: ParsedUsage | undefined;
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const u = fromObject(JSON.parse(payload));
        if (u) merged = { ...merged, ...u };
      } catch {
        // a partial or non-JSON frame carries no usage
      }
    }
    return merged;
  }
  try {
    return fromObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}
