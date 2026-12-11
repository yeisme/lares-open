import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, type ChatMessage } from '../src/core.js';
import type { RuntimeDriver, RuntimeItem, SlashCommand, TurnOutcome } from '../src/runtime/registry.js';

const owner = 'yeisme';
const botRef = 'bot_pinax_archivist';
const secondBotRef = 'bot_hermes_steward';
const teamRef = 'team_daily_steward';
const previousMode = process.env.HERMES_MODE;
const controls: ReturnType<typeof createSeededControlPlane>[] = [];

beforeAll(() => {
  process.env.HERMES_MODE = 'fake';
});

afterEach(() => {
  while (controls.length) controls.pop()!.dispose();
});

function fresh() {
  const control = createSeededControlPlane(undefined, owner);
  control.fakeReplyDelayMs = 0;
  controls.push(control);
  return control;
}

function messages(control: ReturnType<typeof fresh>, kind: 'bot' | 'team', ref: string) {
  return (control.store.chatMessages.get(`${kind}:${ref}`) ?? []) as ChatMessage[];
}

function runtimeOutcome(control: ReturnType<typeof fresh>, outcome: () => Promise<TurnOutcome>) {
  const driver: RuntimeDriver = {
    runtime_ref: 'rt_lane_test',
    kind: 'codex',
    display_name: 'lane test runtime',
    chat: true,
    probe(): RuntimeItem {
      return {
        schema: 'assistant.runtime.v1',
        runtime_ref: this.runtime_ref,
        kind: this.kind,
        display_name: this.display_name,
        state: 'ready',
        available_commands: [] as SlashCommand[],
        updated_at: new Date().toISOString(),
      };
    },
    commands: () => [],
    sendTurn: () => outcome(),
  };
  const registry = control.runtimes as unknown as { drivers: Map<string, RuntimeDriver> };
  registry.drivers.set(driver.runtime_ref, driver);
  control.store.bots.get(botRef)!.runtime_ref = driver.runtime_ref;
}

describe('ControlPlane InteractionLane wiring', () => {
  test('same Bot sends are FIFO and settle one turn before dispatching the next', async () => {
    const control = fresh();
    control.fakeReplyDelayMs = 1;
    const initialBotMessageCount = messages(control, 'bot', botRef).length;
    const first = control.sendBotMessage(owner, botRef, { body: 'first' }, 'lane-bot-1');
    const second = control.sendBotMessage(owner, botRef, { body: 'second' }, 'lane-bot-2');
    const third = control.sendBotMessage(owner, botRef, { body: 'third' }, 'lane-bot-3');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toMatchObject({
      state: 'active',
      queue_depth: 2,
      active_turn_ref: first.message.message_ref,
    });
    await control.flushReplies();
    const userMessages = messages(control, 'bot', botRef).filter((message) => message.author.kind === 'user' && ['first', 'second', 'third'].includes(message.body));
    expect(userMessages.map((message) => message.body)).toEqual(['first', 'second', 'third']);
    expect(userMessages.map((message) => message.delivery_state)).toEqual(['delivered', 'delivered', 'delivered']);
    expect(messages(control, 'bot', botRef).slice(initialBotMessageCount).filter((message) => message.author.kind === 'bot')).toHaveLength(3);
    expect(control.interactionLanes.projectQueueDepth({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toBe(0);
    expect(second.message.seq).toBe(first.message.seq + 1);
    expect(third.message.seq).toBe(second.message.seq + 1);
  });

  test('same Team sends are FIFO and do not share a lane with its lead Bot', async () => {
    const control = fresh();
    const initialTeamMessageCount = messages(control, 'team', teamRef).length;
    const initialOtherBotMessageCount = messages(control, 'bot', secondBotRef).length;
    control.sendTeamMessage(owner, teamRef, { body: 'team one' }, 'lane-team-1');
    control.sendTeamMessage(owner, teamRef, { body: 'team two' }, 'lane-team-2');
    const botMessage = control.sendBotMessage(owner, secondBotRef, { body: 'bot one' }, 'lane-other-bot');
    await control.flushReplies();
    expect(messages(control, 'team', teamRef).filter((message) => message.author.kind === 'user' && ['team one', 'team two'].includes(message.body)).map((message) => message.body)).toEqual(['team one', 'team two']);
    expect(messages(control, 'team', teamRef).slice(initialTeamMessageCount).filter((message) => message.author.kind === 'bot')).toHaveLength(2);
    expect(messages(control, 'bot', secondBotRef).slice(initialOtherBotMessageCount).find((message) => message.message_ref === botMessage.message.message_ref)?.delivery_state).toBe('delivered');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'team', thread_ref: teamRef }).state).toBe('idle');
  });

  test('different owner/thread lanes run independently', async () => {
    const control = fresh();
    control.fakeReplyDelayMs = 20;
    control.sendBotMessage(owner, botRef, { body: 'bot lane' }, 'lane-independent-bot');
    control.sendTeamMessage(owner, teamRef, { body: 'team lane' }, 'lane-independent-team');
    const botLane = control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef });
    const teamLane = control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'team', thread_ref: teamRef });
    expect(botLane.state).toBe('active');
    expect(teamLane.state).toBe('active');
    expect(botLane.active_turn_ref).not.toBe(teamLane.active_turn_ref);
    const otherOwnerKey = { owner_ref: 'other-owner', thread_kind: 'bot', thread_ref: botRef } as const;
    expect(control.interactionLanes.enqueue(otherOwnerKey, 'other-owner-turn').accepted).toBe(true);
    expect(control.interactionLanes.claim(otherOwnerKey).claimed).toBe(true);
    expect(control.interactionLanes.snapshot(otherOwnerKey).state).toBe('active');
    await control.flushReplies();
    expect(botLane.active_turn_ref).not.toBe(teamLane.active_turn_ref);
  });

  test('unknown blocks only its lane and preserves the queued FIFO turn', async () => {
    const control = fresh();
    runtimeOutcome(control, async () => ({ status: 'unknown', message: 'provider interrupted' }));
    const first = control.sendBotMessage(owner, botRef, { body: 'unknown first' }, 'lane-unknown-1');
    const second = control.sendBotMessage(owner, botRef, { body: 'unknown second' }, 'lane-unknown-2');
    await control.flushReplies();
    const snapshot = control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef });
    expect(snapshot).toMatchObject({ state: 'blocked', active_turn_ref: first.message.message_ref, queue_depth: 1 });
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === first.message.message_ref)?.delivery_state).toBe('unknown');
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === second.message.message_ref)?.delivery_state).toBe('queued');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'team', thread_ref: teamRef }).state).toBe('idle');
  });

  test('unknown requires owner-scoped recovery and never auto-resends the unknown turn', async () => {
    const control = fresh();
    const sentTexts: string[] = [];
    runtimeOutcome(control, async () => {
      sentTexts.push('provider turn');
      return { status: 'unknown', message: 'provider interrupted' };
    });
    const first = control.sendBotMessage(owner, botRef, { body: 'recover me' }, 'lane-recover-1');
    const queued = control.sendBotMessage(owner, botRef, { body: 'wait for recovery' }, 'lane-recover-2');
    await control.flushReplies();
    expect(sentTexts).toHaveLength(1);
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toMatchObject({ state: 'blocked', queue_depth: 1 });
    expect(() => control.reconcileInteractionLane('other-owner', 'bot', botRef, first.message.message_ref, 'cancelled')).toThrow(ControlPlaneApiError);
    const recovered = control.reconcileInteractionLane(owner, 'bot', botRef, first.message.message_ref, 'cancelled');
    expect(recovered.outcome).toBe('cancelled');
    await control.flushReplies();
    expect(sentTexts).toHaveLength(2);
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === first.message.message_ref)?.delivery_state).toBe('unknown');
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === queued.message.message_ref)?.delivery_state).toBe('unknown');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef }).state).toBe('blocked');
  });

  test('retry_after_reconcile releases the unknown turn only through explicit recovery', async () => {
    const control = fresh();
    runtimeOutcome(control, async () => ({ status: 'unknown', message: 'provider interrupted' }));
    const first = control.sendBotMessage(owner, botRef, { body: 'do not replay' }, 'lane-retry-1');
    await control.flushReplies();
    const recovered = control.reconcileInteractionLane(owner, 'bot', botRef, first.message.message_ref, 'retry_after_reconcile');
    expect(recovered.turn.state).toBe('settled');
    expect(recovered.snapshot.state).toBe('idle');
    expect(recovered.snapshot.queue_depth).toBe(0);
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === first.message.message_ref)?.delivery_state).toBe('unknown');
  });

  test('disabled runtime keeps queued message and active lane state', () => {
    const control = fresh();
    const driver: RuntimeDriver = {
      runtime_ref: 'rt_disabled_lane_test',
      kind: 'codex',
      display_name: 'disabled lane runtime',
      chat: true,
      probe: () => ({
        schema: 'assistant.runtime.v1',
        runtime_ref: 'rt_disabled_lane_test',
        kind: 'codex',
        display_name: 'disabled lane runtime',
        state: 'disabled',
        available_commands: [],
        updated_at: new Date().toISOString(),
      }),
      commands: () => [],
    };
    (control.runtimes as unknown as { drivers: Map<string, RuntimeDriver> }).drivers.set(driver.runtime_ref, driver);
    control.store.bots.get(botRef)!.runtime_ref = driver.runtime_ref;
    const sent = control.sendBotMessage(owner, botRef, { body: 'stay queued' }, 'lane-disabled');
    expect(sent.message.delivery_state).toBe('queued');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toMatchObject({ state: 'active', active_turn_ref: sent.message.message_ref, queue_depth: 0 });
  });

  test('runtime done settles and releases the lane', async () => {
    const control = fresh();
    runtimeOutcome(control, async () => ({ status: 'done', reply: 'runtime reply' }));
    const sent = control.sendBotMessage(owner, botRef, { body: 'runtime done' }, 'lane-done');
    await control.flushReplies();
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === sent.message.message_ref)?.delivery_state).toBe('delivered');
    expect(messages(control, 'bot', botRef).at(-1)?.body).toBe('runtime reply');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toMatchObject({ state: 'idle', queue_depth: 0 });
  });

  test('permission failure and runtime exception settle and release the lane', async () => {
    const control = fresh();
    let calls = 0;
    runtimeOutcome(control, async () => {
      calls += 1;
      if (calls === 1) return { status: 'rejected', message: 'permission denied' };
      throw new Error('runtime exploded');
    });
    const denied = control.sendBotMessage(owner, botRef, { body: 'denied' }, 'lane-failure-1');
    const exception = control.sendBotMessage(owner, botRef, { body: 'exception' }, 'lane-failure-2');
    await control.flushReplies();
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === denied.message.message_ref)?.delivery_state).toBe('permission_denied');
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === exception.message.message_ref)?.delivery_state).toBe('unknown');
    expect(control.interactionLanes.snapshot({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toMatchObject({ state: 'idle', queue_depth: 0 });
  });

  test('queue_full is explicit and does not create a partial message', () => {
    const previousDepth = process.env.PA_MAX_QUEUE_DEPTH;
    process.env.PA_MAX_QUEUE_DEPTH = '1';
    try {
      const control = fresh();
      control.fakeReplyDelayMs = 60_000;
      control.sendBotMessage(owner, botRef, { body: 'active' }, 'lane-full-1');
      control.sendBotMessage(owner, botRef, { body: 'queued' }, 'lane-full-2');
      const before = messages(control, 'bot', botRef).length;
      try {
        control.sendBotMessage(owner, botRef, { body: 'rejected' }, 'lane-full-3');
        throw new Error('expected queue_full');
      } catch (error) {
        expect(error).toBeInstanceOf(ControlPlaneApiError);
        expect((error as ControlPlaneApiError).code).toBe('queue_full');
      }
      expect(messages(control, 'bot', botRef)).toHaveLength(before);
      expect(control.interactionLanes.projectQueueDepth({ owner_ref: owner, thread_kind: 'bot', thread_ref: botRef })).toBe(1);
    } finally {
      if (previousDepth === undefined) delete process.env.PA_MAX_QUEUE_DEPTH;
      else process.env.PA_MAX_QUEUE_DEPTH = previousDepth;
    }
  });

  test('N concurrent turns beyond max_queue_depth reject queue_full without partial messages', () => {
    const previousDepth = process.env.PA_MAX_QUEUE_DEPTH;
    process.env.PA_MAX_QUEUE_DEPTH = '2';
    try {
      const control = fresh();
      control.fakeReplyDelayMs = 60_000;
      const before = messages(control, 'bot', botRef).length;
      control.sendBotMessage(owner, botRef, { body: 'concurrent-1' }, 'lane-concurrent-1');
      control.sendBotMessage(owner, botRef, { body: 'concurrent-2' }, 'lane-concurrent-2');
      control.sendBotMessage(owner, botRef, { body: 'concurrent-3' }, 'lane-concurrent-3');
      const outcomes = Array.from({ length: 8 }, (_, i) => {
        try { control.sendBotMessage(owner, botRef, { body: `overflow-${i}` }, `lane-overflow-${i}`); return 'accepted'; }
        catch (error) { return (error as ControlPlaneApiError).code; }
      });
      expect(outcomes).toEqual(Array(8).fill('queue_full'));
      expect(messages(control, 'bot', botRef)).toHaveLength(before + 3);
    } finally {
      if (previousDepth === undefined) delete process.env.PA_MAX_QUEUE_DEPTH;
      else process.env.PA_MAX_QUEUE_DEPTH = previousDepth;
    }
  });

  test('dispose cancels an active turn without producing a reply', async () => {
    const control = fresh();
    control.fakeReplyDelayMs = 60_000;
    const initialBotMessageCount = messages(control, 'bot', botRef).length;
    const sent = control.sendBotMessage(owner, botRef, { body: 'dispose me' }, 'lane-dispose');
    control.dispose();
    await control.flushReplies();
    expect(messages(control, 'bot', botRef).find((message) => message.message_ref === sent.message.message_ref)?.delivery_state).toBe('queued');
    expect(messages(control, 'bot', botRef).slice(initialBotMessageCount).filter((message) => message.author.kind === 'bot')).toHaveLength(0);
  });
});

afterAll(() => {
  if (previousMode === undefined) delete process.env.HERMES_MODE;
  else process.env.HERMES_MODE = previousMode;
});
