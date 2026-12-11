import type { BotProfile, ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import type { MemoryVisibilitySource } from '../lares/engine.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { threadKey } from '../shared/threads.js';
import { teamsFor } from '../teams/service.js';

/**
 * Bot 世界：单个 Bot 的跨 session 延续。
 * - 会话交接（continue / handoff / escalate）：把一个会话的上下文带到另一个会话；
 * - 记忆授予（read / copy）：让另一个 Bot 看见或拷走某条记忆；
 * - 延续摘要：一个 Bot 的会话谱系、交接收发、授予收发与它在各编队中的席位（只读）。
 * 与 Team 的 run 级 handoff（store.handoffs）分开存放，互不复用状态。
 */
export const HANDOFF_MODES = ['continue', 'handoff', 'escalate'] as const;
export type BotHandoffMode = (typeof HANDOFF_MODES)[number];
export type BotHandoffState = 'pending' | 'accepted' | 'declined';
export type MemoryGrantScope = 'read' | 'copy';

export interface BotSessionHandoff {
  schema: 'assistant.bot_session_handoff.v1';
  handoff_ref: string;
  owner_ref: string;
  mode: BotHandoffMode;
  from: { bot_ref: string; thread: string; message_ref?: string };
  to: { kind: 'bot' | 'team'; ref: string };
  summary: string;
  carried_turns: number;
  state: BotHandoffState;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface BotMemoryGrant {
  schema: 'assistant.bot_memory_grant.v1';
  grant_ref: string;
  owner_ref: string;
  memory_ref: string;
  from_bot_ref: string;
  to_bot_ref: string;
  scope: MemoryGrantScope;
  topic_preview: string;
  copied_memory_ref?: string;
  created_at: string;
  revoked_at?: string;
}

const MAX_SUMMARY_CHARS = 2000;
const CARRIED_TURNS = 6;
const LOCKED_PREVIEW = '已保护（锁屏）';

export class BotContinuityService implements MemoryVisibilitySource {
  constructor(private readonly cp: ControlPlane) {}

  private get store() {
    return this.cp.store;
  }

  private locked(owner: string) {
    return this.cp.store.deviceLocked.get(owner) ?? false;
  }

  private replay<T>(scope: string, digest: string): T | undefined {
    const existing = this.store.mutationIdempotency.get(scope);
    if (!existing) return undefined;
    if (existing.digest !== digest) {
      throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different payload.');
    }
    return existing.result as T;
  }

  /** 同一谱系 = 自己、分叉出的子会话、或自己分叉自的父会话（沿 forked_from 双向一层以上都算） */
  private lineageRoot(bot: BotProfile): string {
    let cursor: BotProfile | undefined = bot;
    const seen = new Set<string>();
    while (cursor?.forked_from && !seen.has(cursor.bot_ref)) {
      seen.add(cursor.bot_ref);
      cursor = this.store.bots.get(cursor.forked_from.bot_ref) ?? undefined;
    }
    return cursor?.bot_ref ?? bot.bot_ref;
  }

  private sameLineage(a: BotProfile, b: BotProfile) {
    return this.lineageRoot(a) === this.lineageRoot(b);
  }

  private projectHandoff(owner: string, h: BotSessionHandoff): BotSessionHandoff {
    return this.locked(owner) ? { ...h, from: { ...h.from }, to: { ...h.to }, summary: LOCKED_PREVIEW } : { ...h, from: { ...h.from }, to: { ...h.to } };
  }

  private projectGrant(owner: string, g: BotMemoryGrant): BotMemoryGrant {
    return this.locked(owner) ? { ...g, topic_preview: LOCKED_PREVIEW } : { ...g };
  }

  private autoSummary(owner: string, botRef: string) {
    const turns = this.cp.recentBotTurns(owner, botRef, CARRIED_TURNS);
    const text = turns.map((t) => `${t.role === 'user' ? '我' : 'Bot'}：${t.content.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n');
    return { text, turns: turns.length };
  }

  createHandoff(
    owner: string,
    fromBotRef: string,
    input: { mode?: unknown; to?: unknown; summary?: unknown; from_message_ref?: unknown },
    idempotencyKey?: string,
  ) {
    this.cp.assertWritable();
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Handoff requires an Idempotency-Key.');
    const source = this.cp.requireBot(owner, fromBotRef);
    const mode = HANDOFF_MODES.includes(input.mode as BotHandoffMode) ? (input.mode as BotHandoffMode) : undefined;
    if (!mode) throw new ControlPlaneApiError(400, 'invalid_argument', 'mode must be continue, handoff or escalate.');
    const toRaw = (input.to ?? {}) as { kind?: unknown; ref?: unknown };
    const toKind = toRaw.kind === 'team' ? 'team' : toRaw.kind === 'bot' ? 'bot' : undefined;
    const toRef = typeof toRaw.ref === 'string' ? toRaw.ref.trim() : '';
    if (!toKind || !toRef) throw new ControlPlaneApiError(400, 'invalid_argument', 'to.kind (bot|team) and to.ref are required.');
    if ((mode === 'escalate') !== (toKind === 'team')) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'escalate targets a team; continue and handoff target a bot.');
    }
    const fromMessage = typeof input.from_message_ref === 'string' ? input.from_message_ref : undefined;
    const manual = typeof input.summary === 'string' ? input.summary.trim() : '';
    const scope = `${owner}:bot:${fromBotRef}:handoff:${idempotencyKey}`;
    const digest = computeDigest(JSON.stringify([mode, toKind, toRef, manual, fromMessage ?? '']));
    const replayed = this.replay<string>(scope, digest);
    if (replayed) return { replayed: true, handoff: this.projectHandoff(owner, this.store.botHandoffs.get(replayed)!) };

    let targetName: string;
    if (toKind === 'team') {
      const team = teamsFor(this.cp).require(owner, toRef);
      targetName = team.display_name;
    } else {
      const target = this.cp.requireBot(owner, toRef);
      if (target.bot_ref === source.bot_ref) throw new ControlPlaneApiError(400, 'invalid_argument', 'Cannot hand a session off to itself.');
      if (target.archived_at) throw new ControlPlaneApiError(409, 'bot_archived', 'Target bot is archived; restore it first.');
      const lineage = this.sameLineage(source, target);
      if (mode === 'continue' && !lineage) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'continue only targets a session of the same bot lineage; use handoff for another bot.');
      }
      if (mode === 'handoff' && lineage) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'handoff targets a different bot; use continue for the same lineage.');
      }
      targetName = target.display_name;
    }
    const auto = this.autoSummary(owner, fromBotRef);
    const summary = (manual || auto.text || `${source.display_name} 的会话`).slice(0, MAX_SUMMARY_CHARS);
    const at = now();
    // 同谱系接续与升级到编队无需对方确认；跨 Bot 交接要目标 Bot 一侧接手
    const handoff: BotSessionHandoff = {
      schema: 'assistant.bot_session_handoff.v1',
      handoff_ref: id('bho'),
      owner_ref: owner,
      mode,
      from: { bot_ref: fromBotRef, thread: threadKey('bot', fromBotRef), ...(fromMessage ? { message_ref: fromMessage } : {}) },
      to: { kind: toKind, ref: toRef },
      summary,
      carried_turns: manual ? 0 : auto.turns,
      state: mode === 'handoff' ? 'pending' : 'accepted',
      revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.store.botHandoffs.set(handoff.handoff_ref, handoff);
    this.store.mutationIdempotency.set(scope, { digest, result: handoff.handoff_ref });
    const preview = summary.split('\n')[0]!.slice(0, 80);
    const verb = mode === 'continue' ? '接续到' : mode === 'escalate' ? '升级给编队' : '交接给';
    this.cp.postChatEvent(owner, 'bot', fromBotRef, 'handoff', `会话已${verb}「${targetName}」。`, {
      handoff_ref: handoff.handoff_ref,
      ...(toKind === 'team' ? { team_ref: toRef } : { bot_ref: toRef }),
    });
    this.cp.postChatEvent(
      owner,
      toKind,
      toRef,
      'handoff',
      mode === 'handoff' ? `「${source.display_name}」想把会话交给你：${preview}（待接手）` : `接续自「${source.display_name}」：${preview}`,
      { handoff_ref: handoff.handoff_ref, bot_ref: fromBotRef },
    );
    this.store.emit('bot.handoff_created', handoff.handoff_ref, { owner_ref: owner, bot_ref: fromBotRef }, { mode, to_kind: toKind, state: handoff.state }, handoff.revision);
    return { replayed: false, handoff: this.projectHandoff(owner, handoff) };
  }

  decideHandoff(owner: string, botRef: string, handoffRef: string, decision: 'accept' | 'decline') {
    this.cp.assertWritable();
    this.cp.requireBot(owner, botRef);
    const h = this.store.botHandoffs.get(handoffRef);
    if (!h || h.owner_ref !== owner || h.to.kind !== 'bot' || h.to.ref !== botRef) {
      throw new ControlPlaneApiError(404, 'not_found', 'Handoff not found for this bot.');
    }
    const next: BotHandoffState = decision === 'accept' ? 'accepted' : 'declined';
    if (h.state === next) return { handoff: this.projectHandoff(owner, h) };
    if (h.state !== 'pending') {
      throw new ControlPlaneApiError(409, 'handoff_settled', `Handoff is already ${h.state}.`);
    }
    h.state = next;
    h.revision++;
    h.updated_at = now();
    this.cp.postChatEvent(owner, 'bot', botRef, 'handoff', next === 'accepted' ? `已接手「${this.cp.botName(h.from.bot_ref)}」的会话。` : `已婉拒「${this.cp.botName(h.from.bot_ref)}」的交接。`, {
      handoff_ref: h.handoff_ref,
      bot_ref: h.from.bot_ref,
    });
    this.store.emit('bot.handoff_decided', h.handoff_ref, { owner_ref: owner, bot_ref: botRef }, { state: h.state }, h.revision);
    return { handoff: this.projectHandoff(owner, h) };
  }

  grantMemory(owner: string, fromBotRef: string, input: { memory_ref?: unknown; to_bot_ref?: unknown; scope?: unknown }, idempotencyKey?: string) {
    this.cp.assertWritable();
    this.cp.requireBot(owner, fromBotRef);
    const memoryRef = typeof input.memory_ref === 'string' ? input.memory_ref : '';
    const toBotRef = typeof input.to_bot_ref === 'string' ? input.to_bot_ref : '';
    const scope: MemoryGrantScope | undefined = input.scope === 'copy' ? 'copy' : input.scope === 'read' || input.scope === undefined ? 'read' : undefined;
    if (!memoryRef || !toBotRef || !scope) throw new ControlPlaneApiError(400, 'invalid_argument', 'memory_ref, to_bot_ref and scope (read|copy) are required.');
    if (toBotRef === fromBotRef) throw new ControlPlaneApiError(400, 'invalid_argument', 'Cannot grant a memory to the same bot.');
    const target = this.cp.requireBot(owner, toBotRef);
    if (target.archived_at) throw new ControlPlaneApiError(409, 'bot_archived', 'Target bot is archived; restore it first.');
    const memory = this.cp.lares.listMemories(owner, fromBotRef, false).find((m) => m.memory_ref === memoryRef);
    if (!memory) throw new ControlPlaneApiError(404, 'not_found', 'Memory not found on the source bot.');
    const existing = [...this.store.botMemoryGrants.values()].find(
      (g) => g.owner_ref === owner && !g.revoked_at && g.memory_ref === memoryRef && g.from_bot_ref === fromBotRef && g.to_bot_ref === toBotRef && g.scope === scope,
    );
    if (existing) return { replayed: true, grant: this.projectGrant(owner, existing) };
    const idemScope = idempotencyKey ? `${owner}:bot:${fromBotRef}:memory_grant:${idempotencyKey}` : undefined;
    const digest = computeDigest(`${memoryRef}|${toBotRef}|${scope}`);
    if (idemScope) {
      const replayed = this.replay<string>(idemScope, digest);
      if (replayed) return { replayed: true, grant: this.projectGrant(owner, this.store.botMemoryGrants.get(replayed)!) };
    }
    const copied = scope === 'copy' ? this.cp.lares.copyMemory(owner, fromBotRef, memoryRef, toBotRef) : undefined;
    const grant: BotMemoryGrant = {
      schema: 'assistant.bot_memory_grant.v1',
      grant_ref: id('mgr'),
      owner_ref: owner,
      memory_ref: memoryRef,
      from_bot_ref: fromBotRef,
      to_bot_ref: toBotRef,
      scope,
      topic_preview: (memory.topic || memory.text).slice(0, 60),
      ...(copied ? { copied_memory_ref: copied.memory_ref } : {}),
      created_at: now(),
    };
    this.store.botMemoryGrants.set(grant.grant_ref, grant);
    if (idemScope) this.store.mutationIdempotency.set(idemScope, { digest, result: grant.grant_ref });
    this.cp.postChatEvent(owner, 'bot', toBotRef, 'memory_updated', `「${this.cp.botName(fromBotRef)}」${scope === 'copy' ? '拷给你' : '共享给你'}一条记忆。`, { bot_ref: fromBotRef });
    this.store.emit('bot.memory_granted', grant.grant_ref, { owner_ref: owner, bot_ref: toBotRef }, { scope, from_bot_ref: fromBotRef }, 1);
    return { replayed: false, grant: this.projectGrant(owner, grant) };
  }

  revokeMemoryGrant(owner: string, botRef: string, grantRef: string) {
    this.cp.assertWritable();
    this.cp.requireBot(owner, botRef);
    const g = this.store.botMemoryGrants.get(grantRef);
    // 授予方与被授予方都可以撤销
    if (!g || g.owner_ref !== owner || (g.from_bot_ref !== botRef && g.to_bot_ref !== botRef)) {
      throw new ControlPlaneApiError(404, 'not_found', 'Memory grant not found for this bot.');
    }
    if (g.revoked_at) return { grant: this.projectGrant(owner, g) };
    g.revoked_at = now();
    if (g.copied_memory_ref) this.cp.lares.removeMemory(owner, g.to_bot_ref, g.copied_memory_ref);
    this.cp.postChatEvent(owner, 'bot', g.to_bot_ref, 'memory_forgotten', `来自「${this.cp.botName(g.from_bot_ref)}」的一条记忆已收回。`, { bot_ref: g.from_bot_ref });
    this.store.emit('bot.memory_grant_revoked', g.grant_ref, { owner_ref: owner, bot_ref: g.to_bot_ref }, { scope: g.scope }, 2);
    return { grant: this.projectGrant(owner, g) };
  }

  // ---- MemoryVisibilitySource（供 lares engine 组装 prompt） ----
  grantsTo(owner: string, botRef: string) {
    return [...this.store.botMemoryGrants.values()]
      .filter((g) => g.owner_ref === owner && g.to_bot_ref === botRef && g.scope === 'read' && !g.revoked_at)
      .map((g) => ({ from_bot_ref: g.from_bot_ref, memory_ref: g.memory_ref }));
  }

  carriedContext(owner: string, botRef: string) {
    return [...this.store.botHandoffs.values()]
      .filter((h) => h.owner_ref === owner && h.to.kind === 'bot' && h.to.ref === botRef && h.state === 'accepted')
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((h) => h.summary);
  }

  /** 一个 Bot 的延续全景：会话谱系、交接收发、记忆授予收发、在各编队里的席位。 */
  digest(owner: string, botRef: string) {
    const bot = this.cp.requireBot(owner, botRef);
    const locked = this.locked(owner);
    const root = this.lineageRoot(bot);
    const lineage = [...this.store.bots.values()].filter((b) => b.owner_ref === owner && this.lineageRoot(b) === root);
    const sessions = lineage.map((b) => {
      const messages = this.store.chatMessages.get(threadKey('bot', b.bot_ref)) ?? [];
      const last = [...messages].reverse().find((m) => m.kind === 'text');
      return {
        thread: threadKey('bot', b.bot_ref),
        bot_ref: b.bot_ref,
        display_name: b.display_name,
        relation: b.bot_ref === botRef ? 'self' as const : b.bot_ref === root ? 'origin' as const : 'fork' as const,
        ...(b.forked_from ? { forked_from: { ...b.forked_from } } : {}),
        message_count: messages.length,
        ...(last ? { last_message: { preview: locked ? LOCKED_PREVIEW : last.body.slice(0, 80), at: last.created_at } } : {}),
        archived: Boolean(b.archived_at),
      };
    });
    const handoffs = [...this.store.botHandoffs.values()].filter((h) => h.owner_ref === owner);
    const grants = [...this.store.botMemoryGrants.values()].filter((g) => g.owner_ref === owner && !g.revoked_at);
    const byTime = <T extends { created_at: string }>(a: T, b: T) => b.created_at.localeCompare(a.created_at);
    return {
      schema: 'assistant.bot_continuity.v1' as const,
      bot_ref: botRef,
      locked,
      sessions,
      handoffs_out: handoffs.filter((h) => h.from.bot_ref === botRef).sort(byTime).map((h) => this.projectHandoff(owner, h)),
      handoffs_in: handoffs.filter((h) => h.to.kind === 'bot' && h.to.ref === botRef).sort(byTime).map((h) => this.projectHandoff(owner, h)),
      grants_out: grants.filter((g) => g.from_bot_ref === botRef).sort(byTime).map((g) => this.projectGrant(owner, g)),
      grants_in: grants.filter((g) => g.to_bot_ref === botRef).sort(byTime).map((g) => this.projectGrant(owner, g)),
      team_roles: teamsFor(this.cp).membershipsOf(owner, botRef),
    };
  }
}

const services = new WeakMap<ControlPlane, BotContinuityService>();
export function continuityFor(control: ControlPlane): BotContinuityService {
  let svc = services.get(control);
  if (!svc) {
    svc = new BotContinuityService(control);
    services.set(control, svc);
    control.lares.setMemoryVisibilitySource(svc);
  }
  return svc;
}
