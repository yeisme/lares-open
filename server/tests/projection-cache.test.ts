import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PROJECTION_TTL_MS,
  ProjectionCache,
  StaticTtlCache,
} from "../src/runtime/projection-cache.js";

describe("ProjectionCache", () => {
  const key = (projection_version: string, key = "main") => ({
    owner: "owner-1",
    projection: "snapshot",
    projection_version,
    key,
  });

  test("binds values to owner and projection version", () => {
    const cache = new ProjectionCache<{ count: number }>({ maxEntries: 4 });
    cache.set(key("v1"), { count: 1 });

    expect(cache.get(key("v1"))).toEqual({ value: { count: 1 }, projection_version: "v1" });
    expect(cache.get({ ...key("v1"), owner: "owner-2" })).toBeUndefined();
    expect(cache.get(key("v2"))).toBeUndefined();
  });

  test("is bounded LRU and reads move entries to the MRU end", () => {
    const cache = new ProjectionCache<number>({ maxEntries: 2 });
    cache.set(key("v1", "a"), 1);
    cache.set(key("v1", "b"), 2);
    expect(cache.get(key("v1", "a"))?.value).toBe(1);
    cache.set(key("v1", "c"), 3);

    expect(cache.get(key("v1", "a"))?.value).toBe(1);
    expect(cache.get(key("v1", "b"))).toBeUndefined();
  });

  test("write invalidates the owner projection and supports read-after-write", () => {
    const cache = new ProjectionCache<string>();
    cache.set(key("v1", "old"), "old");
    cache.set(key("v1", "other-projection"), "snapshot value");

    cache.write(key("v2", "new"), "new");

    expect(cache.get(key("v1", "old"))).toBeUndefined();
    expect(cache.get(key("v1", "other-projection"))).toBeUndefined();
    expect(cache.get(key("v2", "new"))).toEqual({ value: "new", projection_version: "v2" });
  });

  test("discards an obsolete async computation after invalidation", async () => {
    const cache = new ProjectionCache<number>();
    let resolve!: (value: number) => void;
    const pending = new Promise<number>((done) => { resolve = done; });
    const computation = cache.getOrCompute(key("v1"), () => pending);

    cache.invalidate("owner-1", "snapshot");
    resolve(1);

    await expect(computation).rejects.toThrow("invalidated");
    let calls = 0;
    const result = await cache.getOrCompute(key("v1"), () => { calls += 1; return 2; });
    expect(result).toEqual({ value: 2, projection_version: "v1" });
    expect(calls).toBe(1);
    expect(cache.get(key("v1"))?.value).toBe(2);
  });

  test("does not retain failed computations", async () => {
    const cache = new ProjectionCache<number>();
    await expect(cache.getOrCompute(key("v1"), () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(cache.get(key("v1"))).toBeUndefined();
  });
});

describe("StaticTtlCache", () => {
  test("uses the ten minute default and expires entries", () => {
    let now = 1_000;
    const cache = new StaticTtlCache<string>({ now: () => now });
    expect(DEFAULT_PROJECTION_TTL_MS).toBe(600_000);
    cache.set("key", "value");
    expect(cache.get("key")).toBe("value");
    now += DEFAULT_PROJECTION_TTL_MS;
    expect(cache.get("key")).toBeUndefined();
  });

  test("is bounded LRU and failed loads are not stale-if-error", async () => {
    const cache = new StaticTtlCache<number>({ maxEntries: 1, ttlMs: 100 });
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    await expect(cache.getOrCompute("b", () => Promise.reject(new Error("nope")))).resolves.toBe(2);
    await expect(cache.getOrCompute("c", () => Promise.reject(new Error("nope")))).rejects.toThrow("nope");
    expect(cache.get("c")).toBeUndefined();
  });
});
