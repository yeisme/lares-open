import { describe, expect, test } from 'bun:test';
import {
  BYOA_ADAPTER_KINDS,
  ByoaAdapterListSchema,
  ByoaProbeResultSchema,
  BotPerformanceProjectionSchema,
  CandidateListSchema,
  CandidateViewSchema,
  ChiefOfStaffPlanDraftSchema,
  OrgChartViewSchema,
  RoleTemplateListSchema,
  RoleTemplateSchema,
  TrialReceiptSchema,
} from '../../packages/contracts/src/hiring.js';
import { ControlPlaneApiError } from '../src/errors.js';
import {
  BUILTIN_ROLE_TEMPLATES,
  ByoaAdapterRegistry,
  createHiringOrgContext,
  dispatchHiringRoutes,
  getRoleTemplate,
  listRoleTemplates,
  type ByoaBudgetAlert,
} from '../src/hiring/index.js';

function expectApiError(fn: () => unknown, status: number, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ControlPlaneApiError);
  const apiErr = caught as ControlPlaneApiError;
  expect(apiErr.status).toBe(status);
  expect(apiErr.code).toBe(code);
}

async function expectAsyncApiError(fn: () => Promise<unknown>, status: number, code: string): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ControlPlaneApiError);
  const apiErr = caught as ControlPlaneApiError;
  expect(apiErr.status).toBe(status);
  expect(apiErr.code).toBe(code);
}

describe('P1: Built-in One-Person Company role templates', () => {
  test('provides all 8 required role templates validated against RoleTemplateSchema', () => {
    expect(BUILTIN_ROLE_TEMPLATES).toHaveLength(8);
    const names = BUILTIN_ROLE_TEMPLATES.map((t) => t.display_name);
    expect(names).toEqual([
      'Chief of Staff',
      'Full-Stack Engineer',
      'Research Analyst',
      'Content Editor',
      'QA Verifier',
      'Personal Asset Steward',
      'Ops On-Call',
      'Daily Brief Curator',
    ]);
    for (const tpl of BUILTIN_ROLE_TEMPLATES) {
      expect(() => RoleTemplateSchema.parse(tpl)).not.toThrow();
      expect(tpl.source).toBe('builtin');
      expect(tpl.job_description.length).toBeGreaterThan(20);
    }

    const list = RoleTemplateListSchema.parse(listRoleTemplates());
    expect(list.total).toBe(8);
    expect(list.items).toHaveLength(8);
    expect(listRoleTemplates({ tag: 'qa' }).total).toBe(1);
    expect(getRoleTemplate('role_chief_of_staff')?.display_name).toBe('Chief of Staff');
  });
});

describe('P1: HiringService lifecycle, idempotency, isolation, trial sandbox, atomic hire & archive', () => {
  test('idempotent candidate creation (200 replay, 409 conflict) and cross-owner 404 isolation', () => {
    const ctx = createHiringOrgContext();
    const payload = {
      role_id: 'role_fullstack_engineer',
      display_name: 'Eng Candidate A',
      job_description: 'Build reliable TypeScript services',
      runtime_adapter_ref: 'byoa_codex',
      proposed_budget: { runs_per_day: 20, max_cost_usd: 10, warn_ratio: 0.8 },
    };

    expectApiError(() => ctx.hiring.createCandidate('owner_a', payload, undefined), 400, 'idempotency_key_required');

    const first = ctx.hiring.createCandidate('owner_a', payload, 'idem-key-1');
    expect(first.replayed).toBe(false);
    expect(first.candidate.status).toBe('candidate');

    const replay = ctx.hiring.createCandidate('owner_a', payload, 'idem-key-1');
    expect(replay.replayed).toBe(true);
    expect(replay.candidate.candidate_ref).toBe(first.candidate.candidate_ref);
    expect(ctx.hiring.listCandidates('owner_a').total).toBe(1);

    // Same key, different payload -> 409 idempotency_conflict
    expectApiError(
      () =>
        ctx.hiring.createCandidate(
          'owner_a',
          { ...payload, display_name: 'Eng Candidate Modified' },
          'idem-key-1',
        ),
      409,
      'idempotency_conflict',
    );

    // Cross-owner isolation -> 404 without leaking existence
    expectApiError(() => ctx.hiring.getCandidate('owner_b', first.candidate.candidate_ref), 404, 'not_found');
    expectApiError(() => ctx.hiring.rejectCandidate('owner_b', first.candidate.candidate_ref), 404, 'not_found');
    expect(ctx.hiring.listCandidates('owner_b').total).toBe(0);
  });

  test('trial run blocks external writes into risk_flags and maps unknown executor state to reconcile_required without auto-retry', async () => {
    let calls = 0;
    const ctx = createHiringOrgContext({
      hiring: {
        trialExecutor: (execCtx) => {
          calls += 1;
          expect(execCtx.sandbox_policy.allow_external_writes).toBe(false);
          if (execCtx.request.prompt.includes('EXT_WRITE')) {
            return {
              executor_state: 'completed',
              output_summary: 'Attempted external POST',
              duration_ms: 88,
              tokens_known: 500,
              attempted_external_write: true,
            };
          }
          if (execCtx.request.prompt.includes('DISCONNECT')) {
            return {
              executor_state: 'unknown',
              output_summary: 'Executor lost heartbeat',
              duration_ms: 4200,
              unknown_calls: 1,
            };
          }
          return {
            executor_state: 'completed',
            output_summary: 'Clean readonly deliverable',
            duration_ms: 210,
            tokens_known: 1200,
            estimated_usd: 0.01,
          };
        },
      },
    });

    const { candidate } = ctx.hiring.createCandidate(
      'owner_a',
      {
        role_id: 'role_qa_verifier',
        display_name: 'QA Candidate',
        job_description: 'Run verification suites',
      },
      'idem-trial-1',
    );

    // 1. External write attempt -> blocked + risk_flags, candidate -> trial_failed
    const blocked = await ctx.hiring.runTrial('owner_a', candidate.candidate_ref, {
      prompt: 'Run EXT_WRITE to push tags',
    });
    expect(blocked.receipt.status).toBe('blocked');
    expect(blocked.receipt.risk_flags).toContain('external_write_blocked');
    expect(blocked.receipt.risk_flags).toContain('proactive_hard_stop');
    expect(blocked.candidate.status).toBe('trial_failed');
    expect(TrialReceiptSchema.parse(blocked.receipt).candidate_ref).toBe(candidate.candidate_ref);

    // Cannot hire a failed candidate
    expectApiError(() => ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, {}), 409, 'invalid_candidate_state');

    // 2. Unknown executor state -> reconcile_required, strictly NO auto-retry (only 1 call)
    const callsBeforeDisconnect = calls;
    const unknownRes = await ctx.hiring.runTrial('owner_a', candidate.candidate_ref, {
      prompt: 'Trigger DISCONNECT mid-run',
    });
    expect(calls - callsBeforeDisconnect).toBe(1);
    expect(unknownRes.receipt.status).toBe('reconcile_required');
    expect(unknownRes.receipt.risk_flags).toContain('reconcile_required');
    expect(unknownRes.candidate.status).toBe('trial_failed');

    // 3. Passing trial -> trial_passed -> hireable
    const passed = await ctx.hiring.runTrial('owner_a', candidate.candidate_ref, {
      prompt: 'Analyze codebase readonly',
    });
    expect(passed.receipt.status).toBe('passed');
    expect(passed.candidate.status).toBe('trial_passed');
    expect(ctx.hiring.getCandidateTrialReceipts('owner_a', candidate.candidate_ref).total).toBe(3);
  });

  test('atomic hire validates budget & reporting line, rejects double-hire, and archive pauses routines while retaining artifacts', async () => {
    let failNextHook = false;
    const pausedRoutineBots: string[] = [];
    const ctx = createHiringOrgContext({
      hiring: {
        ownerBudgetCeiling: { runs_per_day: 100, max_cost_usd: 50 },
        onBotHired: () => {
          if (failNextHook) throw new Error('Simulated downstream persistence failure');
        },
        onPauseBotRoutines: (_owner, botRef) => {
          pausedRoutineBots.push(botRef);
        },
      },
    });

    const { candidate } = ctx.hiring.createCandidate(
      'owner_a',
      {
        role_id: 'role_ops_oncall',
        display_name: 'Ops Bot',
        job_description: 'Monitor queues and reconcile unknown runs',
      },
      'idem-hire-1',
    );

    // Cannot hire before trial passes
    expectApiError(() => ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, {}), 409, 'invalid_candidate_state');

    await ctx.hiring.runTrial('owner_a', candidate.candidate_ref, { prompt: 'Check queue health readonly' });

    // Negative budget rejected without creating employee or budget
    expectApiError(
      () => ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, { budget: { runs_per_day: -5 } }),
      400,
      'budget_limit_invalid',
    );
    expect(ctx.store.employees.size).toBe(0);
    expect(ctx.store.budgets.size).toBe(0);

    // Exceeding owner ceiling rejected
    expectApiError(
      () => ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, { budget: { max_cost_usd: 999 } }),
      400,
      'budget_limit_invalid',
    );
    expect(ctx.store.employees.size).toBe(0);

    // Atomic rollback when downstream hook throws
    failNextHook = true;
    expect(() =>
      ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, {
        manager_bot_ref: null,
        budget: { runs_per_day: 25, max_cost_usd: 10, warn_ratio: 0.8 },
      }),
    ).toThrow('Simulated downstream persistence failure');
    expect(ctx.store.employees.size).toBe(0);
    expect(ctx.store.budgets.size).toBe(0);
    expect(ctx.hiring.getCandidate('owner_a', candidate.candidate_ref).status).toBe('trial_passed');

    // Successful atomic hire
    failNextHook = false;
    const hired = ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, {
      manager_bot_ref: null,
      budget: { runs_per_day: 25, max_cost_usd: 10, warn_ratio: 0.8 },
    });
    expect(hired.candidate.status).toBe('hired');
    expect(hired.employee.employee_status).toBe('active');
    expect(hired.employee.manager_bot_ref).toBeNull();
    expect(ctx.store.budgets.get(hired.employee.bot_ref)?.runs_per_day).toBe(25);

    // Cannot hire twice
    expectApiError(() => ctx.hiring.hireCandidate('owner_a', candidate.candidate_ref, {}), 409, 'candidate_already_hired');
    // Cannot reject hired candidate
    expectApiError(() => ctx.hiring.rejectCandidate('owner_a', candidate.candidate_ref), 409, 'invalid_candidate_state');

    // Attach an active routine and historical artifact to this employee
    const botRef = hired.employee.bot_ref;
    ctx.store.routines.set('rt_ops_1', {
      routine_ref: 'rt_ops_1',
      owner_ref: 'owner_a',
      target_kind: 'bot',
      target_ref: botRef,
      display_name: 'Hourly Health Check',
      prompt: 'Check health',
      schedule_hint: '0 * * * *',
      state: 'active',
      created_at: new Date().toISOString(),
    });
    ctx.store.artifacts.set(botRef, [
      {
        artifact_ref: 'art_1',
        owner_ref: 'owner_a',
        bot_ref: botRef,
        title: 'Incident Postmortem',
        summary: 'Root cause summary',
        created_at: new Date().toISOString(),
      },
    ]);

    // Pause -> Resume -> Archive
    expect(ctx.hiring.updateEmployeeStatus('owner_a', botRef, { status: 'paused' }).employee_status).toBe('paused');
    expect(ctx.hiring.updateEmployeeStatus('owner_a', botRef, { status: 'active' }).employee_status).toBe('active');
    expect(ctx.hiring.updateEmployeeStatus('owner_a', botRef, { status: 'archived', reason: 'Project completed' }).employee_status).toBe('archived');

    // Archived is terminal
    expectApiError(() => ctx.hiring.updateEmployeeStatus('owner_a', botRef, { status: 'active' }), 409, 'invalid_candidate_state');

    // Associated routines paused, historical artifacts & trial receipts retained for read-only inspection
    expect(ctx.store.routines.get('rt_ops_1')?.state).toBe('paused');
    expect(pausedRoutineBots).toEqual([botRef]);
    expect(ctx.hiring.getEmployeeArtifacts('owner_a', botRef).total).toBe(1);
    expect(ctx.hiring.getCandidateTrialReceipts('owner_a', candidate.candidate_ref).total).toBe(1);
  });
});

describe('P2: OrgGovernanceService 3-state reporting, cycle detection, dirty-cycle chart cut, performance ROI & Chief of Staff plan', () => {
  async function hireEmployee(
    ctx: ReturnType<typeof createHiringOrgContext>,
    owner: string,
    name: string,
    roleId: string,
    managerBotRef?: string | null,
  ) {
    const { candidate } = ctx.hiring.createCandidate(
      owner,
      { role_id: roleId, display_name: name, job_description: `JD for ${name}` },
      `idem-${owner}-${name}-${Math.random()}`,
    );
    await ctx.hiring.runTrial(owner, candidate.candidate_ref, { prompt: 'Readonly trial' });
    const req: Record<string, unknown> = { budget: { runs_per_day: 10, max_cost_usd: 10, warn_ratio: 0.8 } };
    if (managerBotRef !== undefined) req.manager_bot_ref = managerBotRef;
    return ctx.hiring.hireCandidate(owner, candidate.candidate_ref, req).employee;
  }

  test('enforces strict 3-state manager_bot_ref and rejects cycles with 422 org_cycle_detected', async () => {
    const ctx = createHiringOrgContext();
    const empA = await hireEmployee(ctx, 'owner_a', 'Alice', 'role_chief_of_staff', null);
    const empB = await hireEmployee(ctx, 'owner_a', 'Bob', 'role_fullstack_engineer', empA.bot_ref);
    const empC = await hireEmployee(ctx, 'owner_a', 'Carol', 'role_qa_verifier');

    // 3 states preserved
    expect(empA.manager_bot_ref).toBeNull();
    expect(empB.manager_bot_ref).toBe(empA.bot_ref);
    expect(empC.manager_bot_ref).toBeUndefined();

    // Empty / whitespace string rejected
    expectApiError(() => ctx.org.updateReporting('owner_a', empC.bot_ref, { manager_bot_ref: '' }), 400, 'invalid_manager_ref');
    expectApiError(() => ctx.org.updateReporting('owner_a', empC.bot_ref, { manager_bot_ref: '   ' }), 400, 'invalid_manager_ref');

    // Self-loop rejected with 422 org_cycle_detected
    expectApiError(
      () => ctx.org.updateReporting('owner_a', empA.bot_ref, { manager_bot_ref: empA.bot_ref }),
      422,
      'org_cycle_detected',
    );

    // Direct 2-node cycle A -> B (when B -> A) rejected, preserving original reporting
    expectApiError(
      () => ctx.org.updateReporting('owner_a', empA.bot_ref, { manager_bot_ref: empB.bot_ref }),
      422,
      'org_cycle_detected',
    );
    expect(ctx.store.employees.get(empA.bot_ref)?.manager_bot_ref).toBeNull();

    // 3-node cycle: set C -> B, then attempt A -> C -> rejected with 422 org_cycle_detected
    ctx.org.updateReporting('owner_a', empC.bot_ref, { manager_bot_ref: empB.bot_ref });
    expectApiError(
      () => ctx.org.updateReporting('owner_a', empA.bot_ref, { manager_bot_ref: empC.bot_ref }),
      422,
      'org_cycle_detected',
    );

    // Clean chart projection
    const chart = ctx.org.getOrgChart('owner_a');
    expect(chart.has_cycles).toBe(false);
    expect(chart.total).toBe(3);
    expect(chart.roots).toHaveLength(1);
    expect(chart.roots[0]!.bot_ref).toBe(empA.bot_ref);
    expect(chart.roots[0]!.direct_reports[0]!.bot_ref).toBe(empB.bot_ref);
    expect(chart.roots[0]!.direct_reports[0]!.direct_reports[0]!.bot_ref).toBe(empC.bot_ref);
  });

  test('getOrgChart cuts corrupted historical cycles and attaches org_cycle diagnostic without recursing infinitely', async () => {
    const ctx = createHiringOrgContext();
    const empA = await hireEmployee(ctx, 'owner_a', 'NodeA', 'role_chief_of_staff', null);
    const empB = await hireEmployee(ctx, 'owner_a', 'NodeB', 'role_fullstack_engineer', empA.bot_ref);

    // Inject corrupted historical cycle directly in store: A -> B and B -> A
    ctx.store.employees.get(empA.bot_ref)!.manager_bot_ref = empB.bot_ref;

    const chart = OrgChartViewSchema.parse(ctx.org.getOrgChart('owner_a'));
    expect(chart.has_cycles).toBe(true);
    expect(chart.total).toBe(2);

    const flatten = (nodes: typeof chart.roots): typeof chart.roots =>
      nodes.flatMap((n) => [n, ...flatten(n.direct_reports)]);
    const allNodes = flatten(chart.roots);
    expect(allNodes).toHaveLength(2);
    const flagged = allNodes.filter((n) => n.org_cycle === true);
    expect(flagged.length).toBeGreaterThanOrEqual(1);
    expect(flagged[0]!.cycle_truncated_manager_ref).toBeTruthy();
  });

  test('getBotPerformance strictly separates verified_completions (with CompletionEvidence) from session_ended_only', async () => {
    const now = new Date('2026-11-27T12:00:00Z');
    const ctx = createHiringOrgContext({ org: { now: () => now }, hiring: { now: () => now } });
    const emp = await hireEmployee(ctx, 'owner_a', 'Worker', 'role_fullstack_engineer', null);

    // 5 runs: 2 with verified CompletionEvidence, 3 session_ended only
    ctx.store.runMetrics.push(
      {
        run_ref: 'r1',
        owner_ref: 'owner_a',
        bot_ref: emp.bot_ref,
        status: 'completed',
        completion_evidence: { evidence_ref: 'ev_1', verified: true },
        duration_ms: 1000,
        tokens_known: 2000,
        cost_usd: 0.5,
        recorded_at: '2026-11-26T10:00:00Z',
      },
      {
        run_ref: 'r2',
        owner_ref: 'owner_a',
        bot_ref: emp.bot_ref,
        status: 'completed',
        completion_evidence: { evidence_ref: 'ev_2', verified: true },
        duration_ms: 2000,
        tokens_known: 3000,
        cost_usd: 0.5,
        recorded_at: '2026-11-26T12:00:00Z',
      },
      {
        run_ref: 'r3',
        owner_ref: 'owner_a',
        bot_ref: emp.bot_ref,
        status: 'session_ended',
        duration_ms: 3000,
        tokens_known: 1000,
        recorded_at: '2026-11-26T14:00:00Z',
      },
      {
        run_ref: 'r4',
        owner_ref: 'owner_a',
        bot_ref: emp.bot_ref,
        status: 'session_ended',
        duration_ms: 4000,
        unknown_token_call: true,
        recorded_at: '2026-11-26T16:00:00Z',
      },
      {
        run_ref: 'r5',
        owner_ref: 'owner_a',
        bot_ref: emp.bot_ref,
        status: 'completed',
        // No completion_evidence -> MUST NOT count toward verified_completions
        duration_ms: 5000,
        approval_rejected: true,
        recorded_at: '2026-11-26T18:00:00Z',
      },
    );

    const perf = BotPerformanceProjectionSchema.parse(ctx.org.getBotPerformance('owner_a', emp.bot_ref));
    expect(perf.total_runs).toBe(5);
    expect(perf.verified_completions).toBe(2);
    expect(perf.session_ended_only).toBe(3);
    expect(perf.failed_runs).toBe(0);
    expect(perf.unknown_runs).toBe(0);
    expect(perf.approval_rejections).toBe(1);
    expect(perf.avg_duration_ms).toBe(3000);
    expect(perf.tokens_known).toBe(6000);
    expect(perf.unknown_token_calls).toBe(1);
    expect(perf.budget_utilization_ratio).toBe(0.5);
  });

  test('Chief of Staff plan generates Board-approval-required draft with zero side effects until approved with matching digest', async () => {
    const materializedRoutines: string[] = [];
    const ctx = createHiringOrgContext({
      org: {
        onMaterializeRoutine: (_owner, routine) => {
          materializedRoutines.push(routine.routine_ref);
        },
      },
    });
    await hireEmployee(ctx, 'owner_a', 'Chief', 'role_chief_of_staff', null);

    const draft = ChiefOfStaffPlanDraftSchema.parse(
      ctx.org.createChiefOfStaffPlan('owner_a', {
        objective: '每周五汇总发版变更并完成质量验收清单',
        max_budget: { runs_per_day: 8, max_cost_usd: 5, warn_ratio: 0.8 },
      }),
    );

    expect(draft.status).toBe('pending_board_approval');
    expect(draft.requires_board_approval).toBe(true);
    expect(draft.approval_digest.startsWith('sha256:')).toBe(true);
    expect(draft.proposed_routines.length).toBeGreaterThan(0);
    expect(draft.proposed_playbooks.length).toBeGreaterThan(0);

    // Zero side effects before approval
    expect(ctx.store.routines.size).toBe(0);
    expect(ctx.store.playbooks.size).toBe(0);
    expect(materializedRoutines).toHaveLength(0);

    // Missing digest -> 400 approval_required
    expectApiError(() => ctx.org.approveChiefOfStaffPlan('owner_a', draft.plan_ref, undefined), 400, 'approval_required');
    // Wrong digest -> 409 approval_digest_mismatch, still zero side effects
    expectApiError(
      () => ctx.org.approveChiefOfStaffPlan('owner_a', draft.plan_ref, 'sha256:wrong'),
      409,
      'approval_digest_mismatch',
    );
    expect(ctx.store.routines.size).toBe(0);

    // Matching digest -> atomically materializes routines & playbooks
    const approved = ctx.org.approveChiefOfStaffPlan('owner_a', draft.plan_ref, draft.approval_digest);
    expect(approved.plan.status).toBe('approved');
    expect(approved.created_routines.length).toBe(draft.proposed_routines.length);
    expect(approved.created_playbooks.length).toBe(draft.proposed_playbooks.length);
    expect(ctx.store.routines.size).toBe(draft.proposed_routines.length);
    expect(ctx.store.playbooks.size).toBe(draft.proposed_playbooks.length);
    expect(materializedRoutines).toHaveLength(draft.proposed_routines.length);
  });
});

describe('P3: ByoaAdapterRegistry fail-closed probe, env scrub, budget-100% gate & disconnect -> unknown', () => {
  test('registers all 6 BYOA kinds with env_scrub_enforced=true and fail-closed probe', async () => {
    const registry = new ByoaAdapterRegistry({
      probeFn: (adapter) => {
        if (adapter.kind === 'claude_code') return { status: 'ready', version: '1.2.3', latency_ms: 5 };
        if (adapter.kind === 'custom_stdio') return { status: 'misconfigured', reason: 'Missing command' };
        return { status: 'unreachable', reason: `${adapter.kind} offline` };
      },
    });

    const list = ByoaAdapterListSchema.parse(registry.listAdapters());
    expect(list.total).toBe(6);
    expect(list.items.map((a) => a.kind)).toEqual([...BYOA_ADAPTER_KINDS]);
    for (const adapter of list.items) {
      expect(adapter.env_scrub_enforced).toBe(true);
    }

    const readyProbe = ByoaProbeResultSchema.parse(await registry.probe('byoa_claude_code'));
    expect(readyProbe.status).toBe('ready');

    const unreachableProbe = ByoaProbeResultSchema.parse(await registry.probe('byoa_ollama'));
    expect(unreachableProbe.status).toBe('unreachable');

    const misconfiguredProbe = ByoaProbeResultSchema.parse(await registry.probe('byoa_custom_stdio'));
    expect(misconfiguredProbe.status).toBe('misconfigured');

    // Fail-closed dispatch: unreachable -> 503 adapter_unreachable, misconfigured -> 422 adapter_misconfigured
    await expectAsyncApiError(
      () =>
        registry.dispatch({
          owner_ref: 'owner_a',
          bot_ref: 'bot_1',
          adapter_ref: 'byoa_ollama',
          prompt: 'Hello',
        }),
      503,
      'adapter_unreachable',
    );
    await expectAsyncApiError(
      () =>
        registry.dispatch({
          owner_ref: 'owner_a',
          bot_ref: 'bot_1',
          adapter_ref: 'byoa_custom_stdio',
          prompt: 'Hello',
        }),
      422,
      'adapter_misconfigured',
    );
  });

  test('enforces env scrub, blocks dispatch at 100% budget with alert, and maps disconnect to unknown without auto-retry', async () => {
    const alerts: ByoaBudgetAlert[] = [];
    let execCalls = 0;
    let capturedEnv: Record<string, string> | undefined;

    const registry = new ByoaAdapterRegistry({
      probeFn: () => ({ status: 'ready', latency_ms: 2 }),
      onBudgetAlert: (alert) => alerts.push(alert),
      executorFn: (input) => {
        execCalls += 1;
        capturedEnv = input.scrubbed_env;
        if (input.prompt.includes('DROP_CONN')) {
          return { state: 'heartbeat_timeout', reason: 'No heartbeat for 30s' };
        }
        return { state: 'completed', output_summary: 'OK', tokens_known: 420 };
      },
    });

    await registry.probe('byoa_claude_code');

    // Budget at 100% -> blocked before external process starts + budget inbox alert emitted
    await expectAsyncApiError(
      () =>
        registry.dispatch({
          owner_ref: 'owner_a',
          bot_ref: 'bot_claude',
          adapter_ref: 'byoa_claude_code',
          prompt: 'Do work',
          budget: { utilization_ratio: 1.0 },
        }),
      429,
      'budget_exceeded',
    );
    expect(execCalls).toBe(0);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.kind).toBe('budget');

    // Normal dispatch scrubs sensitive secrets from env
    const ok = await registry.dispatch({
      owner_ref: 'owner_a',
      bot_ref: 'bot_claude',
      adapter_ref: 'byoa_claude_code',
      prompt: 'Normal task',
      budget: { utilization_ratio: 0.4 },
      env: {
        PATH: '/usr/bin',
        HOME: '/tmp/home',
        CLAUDE_CONFIG_DIR: '/tmp/claude',
        OPENAI_API_KEY: 'sk-secret',
        GITHUB_TOKEN: 'ghp-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        DB_PASSWORD: 'pw',
      },
    });
    expect(ok.status).toBe('completed');
    expect(ok.env_scrubbed).toBe(true);
    expect(capturedEnv?.PATH).toBe('/usr/bin');
    expect(capturedEnv?.CLAUDE_CONFIG_DIR).toBe('/tmp/claude');
    expect(capturedEnv?.OPENAI_API_KEY).toBeUndefined();
    expect(capturedEnv?.GITHUB_TOKEN).toBeUndefined();
    expect(capturedEnv?.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(capturedEnv?.DB_PASSWORD).toBeUndefined();

    // Heartbeat timeout / disconnect -> unknown + reconcile_required + reservation_preserved + NO auto-retry
    const beforeDrop = execCalls;
    const dropped = await registry.dispatch({
      owner_ref: 'owner_a',
      bot_ref: 'bot_claude',
      adapter_ref: 'byoa_claude_code',
      prompt: 'DROP_CONN',
      reservation_ref: 'res_keep_me',
    });
    expect(execCalls - beforeDrop).toBe(1);
    expect(dropped.status).toBe('unknown');
    expect(dropped.reconcile_required).toBe(true);
    expect(dropped.reservation_preserved).toBe(true);
    expect(dropped.reservation_ref).toBe('res_keep_me');
    expect(dropped.retry_attempted).toBe(false);
  });
});

describe('HTTP Routes: dispatchHiringRoutes feature gate and full HIRING_API surface', () => {
  const enabledEnv = { LARES_HIRING_ORG_ENABLED: 'true' } as NodeJS.ProcessEnv;
  const disabledEnv = { LARES_HIRING_ORG_ENABLED: 'false' } as NodeJS.ProcessEnv;

  async function callRoute(
    ctx: ReturnType<typeof createHiringOrgContext>,
    method: string,
    path: string,
    opts: { owner?: string; body?: unknown; headers?: Record<string, string>; env?: NodeJS.ProcessEnv } = {},
  ) {
    const url = new URL(`http://127.0.0.1${path}`);
    const request = new Request(url.toString(), {
      method,
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const response = await dispatchHiringRoutes(request, url, opts.owner ?? 'owner_a', ctx, {
      env: opts.env ?? enabledEnv,
    });
    expect(response).toBeDefined();
    return response!;
  }

  test('returns 503 when LARES_HIRING_ORG_ENABLED is false or 0, and enables by default when unset', async () => {
    const ctx = createHiringOrgContext();
    const res1 = await callRoute(ctx, 'GET', '/v1/hiring/roles', { env: disabledEnv });
    expect(res1.status).toBe(503);
    const res2 = await callRoute(ctx, 'GET', '/v1/byoa/adapters', {
      env: { LARES_HIRING_ORG_ENABLED: '0' } as NodeJS.ProcessEnv,
    });
    expect(res2.status).toBe(503);
    const res3 = await callRoute(ctx, 'GET', '/v1/hiring/roles', { env: {} as NodeJS.ProcessEnv });
    expect(res3.status).toBe(200);
  });

  test('serves all HIRING_API endpoints with { items, total } envelopes, owner isolation, and error codes', async () => {
    const ctx = createHiringOrgContext({
      byoa: {
        probeFn: (adapter) =>
          adapter.kind === 'claude_code'
            ? { status: 'ready', version: '1.0.0', latency_ms: 4 }
            : { status: 'unreachable', reason: 'not installed' },
      },
    });

    // 1. GET /v1/hiring/roles
    const rolesRes = await callRoute(ctx, 'GET', '/v1/hiring/roles');
    expect(rolesRes.status).toBe(200);
    const rolesBody = RoleTemplateListSchema.parse(await rolesRes.json());
    expect(rolesBody.total).toBe(8);

    // 2. POST /v1/hiring/candidates (201, 200 replay, 409 conflict)
    const candPayload = {
      role_id: 'role_chief_of_staff',
      display_name: 'Chief A',
      job_description: 'Coordinate One-Person Company operations',
    };
    const createRes = await callRoute(ctx, 'POST', '/v1/hiring/candidates', {
      body: candPayload,
      headers: { 'Idempotency-Key': 'http-idem-1' },
    });
    expect(createRes.status).toBe(201);
    const created = CandidateViewSchema.parse(await createRes.json());

    const replayRes = await callRoute(ctx, 'POST', '/v1/hiring/candidates', {
      body: candPayload,
      headers: { 'Idempotency-Key': 'http-idem-1' },
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get('idempotent-replayed')).toBe('true');

    const conflictRes = await callRoute(ctx, 'POST', '/v1/hiring/candidates', {
      body: { ...candPayload, display_name: 'Different Name' },
      headers: { 'Idempotency-Key': 'http-idem-1' },
    });
    expect(conflictRes.status).toBe(409);

    // 3. GET /v1/hiring/candidates & GET /v1/hiring/candidates/:ref (including cross-owner 404)
    const listRes = await callRoute(ctx, 'GET', '/v1/hiring/candidates');
    expect(CandidateListSchema.parse(await listRes.json()).total).toBe(1);

    const getOwnRes = await callRoute(ctx, 'GET', `/v1/hiring/candidates/${created.candidate_ref}`);
    expect(getOwnRes.status).toBe(200);

    const getCrossOwnerRes = await callRoute(ctx, 'GET', `/v1/hiring/candidates/${created.candidate_ref}`, {
      owner: 'owner_b',
    });
    expect(getCrossOwnerRes.status).toBe(404);

    // 4. POST /v1/hiring/candidates/:ref/trial & /hire
    const trialRes = await callRoute(ctx, 'POST', `/v1/hiring/candidates/${created.candidate_ref}/trial`, {
      body: { prompt: 'Draft readonly roadmap' },
    });
    expect(trialRes.status).toBe(200);
    const trialJson = (await trialRes.json()) as { candidate: { status: string }; receipt: { status: string } };
    expect(trialJson.receipt.status).toBe('passed');
    expect(trialJson.candidate.status).toBe('trial_passed');

    const hireRes = await callRoute(ctx, 'POST', `/v1/hiring/candidates/${created.candidate_ref}/hire`, {
      body: { manager_bot_ref: null, budget: { runs_per_day: 20, max_cost_usd: 10 } },
    });
    expect(hireRes.status).toBe(200);
    const hireJson = (await hireRes.json()) as { employee: { bot_ref: string } };
    const botRef = hireJson.employee.bot_ref;

    // 5. Reject a second candidate via POST /v1/hiring/candidates/:ref/reject
    const cand2Res = await callRoute(ctx, 'POST', '/v1/hiring/candidates', {
      body: { role_id: 'role_content_editor', display_name: 'Editor B', job_description: 'Write docs' },
      headers: { 'Idempotency-Key': 'http-idem-2' },
    });
    const cand2 = CandidateViewSchema.parse(await cand2Res.json());
    const rejectRes = await callRoute(ctx, 'POST', `/v1/hiring/candidates/${cand2.candidate_ref}/reject`);
    expect(rejectRes.status).toBe(200);
    expect(CandidateViewSchema.parse(await rejectRes.json()).status).toBe('rejected');

    // 6. Org Chart, Reporting (including 422 cycle), Performance, Employee Status
    const chartRes = await callRoute(ctx, 'GET', '/v1/org/chart');
    expect(chartRes.status).toBe(200);
    expect(OrgChartViewSchema.parse(await chartRes.json()).total).toBe(1);

    const selfCycleRes = await callRoute(ctx, 'PATCH', `/v1/org/bots/${botRef}/reporting`, {
      body: { manager_bot_ref: botRef },
    });
    expect(selfCycleRes.status).toBe(422);

    const perfRes = await callRoute(ctx, 'GET', `/v1/org/bots/${botRef}/performance`);
    expect(perfRes.status).toBe(200);
    expect(BotPerformanceProjectionSchema.parse(await perfRes.json()).bot_ref).toBe(botRef);

    const statusRes = await callRoute(ctx, 'PATCH', `/v1/org/bots/${botRef}/status`, {
      body: { status: 'paused', reason: 'Maintenance' },
    });
    expect(statusRes.status).toBe(200);

    // 7. Chief of Staff plan & approval
    const planRes = await callRoute(ctx, 'POST', '/v1/org/chief-of-staff/plan', {
      body: { objective: '建立每周自动化回归检查流程' },
    });
    expect(planRes.status).toBe(201);
    const planDraft = ChiefOfStaffPlanDraftSchema.parse(await planRes.json());
    expect(planDraft.requires_board_approval).toBe(true);

    const approveRes = await callRoute(ctx, 'POST', `/v1/org/chief-of-staff/plans/${planDraft.plan_ref}/approve`, {
      body: { approval_digest: planDraft.approval_digest },
    });
    expect(approveRes.status).toBe(200);

    // 8. BYOA adapters list & probe
    const byoaListRes = await callRoute(ctx, 'GET', '/v1/byoa/adapters');
    expect(byoaListRes.status).toBe(200);
    expect(ByoaAdapterListSchema.parse(await byoaListRes.json()).total).toBe(6);

    const probeRes = await callRoute(ctx, 'POST', '/v1/byoa/adapters/byoa_claude_code/probe');
    expect(probeRes.status).toBe(200);
    expect(ByoaProbeResultSchema.parse(await probeRes.json()).status).toBe('ready');
  });
});
