import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, type ChatMessage } from '../src/core.js';
import { serializeStore } from '../src/persistence.js';
import type { RuntimeDriver, RuntimeItem, SlashCommand, TurnOutcome } from '../src/runtime/registry.js';

const owner = 'yeisme';
const botRef = 'bot_pinax_archivist';
const teamRef = 'team_daily_steward';
const previousMode = process.env.HERMES_MODE;
const controls: ReturnType<typeof createSeededControlPlane>[] = [];

beforeAll(() => {
  process.env.HERMES_MODE = 'fake';
});
afterAll(() => {
  if (previousMode === undefined) delete process.env.HERMES_MODE;
  else process.env.HERMES_MODE = previousMode;
});
afterEach(() => {
  while (controls.length) controls.pop()!.dispose();
});

function fresh(delay: number | null = 0) {
  const control = createSeededControlPlane(undefined, owner);
  control.fakeReplyDelayMs = delay;
  controls.push(control);
  return control;
}

const messages = (control: ReturnType<typeof fresh>, kind: 'bot' | 'team', ref: string) =>
  (control.store.chatMessages.get(`${kind}:${ref}`) ?? []) as ChatMessage[];

const code = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

function installRuntime(control: ReturnType<typeof fresh>, outcome: (threadKey: string, text: string) => Promise<TurnOutcome>, state: RuntimeItem['state'] = 'ready') {
  const driver: RuntimeDriver = {
    runtime_ref: 'rt_cc_test',
    kind: 'codex',
    display_name: 'cc test runtime',
    chat: true,
    probe(): RuntimeItem {
      return { schema: 'assistant.runtime.v1', runtime_ref: this.runtime_ref, kind: this.kind, display_name: this.display_name, state, available_commands: [] as SlashCommand[], updated_at: new Date().toISOString() };
    },
    commands: () => [],
    sendTurn: (threadKey, text) => outcome(threadKey, text),
  };
  (control.runtimes as unknown as { drivers: Map<string, RuntimeDriver> }).drivers.set(driver.runtime_ref, driver);
  control.store.bots.get(botRef)!.runtime_ref = driver.runtime_ref;
}

describe('conversation control: edit', () => {
  test('rewrites the latest queued message, keeps FIFO and replays idempotently', async () => {
    const control = fresh(5);
    const first = control.sendBotMessage(owner, botRef, { body: 'first' }, 'cc-edit-1');
    const second = control.sendBotMessage(owner, botRef, { body: 'secnod' }, 'cc-edit-2');
    const edited = control.editMessage(owner, `bot:${botRef}`, second.message.message_ref, { body: 'second' }, 'cc-edit-k');
    expect(edited.message.edited_from).toBe(second.message.message_ref);
    expect(edited.message.body).toBe('second');
    expect(second.message.retracted?.replaced_at).toBeTruthy();
    expect(second.message.retracted?.original_preview).toBe('secnod');
    // 同键同载荷回放；同键异载荷 409
    expect(control.editMessage(owner, `bot:${botRef}`, second.message.message_ref, { body: 'second' }, 'cc-edit-k').replayed).toBe(true);
    expect(await code(() => control.editMessage(owner, `bot:${botRef}`, second.message.message_ref, { body: 'other' }, 'cc-edit-k'))).toBe('idempotency_conflict');
    await control.flushReplies();
    expect(first.message.delivery_state).toBe('delivered');
    expect(edited.message.delivery_state).toBe('delivered');
    expect(second.message.delivery_state).toBe('queued');
    const lane = control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef });
    expect(lane.state).toBe('idle');
    expect(lane.turns.find((t) => t.turn_ref === second.message.message_ref)?.state).toBe('cancelled');
  });

  test('refuses claimed, older or stale-seq messages and requires a key', async () => {
    const control = fresh(5);
    const first = control.sendBotMessage(owner, botRef, { body: 'first' }, 'cc-edit-a');
    const second = control.sendBotMessage(owner, botRef, { body: 'second' }, 'cc-edit-b');
    const thread = `bot:${botRef}`;
    expect(await code(() => control.editMessage(owner, thread, first.message.message_ref, { body: 'x' }, 'k1'))).toBe('not_latest_user_message');
    expect(await code(() => control.editMessage(owner, thread, second.message.message_ref, { body: 'x', expected_seq: 1 }, 'k2'))).toBe('thread_changed');
    expect(await code(() => control.editMessage(owner, thread, second.message.message_ref, { body: 'x' }))).toBe('idempotency_key_required');
    expect(await code(() => control.editMessage(owner, thread, 'msg_missing', { body: 'x' }, 'k3'))).toBe('not_found');
    await control.flushReplies();
    // 已被认领并结算：不能再改
    expect(await code(() => control.editMessage(owner, thread, second.message.message_ref, { body: 'x' }, 'k4'))).toBe('message_already_dispatched');
  });
});

describe('conversation control: regenerate', () => {
  test('retracts the bot reply and answers the same prompt again', async () => {
    const control = fresh(0);
    const sent = control.sendBotMessage(owner, botRef, { body: '帮我看看' }, 'cc-regen-send');
    await control.flushReplies();
    const reply = messages(control, 'bot', botRef).filter((m) => m.author.kind === 'bot').at(-1)!;
    const before = messages(control, 'bot', botRef).length;
    const result = control.regenerateMessage(owner, `bot:${botRef}`, reply.message_ref, 'cc-regen-1');
    expect(result.retracted_message_ref).toBe(reply.message_ref);
    expect(reply.retracted).toBeTruthy();
    expect(control.regenerateMessage(owner, `bot:${botRef}`, reply.message_ref, 'cc-regen-1').replayed).toBe(true);
    await control.flushReplies();
    const after = messages(control, 'bot', botRef);
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)!.author.kind).toBe('bot');
    expect(after.at(-1)!.retracted).toBeUndefined();
    expect(sent.message.delivery_state).toBe('delivered');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef }).state).toBe('idle');
  });

  test('refuses while the lane is busy and refuses non-bot messages', async () => {
    const control = fresh(20);
    control.sendBotMessage(owner, botRef, { body: 'one' }, 'cc-regen-a');
    await control.flushReplies();
    const reply = messages(control, 'bot', botRef).filter((m) => m.author.kind === 'bot').at(-1)!;
    const user = control.sendBotMessage(owner, botRef, { body: 'two' }, 'cc-regen-b');
    expect(await code(() => control.regenerateMessage(owner, `bot:${botRef}`, reply.message_ref, 'k-busy'))).toBe('run_active');
    expect(reply.retracted).toBeUndefined();
    expect(await code(() => control.regenerateMessage(owner, `bot:${botRef}`, user.message.message_ref, 'k-user'))).toBe('invalid_argument');
    await control.flushReplies();
  });
});

describe('conversation control: fork', () => {
  test('clones the bot and copies text messages up to the chosen one', async () => {
    const control = fresh(0);
    control.sendBotMessage(owner, botRef, { body: 'alpha' }, 'cc-fork-1');
    await control.flushReplies();
    const pivot = messages(control, 'bot', botRef).filter((m) => m.author.kind === 'bot').at(-1)!;
    control.sendBotMessage(owner, botRef, { body: 'beta' }, 'cc-fork-2');
    await control.flushReplies();
    const sourceCount = messages(control, 'bot', botRef).length;
    const source = control.store.bots.get(botRef)!;
    const forked = control.forkThread(owner, `bot:${botRef}`, { from_message_ref: pivot.message_ref }, 'cc-fork-k');
    expect(forked.bot.forked_from).toMatchObject({ bot_ref: botRef, message_ref: pivot.message_ref });
    expect(forked.bot.display_name).toBe(`${source.display_name}（分叉）`);
    expect(forked.bot.role_summary).toBe(source.role_summary);
    const copied = messages(control, 'bot', forked.bot.bot_ref);
    expect(copied.every((m) => m.kind === 'text')).toBe(true);
    expect(copied.map((m) => m.body)).toContain('alpha');
    expect(copied.map((m) => m.body)).not.toContain('beta');
    expect(copied.at(-1)!.body).toBe(pivot.body);
    expect(copied.filter((m) => m.author.kind === 'bot').every((m) => m.author.ref === forked.bot.bot_ref)).toBe(true);
    expect(copied.map((m) => m.seq)).toEqual(copied.map((_, i) => i + 1));
    expect(messages(control, 'bot', botRef).length).toBe(sourceCount);
    expect(control.forkThread(owner, `bot:${botRef}`, { from_message_ref: pivot.message_ref }, 'cc-fork-k').bot.bot_ref).toBe(forked.bot.bot_ref);
    expect(await code(() => control.forkThread(owner, `bot:${botRef}`, { from_message_ref: 'msg_other' }, 'cc-fork-k'))).toBe('idempotency_conflict');
  });

  test('team threads and unknown messages are refused', async () => {
    const control = fresh(0);
    expect(await code(() => control.forkThread(owner, `team:${teamRef}`, { from_message_ref: 'x' }, 'k'))).toBe('unsupported_thread_kind');
    expect(await code(() => control.forkThread(owner, `bot:${botRef}`, { from_message_ref: 'msg_missing' }, 'k2'))).toBe('not_found');
  });
});

describe('conversation control: side chat', () => {
  test('fake mode answers without touching the thread or persisted state', async () => {
    const control = fresh(0);
    const before = messages(control, 'bot', botRef).length;
    const answer = await control.sideChat(owner, `bot:${botRef}`, { question: '这个词什么意思？' }, 'cc-side-1');
    expect(answer).toMatchObject({ status: 'done', source: 'fake', question: '这个词什么意思？' });
    expect(messages(control, 'bot', botRef).length).toBe(before);
    expect(JSON.stringify(serializeStore(control.store))).not.toContain('这个词什么意思');
    expect((await control.sideChat(owner, `bot:${botRef}`, { question: '这个词什么意思？' }, 'cc-side-1')).side_ref).toBe(answer.side_ref);
    expect(await code(() => control.sideChat(owner, `bot:${botRef}`, { question: '别的' }, 'cc-side-1'))).toBe('idempotency_conflict');
  });

  test('uses a separate runtime thread key and 503s without a ready runtime', async () => {
    const control = fresh(null);
    expect(await code(() => control.sideChat(owner, `bot:${botRef}`, { question: 'q' }, 'cc-side-none'))).toBe('runtime_unavailable');
    const keys: string[] = [];
    installRuntime(control, async (threadKey) => {
      keys.push(threadKey);
      return { status: 'done', reply: '旁问答案' };
    });
    const before = messages(control, 'bot', botRef).length;
    const answer = await control.sideChat(owner, `bot:${botRef}`, { question: 'q' }, 'cc-side-rt');
    expect(answer).toMatchObject({ status: 'done', source: 'runtime', answer: '旁问答案' });
    expect(keys[0]).toStartWith(`side:bot:${botRef}:`);
    expect(messages(control, 'bot', botRef).length).toBe(before);
  });
});

describe('conversation control: capabilities', () => {
  test('declares the six flags', () => {
    const features = fresh().capabilities(owner).features as Record<string, unknown>;
    for (const flag of ['message_edit_v1', 'message_regenerate_v1', 'thread_fork_v1', 'side_chat_v1', 'goal_control_v1', 'team_playbook_mode_v1']) {
      expect(features[flag]).toBe(true);
    }
  });
});
