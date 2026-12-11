/**
 * 执行脊柱端到端证据：本地 fake upstream（不发生付费调用）驱动一次 brief：
 * submit → 派发审批 → 网关 launch + 一次模型调用 → 执行器事件 → 回执 → 合并审批。
 * 用法：bun scripts/e2e-execution-spine.ts <evidence-dir>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapCodexMessage } from '../src/runtime/event-map.js';
import { computeUsageBoard } from '../src/stats/rollup.js';
import { approveDispatch, briefControlPlane, briefMarkdown, finishRun, GOAL, OWNER } from '../tests/brief-fixture.js';
import { chat, FAKE_UPSTREAM_KEY, startFakeUpstream, UPSTREAM } from '../tests/gateway-fixture.js';

const out = process.argv[2];
if (!out) throw new Error('usage: bun scripts/e2e-execution-spine.ts <evidence-dir>');
mkdirSync(out, { recursive: true });

const git = (cwd: string, args: string[]) => {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return new TextDecoder().decode(r.stdout).trim();
};
const steps: Array<{ step: string; ok: boolean; detail?: unknown }> = [];
const step = (name: string, ok: boolean, detail?: unknown) => {
  steps.push({ step: name, ok, ...(detail === undefined ? {} : { detail }) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) throw new Error(`step failed: ${name}`);
};

const { cp, repo, dispose } = briefControlPlane();
const upstream = startFakeUpstream();
const secrets: string[] = [FAKE_UPSTREAM_KEY];
try {
  cp.gateway.useTransport(upstream.transport);
  cp.gateway.start();
  cp.gateway.configureRoute({
    route_ref: 'route_default', upstream_base_url: UPSTREAM, wires: ['openai-chat'], models: ['deepseek-chat'],
    price: { input_per_mtok_minor: 100_000, output_per_mtok_minor: 200_000 }, currency: 'CNY',
  });
  cp.gateway.bindCredential('route_default', cp.gateway.credentials.put(FAKE_UPSTREAM_KEY));

  // 1. submit + 派发审批 → lease worktree
  const submitted = cp.submitBrief(OWNER, { markdown: briefMarkdown(), goal_ref: GOAL });
  step('brief.submitted', submitted.state === 'awaiting_dispatch' || Boolean(submitted.dispatch), { brief_ref: submitted.brief_ref, state: submitted.state });
  const brief = await approveDispatch(cp, submitted.brief_ref);
  const runRef = brief.run_ref!;
  const lease = cp.store.worktrees.get(brief.worktree_ref!)!;
  const botRef = cp.store.runs.get(runRef)!.bot_ref!;
  step('brief.dispatched', Boolean(runRef && lease.local_dir), { run_ref: runRef, worktree_ref: brief.worktree_ref, state: brief.state });

  // 2. 网关 launch + 一次经 fake upstream 的模型调用
  const t = cp.gateway.launch(OWNER, { run_ref: runRef, bot_ref: botRef, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
  secrets.push(t.token);
  const res = await chat(t.base_url, t.token);
  step('gateway.model_call', res.status === 200 && upstream.seen.length === 1, { status: res.status, upstream_requests: upstream.seen.length, upstream_saw_gateway_token: upstream.seen.some((s) => JSON.stringify(s.headers).includes(t.token)) });

  // 3. 执行器原生事件（Codex app-server fixture）→ run_event.v1
  const fixture = readFileSync(join(import.meta.dir, '../tests/fixtures/runtime-event-map/codex.jsonl'), 'utf8').split('\n').filter(Boolean);
  let ordinal = 0;
  for (const line of fixture) for (const ev of mapCodexMessage(JSON.parse(line), { run_id: runRef, worktree_path: lease.local_dir })) cp.runEvents.record(OWNER, ev, ordinal++);

  // 4. 工作区提交 + Run 完成 → 回执
  writeFileSync(join(lease.local_dir!, 'retry.ts'), 'export const RETRIES = 3;\n');
  git(lease.local_dir!, ['add', 'retry.ts']);
  git(lease.local_dir!, ['commit', '-m', 'add retry']);
  finishRun(cp, runRef, 'completed');
  await cp.briefs.settle();
  const accepted = cp.getBrief(OWNER, brief.brief_ref);
  const receipt = accepted.receipts[0];
  step('brief.receipt', accepted.state === 'accepted' && Boolean(receipt?.all_green), { state: accepted.state, receipt });
  step('gateway.tokens_revoked_on_terminal', !cp.gateway.hasLiveTokens(runRef));

  // 5. 合并审批（Tier 2，digest + revision）
  const req = cp.requestBriefMerge(OWNER, brief.brief_ref);
  cp.decideApproval(OWNER, req.merge!.approval_ref, 'approved', undefined, { expected_digest: req.merge!.payload_digest, expected_revision: req.merge!.intent_revision });
  const merged = cp.getBrief(OWNER, brief.brief_ref);
  const parents = git(repo.repoRoot, ['rev-list', '--parents', '-n', '1', 'develop']).split(' ');
  step('brief.merged', merged.state === 'merged' && parents.length === 3, { state: merged.state, merge: merged.merge, base_parents: parents.length });

  const events = cp.runEvents.list(OWNER, new Set([runRef]));
  const kinds = [...new Set(events.map((e) => e.kind))].sort();
  step('run_events.spine', ['command.exec', 'file.changed', 'turn.finished', 'usage.reported'].every((k) => kinds.includes(k)), { count: events.length, kinds });
  const board = computeUsageBoard(cp, OWNER, '7d');
  step('usage_board.row', board.rows.some((r) => r.bot_ref === botRef && r.tokens.input > 0), board);

  const files: Record<string, unknown> = {
    'summary.json': { schema: 'lares.e2e.execution_spine.v1', at: new Date().toISOString(), paid_model_calls: 0, upstream: 'local fake (127.0.0.1)', steps },
    'run-events.json': events,
    'receipt.json': receipt,
    'brief-final.json': merged,
    'usage-board.json': board,
    'audit-events.json': cp.store.events.filter((e) => /^(gateway|brief|approval)\./.test(e.event_type)).map((e) => ({ event_type: e.event_type, occurred_at: e.occurred_at, aggregate_ref: e.aggregate_ref })),
  };
  for (const [name, body] of Object.entries(files)) {
    const text = JSON.stringify(body, null, 2);
    if (secrets.some((s) => text.includes(s))) throw new Error(`secret leaked into ${name}`);
    writeFileSync(join(out, name), text + '\n');
  }
  console.log(`evidence → ${out} (${Object.keys(files).length} files, secret scan clean)`);
} finally {
  upstream.stop();
  dispose();
}
