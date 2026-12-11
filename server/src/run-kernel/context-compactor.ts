import { estimateTokens, type ChatLoopMessage, type ChatMessageIn } from '../steward/llm.js';

/** Skills injected as user messages carry source=skill. System-role injections are always pinned. */
export type ContextMessage = ChatLoopMessage & { source?: 'skill' | 'context_ledger' };
type CountTokens = (messages: readonly ContextMessage[]) => number;
type Ledger = { messages: number; tool_calls: number; tool_results: number; recent: string[] };

function estimateContextTokens(messages: readonly ContextMessage[]): number {
  const input: ChatMessageIn[] = messages.map(m => {
    if (m.role === 'tool') return { role: 'assistant', content: m.name + m.tool_call_id + m.content };
    if (m.role === 'assistant') return { role: m.role, content: (m.content ?? '') + (m.tool_calls ? JSON.stringify(m.tool_calls) : '') };
    return { role: m.role, content: m.content };
  });
  return estimateTokens(input);
}

function summarize(history: readonly ContextMessage[]): Ledger {
  const ledger: Ledger = { messages: 0, tool_calls: 0, tool_results: 0, recent: [] };
  for (const m of history) {
    if (m.source === 'context_ledger' && typeof m.content === 'string') {
      const previous: Ledger = JSON.parse(m.content);
      ledger.messages += previous.messages;
      ledger.tool_calls += previous.tool_calls;
      ledger.tool_results += previous.tool_results;
      ledger.recent.push(...previous.recent);
    } else {
      ledger.messages++;
      let entry = typeof m.content === 'string' ? m.content : m.content?.map(p => p.type === 'text' ? p.text : '[image]').join(' ') ?? '';
      if (m.role === 'assistant' && m.tool_calls?.length) {
        ledger.tool_calls += m.tool_calls.length;
        entry = 'called ' + m.tool_calls.map(call => call.function.name).join(', ');
      } else if (m.role === 'tool') {
        ledger.tool_results++;
        entry = m.name + ' returned ' + entry;
      }
      ledger.recent.push(m.role + ': ' + entry.slice(0, 96));
    }
    ledger.recent = ledger.recent.slice(-8);
  }
  return ledger;
}

/** compression_ratio is after / before. over_budget signals that the retained context
 * alone still exceeds the 75% target. Supply the model tokenizer when available. */
export function compactContext(messages: readonly ContextMessage[], options: {
  model_window: number; recent_tool_rounds?: number; countTokens?: CountTokens;
}) {
  const { model_window, recent_tool_rounds = 2, countTokens = estimateContextTokens } = options;
  if (!Number.isSafeInteger(model_window) || model_window < 1 || !Number.isSafeInteger(recent_tool_rounds) || recent_tool_rounds < 0) {
    throw new RangeError('Expected a positive model window and a nonnegative number of tool rounds.');
  }
  const count = (input: readonly ContextMessage[]) => {
    const n = countTokens(input);
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid token count.');
    return n;
  };
  const before = count(messages);
  const target = model_window * 0.75;
  const result = (output: ContextMessage[], after: number) => ({
    messages: output, tokens_before: before, tokens_after: after, compression_ratio: before ? after / before : 1,
    over_budget: after > target,
  });
  if (before <= target) return result([...messages], before);

  const toolTurns: number[] = [];
  let latestUser = -1;
  messages.forEach((m, i) => {
    if (m.role === 'assistant' && m.tool_calls?.length) toolTurns.push(i);
    if (m.role === 'user' && m.source !== 'skill') latestUser = i;
  });
  const pinnedTurns = new Set(toolTurns.slice(Math.max(0, toolTurns.length - recent_tool_rounds)));
  const kept: ContextMessage[] = [];
  const history: ContextMessage[] = [];
  let insertion = -1;
  let pinnedCalls = new Set<string>();
  messages.forEach((m, i) => {
    const pinnedTurn = pinnedTurns.has(i);
    if (m.role === 'assistant') pinnedCalls = new Set(pinnedTurn ? m.tool_calls?.map(call => call.id) : []);
    const pinnedResult = m.role === 'tool' && pinnedCalls.has(m.tool_call_id);
    const lastAnswer = i === messages.length - 1 && m.role === 'assistant' && m.source !== 'context_ledger';
    if (pinnedTurn || pinnedResult || i === latestUser || lastAnswer || m.role === 'system' || m.source === 'skill') kept.push(m);
    else {
      if (insertion < 0) insertion = kept.length;
      history.push(m);
    }
  });
  if (!history.length) return result(kept, before);
  const ledger = summarize(history);
  // Keep as many short outcomes as fit. If pins consume the target, retain at least the counts.
  for (;;) {
    const output = [...kept];
    output.splice(insertion, 0, { role: 'assistant', source: 'context_ledger', content: JSON.stringify(ledger) });
    const after = count(output);
    if (after <= target || !ledger.recent.length) return after < before ? result(output, after) : result([...messages], before);
    ledger.recent.shift();
  }
}
