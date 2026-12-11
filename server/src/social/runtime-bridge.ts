import type { ControlPlane } from '../core.js';
import { EcosystemDelegatorHub, type DelegationResult } from '../ecosystem/index.js';
import type { StewardService } from '../steward/service.js';
import type { SocialHub } from './hub.js';
import { hasSecret, locked423, REDACTED, str, stripSecrets } from './util.js';
import type { CheckName } from './verifier.js';

const CITATION_RE = /\b(?:ref_[A-Za-z0-9_-]+|fact_[A-Za-z0-9_-]+|vrf_[A-Za-z0-9_-]+|sha256:[0-9a-f]{8,}|https?:\/\/\S+|source:\S+)\b|\[(?:来源|证据|ref)[^\]]*\]|§\d+/i;
const PLACEHOLDER_RE = /\b(?:TODO|FIXME|TBD|XXX)\b/;

export type GroundedTurnResult = {
  schema: 'assistant.grounded_social_turn.v1';
  space_ref: string;
  bot_ref: string;
  source: 'steward_llm' | 'deterministic_fallback';
  status: 'completed' | 'unknown' | 'degraded';
  text: string;
  context_pack_bytes: number;
  active_fact_count: number;
  reconcile_required: boolean;
};

/**
 * Execute one memory-grounded Social Bot turn:
 * - Builds space-isolated `ContextPack` (`<= 2048` bytes, active facts + active taste rules + chemistry).
 * - Uses `StewardService` when configured & enabled; maps transport/model ambiguity to `unknown`
 *   on the bot genome (`reconcile_required: true`) without blind retries.
 * - Falls back to deterministic offline synthesis when model execution is disabled.
 */
export async function executeGroundedSocialTurn(
  control: ControlPlane,
  hub: SocialHub,
  owner: string,
  raw: Record<string, unknown>,
  stewardOverride?: StewardService,
): Promise<GroundedTurnResult> {
  if (hub.svc.isLocked(owner)) throw locked423('Device is locked; unlock before running a grounded social turn.');
  const spaceRef = str(raw.space_ref, 'space_ref', 80).trim();
  const botRef = str(raw.bot_ref, 'bot_ref', 80).trim();
  const prompt = stripSecrets(str(raw.prompt, 'prompt', 2000).trim());
  const role = typeof raw.role === 'string' && raw.role.trim() ? raw.role.trim().slice(0, 40) : 'advisor';

  const space = hub.svc.space(owner, spaceRef);
  const bot = hub.svc.genome(owner, botRef);
  const activeTastes = (hub.taste.list(owner, 'active').rules as Array<{ text?: string }>)
    .map((r) => r.text ?? '')
    .filter(Boolean);
  const pack = hub.svc.contextPack(owner, spaceRef, activeTastes, 2048);

  const systemPrompt = [
    `你是「${bot.name}」（${bot.charter.role_title}，性格原型：${bot.soul.archetype}，座右铭：${bot.soul.motto}）。`,
    `红线约束：${bot.soul.redlines.join('；') || '禁止越权外发或泄露隐私'}。`,
    '以下是当前空间唯一生效的时序上下文包（已剔除被替代与争议事实）：',
    pack.serialized_prompt,
    '请基于上述事实简洁作答，严禁编造未出现的外部执行结果。',
  ].join('\n');

  const steward = stewardOverride ?? (await import('../steward/service.js')).stewardFor(control);
  const reply = await steward.replyPersona(owner, systemPrompt, prompt);

  if (reply === null) {
    const out = hub.svc.responder({ bot, role, topic: prompt });
    const fallbackText = typeof out === 'string' ? out : out.text;
    return {
      schema: 'assistant.grounded_social_turn.v1',
      space_ref: space.ref,
      bot_ref: bot.ref,
      source: 'deterministic_fallback',
      status: 'completed',
      text: fallbackText,
      context_pack_bytes: pack.byte_length,
      active_fact_count: pack.active_facts.length,
      reconcile_required: false,
    };
  }

  if (reply.kind === 'unknown') {
    hub.svc.setActivity(owner, bot.ref, 'unknown');
    emitSocialSseEvent(control, owner, 'social.bot.unknown', bot.ref, {
      space_ref: space.ref,
      bot_ref: bot.ref,
      reason: 'llm_outcome_unknown',
      actions: ['reconcile'],
    });
    return {
      schema: 'assistant.grounded_social_turn.v1',
      space_ref: space.ref,
      bot_ref: bot.ref,
      source: 'steward_llm',
      status: 'unknown',
      text: reply.message,
      context_pack_bytes: pack.byte_length,
      active_fact_count: pack.active_facts.length,
      reconcile_required: true,
    };
  }

  if (reply.kind === 'failed') {
    return {
      schema: 'assistant.grounded_social_turn.v1',
      space_ref: space.ref,
      bot_ref: bot.ref,
      source: 'steward_llm',
      status: 'degraded',
      text: reply.message,
      context_pack_bytes: pack.byte_length,
      active_fact_count: pack.active_facts.length,
      reconcile_required: false,
    };
  }

  hub.svc.chargeTurn(owner, bot, space);
  return {
    schema: 'assistant.grounded_social_turn.v1',
    space_ref: space.ref,
    bot_ref: bot.ref,
    source: 'steward_llm',
    status: 'completed',
    text: stripSecrets(reply.text),
    context_pack_bytes: pack.byte_length,
    active_fact_count: pack.active_facts.length,
    reconcile_required: false,
  };
}

/** Deterministic pre-flight check helper computing objective citation/budget/consistency/taste flags. */
export function evaluateDeliverableChecks(
  hub: SocialHub,
  owner: string,
  raw: Record<string, unknown>,
): {
  schema: 'assistant.verifier_preflight.v1';
  checks: Record<CheckName, boolean>;
  reasons: string[];
} {
  const spaceRef = str(raw.space_ref, 'space_ref', 80).trim();
  const text = typeof raw.text === 'string' ? raw.text : '';
  const space = hub.svc.space(owner, spaceRef);
  const budgetLeft = space.token_budget_pool.total_units - space.token_budget_pool.spent_units;
  const forbidden = Array.isArray(raw.forbidden_phrases)
    ? raw.forbidden_phrases.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];

  const citation = CITATION_RE.test(text);
  const budget = budgetLeft > 0;
  const consistency = text.trim().length >= 12 && !PLACEHOLDER_RE.test(text);
  const taste = !hasSecret(text) && !forbidden.some((phrase) => text.toLowerCase().includes(phrase.toLowerCase()));

  const reasons: string[] = [];
  if (!citation) reasons.push('missing_citation_anchor');
  if (!budget) reasons.push('space_budget_exhausted');
  if (!consistency) reasons.push('incomplete_or_placeholder_text');
  if (!taste) reasons.push('taste_or_secret_violation');

  return {
    schema: 'assistant.verifier_preflight.v1',
    checks: { citation, budget, consistency, taste },
    reasons,
  };
}

/** Emit an owner-scoped real-time SSE event (`/v1/ui/events`) with lock-screen redaction. */
export function emitSocialSseEvent(
  control: ControlPlane,
  owner: string,
  eventType: string,
  aggregateRef: string,
  data: Record<string, unknown>,
): void {
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const safeData: Record<string, unknown> = locked
    ? {
        ...(typeof data.space_ref === 'string' ? { space_ref: data.space_ref } : {}),
        ...(typeof data.status === 'string' ? { status: data.status } : {}),
        redacted_preview: REDACTED,
      }
    : data;
  control.store.emit(eventType, aggregateRef, { owner_ref: owner }, safeData, 1, 'product');
}

/** Bridge an active TasteRule into a typed Pinax proposal (`EcosystemDelegatorHub`). */
export async function bridgeTasteRuleToPinax(
  hub: SocialHub,
  owner: string,
  ruleId: string,
  delegator = new EcosystemDelegatorHub(),
): Promise<{ schema: 'assistant.taste_pinax_bridge.v1'; rule_id: string; delegation: DelegationResult }> {
  if (hub.svc.isLocked(owner)) throw locked423('Device is locked; unlock before proposing to Pinax.');
  const patched = hub.taste.patch(owner, ruleId, { propose_pinax_promotion: true });
  const delegation = await delegator.delegatePinax(owner, {
    kind: 'proposal',
    params: { title: `TasteRule: ${String((patched as { text?: string }).text ?? ruleId).slice(0, 60)}` },
  });
  return {
    schema: 'assistant.taste_pinax_bridge.v1',
    rule_id: ruleId,
    delegation,
  };
}
