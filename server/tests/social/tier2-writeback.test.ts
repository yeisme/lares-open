import { afterAll, expect, test } from 'bun:test';
import { boot } from './harness.js';

const owner = boot('canvas-tier2-owner');
const foreign = boot('canvas-tier2-foreign');
afterAll(() => { owner.stop(); foreign.stop(); });

test('canvas Tier 2 write-back binds payload digest and current ETag, writes once, and scopes events', async () => {
  const proposal = await owner.call('/v1/canvas/tier2-doc/proposals', 'POST', {
    base_blocks: ['before'], proposed_blocks: ['after'], mention: 'bot_canvas',
  });
  expect(proposal.status).toBe(201);
  const digest = proposal.j.external_write.payload_digest;
  const etag = proposal.j.etag;
  const missingApproval = await owner.call('/v1/canvas/tier2-doc/writeback', 'POST', {
    proposal_ref: proposal.j.proposal_ref, payload_digest: digest,
  }, { 'if-match': etag, 'idempotency-key': 'tier2-missing-approval' });
  expect(missingApproval.status).toBe(403);

  const stale = await owner.call('/v1/canvas/tier2-doc/writeback', 'POST', {
    proposal_ref: proposal.j.proposal_ref, payload_digest: digest, approved: true,
  }, { 'if-match': '"r999"', 'idempotency-key': 'tier2-stale' });
  expect(stale.status).toBe(412);

  const eventsBefore = owner.control.store.events.filter((event) => event.event_type === 'social.canvas.writeback').length;
  const written = await owner.call('/v1/canvas/tier2-doc/writeback', 'POST', {
    proposal_ref: proposal.j.proposal_ref, payload_digest: digest, approved: true,
  }, { 'if-match': etag, 'idempotency-key': 'tier2-once' });
  expect(written.status).toBe(200);
  expect(written.j.external_write).toMatchObject({ status: 'written', payload_digest: digest, replayed: false });

  const replay = await owner.call('/v1/canvas/tier2-doc/writeback', 'POST', {
    proposal_ref: proposal.j.proposal_ref, payload_digest: digest, approved: true,
  }, { 'if-match': etag, 'idempotency-key': 'tier2-once' });
  expect(replay.status).toBe(200);
  expect(replay.j.replayed).toBe(true);
  expect(owner.control.store.events.filter((event) => event.event_type === 'social.canvas.writeback')).toHaveLength(eventsBefore + 1);
  const event = owner.control.store.events.find((item) => item.event_type === 'social.canvas.writeback');
  expect(event?.correlation.owner_ref).toBe('canvas-tier2-owner');
  expect(JSON.stringify(event?.data)).not.toContain('before');
  expect(JSON.stringify(event?.data)).not.toContain('after');

  const foreignAttempt = await foreign.call('/v1/canvas/tier2-doc/writeback', 'POST', {
    proposal_ref: proposal.j.proposal_ref, payload_digest: digest, approved: true,
  }, { 'if-match': etag, 'idempotency-key': 'tier2-foreign' });
  expect(foreignAttempt.status).toBe(404);
});
