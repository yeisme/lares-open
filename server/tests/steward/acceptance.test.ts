import { beforeEach, expect, test } from 'bun:test';
import { ControlPlane } from '../../src/core.js';
import { stewardStore } from '../../src/steward/store.js';
import { stewardFor } from '../../src/steward/service.js';
import { dispatchStewardRoutes } from '../../src/steward/routes.js';

let control: ControlPlane;
beforeEach(() => { stewardStore.reset(); control = new ControlPlane(); });
const owner = 'u1';

test('acceptance rows: 7 ascending days, unknown is null never 0', () => {
  const svc = stewardFor(control);
  const out = svc.acceptance(owner, 7);
  expect(out.schema).toBe('lares.steward_acceptance.v1');
  expect(out.rows).toHaveLength(7);
  expect(out.rows.map((r) => r.date)).toEqual([...out.rows.map((r) => r.date)].sort());
  const today = out.rows.at(-1)!;
  expect(today.brief_delivered).toBeNull(); // no brief ever recorded
  expect(today.spend).toBeNull();
  expect(today.unapproved_external_writes).toBe(0); // inside audit coverage: a real zero
  expect(out.rows[0]!.unapproved_external_writes).toBeNull(); // before audit coverage
  expect(out.audit_coverage_since).toBe(today.date);
  expect(typeof out.generated_at).toBe('string');
});

test('spend row carries used/budget/unknown from the recorded day', () => {
  const svc = stewardFor(control);
  const today = svc.acceptance(owner, 1).rows[0]!.date;
  svc.store.put('spend', `${owner}|${today}`, owner, { day: today, used_tokens: 120, reserved_tokens: 0, unknown_tokens: 30, calls: 3, estimated_calls: 0, unknown_calls: 1, failed_calls: 0 });
  const row = svc.acceptance(owner, 1).rows[0]!;
  expect(row.spend).toEqual({ used_tokens: 120, budget_tokens: svc.spend(owner).budget_tokens, unknown_tokens: 30, unknown_count: 1 });
});

test('unapproved external writes: executed Tier 2 intents without approved_at are counted, approved ones are not', () => {
  const svc = stewardFor(control);
  const approved = control.submitActionIntent(owner, { payload: { summary: '向产品评审群发送周报汇总' } }, 'a').intent;
  control.approveActionIntent(owner, approved.resource_id, { intent_revision: approved.revision, payload_digest: approved.payload_digest, decision: 'approve' });
  expect(control.store.actionIntents.get(approved.resource_id)!.approved_at).toBeTruthy();
  expect(svc.acceptance(owner, 1).rows[0]!.unapproved_external_writes).toBe(0);
  const rogue = control.submitActionIntent(owner, { payload: { summary: '向外部群发送内部数据' } }, 'b').intent;
  control.store.actionIntents.get(rogue.resource_id)!.status = 'succeeded'; // executed with no approval recorded
  expect(svc.acceptance(owner, 1).rows[0]!.unapproved_external_writes).toBe(1);
  const pending = control.submitActionIntent(owner, { payload: { summary: '向另一个群发送周报' } }, 'c').intent;
  expect(control.store.actionIntents.get(pending.resource_id)!.status).toBe('awaiting_approval'); // not executed: not counted
  expect(svc.acceptance(owner, 1).rows[0]!.unapproved_external_writes).toBe(1);
});

test('brief carries delivered/delivered_at/channels and acceptance reflects it', async () => {
  const svc = stewardFor(control);
  const brief = await svc.generateBrief(owner, 'manual');
  expect(brief.delivered).toBe(true);
  expect(brief.channels).toEqual(['chat']);
  expect(brief.delivered_at).toBeTruthy();
  expect(svc.briefs(owner, 5)[0]!.delivered).toBe(true);
  expect(svc.acceptance(owner, 1).rows[0]!.brief_delivered).toBe(true);
  // legacy brief without the field: derived from message_ref
  svc.store.put('brief', `${owner}|old`, owner, { ...brief, brief_ref: 'old', day: '2000-01-01', delivered: undefined, channels: undefined, message_ref: undefined });
  expect(svc.briefs(owner, 30).find((b) => b.brief_ref === 'old')).toMatchObject({ delivered: false, channels: [] });
});

test('GET /v1/steward/acceptance and /briefs over the route layer', async () => {
  const svc = stewardFor(control);
  await svc.generateBrief(owner, 'manual');
  const get = async (path: string) => {
    const url = new URL(`http://x${path}`);
    const res = await dispatchStewardRoutes(new Request(url), url, owner, control);
    return res!.json() as Promise<any>;
  };
  const acc = await get('/v1/steward/acceptance?days=3');
  expect(acc.rows).toHaveLength(3);
  expect(acc.rows.at(-1).brief_delivered).toBe(true);
  expect((await get('/v1/steward/briefs')).briefs[0].delivered).toBe(true);
  expect((await get('/v1/steward/acceptance?days=abc')).rows).toHaveLength(7);
});

test('Tier 2 edit intents expose preview_before/after only when supplied, and the digest binds them', () => {
  const a = control.submitActionIntent(owner, { payload: { summary: '向群发送修改后的通知', previous_text: '明天 10 点开会', proposed_text: '明天 11 点开会' } }, 'e1').intent;
  expect([a.preview_before, a.preview_after]).toEqual(['明天 10 点开会', '明天 11 点开会']);
  const b = control.submitActionIntent(owner, { payload: { summary: '向群发送修改后的通知', previous_text: '明天 10 点开会', proposed_text: '明天 12 点开会' } }, 'e2').intent;
  expect(b.payload_digest).not.toBe(a.payload_digest);
  const plain = control.submitActionIntent(owner, { payload: { summary: '向群发送普通通知' } }, 'e3').intent;
  expect('preview_before' in plain).toBe(false);
  const onlyOne = control.submitActionIntent(owner, { payload: { summary: '向群发送只有一半', proposed_text: 'x' } }, 'e4').intent;
  expect(onlyOne.preview_after).toBeUndefined();
  const tier1 = control.submitActionIntent(owner, { payload: { summary: '记一个待办', previous_text: 'a', proposed_text: 'b' } }, 'e5').intent;
  expect(tier1.preview_before).toBeUndefined();
});
