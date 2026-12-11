import { afterAll, expect, test } from 'bun:test';
import { boot } from './harness.js';

const t = boot('canvas-owner');
const foreign = boot('canvas-foreign');
afterAll(() => { t.stop(); foreign.stop(); });

test('canvas proposal emits refs/counts only and is owner scoped', async () => {
  const cursor = t.control.store.events.length;
  const event = new Promise<any>((resolve) => {
    const listener = (e: any) => { if (e.event_type === 'social.canvas.proposal') { t.control.store.subscribers.delete(listener); resolve(e); } };
    t.control.store.subscribers.add(listener);
  });
  const r = await t.call('/v1/canvas/sse-doc/proposals', 'POST', { base_blocks: ['before'], proposed_blocks: ['after'] });
  expect(r.status).toBe(201);
  const e = await event;
  expect(e.correlation.owner_ref).toBe('canvas-owner');
  expect(e.data).toMatchObject({ canvas_ref: 'sse-doc', hunk_count: 1, ui_block_count: 1 });
  expect(JSON.stringify(e.data)).not.toContain('before');
  expect(JSON.stringify(e.data)).not.toContain('after');
  expect(JSON.stringify(e.data)).not.toContain('prompt');
  expect(t.control.store.events.slice(cursor).filter((x) => x.event_type === 'social.canvas.proposal')).toHaveLength(1);
  // eventsSince applies the same owner filter used by /v1/ui/events; a foreign owner sees no event.
  expect(t.control.eventsSince('canvas-foreign', cursor).filter((x) => x.event_type === 'social.canvas.proposal')).toHaveLength(0);
});
