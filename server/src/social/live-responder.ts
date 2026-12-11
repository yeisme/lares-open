import { createAgentSession } from '@earendil-works/pi-coding-agent';
import type { Genome } from './genome.js';
import type { ResponderOutput } from './service.js';

/**
 * Opt-in (PA_SOCIAL_LIVE_LLM=1) responder reusing the Pi SDK path of rt_pa_native (same default model selection).
 * Returns placeholder text immediately; the real completion settles the reservation later with actual units.
 */
export function createLiveResponder(
  run: (prompt: string) => Promise<string> = defaultRun,
  contextForBot?: (bot: Genome) => string,
): (i: { bot: Genome; role: string; topic: string }) => ResponderOutput {
  return ({ bot, role, topic }) => {
    const ctxBlock = contextForBot ? `\n当前空间有效上下文：\n${contextForBot(bot)}\n` : '';
    const prompt = `你是「${bot.name}」（${bot.charter.role_title}），语气：${bot.soul.tone}。红线：${bot.soul.redlines.join('、') || '无'}。角色环节：${role}。${ctxBlock}请用中文简短回应：\n${topic.slice(0, 1000)}`;
    return {
      text: `[${bot.charter.role_title}] 思考中…`,
      pending: run(prompt).then((text) => ({ text: text.slice(0, 2000), actual_units: Math.max(1, Math.ceil((prompt.length + text.length) / 400)) })),
    };
  };
}

async function defaultRun(prompt: string): Promise<string> {
  const { session } = await createAgentSession({});
  try { await session.prompt(prompt); return session.getLastAssistantText() || '已完成处理。'; } finally { session.dispose(); }
}
