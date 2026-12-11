/**
 * Request-level rate limit for `POST /v1/routines/:ref/fire`, independent of the routine's hourly business cap
 * (`max_fires_per_hour`). Fixed one-minute windows, bounded key space:
 *  - `source`  every request from one peer address, counted before authentication;
 *  - `auth_fail` failed authentications from one peer address (token guessing), a much tighter cap;
 *  - `routine` authenticated requests for one routine, counted only after auth so bad-token spam from a third
 *    party cannot starve the real caller.
 * The peer is the socket address; X-Forwarded-For is never trusted (callers behind one proxy share a bucket).
 */

export type FireLimitScope = 'source' | 'auth_fail' | 'routine';

const WINDOW_MS = 60_000;
const MAX_KEYS = 4096;

const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const fireLimits = (): Record<FireLimitScope, number> => ({
  source: envInt('LARES_ROUTINE_FIRE_RATE_PER_SOURCE', 60),
  auth_fail: envInt('LARES_ROUTINE_FIRE_AUTH_FAIL_PER_SOURCE', 10),
  routine: envInt('LARES_ROUTINE_FIRE_RATE_PER_ROUTINE', 30),
});

export class FireRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Count one hit; returns seconds to wait when over the limit, otherwise 0. */
  hit(scope: FireLimitScope, key: string, limit = fireLimits()[scope]): number {
    const k = `${scope}:${key}`;
    const t = this.now();
    let w = this.windows.get(k);
    if (!w || t - w.start >= WINDOW_MS) {
      if (w) this.windows.delete(k);
      w = { start: t, count: 0 };
      this.evict(t);
      this.windows.set(k, w);
    }
    w.count += 1;
    return w.count > limit ? Math.max(1, Math.ceil((w.start + WINDOW_MS - t) / 1000)) : 0;
  }

  /** Over the limit without counting a hit (used to short-circuit already-blocked sources). */
  blocked(scope: FireLimitScope, key: string, limit = fireLimits()[scope]): number {
    const w = this.windows.get(`${scope}:${key}`);
    const t = this.now();
    if (!w || t - w.start >= WINDOW_MS || w.count < limit) return 0;
    return Math.max(1, Math.ceil((w.start + WINDOW_MS - t) / 1000));
  }

  get size(): number { return this.windows.size; }
  reset(): void { this.windows.clear(); }

  private evict(t: number): void {
    if (this.windows.size < MAX_KEYS) return;
    for (const [k, w] of this.windows) if (t - w.start >= WINDOW_MS) this.windows.delete(k);
    // Still full of live windows: drop the oldest (Map keeps insertion order).
    while (this.windows.size >= MAX_KEYS) this.windows.delete(this.windows.keys().next().value!);
  }
}

export const fireRateLimiter = new FireRateLimiter();
