import { expect, test } from 'bun:test';
import { buildDemoControlPlane, DEMO_OWNER } from '../src/demo.js';

test('demo seed builds a non-empty snapshot without network or paid models', () => {
  process.env.PA_SOCIAL_LIVE_LLM = '1';
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => { throw new Error('network is forbidden in the demo seed'); }) as unknown as typeof fetch;
  try {
    const control = buildDemoControlPlane();
    const snap = control.snapshot(DEMO_OWNER) as unknown as Record<string, unknown[]>;
    expect(snap.goals.length).toBeGreaterThan(0);
    expect(snap.bots.length).toBeGreaterThan(0);
    expect(snap.todos.length).toBeGreaterThan(0);
    expect(snap.runs.length).toBeGreaterThan(0);
    expect(process.env.PA_SOCIAL_LIVE_LLM).toBeUndefined();
    expect(process.env.PA_NATIVE_LIVE_LLM).toBeUndefined();
    control.dispose();
  } finally { globalThis.fetch = realFetch; }
});
