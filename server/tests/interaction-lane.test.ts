import { describe, expect, test } from 'bun:test';
import {
  createInteractionLane,
  createInteractionLaneStore,
  laneKey,
  projectBotLiveOwnerState,
} from '../src/runtime/interaction-lane.js';

describe('InteractionLane', () => {
  const key = { owner_ref: 'owner-1', thread_kind: 'bot', thread_ref: 'bot-1' } as const;

  test('keeps strict FIFO, one active turn, and bounded queue depth', () => {
    const lane = createInteractionLane(key, { max_queue_depth: 2 });
    expect(laneKey(key)).toBe('["owner-1","bot","bot-1"]');
    expect(lane.enqueue('turn-1').accepted).toBe(true);
    expect(lane.enqueue('turn-2').accepted).toBe(true);
    expect(lane.enqueue('turn-3')).toMatchObject({ accepted: false, reason: 'queue_full' });
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: 'turn-1', seq: 1 } });
    expect(lane.claim()).toMatchObject({ claimed: false, reason: 'not_idle' });
    lane.settle('turn-1', 'completed');
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: 'turn-2', seq: 2 } });
  });

  test('unknown blocks the lane until explicit unblock, then preserves FIFO', () => {
    const lane = createInteractionLane(key);
    lane.enqueue('turn-1');
    lane.enqueue('turn-2');
    lane.claim();
    expect(lane.settle('turn-1', 'unknown')).toMatchObject({ snapshot: { state: 'blocked', active_turn_ref: 'turn-1' } });
    expect(lane.claim()).toMatchObject({ claimed: false, reason: 'not_idle' });
    expect(projectBotLiveOwnerState(lane)).toBe('busy');
    lane.unblock('turn-1');
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: 'turn-1' } });
    lane.cancel('turn-1');
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: 'turn-2' } });
  });

  test('supports pause/resume, cancellation, and independent lane projections', () => {
    const store = createInteractionLaneStore({ maxQueueDepth: 32 });
    store.enqueue(key, 'turn-1');
    expect(store.projectQueueDepth(key)).toBe(1);
    expect(store.projectBotLiveOwnerState(key)).toBe('idle');
    store.get(key).pause();
    expect(store.get(key).snapshot().state).toBe('paused');
    expect(store.claim(key)).toMatchObject({ claimed: false, reason: 'not_idle' });
    store.get(key).resume();
    expect(store.claim(key)).toMatchObject({ claimed: true });
    store.cancel(key, 'turn-1');
    expect(store.projectQueueDepth(key)).toBe(0);
    expect(store.projectBotLiveOwnerState(key)).toBe('idle');
    expect(store.get({ ...key, thread_ref: 'other' }).snapshot().queue_depth).toBe(0);
  });
});
