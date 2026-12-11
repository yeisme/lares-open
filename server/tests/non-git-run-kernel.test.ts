import { beforeAll, afterAll, expect, test } from 'bun:test';
import { createPublicKey, verify } from 'node:crypto';
import { canonicalJson } from '../../packages/contracts/src/social-workos.js';
import { ControlPlane } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { assistantHerdrBindings } from '../src/db/schema.js';
import { HerdrReconcilePort, createKernelDbPorts, ExecutionLeaseStore, ReceiptGate, type ExecutionLease } from '../src/run-kernel/index.js';
import { LoopAndBudgetGuard } from '../src/runtime/loop-guard.js';
import { RunCheckpointStore } from '../src/run-kernel/checkpoint.js';
import { controlPlaneVerifiers } from '../src/run-kernel/verification.js';
import { ApprovalGate, type CheckpointDraft } from '../src/proactive/workflow-engine.js';
import { ProactiveStore } from '../src/proactive/store.js';
import { ChannelStore } from '../src/channels/store.js';
import type { FleetHub } from '../src/fleet/service.js';
import type { TranscriptItem } from '../src/fleet/types.js';

const owner = 'owner-w16';
let opened: Awaited<ReturnType<typeof createPgliteAssistantDb>>;
let ports: ReturnType<typeof createKernelDbPorts>;
let leases: ExecutionLeaseStore;
const proactive = new ProactiveStore(owner);
const channels = new ChannelStore();
const control = new ControlPlane();
const previousAuth = process.env.PA_AUTH_MODE;
beforeAll(async () => {
  process.env.PA_AUTH_MODE = 'dev_owner';
  opened = await createPgliteAssistantDb('memory://');
  await migrateAssistantDb(opened.db);
  ports = createKernelDbPorts(opened.db);
  leases = new ExecutionLeaseStore(opened.db);
  control.runCheckpoints = new RunCheckpointStore(opened.db);
  control.runtime.persistence = 'pglite';
});
afterAll(async () => {
  control.dispose();
  await opened.close();
  if (previousAuth === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = previousAuth;
});

async function running(run_ref: string) {
  const identity = { owner_ref: owner, run_ref, command_ref: 'cmd-' + run_ref, payload_digest: 'digest-' + run_ref };
  await ports.runs.admit(identity);
  await ports.runs.transition({ ...identity, expected_revision: 0, event: { event_ref: run_ref + '-queued', to: 'queued' } });
  await ports.runs.transition({ ...identity, expected_revision: 1, event: { event_ref: run_ref + '-running', to: 'running' } });
  return identity;
}
function post(path: string, body?: unknown, gate?: ReceiptGate, user = owner) {
  const handler = createHttpHandler(control, gate);
  return handler(new Request('http://localhost' + path, { method: 'POST', headers: { 'x-user-ref': user },
    ...(body !== undefined && { body: JSON.stringify(body) }) })).then(response => response!);
}
const draft = (runId: string): CheckpointDraft => ({ runId, stationId: 'station', kind: 'first_external_write', continuationToken: 'continue',
  rollbackSnapshotId: null, summary: 'Review', evidencePayload: {}, allowedActions: ['approve', 'reject'], recommendedAction: 'reject',
  riskAssessment: { assessmentId: 'risk', dimensions: { uncertainty: 1, errorImpact: 1, irreversibility: 1, externalImpact: 1 },
    rawScore: 1, normalizedScore: 0, hardStopReasons: [], decision: 'auto_proceed', rationale: 'test', evaluatedAtIso: new Date().toISOString() } });

for (const [lease_kind, verification_strategy] of [
  ['control_plane_memory', 'structured_output_schema'], ['artifact_sandbox', 'worktree_command'],
  ['remote_pty', 'tool_receipt'], ['connector_session', 'api_assertion'], ['control_plane_memory', 'human_attestation'],
] as const) {
  test(lease_kind + ' signs measured ' + verification_strategy + ' evidence without local_dir', async () => {
    const identity = await running(verification_strategy);
    let evidence_ref = 'evidence-' + verification_strategy;
    if (verification_strategy === 'tool_receipt') await ports.outbox.enqueue({ ...identity, effect_ref: evidence_ref, status: 'acked' });
    if (verification_strategy === 'api_assertion') channels.saveFeishuReceipt(owner, evidence_ref, identity.payload_digest,
      { status: 'sent', receipt_ref: 'delivery', receipt_digest: identity.payload_digest });
    if (verification_strategy === 'human_attestation') {
      const approvals = new ApprovalGate(proactive);
      const checkpoint = await approvals.open(draft(identity.run_ref));
      await approvals.resolve({ checkpointId: checkpoint.checkpointId, resolutionId: 'res-' + identity.run_ref, action: 'approve' });
      evidence_ref = checkpoint.checkpointId;
    }
    const lease: ExecutionLease = { owner_ref: owner, lease_ref: 'lease-' + verification_strategy, lease_kind,
      lease_status: 'active', revision: 3, active_writer_run_ref: identity.run_ref, verification_strategy, evidence_ref,
      ...(verification_strategy === 'structured_output_schema' && { output_schema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } } }),
      ...(verification_strategy === 'worktree_command' && { sandbox_dir: '/tmp', acceptance: { command: 'check', argv: ['true'] } }) };
    await leases.put(lease);
    const gate = new ReceiptGate({ ...ports, leases: ports.worktrees, executionLeases: leases,
      verifiers: controlPlaneVerifiers(ports.outbox, channels, async () => proactive) });
    const response = await post('/v1/run-kernel/runs/' + identity.run_ref + '/receipt', { ...identity, lease_ref: lease.lease_ref,
      verification_strategy, output: { answer: 'measured' }, exit_code: 17 }, gate);
    expect(response.status).toBe(200);
    const { receipt, run } = await response.json();
    expect(receipt).toMatchObject({ schema: 'assistant.execution_receipt.v1', lease_kind, verification_strategy, verification: 'passed', executor_claimed_exit_code: 17 });
    expect(receipt.worktree_ref).toBeUndefined();
    expect(run).toMatchObject({ status: 'succeeded', revision: 3 });
    const { signature, ...signed } = receipt;
    const key = createPublicKey({ key: Buffer.from(signature.public_key, 'base64'), format: 'der', type: 'spki' });
    expect(verify(null, Buffer.from(canonicalJson(signed)), key, Buffer.from(signature.value, 'base64'))).toBe(true);
    expect(await ports.receipts.read(receipt.receipt_ref, owner)).toEqual(receipt);
  });
}

for (const scenario of ['expired', 'wrong writer', 'missing', 'timeout', 'schema rejects'] as const) {
  test(scenario + ' cannot produce a success receipt', async () => {
    const identity = await running(scenario);
    const verification_strategy = scenario === 'timeout' ? 'tool_receipt' : 'structured_output_schema';
    if (scenario !== 'missing') await leases.put({ lease_kind: 'control_plane_memory', verification_strategy,
      owner_ref: owner, lease_status: 'active', revision: 1, lease_ref: scenario,
      active_writer_run_ref: scenario === 'wrong writer' ? 'other' : identity.run_ref,
      ...(scenario === 'expired' && { expires_at: new Date(0).toISOString() }), output_schema: { type: 'string' } });
    let calls = 0;
    const gate = new ReceiptGate({ ...ports, leases: ports.worktrees, executionLeases: leases,
      verifiers: { tool_receipt: async () => { calls++; await Bun.sleep(20); return { exit_code: 0 }; } } });
    const input = { ...identity, claim: identity, lease_ref: scenario, verification_strategy, output: 42, timeout_ms: 2 } as const;
    const result = await gate.verify(input);
    if (scenario === 'schema rejects') expect(result).toMatchObject({ decision: 'rejected', receipt: { verification: 'failed' }, run: { status: 'failed' } });
    else {
      expect(result).toMatchObject({ decision: 'reconcile_required', run: { status: 'unknown', reconcile_required: true } });
      expect(result.receipt).toBeUndefined();
      await expect(gate.verify(input)).rejects.toMatchObject({ code: 'reconcile_required' });
      expect(calls).toBe(scenario === 'timeout' ? 1 : 0);
    }
  });
}

test('control-loop snapshots, step CAS, implicit fork and crash fences share durable HTTP storage', async () => {
  const goal = control.createGoal(owner, { title: 'Investigate', success_criteria: 'Owner confirms' });
  const guard = new LoopAndBudgetGuard({ correlation_id: 'test-turn', max_steps: 5, max_tokens: 100, max_cost_usd: 1, max_wall_ms: 60000 });
  const guard_state = guard.snapshot();
  const run = await control.startRun(owner, goal, 'researcher', 'manual', 'non-git-run', { guard_state });
  const path = '/v1/runs/' + run.ref;
  const reopened = new RunCheckpointStore(opened.db);
  const [completed, intent] = await reopened.list(owner, run.ref);
  expect(intent.tool_ledger).toContainEqual(expect.objectContaining({ status: 'pending' }));
  expect(completed.messages_snapshot).toContainEqual({ role: 'user', content: 'Investigate' });
  expect(completed.step).toBeGreaterThan(intent.step);
  expect(completed.guard_state).toEqual(guard_state);
  expect(completed.token_usage).toEqual({ input: null, output: null });
  expect({ status: run.status, ledger: completed.tool_ledger }).toMatchObject({ status: 'running', ledger: expect.arrayContaining([{ name: 'dispatch', command_ref: 'non-git-run', status: 'acked', side_effect: true }]) });
  expect(await reopened.resumeFromLatest(owner, run.ref)).toMatchObject({ next_step: completed.step + 1 });
  const step = completed.step + 1;
  const snap = { ...completed, step, scratchpad: 'A', tool_ledger: [{ status: 'pending', effect_ref: 'effect-1' }, { status: 'pending', side_effect: false }] };
  const responses = await Promise.all(['A', 'B'].map(scratchpad => post(path + '/checkpoints', { ...snap, scratchpad })));
  expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
  expect(await responses.find(r => r.status === 409)!.json()).toMatchObject({ error: { code: 'checkpoint_conflict' } });
  const { checkpoint } = await responses.find(r => r.status === 201)!.json();
  const ref = checkpoint.checkpoint_ref;
  for (const route of ['/resume', '/checkpoints/' + encodeURIComponent(ref) + '/resume']) {
    const response = await post(path + route);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reconcile_required: true, next_step: null, checkpoint: { tool_ledger: [{ status: 'unknown' }, { status: 'pending' }] } });
  }
  expect((await post(path + '/checkpoints', { ...snap, step: step + 1, tool_ledger: [] })).status).toBe(409);
  expect((await reopened.get(owner, run.ref, ref))?.tool_ledger[0].status).toBe('pending');
  const child = await (await post(path + '/fork', { checkpoint_ref: ref })).json();
  const alias = await (await post(path + '/checkpoints/' + encodeURIComponent(ref) + '/fork')).json();
  expect(alias.run_ref).toBe(child.run_ref);
  expect(child).toMatchObject({ next_step: null, checkpoint: { step: 0, forked_from: { run_ref: run.ref, checkpoint_ref: ref } } });
  expect(await reopened.resumeFromLatest(owner, child.run_ref)).toMatchObject({ next_step: null, reconcile_required: true });
  expect((await post(path + '/checkpoints', snap, undefined, 'other')).status).toBe(404);
  expect(run.worktree_ref).toBeUndefined();
  expect(control.store.worktrees.size).toBe(0);
  expect(control.getGoal(owner, goal.ref)?.status).not.toBe('completed');
});

test('a concurrent duplicate may not start an already-reserved external turn', async () => {
  const left = new RunCheckpointStore(opened.db), right = new RunCheckpointStore(opened.db);
  const intent = { owner_ref: owner, run_ref: 'crash', step: 1, messages_snapshot: [], tool_ledger: [{ status: 'pending', command_ref: 'cmd' }], scratchpad: null, token_usage: {} };
  const claims = await Promise.allSettled([left.reserveTurn(intent), right.reserveTurn(intent)]);
  expect(claims.filter(item => item.status === 'fulfilled')).toHaveLength(1);
  expect(claims.find(item => item.status === 'rejected')).toMatchObject({ reason: { status: 409, code: 'reconcile_required' } });
  expect(await right.resumeFromLatest(owner, 'crash')).toMatchObject({ next_step: null });
  await left.settleCommand(owner, 'crash', 'other', 'unrelated', 'acked');
  expect(await right.resumeFromLatest(owner, 'crash')).toMatchObject({ next_step: null });
  await left.settleCommand(owner, 'crash', 'cmd', 'verified', 'acked');
  expect(await right.resumeFromLatest(owner, 'crash')).toMatchObject({ next_step: 3, checkpoint: { tool_ledger: [{ status: 'acked', evidence_ref: 'verified' }] } });
});

test('durable receipt collision rolls back run CAS and preserves the first receipt', async () => {
  const gate = new ReceiptGate({ ...ports, leases: ports.worktrees, executionLeases: leases });
  const issue = async (ref: string) => {
    const identity = await running(ref);
    await leases.put({ lease_ref: ref, owner_ref: owner, lease_kind: 'control_plane_memory', lease_status: 'active',
      active_writer_run_ref: ref, revision: 0, verification_strategy: 'structured_output_schema', output_schema: { type: 'integer' } });
    return gate.verify({ ...identity, lease_ref: ref, verification_strategy: 'structured_output_schema', output: 7,
      claim: { ...identity, receipt_ref: 'receipt-once' } });
  };
  const first = await issue('first');
  await expect(issue('second')).rejects.toMatchObject({ code: 'revision_conflict' });
  expect(await ports.receipts.read('receipt-once', owner)).toEqual(first.receipt!);
  expect(await ports.runs.read('second', owner)).toMatchObject({ revision: 2, status: 'running' });
});

test('HARD_STOP takes precedence over allowed actions and replay cannot cross approval gates', async () => {
  const calls: string[] = [];
  const approvals = new ApprovalGate(proactive, { resume: () => { calls.push('resume'); }, stop: () => { calls.push('stop'); } });
  const safe = await approvals.open(draft('allowed'));
  const decision = { checkpointId: safe.checkpointId, resolutionId: 'only-once', action: 'approve' as const };
  const first = approvals.resolve(decision);
  await expect(approvals.resolve(decision)).rejects.toMatchObject({ code: 'reconcile_required' });
  const a = await first;
  const b = await approvals.resolve(decision);
  expect(a).toEqual(b);
  const blocked = await approvals.open({ ...draft('blocked'), kind: 'untrusted_instruction_detected', allowedActions: ['reject'] });
  await expect(approvals.resolve({ ...decision, checkpointId: blocked.checkpointId })).rejects.toMatchObject({ status: 409, code: 'HARD_STOP' });
  expect(calls).toEqual(['resume']);
});

test('Herdr requires both persisted identities, a fresh connected terminal and its matching completed transcript', async () => {
  const identity = await running('herdr');
  const machine = { owner, link: { state: 'connected' }, observability: 'connected', liveTerminals: new Set(['t1']) };
  const thread = { terminal_id: 't1', thread_ref: 'thr_m_t1', observability: 'connected', raw_status: 'done', revision: 4 };
  const items: TranscriptItem[] = [{ kind: 'user', id: 'u', seq: 10, timestamp: new Date().toISOString(), text: 'bound task' },
    { kind: 'assistant', id: 'a', seq: 11, text: 'finished' }];
  const hub = { testRt: () => machine, refreshAgents: async () => {}, threadList: () => [thread], readTranscript: async () => ({ cursor: 20, items }) };
  const adapter = new HerdrReconcilePort({ db: opened.db, hub: () => hub as unknown as FleetHub });
  await opened.db.insert(assistantHerdrBindings).values({ ownerRef: owner, terminalId: 't1', labels: {} });
  expect(await adapter.dispatchCommand(owner, 'herdr', 'legacy')).toEqual({ command: identity.command_ref, payloadDigest: identity.payload_digest });
  await adapter.bind(owner, 'herdr', identity.command_ref, 'm', 't1', 'bound task', new Date(0));
  const input = { ...identity, revision: 3, opaque_refs: [] };
  for (const patch of [{ owner_ref: 'other' }, { command_ref: 'other' }, { run_ref: 'other' }]) expect((await adapter.inspect({ ...input, ...patch })).outcome).toBe('insufficient');
  machine.link.state = 'disconnected';
  expect((await adapter.inspect(input)).outcome).toBe('insufficient');
  machine.link.state = 'connected';
  machine.observability = 'observability_disconnected';
  expect((await adapter.inspect(input)).outcome).toBe('insufficient');
  machine.observability = 'connected';
  items[0].text = 'unrelated';
  expect((await adapter.inspect(input)).outcome).toBe('insufficient');
  items[0].text = 'bound task';
  items[1].seq = 14;
  expect((await adapter.inspect(input)).outcome).toBe('insufficient');
  items[1].seq = 11;
  await ports.runs.transition({ ...identity, expected_revision: 2, event: { event_ref: 'lost', to: 'unknown' } });
  const gate = new ReceiptGate({ ...ports, leases: ports.worktrees, reconcile: adapter });
  const settled = await gate.reconcile(owner, identity.run_ref);
  expect(settled).toMatchObject({ outcome: 'effect_confirmed', run: { revision: 5, status: 'succeeded' }, evidence: { command_ref: identity.command_ref, opaque_refs: ['thr_m_t1', 'a'] } });
  expect(await ports.evidence.read(identity.run_ref, owner)).toContainEqual(settled.evidence);
});
