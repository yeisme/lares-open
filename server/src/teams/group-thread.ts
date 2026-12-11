import { ControlPlaneApiError } from '../errors.js';
import type { Genome } from '../social/genome.js';
import type { SocialService, Orch } from '../social/service.js';
import type { SpaceArchetype } from '../social/market-seed.js';
import type { SocialRecord } from '../social/repository.js';
import { clamp, conflict, invalid, isObj, locked423, oneOf, rid, sha256, str, stripSecrets } from '../social/util.js';
import { routeMessage, type RouterPick } from '../social/router.js';
import { wireBlock, wireBlocks } from '../social/wire.js';

export interface OrgSpace extends SocialRecord {
  space_ref: string;
  name: string;
  archetype: SpaceArchetype;
  pack_ref?: string;
  token_budget_pool: { total_units: number; spent_units: number };
  daily_serendipity_budget_units: number;
  /** Per-space switch for serendipity spending; undefined means on (legacy behaviour). */
  serendipity_enabled?: boolean;
  stage_skin: string;
  panels: string[];
  bot_refs: string[];
  group_refs: string[];
  bounties?: Bounty[];
}
export interface Bid { bid_id: string; workshop_ref: string; pitch: string; estimated_units: number | null }
export interface Bounty { bounty_id: string; title: string; status: 'open' | 'picked' | 'closed'; bids: Bid[]; winner_bid_id?: string; crew_group_ref?: string }
export interface Message { message_ref: string; author_kind: 'human' | 'bot' | 'system'; author_ref: string; text: string; channel: 'group' | 'whisper'; kind: 'chat' | 'turn' | 'ritual' | 'ruling'; blocks: Array<Record<string, unknown>>; at: string }
export interface GroupThread extends SocialRecord {
  space_ref: string; name: string; member_bot_refs: string[]; lead_bot_ref: string;
  mode: 'lead_moderated' | 'round_robin' | 'free_mention' | 'auto'; messages: Message[]; roundtable: string[]; completed_turns: number;
}

export const RITUALS = ['standup', 'split', 'debate', 'handoff', 'whisper', 'hire'] as const;
export const MODES = ['lead_moderated', 'round_robin', 'free_mention', 'auto'] as const;
type Step = Orch['remaining_plan'][number];

export function parseSlash(text: string): { ritual: (typeof RITUALS)[number]; rest: string } | undefined {
  const m = /^\/([A-Za-z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  if (!(RITUALS as readonly string[]).includes(name)) throw invalid(`Unknown ritual /${name}`, { allowed: RITUALS.map((r) => `/${r}`) });
  return { ritual: name as (typeof RITUALS)[number], rest: (m[2] ?? '').trim() };
}

function resolveMentions(members: Genome[], text: string, explicit: unknown): Genome[] {
  const out: Genome[] = [];
  const add = (g?: Genome) => { if (g && !out.includes(g)) out.push(g); };
  if (Array.isArray(explicit)) for (const e of explicit) add(members.find((g) => g.ref === e));
  for (const m of text.matchAll(/@([^\s@,，。]+)/g)) {
    const t = m[1]!.toLowerCase();
    add(members.find((g) => g.ref.toLowerCase() === t) ?? members.find((g) => g.ref.toLowerCase().includes(t) || g.name.toLowerCase().includes(t) || g.charter.role_title.toLowerCase().includes(t)));
  }
  return out;
}

export function postGroupMessage(svc: SocialService, owner: string, groupRef: string, input: Record<string, unknown>) {
  if (svc.isLocked(owner)) throw locked423('Device is locked; unlock before posting to a group.');
  const group = svc.repo.get<GroupThread>('group', groupRef, owner);
  if (!group) throw new ControlPlaneApiError(404, 'not_found', `group not found: ${groupRef}`);
  const orch = svc.orch(owner, groupRef);
  const space = svc.space(owner, group.space_ref);
  const raw = str(input.text, 'text', 4000);
  const text = stripSecrets(raw);
  const members = group.member_bot_refs.map((r) => svc.genome(owner, r));
  if (input.mode !== undefined) group.mode = oneOf(input.mode, MODES, 'mode');
  if (input.max_auto_turns !== undefined) orch.max_auto_turns = clamp(input.max_auto_turns, 1, 6, 4);
  const slash = parseSlash(text);
  const mentions = resolveMentions(members, text, input.mentions);
  if (orch.status === 'suspended_for_ruling' && slash?.ritual !== 'whisper') {
    throw conflict('ruling_pending', 'This group is waiting for a human ruling.', { ruling_ref: orch.pending_ruling?.ruling_ref });
  }
  for (const g of mentions) if (g.activity === 'unknown') throw conflict('reconcile_required', 'Mentioned bot has an unknown outcome; reconcile first.', { bot_ref: g.ref });

  const channel = slash?.ritual === 'whisper' ? 'whisper' : 'group';
  const human = push(group, { author_kind: 'human', author_ref: 'me', text, channel, kind: 'chat', blocks: slash ? [{ type: 'ritual_chip', ritual: slash.ritual, status: 'completed' }] : [] });
  const before = group.messages.length;
  const lead = members.find((m) => m.ref === group.lead_bot_ref) ?? members[0]!;
  const ctx: Ctx = { svc, owner, group, orch, space, members, lead, startIdx: before - 1 };
  let ui: Record<string, unknown> | undefined;

  if (channel === 'group') { orch.consecutive_bot_turns = 0; group.roundtable = []; }
  let plan: Step[] = [];
  let preSuspend: { reason: string } | undefined;

  if (slash) {
    const topic = slash.rest;
    switch (slash.ritual) {
      case 'standup': plan = [{ bot_ref: lead.ref, role: 'standup', topic: 'standup' }]; group.roundtable = members.map((m) => m.ref); break;
      case 'split': if (!topic) throw invalid('/split requires a goal', { field: 'text' }); plan = [{ bot_ref: lead.ref, role: 'ritual_split', topic }]; break;
      case 'debate': {
        const debaters = mentions;
        if (!topic || debaters.length < 2 || debaters.length > 3) throw invalid('/debate <topic> needs 2-3 @members', { field: 'text' });
        const snapshot = sha256(group.messages.slice(-6).map((m) => m.text)).slice(0, 23);
        plan = [...debaters.map((d) => ({ bot_ref: d.ref, role: 'debate', topic, extra: { snapshot } })), { bot_ref: lead.ref, role: 'summary', topic, extra: { debaters: debaters.map((d) => d.ref), snapshot } }];
        group.roundtable = [...new Set([...debaters.map((d) => d.ref), lead.ref])];
        break;
      }
      case 'handoff': {
        if (mentions.length !== 1) throw invalid('/handoff needs exactly one @member', { field: 'text' });
        plan = [{ bot_ref: lead.ref, role: 'handoff', topic: topic || 'handoff', extra: { to: mentions[0]!.ref } }];
        break;
      }
      case 'whisper': {
        if (mentions.length !== 1) throw invalid('/whisper needs exactly one @member', { field: 'text' });
        plan = [{ bot_ref: mentions[0]!.ref, role: 'whisper', topic, extra: { sync_back: /--sync\b|sync_back/.test(topic) || input.sync_back === true } }];
        break;
      }
      case 'hire': ui = { action: 'open_market_drawer', tab: 'talents', group_ref: group.ref }; push(group, { author_kind: 'system', author_ref: 'system', text: '已打开人才市场抽屉', channel: 'group', kind: 'ritual', blocks: [{ type: 'ui_action', ...ui }] }); break;
    }
  } else {
    const named = mentions.filter((m) => m.ref !== lead.ref);
    const redlineHit = [lead, ...mentions].some((g) => g.soul.redlines.some((r) => r.length >= 2 && text.toLowerCase().includes(r.toLowerCase())));
    const disagree = input.simulate_disagreement === true || /分歧|disagree|反对/i.test(text);
    if (group.mode === 'auto') {
      // Explicit @mentions always win; otherwise code picks candidates and the chooser may pass (0..4).
      const pick: RouterPick = mentions.length
        ? { type: 'router_pick', picked_by: 'rules', bot_refs: mentions.map((m) => m.ref), reason: '显式 @ 提及优先' }
        : routeMessage(members, lead, text, svc.chooser);
      const who = pick.bot_refs.map((r) => members.find((m) => m.ref === r)!).filter(Boolean);
      human.blocks = [...human.blocks, { ...pick }];
      group.roundtable = who.map((w) => w.ref);
      if (!who.length) push(group, { author_kind: 'system', author_ref: 'system', text: '没有成员接这条', channel: 'group', kind: 'chat', blocks: [{ ...pick }] });
      plan = who.map((w) => ({ bot_ref: w.ref, role: 'answer', topic: text, extra: { router_pick: pick } }));
    } else if (group.mode === 'lead_moderated') {
      const answerers = named.length ? named : members.filter((m) => m.ref !== lead.ref).slice(0, 2);
      group.roundtable = [lead.ref, ...answerers.map((a) => a.ref)];
      plan = [{ bot_ref: lead.ref, role: 'lead_split', topic: text, extra: { named: answerers.map((a) => a.ref) } }, ...answerers.map((a) => ({ bot_ref: a.ref, role: 'answer', topic: text })), { bot_ref: lead.ref, role: 'close', topic: text }];
    } else if (group.mode === 'round_robin') {
      const n = members.length;
      const rotated = Array.from({ length: n }, (_, i) => members[(orch.rr_cursor + i) % n]!);
      group.roundtable = members.map((m) => m.ref);
      plan = rotated.map((m) => ({ bot_ref: m.ref, role: 'rr', topic: text }));
    } else {
      const who = mentions.length ? mentions : [lead];
      group.roundtable = who.map((w) => w.ref);
      const ping = input.responder === 'ping_pong';
      const seq = ping ? Array.from({ length: 12 }, (_, i) => who.length > 1 ? who[i % who.length]! : (members.find((m) => m.ref !== who[0]!.ref) ?? who[0]!)) : who;
      plan = seq.map((w) => ({ bot_ref: w.ref, role: 'answer', topic: text }));
    }
    if (disagree || redlineHit) {
      preSuspend = { reason: redlineHit ? 'over_authority' : 'disagreement' };
      plan = plan.slice(0, 1).concat(plan.slice(1)); // keep full plan; suspension happens after first turn
    }
  }

  orch.remaining_plan = plan;
  orch.status = plan.length ? 'running' : 'idle';
  run(ctx, preSuspend);
  return finish(ctx, human.message_ref, ui);
}

interface Ctx { svc: SocialService; owner: string; group: GroupThread; orch: Orch; space: OrgSpace; members: Genome[]; lead: Genome; startIdx: number }

function push(group: GroupThread, m: Omit<Message, 'message_ref' | 'at'>): Message {
  const msg: Message = { ...m, message_ref: rid('msg'), at: new Date().toISOString() };
  group.messages.push(msg);
  if (group.messages.length > 300) group.messages.splice(0, group.messages.length - 300);
  return msg;
}

function suspend(ctx: Ctx, reason: 'turn_cap' | 'disagreement' | 'over_authority') {
  const { orch, group, svc } = ctx;
  const remaining = orch.remaining_plan.length;
  const ruling_ref = rid('rul');
  const per = 8;
  const block = {
    type: 'decision_matrix', ruling_ref, reason,
    question: reason === 'turn_cap' ? `Bot 之间已连续自动发言 ${orch.consecutive_bot_turns} 轮（上限 ${orch.max_auto_turns}），请裁决下一步。` : reason === 'disagreement' ? '成员出现分歧，请裁决。' : '请求超出成员权限红线，请裁决。',
    options: [
      { option_id: 'continue', label: `再放行至多 ${orch.max_auto_turns} 轮`, pros: ['保持讨论连贯'], cons: ['继续消耗预算'], estimated_cost_units: Math.min(remaining, orch.max_auto_turns) * per },
      { option_id: 'summarize_stop', label: '让 Lead 总结后停止', pros: ['省预算', '留下结论'], cons: ['未完项搁置'], estimated_cost_units: per },
      { option_id: 'stop', label: '到此为止', pros: ['零额外花费'], cons: ['无总结'], estimated_cost_units: 0 },
    ],
    recommended_option_id: 'summarize_stop',
  };
  orch.status = 'suspended_for_ruling';
  orch.pending_ruling = { ruling_ref, reason, block };
  push(group, { author_kind: 'system', author_ref: ctx.lead.ref, text: String(block.question), channel: 'group', kind: 'ruling', blocks: [block] });
  void svc;
}

function run(ctx: Ctx, preSuspend?: { reason: string }) {
  const { svc, owner, group, orch, space } = ctx;
  let executedAny = false;
  while (orch.remaining_plan.length) {
    // Breaker: bot-to-bot turns since the last human action may never exceed the cap.
    if (orch.consecutive_bot_turns >= orch.max_auto_turns) { suspend(ctx, 'turn_cap'); return; }
    const step = orch.remaining_plan[0]!;
    const bot = svc.genome(owner, step.bot_ref);
    if (bot.duty === 'off_duty') { orch.remaining_plan.shift(); continue; }
    const charge = svc.reserveTurn(owner, bot, space);
    if (!charge.ok) {
      bot.duty = 'off_duty'; bot.appearance.state = 'off_duty'; bot.revision++;
      svc.repo.put('genome', bot);
      orch.overtime_requests.push({ request_ref: rid('ot'), bot_ref: bot.ref, reason: charge.reason ?? 'bot_budget_exhausted', requested_extra_units: charge.cost * 2, status: 'pending' });
      push(group, { author_kind: 'system', author_ref: bot.ref, text: `${bot.name} 今日额度已用完`, channel: 'group', kind: 'chat', blocks: [{ type: 'budget_blocked', bot_ref: bot.ref, reason: charge.reason }, { type: 'overtime_request', bot_ref: bot.ref, reason: charge.reason }] });
      orch.remaining_plan.shift();
      continue;
    }
    orch.remaining_plan.shift();
    let out: ReturnType<typeof svc.responder>;
    try { out = svc.responder({ bot, role: step.role, topic: step.topic }); } catch (e) { charge.settle(0); throw e; }
    const text = typeof out === 'string' ? out : out.text;
    if (typeof out === 'string') charge.settle(charge.cost);
    const blocks = blocksFor(ctx, step, bot, text);
    const isWhisper = step.role === 'whisper';
    const pickBlock = step.extra?.router_pick ? [{ ...(step.extra.router_pick as RouterPick) }] : [];
    const posted = push(group, { author_kind: 'bot', author_ref: bot.ref, text, channel: isWhisper ? 'whisper' : 'group', kind: 'turn', blocks: [...pickBlock, ...blocks, ...(charge.downgraded ? [{ type: 'model_downgraded', tier: 'fast_daily' }] : [])] });
    if (typeof out !== 'string') {
      const gref = group.ref;
      out.pending.then((r) => { charge.settle(r.actual_units ?? charge.cost); posted.text = r.text; group.revision++; svc.repo.put('group', group); svc.onChanged(owner, { topic: 'group', space_ref: group.space_ref, group_ref: gref, ref: posted.message_ref }); })
        .catch(() => { charge.settle(0); posted.text = '（模型调用中断，结果未知）'; svc.repo.put('group', group); svc.onChanged(owner, { topic: 'group', space_ref: group.space_ref, group_ref: gref, ref: posted.message_ref }); });
    }
    if (isWhisper && step.extra?.sync_back) push(group, { author_kind: 'system', author_ref: bot.ref, text: `私聊结论已同步：${text}`, channel: 'group', kind: 'ritual', blocks: [] });
    if (!isWhisper) orch.consecutive_bot_turns++;
    if (group.mode === 'round_robin' && step.role === 'rr') orch.rr_cursor = (orch.rr_cursor + 1) % Math.max(1, ctx.members.length);
    executedAny = true;
    if (preSuspend) { const r = preSuspend.reason as 'disagreement' | 'over_authority'; preSuspend = undefined; if (orch.remaining_plan.length) { suspend(ctx, r); return; } }
  }
  orch.status = 'idle';
  if (executedAny) group.completed_turns++;
}

function blocksFor(ctx: Ctx, step: Step, bot: Genome, text: string): Array<Record<string, unknown>> {
  const { members, group } = ctx;
  switch (step.role) {
    case 'standup':
      return [{ type: 'standup_digest', done_yesterday: members.map((m) => `${m.name}：完成日常巡检`), in_progress: members.map((m) => `${m.name}：推进当前任务`), blocked: members.filter((m) => m.activity === 'blocked' || m.activity === 'unknown').map((m) => m.name) }];
    case 'ritual_split':
      return [{ type: 'quest_plan', goal: step.topic, quests: [1, 2, 3].map((i) => ({ quest_ref: rid('q'), title: `${step.topic.slice(0, 30)} · 步骤 ${i}`, depends_on: i === 1 ? [] : [`步骤 ${i - 1}`], claim_status: 'open', assignee_ref: null })), board_route: 'POST /v1/missions' }];
    case 'summary':
      return [{ type: 'decision_matrix', ritual: 'debate_summary', context_snapshot: step.extra?.snapshot, options: ((step.extra?.debaters as string[]) ?? []).map((r, i) => ({ option_id: `opt_${i + 1}`, label: ctx.svc.genome(ctx.owner, r).name, position: group.messages.filter((m) => m.author_ref === r && m.kind === 'turn').at(-1)?.text ?? '' })) }];
    case 'debate': return [{ type: 'debate_position', context_snapshot: step.extra?.snapshot }];
    case 'handoff': {
      const artifacts = group.messages.flatMap((m) => m.blocks).filter((b) => b.type === 'ecosystem_artifact').map((b) => b.artifact_ref);
      return [{ type: 'team_handoff_packet', from_bot_ref: bot.ref, to_bot_ref: step.extra?.to, verification_summary: '交接前已核对最近消息与产物引用；未验证项已标注。', artifact_refs: artifacts }];
    }
    case 'lead_split': return [{ type: 'lead_split', named: step.extra?.named }];
    default: void text; return [];
  }
}

function finish(ctx: Ctx, humanRef: string, ui?: Record<string, unknown>) {
  const { svc, group, orch } = ctx;
  group.revision++; orch.revision++;
  svc.repo.put('group', group);
  svc.repo.put('orch', orch);
  const turns = group.messages.slice(ctx.startIdx + 1);
  const locked = svc.isLocked(ctx.owner);
  return {
    schema: 'assistant.group_orchestration.v1',
    group_ref: group.ref, human_message_ref: humanRef,
    messages: locked ? turns.map((m) => ({ ...m, message_id: m.message_ref, text: '', blocks: [], redacted_preview: '内容已保护（锁屏）' })) : turns.map((m) => ({ ...m, message_id: m.message_ref, blocks: wireBlocks(m.blocks) })),
    blocks: locked ? [] : turns.flatMap((m) => wireBlocks(m.blocks)),
    orchestration: { ...orchView(orch), mode: group.mode, lead_ref: group.lead_bot_ref }, ...(ui ? { ui_action: ui } : {}),
  };
}

export function orchView(o: Orch) {
  return {
    group_ref: o.group_ref, status: o.status,
    state: o.status === 'running' ? 'members_answering' : o.status, auto_turn_count: o.consecutive_bot_turns, max_auto_turns: o.max_auto_turns, consecutive_bot_turns: o.consecutive_bot_turns,
    remaining_steps: o.remaining_plan.length, pending_ruling: o.pending_ruling ? wireBlock(o.pending_ruling.block) : null, overtime_requests: o.overtime_requests, rulings: o.rulings,
  };
}

export function applyRuling(svc: SocialService, owner: string, groupRef: string, input: Record<string, unknown>) {
  if (svc.isLocked(owner)) throw locked423('Device is locked; unlock before ruling.');
  const group = svc.repo.get<GroupThread>('group', groupRef, owner);
  if (!group) throw new ControlPlaneApiError(404, 'not_found', `group not found: ${groupRef}`);
  const orch = svc.orch(owner, groupRef);
  const space = svc.space(owner, group.space_ref);
  const members = group.member_bot_refs.map((r) => svc.genome(owner, r));
  const lead = members.find((m) => m.ref === group.lead_bot_ref) ?? members[0]!;
  const ctx: Ctx = { svc, owner, group, orch, space, members, lead, startIdx: group.messages.length - 1 };
  if (typeof input.overtime_ref === 'string') {
    const req = orch.overtime_requests.find((r) => r.request_ref === input.overtime_ref);
    if (!req || req.status !== 'pending') throw conflict('no_pending_overtime', 'No such pending overtime request.');
    const approve = input.approve === true;
    req.status = approve ? 'approved' : 'denied';
    if (approve) {
      const bot = svc.genome(owner, req.bot_ref);
      bot.compensation_guard.daily_budget_units += req.requested_extra_units;
      bot.duty = 'on'; bot.appearance.state = 'idle'; bot.revision++;
      svc.repo.put('genome', bot);
    }
    return finish(ctx, '');
  }
  const pending = orch.pending_ruling;
  if (!pending || orch.status !== 'suspended_for_ruling') throw conflict('no_pending_ruling', 'This group has no pending ruling.');
  if (input.ruling_ref !== undefined && input.ruling_ref !== pending.ruling_ref) throw conflict('ruling_ref_mismatch', 'ruling_ref does not match the pending ruling.', { ruling_ref: pending.ruling_ref });
  const option = oneOf(input.option_id, ['continue', 'summarize_stop', 'stop'] as const, 'option_id');
  orch.rulings.push({ ruling_ref: pending.ruling_ref, option_id: option, at: svc.iso() });
  delete orch.pending_ruling;
  orch.consecutive_bot_turns = 0; // a human ruling is a human action
  push(group, { author_kind: 'human', author_ref: 'me', text: `裁决：${option}`, channel: 'group', kind: 'ruling', blocks: [{ type: 'ruling_receipt', ruling_ref: pending.ruling_ref, option_id: option }] });
  if (option === 'stop') { orch.remaining_plan = []; orch.status = 'idle'; group.roundtable = []; }
  else if (option === 'summarize_stop') { orch.remaining_plan = [{ bot_ref: lead.ref, role: 'close', topic: '总结并收尾' }]; orch.status = 'running'; run(ctx); group.roundtable = []; }
  else { orch.status = 'running'; run(ctx); }
  return finish(ctx, '');
}

void isObj;
