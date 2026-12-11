import { describe, expect, test } from 'bun:test';
import { acceptWatcherEvent, resetWatchers, type WatcherEvent } from '../../src/social/event-watchers.js';

const event = (over: Partial<WatcherEvent> = {}): WatcherEvent => ({
  source: 'mail',
  idempotency_key: 'mail-1',
  space_ref: 'space_home',
  summary: 'new bill',
  autonomy_ceiling: 1,
  ...over,
});

describe('event watchers', () => {
  test('replays the same key, blocks a second wake, and refuses write-level autonomy', () => {
    resetWatchers();
    const opts = { day: '2026-11-11', daily_cap: 1, budget_left: 1 };
    const first = acceptWatcherEvent(event(), opts);
    expect(first.status).toBe('accepted');
    expect(acceptWatcherEvent(event(), opts).status).toBe('replayed');
    expect(acceptWatcherEvent(event({ idempotency_key: 'mail-2' }), opts).code).toBe('cooldown');
    expect(acceptWatcherEvent(event({ autonomy_ceiling: 2, idempotency_key: 'mail-3' }), opts).code).toBe('autonomy_ceiling');
  });
});
