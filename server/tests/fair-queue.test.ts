import { describe, expect, spyOn, test } from "bun:test";
import { FairQueue, QUEUE_PRIORITIES, createFairQueue } from "../src/runtime/fair-queue.js";
import { createInteractionLaneStore } from "../src/runtime/interaction-lane.js";

describe("FairQueue", () => {
  test("interaction lanes route admission and claiming through FairQueue", () => {
    const key = { owner_ref: "o", thread_kind: "bot", thread_ref: "b" };
    const lane = createInteractionLaneStore({ maxQueueDepth: 1 }).get(key);
    expect(lane.claim()).toMatchObject({ claimed: false, reason: "empty" });
    expect(lane.enqueue("one")).toMatchObject({ accepted: true, turn: { seq: 1 } });
    expect(lane.enqueue("one")).toMatchObject({ accepted: false, reason: "duplicate_turn" });
    expect(lane.enqueue("two")).toMatchObject({ accepted: false, reason: "queue_full" });
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: "one" } });
    expect(lane.enqueue("two")).toMatchObject({ accepted: true, turn: { seq: 2 } });
    lane.settle("one", "unknown");
    expect(lane.claim()).toMatchObject({ claimed: false, reason: "not_idle" });
    expect(lane.enqueue("three")).toMatchObject({ accepted: false, reason: "queue_full" });
    lane.recover("one", "retry_after_reconcile");
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: "two" } });
    expect(lane.enqueue("three")).toMatchObject({ accepted: true, turn: { seq: 3 } });
    lane.settle("two", "completed");
    expect(lane.claim()).toMatchObject({ claimed: true, turn: { turn_ref: "three" } });
  });

  test("a FairQueue admission rejection leaves no second route into the lane", () => {
    const store = createInteractionLaneStore();
    const key = { owner_ref: "o", thread_kind: "team", thread_ref: "t" };
    const admit = spyOn(FairQueue.prototype, "admit").mockReturnValueOnce({
      admitted: false, diagnostic: { code: "queue_full", message: "fixture capacity limit" },
    });
    try {
      expect(store.enqueue(key, "turn")).toMatchObject({ accepted: false, reason: "queue_full", snapshot: { turns: [] } });
      expect(admit).toHaveBeenCalledTimes(1);
      expect(store.claim(key)).toMatchObject({ claimed: false, reason: "empty" });
    } finally { admit.mockRestore(); }
    expect(store.enqueue(key, "turn")).toMatchObject({ accepted: true, turn: { seq: 1 } });
  });

  test("admits against all four quota layers and accounts reservations", () => {
    const queue = createFairQueue({
      maxItems: 10,
      quotas: {
        global: 3,
        owner: { alice: 2 },
        team: { blue: 2 },
        runtime: { fast: 2 },
      },
    });

    expect(queue.admit({ id: "a", ownerId: "alice", teamId: "blue", runtimeId: "fast", priority: 100, budget: 2 })).toMatchObject({ admitted: true });
    const rejected = queue.admit({ id: "b", ownerId: "alice", teamId: "blue", runtimeId: "fast", priority: 80, budget: 1 });
    expect(rejected).toMatchObject({ admitted: false, diagnostic: { code: "quota_exceeded", blockedBy: ["owner", "team", "runtime"] } });
    if (rejected.admitted) throw new Error("expected rejection");
    expect(rejected.diagnostic.retryAfterSeconds).toBeUndefined();

    expect(queue.reservations()).toMatchObject({
      global: { limit: 3, reserved: 2, available: 1 },
      owner: { alice: { reserved: 2, available: 0 } },
      team: { blue: { reserved: 2, available: 0 } },
      runtime: { fast: { reserved: 2, available: 0 } },
    });
  });

  test("reports Retry-After when a known reservation release opens capacity", () => {
    const queue = new FairQueue({ maxItems: 2, quotas: { global: 1 }, now: () => 1_000 });
    expect(queue.admit({ id: "a", ownerId: "a", teamId: "t", runtimeId: "r", priority: 100, releaseAt: 5_000 })).toMatchObject({ admitted: true });
    const result = queue.admit({ id: "b", ownerId: "b", teamId: "t", runtimeId: "r", priority: 80 });
    expect(result).toMatchObject({ admitted: false, diagnostic: { code: "quota_exceeded", blockedBy: ["global"], retryAfterMs: 4_000, retryAfterSeconds: 4 } });
  });

  test("priority is strict, then teams and owners round-robin fairly", () => {
    expect(QUEUE_PRIORITIES).toEqual([100, 80, 70, 40, 20]);
    const queue = new FairQueue({ maxItems: 20 });
    for (const [id, teamId, ownerId] of [
      ["a1", "a", "a1"], ["a2", "a", "a2"], ["b1", "b", "b1"], ["b2", "b", "b2"],
    ]) {
      expect(queue.admit({ id, ownerId, teamId, runtimeId: "r", priority: 100 })).toMatchObject({ admitted: true });
    }

    expect(queue.claim()).toMatchObject({ claimed: true, item: { id: "a1" } });
    expect(queue.claim()).toMatchObject({ claimed: true, item: { id: "b1" } });
    expect(queue.claim()).toMatchObject({ claimed: true, item: { id: "a2" } });
    expect(queue.claim()).toMatchObject({ claimed: true, item: { id: "b2" } });

    expect(queue.admit({ id: "low", ownerId: "z", teamId: "z", runtimeId: "r", priority: 20 })).toMatchObject({ admitted: true });
    expect(queue.claim()).toMatchObject({ claimed: true, item: { id: "low" } });
  });

  test("paused and unknown retain reservations; cancellation and terminal outcomes release them", () => {
    const queue = new FairQueue({ maxItems: 5, quotas: { global: 3 } });
    expect(queue.admit({ id: "paused", ownerId: "o", teamId: "t", runtimeId: "r", priority: 80, budget: 2 })).toMatchObject({ admitted: true });
    expect(queue.pause("paused")).toMatchObject({ state: "paused" });
    expect(queue.reservations().global.reserved).toBe(2);
    expect(queue.counts()).toMatchObject({ total: 1, paused: 1, queued: 0, unknown: 0 });

    expect(queue.resume("paused")).toMatchObject({ state: "queued" });
    expect(queue.claim()).toMatchObject({ claimed: true, item: { id: "paused" } });
    expect(queue.markUnknown("paused")).toMatchObject({ state: "unknown" });
    expect(queue.counts()).toMatchObject({ total: 1, unknown: 1 });
    expect(queue.reservations().global.reserved).toBe(2);

    expect(queue.reconcile("paused", "completed")).toMatchObject({ state: "completed" });
    expect(queue.reservations().global.reserved).toBe(0);
    expect(queue.counts()).toMatchObject({ total: 0, completed: 1 });
  });

  test("cancel releases budget even when external result is unknown", () => {
    const queue = new FairQueue({ maxItems: 2, quotas: { global: 1 } });
    queue.admit({ id: "x", ownerId: "o", teamId: "t", runtimeId: "r", priority: 100 });
    queue.claim();
    queue.markUnknown("x");
    expect(queue.cancel("x")).toMatchObject({ state: "cancelled" });
    expect(queue.reservations().global.reserved).toBe(0);
    expect(queue.counts()).toMatchObject({ total: 0, cancelled: 1 });
  });

  test("does not claim paused, unknown, or cancelled items", () => {
    const queue = new FairQueue({ maxItems: 5 });
    queue.admit({ id: "pause", ownerId: "o", teamId: "t", runtimeId: "r", priority: 100 });
    queue.pause("pause");
    queue.admit({ id: "cancel", ownerId: "o", teamId: "t", runtimeId: "r", priority: 80 });
    queue.cancel("cancel");
    expect(queue.claim()).toEqual({ claimed: false, reason: "empty" });
  });

  test("rejects duplicate and invalid items without changing reservations", () => {
    const queue = new FairQueue({ maxItems: 1 });
    expect(queue.admit({ id: "same", ownerId: "o", teamId: "t", runtimeId: "r", priority: 100 })).toMatchObject({ admitted: true });
    expect(queue.admit({ id: "same", ownerId: "o", teamId: "t", runtimeId: "r", priority: 100 })).toMatchObject({ admitted: false, diagnostic: { code: "duplicate_id" } });
    expect(queue.admit({ id: "bad", ownerId: "o", teamId: "t", runtimeId: "r", priority: 90 as never })).toMatchObject({ admitted: false, diagnostic: { code: "invalid_item" } });
    expect(queue.reservations().global.reserved).toBe(1);
  });
});
