import {describe, expect, test} from 'bun:test';
import {ControlPlaneApiError, createSeededControlPlane, FakeHermesAdapter} from '../src/core.js';

const owner = 'yeisme';
const fresh = () => {
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  control.fakeReplyDelayMs = null;
  return control;
};
const errCode = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    return `${(err as ControlPlaneApiError).status}:${(err as ControlPlaneApiError).code}`;
  }
  return 'no_error';
};

describe('bot hub', () => {
  test('capabilities declare chat history, create and limits', () => {
    const caps = fresh().capabilities(owner);
    expect(caps.features.bot_chat_history).toBe(true);
    expect(caps.features.bot_create).toBe(true);
    expect(caps.limits).toMatchObject({max_bots: 50, max_message_chars: 4000});
  });

  test('seeded bots carry job/hue/revision/editable and last_message', () => {
    const bots = fresh().snapshot(owner).bots;
    const steward = bots.find((b) => b.bot_ref === 'bot_hermes_steward')!;
    expect(steward).toMatchObject({job: 'chief_of_staff', avatar_hue: 168, revision: 1, editable: true});
    expect(steward.last_message?.author_kind).toBe('bot');
    expect(steward.last_message!.preview.length).toBeLessThanOrEqual(140);
    const guard = bots.find((b) => b.bot_ref === 'bot_external_cli_guard')!;
    expect(guard.editable).toBe(false);
    expect(guard.last_message).toBeUndefined();
    const hues = bots.map((b) => b.avatar_hue);
    expect(new Set(hues).size).toBe(hues.length);
  });

  test('seeded transcripts include required event types and a real approval ref', () => {
    const c = fresh();
    const all = ['bot_hermes_steward', 'bot_pinax_archivist', 'bot_research_lead'].flatMap(
      (r) => c.listBotMessages(owner, r).messages,
    ).concat(
      c.listTeamMessages(owner, 'team_daily_steward').messages,
      c.listTeamMessages(owner, 'team_research_cell').messages,
    );
    const types = new Set(all.flatMap((m) => (m.event ? [m.event.type] : [])));
    for (const t of ['memory_updated', 'handoff', 'approval_requested', 'run_started']) expect(types.has(t as never)).toBe(true);
    const approval = all.find((m) => m.event?.type === 'approval_requested')!.event!.refs.approval_ref;
    expect(c.store.actionIntents.get(approval)?.status).toBe('awaiting_approval');
    expect(c.listBotMessages(owner, 'bot_external_cli_guard').messages).toEqual([]);
    const seqs = c.listTeamMessages(owner, 'team_research_cell').messages.map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  });

  test('create bot: 201 fields, replay, conflict, validation and limit', () => {
    const c = fresh();
    const first = c.createBot(owner, {display_name: ' 报销小管家 ', job: 'expenses'}, 'k1');
    expect(first.replayed).toBe(false);
    expect(first.bot).toMatchObject({
      display_name: '报销小管家',
      job: 'expenses',
      authority: 'product_run_facade',
      live_owner_state: 'idle',
      delivery_state: 'completed',
      revision: 1,
      editable: true,
    });
    expect(first.bot.canonical_chat_ref).toBe(`chat_${first.bot.bot_ref}`);
    expect(first.bot.avatar_hue).toBeGreaterThanOrEqual(0);
    expect(first.bot.avatar_hue).toBeLessThan(360);
    expect(first.snapshot.bots.some((b) => b.bot_ref === first.bot.bot_ref)).toBe(true);
    const replay = c.createBot(owner, {display_name: '报销小管家', job: 'expenses'}, 'k1');
    expect(replay.replayed).toBe(true);
    expect(replay.bot.bot_ref).toBe(first.bot.bot_ref);
    expect(c.snapshot(owner).bots.filter((b) => b.display_name === '报销小管家')).toHaveLength(1);
    expect(c.store.events.filter((e) => e.event_type === 'bot.created')).toHaveLength(1);
    return Promise.all([
      errCode(() => c.createBot(owner, {display_name: '别的', job: 'inbox'}, 'k1')),
      errCode(() => c.createBot(owner, {display_name: '  ', job: 'inbox'}, 'k2')),
      errCode(() => c.createBot(owner, {display_name: 'x', job: 'nope'}, 'k3')),
      errCode(() => c.createBot(owner, {display_name: 'x', job: 'inbox'})),
    ]).then((codes) => {
      expect(codes).toEqual(['409:idempotency_conflict', '400:invalid_argument', '400:invalid_argument', '400:idempotency_key_required']);
    });
  });

  test('create bot enforces max_bots', async () => {
    const c = fresh();
    const have = [...c.store.bots.values()].filter((b) => b.owner_ref === owner).length;
    for (let i = have; i < 50; i++) c.createBot(owner, {display_name: `b${i}`, job: 'custom'}, `fill${i}`);
    expect(await errCode(() => c.createBot(owner, {display_name: 'over', job: 'custom'}, 'over'))).toBe('409:bot_limit_reached');
  });

  test('patch bot: revision, editable, rename/job event messages, no-op', async () => {
    const c = fresh();
    const {bot} = c.createBot(owner, {display_name: '旧名字', job: 'inbox'}, 'p1');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {display_name: 'x'}, '9'))).toBe('409:revision_conflict');
    const renamed = c.updateBot(owner, bot.bot_ref, {display_name: '新名字', job: 'scheduler'}, '1');
    expect(renamed.bot).toMatchObject({display_name: '新名字', job: 'scheduler', revision: 2});
    const msgs = c.listBotMessages(owner, bot.bot_ref).messages;
    expect(msgs.map((m) => m.event?.type)).toEqual(['renamed', 'job_changed']);
    expect(msgs[0].author.kind).toBe('system');
    expect(renamed.bot.last_message?.author_kind).toBe('system');
    expect(c.store.events.filter((e) => e.event_type === 'bot.updated')).toHaveLength(1);
    const noop = c.updateBot(owner, bot.bot_ref, {display_name: '新名字'}, '2');
    expect(noop.bot.revision).toBe(2);
    expect(await errCode(() => c.updateBot(owner, 'bot_external_cli_guard', {display_name: 'x'}))).toBe('409:permission_denied');
    expect(await errCode(() => c.updateBot('other', bot.bot_ref, {display_name: 'x'}))).toBe('404:invalid_argument');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {job: 'bogus'}))).toBe('400:invalid_argument');
  });

  test('bot message: stored with queued, replay not duplicated, busy not stored, cross-user 404', async () => {
    const c = fresh();
    const before = c.listBotMessages(owner, 'bot_hermes_steward').messages.length;
    const first = c.sendBotMessage(owner, 'bot_hermes_steward', {body: '  帮我约个会  '}, 'm1');
    expect(first.message).toMatchObject({body: '帮我约个会', delivery_state: 'queued', kind: 'text', seq: before + 1});
    expect(first.message.author).toEqual({kind: 'user'});
    expect(first.bot.delivery_state).toBe('queued');
    expect(first.bot.last_message?.preview).toBe('帮我约个会');
    const replay = c.sendBotMessage(owner, 'bot_hermes_steward', {body: '帮我约个会'}, 'm1');
    expect(replay.message.message_ref).toBe(first.message.message_ref);
    expect(c.listBotMessages(owner, 'bot_hermes_steward').messages).toHaveLength(before + 1);
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: '换一句'}, 'm1'))).toBe('409:idempotency_conflict');
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: '   '}))).toBe('400:invalid_argument');
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'x'.repeat(4001)}))).toBe('400:invalid_argument');
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_external_cli_guard', {body: '接管'}))).toBe('409:permission_denied');
    expect(c.listBotMessages(owner, 'bot_external_cli_guard').messages).toEqual([]);
    expect(await errCode(() => c.sendBotMessage('other', 'bot_hermes_steward', {body: 'hi'}))).toBe('404:invalid_argument');
    expect(await errCode(() => c.listBotMessages('other', 'bot_hermes_steward'))).toBe('404:invalid_argument');
    const posted = c.store.events.filter((e) => e.event_type === 'chat.message_posted');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({aggregate_ref: 'bot_hermes_steward', correlation: {bot_ref: 'bot_hermes_steward', owner_ref: owner}});
    expect(posted[0].data).toMatchObject({thread_kind: 'bot', author_kind: 'user', kind: 'text', preview: '帮我约个会'});
  });

  test('kill-switch blocks bot-hub writes with 503', async () => {
    const c = fresh();
    c.store.killSwitches.writer = true;
    expect(await errCode(() => c.createBot(owner, {display_name: 'x', job: 'custom'}, 'k'))).toBe('503:writer_unavailable');
    expect(await errCode(() => c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'x'}))).toBe('503:writer_unavailable');
    expect(await errCode(() => c.sendTeamMessage(owner, 'team_daily_steward', {body: 'x'}, 'k'))).toBe('503:writer_unavailable');
    expect(await errCode(() => c.updateBot(owner, 'bot_hermes_steward', {display_name: 'x'}))).toBe('503:writer_unavailable');
  });

  test('team message: idempotent, requires key, paused 409 not stored, cross-user 404', async () => {
    const c = fresh();
    const before = c.listTeamMessages(owner, 'team_daily_steward').messages.length;
    const r = c.sendTeamMessage(owner, 'team_daily_steward', {body: '大家早'}, 't1');
    expect(r.message).toMatchObject({body: '大家早', delivery_state: 'queued', thread: {kind: 'team', ref: 'team_daily_steward'}});
    expect(c.sendTeamMessage(owner, 'team_daily_steward', {body: '大家早'}, 't1').replayed).toBe(true);
    expect(c.listTeamMessages(owner, 'team_daily_steward').messages).toHaveLength(before + 1);
    expect(await errCode(() => c.sendTeamMessage(owner, 'team_daily_steward', {body: 'x'}))).toBe('400:idempotency_key_required');
    expect(await errCode(() => c.sendTeamMessage('other', 'team_daily_steward', {body: 'x'}, 't2'))).toBe('404:not_found');
    c.setTeamState(owner, 'team_daily_steward', 'paused');
    const count = c.listTeamMessages(owner, 'team_daily_steward').messages.length;
    expect(await errCode(() => c.sendTeamMessage(owner, 'team_daily_steward', {body: '还在吗'}, 't3'))).toBe('409:team_paused');
    expect(c.listTeamMessages(owner, 'team_daily_steward').messages).toHaveLength(count);
  });

  test('pagination by after_seq and limit', () => {
    const c = fresh();
    const total = c.listTeamMessages(owner, 'team_research_cell').messages.length;
    const p1 = c.listTeamMessages(owner, 'team_research_cell', undefined, 3);
    expect(p1.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(p1.next_after_seq).toBe(3);
    expect(p1.has_more).toBe(true);
    const p2 = c.listTeamMessages(owner, 'team_research_cell', p1.next_after_seq, 200);
    expect(p2.messages[0].seq).toBe(4);
    expect(p2.messages).toHaveLength(total - 3);
    expect(p2.has_more).toBe(false);
    expect(c.listTeamMessages(owner, 'team_research_cell', total).messages).toEqual([]);
    expect(c.listTeamMessages(owner, 'team_research_cell', total).next_after_seq).toBe(total);
  });

  test('fake reply arrives, marks delivered, leaves runs and goals untouched', async () => {
    const c = fresh();
    c.fakeReplyDelayMs = 0;
    const runs = JSON.stringify([...c.store.runs.values()]);
    const goals = JSON.stringify([...c.store.goals.values()]);
    const sent = c.sendBotMessage(owner, 'bot_hermes_steward', {body: '周报进展如何'}, 'f1');
    expect(sent.message.delivery_state).toBe('queued');
    await c.flushReplies();
    const msgs = c.listBotMessages(owner, 'bot_hermes_steward').messages;
    const user = msgs.find((m) => m.message_ref === sent.message.message_ref)!;
    expect(user.delivery_state).toBe('delivered');
    const reply = msgs[msgs.length - 1];
    expect(reply).toMatchObject({kind: 'text', author: {kind: 'bot', ref: 'bot_hermes_steward'}});
    expect(reply.seq).toBe(user.seq + 1);
    expect(c.store.events.some((e) => e.event_type === 'chat.message_delivered')).toBe(true);
    const team = c.sendTeamMessage(owner, 'team_research_cell', {body: '进度？'}, 'f2');
    await c.flushReplies();
    const tmsgs = c.listTeamMessages(owner, 'team_research_cell').messages;
    expect(tmsgs[tmsgs.length - 1].author).toEqual({kind: 'bot', ref: 'bot_research_lead'});
    expect(tmsgs.find((m) => m.message_ref === team.message.message_ref)!.delivery_state).toBe('delivered');
    expect(JSON.stringify([...c.store.runs.values()])).toBe(runs);
    expect(JSON.stringify([...c.store.goals.values()])).toBe(goals);
  });

  test('no synthetic reply when fake replies are disabled; dispose cancels pending', async () => {
    const c = fresh();
    c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'a'});
    await c.flushReplies();
    expect(c.listBotMessages(owner, 'bot_hermes_steward').messages.at(-1)!.delivery_state).toBe('queued');
    c.fakeReplyDelayMs = 60_000;
    const sent = c.sendBotMessage(owner, 'bot_pinax_archivist', {body: 'b'});
    c.dispose();
    await c.flushReplies();
    expect(sent.message.delivery_state).toBe('queued');
  });

  test('dispatch and subagent spawn write linkage messages', async () => {
    const c = fresh();
    c.store.goals.get('goal_weekly_ops_01')!;
    const lead = 'bot_hermes_steward';
    const leadBefore = c.listBotMessages(owner, lead).messages.length;
    const teamBefore = c.listTeamMessages(owner, 'team_daily_steward').messages.length;
    const dispatched = await c.dispatchToTeam(owner, 'team_daily_steward', {brief: '整理本周待办'}, 'd1');
    const team = c.listTeamMessages(owner, 'team_daily_steward').messages.slice(teamBefore);
    expect(team.map((m) => m.event?.type ?? 'text')).toEqual(['text', 'dispatched']);
    expect(team[0].author.kind).toBe('user');
    expect(team[1].event!.refs).toMatchObject({run_ref: dispatched.run.ref, goal_ref: 'goal_weekly_ops_01'});
    const leadMsgs = c.listBotMessages(owner, lead).messages.slice(leadBefore);
    expect(leadMsgs.map((m) => m.event?.type)).toEqual(['run_started']);
    await c.dispatchToTeam(owner, 'team_daily_steward', {brief: '整理本周待办'}, 'd1');
    expect(c.listTeamMessages(owner, 'team_daily_steward').messages).toHaveLength(teamBefore + 2);

    const n = c.listTeamMessages(owner, 'team_daily_steward').messages.length;
    const child = await c.spawnSubagent(owner, dispatched.run.ref, {brief: '查一下日程'}, 's1');
    const after = c.listTeamMessages(owner, 'team_daily_steward').messages.slice(n);
    expect(after.map((m) => m.event?.type)).toEqual(['handoff', 'subagent_spawned']);
    expect(after[0].event!.refs.run_ref).toBe(child.run.ref);
    expect(after[0].body).toContain('正在询问');
    const posted = c.store.events.filter((e) => e.event_type === 'chat.message_posted');
    expect(posted.length).toBe(5);
  });

  test('member add/remove and pause/resume write team events', () => {
    const c = fresh();
    const base = c.listTeamMessages(owner, 'team_daily_steward').messages.length;
    c.upsertTeamMember(owner, 'team_daily_steward', {member_ref: 'bot_research_lead', kind: 'bot'});
    c.upsertTeamMember(owner, 'team_daily_steward', {member_ref: 'bot_research_lead', kind: 'bot', role: 'reviewer'});
    c.removeTeamMember(owner, 'team_daily_steward', 'bot_research_lead');
    c.setTeamState(owner, 'team_daily_steward', 'paused');
    c.setTeamState(owner, 'team_daily_steward', 'paused');
    c.setTeamState(owner, 'team_daily_steward', 'active');
    const types = c.listTeamMessages(owner, 'team_daily_steward').messages.slice(base).map((m) => m.event?.type);
    expect(types).toEqual(['member_added', 'member_removed', 'paused', 'resumed']);
  });

  test('chat events reach owner event stream only', () => {
    const c = fresh();
    c.sendBotMessage(owner, 'bot_hermes_steward', {body: 'hi'});
    expect(c.eventsSince(owner, 0).some((e) => e.event_type === 'chat.message_posted')).toBe(true);
    expect(c.eventsSince('other', 0).some((e) => e.event_type === 'chat.message_posted')).toBe(false);
  });
});

describe('bot appearance', () => {
  const look = (over: Record<string, unknown> = {}) => ({
    v: 1,
    body: {head: 'bean', torso: 'box', limbs: 'long', ears: 'antenna', size: 1.1, proportions: {head: 1.2, torso: 0.9, arm: 1}},
    palette: {hue: 20, accent_hue: 200, tone: 'glossy'},
    face: {eyes: 'visor', mouth: 'o'},
    accessories: ['cap', 'badge'],
    posture: 'standing',
    actions: [{id: 'act_nod', name: '点头', duration_ms: 800, loop: true, tracks: [{joint: 'head', channel: 'rx', keys: [[1, 0], [0, 0], [0.5, 0.3]]}]}],
    bindings: {working: 'type', needs_you: 'act_nod'},
    ...over,
  });

  test('seeded steward carries appearance; capability declared', () => {
    const c = fresh();
    expect(c.capabilities(owner).features.bot_appearance).toBe(true);
    const steward = c.snapshot(owner).bots.find((b) => b.bot_ref === 'bot_hermes_steward')!;
    expect(steward.appearance?.accessories).toEqual(['headset']);
    expect(c.snapshot(owner).bots.find((b) => b.bot_ref === 'bot_research_lead')!.appearance).toBeUndefined();
    const lead = c.snapshot(owner).bots.find((b) => b.bot_ref === 'bot_external_cli_guard')!;
    expect(lead.appearance?.model_ref).toBe('art_seed_model_blocky');
    expect(c.artifacts.require(owner, 'art_seed_model_blocky').kind).toBe('model');
  });

  test('patch appearance: normalized, revision bump, event, no-op, clear', () => {
    const c = fresh();
    const {bot} = c.createBot(owner, {display_name: '外观', job: 'inbox'}, 'ap1');
    const res = c.updateBot(owner, bot.bot_ref, {appearance: look(), avatar_hue: 20}, '1');
    expect(res.bot.revision).toBe(2);
    expect(res.bot.avatar_hue).toBe(20);
    expect(res.bot.appearance!.actions[0].tracks[0].keys).toEqual([[0, 0], [0.5, 0.3], [1, 0]]);
    const ev = c.store.events.filter((e) => e.event_type === 'bot.updated').at(-1)!;
    expect(JSON.stringify(ev)).toContain('appearance');
    expect(c.updateBot(owner, bot.bot_ref, {appearance: look()}, '2').bot.revision).toBe(2);
    const cleared = c.updateBot(owner, bot.bot_ref, {appearance: null}, '2');
    expect(cleared.bot.appearance).toBeUndefined();
    expect(cleared.bot.revision).toBe(3);
  });

  test('patch appearance: bounds, unknown enums, size cap, conflict, cross-user, external', async () => {
    const c = fresh();
    const {bot} = c.createBot(owner, {display_name: '越界', job: 'inbox'}, 'ap2');
    const bad = async (a: unknown) => errCode(() => c.updateBot(owner, bot.bot_ref, {appearance: a}, '1'));
    expect(await bad(look({v: 2}))).toBe('400:invalid_argument');
    expect(await bad(look({body: {head: 'star', torso: 'box'}}))).toBe('400:invalid_argument');
    expect(await bad(look({body: {head: 'round', torso: 'box', size: 3}}))).toBe('400:invalid_argument');
    expect(await bad(look({accessories: ['hat', 'cap', 'scarf', 'badge']}))).toBe('400:invalid_argument');
    expect(await bad(look({bindings: {idle: 'act_missing'}}))).toBe('400:invalid_argument');
    expect(await bad(look({bindings: {sleeping: 'type'}}))).toBe('400:invalid_argument');
    const wild = [{id: 'act_x', name: 'x', duration_ms: 800, loop: false, tracks: [{joint: 'tail', channel: 'rx', keys: [[0, 0]]}]}];
    expect(await bad(look({actions: wild}))).toBe('400:invalid_argument');
    const big = [{id: 'act_x', name: 'x', duration_ms: 800, loop: false, tracks: [{joint: 'head', channel: 'rx', keys: [[0, 9]]}]}];
    expect(await bad(look({actions: big}))).toBe('400:invalid_argument');
    expect(await bad({...look(), pad: 'x'.repeat(17_000)})).toBe('400:invalid_argument');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {avatar_hue: 400}, '1'))).toBe('400:invalid_argument');
    expect(await errCode(() => c.updateBot(owner, bot.bot_ref, {appearance: look()}, '7'))).toBe('409:revision_conflict');
    expect(await errCode(() => c.updateBot('other', bot.bot_ref, {appearance: look()}))).toBe('404:invalid_argument');
    expect(await errCode(() => c.updateBot(owner, 'bot_external_cli_guard', {appearance: look()}))).toBe('409:permission_denied');
    expect(c.snapshot(owner).bots.find((b) => b.bot_ref === bot.bot_ref)!.revision).toBe(1);
  });
});
