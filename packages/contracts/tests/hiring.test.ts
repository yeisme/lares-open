import { describe, expect, test } from 'bun:test'
import {
  BOT_PERFORMANCE_SCHEMA,
  BYOA_ADAPTER_KINDS,
  BYOA_ADAPTER_SCHEMA,
  BYOA_PROBE_STATUSES,
  BotPerformanceProjectionSchema,
  ByoaAdapterListSchema,
  ByoaAdapterViewSchema,
  ByoaProbeResultSchema,
  CANDIDATE_STATUSES,
  CHIEF_OF_STAFF_PLAN_SCHEMA,
  CandidateCreateInputSchema,
  CandidateListSchema,
  CandidateViewSchema,
  ChiefOfStaffPlanDraftSchema,
  ChiefOfStaffPlanRequestSchema,
  EMPLOYEE_STATUSES,
  EmployeeStatusUpdateSchema,
  HIRING_API,
  HIRING_CANDIDATE_SCHEMA,
  HIRING_CAPABILITY_FLAGS,
  HIRING_ERROR_CODES,
  HIRING_ROLE_TEMPLATE_SCHEMA,
  HireRequestSchema,
  ORG_CHART_SCHEMA,
  OrgChartViewSchema,
  OrgNodeListSchema,
  OrgNodeSchema,
  OrgReportingUpdateSchema,
  ProposedBudgetSchema,
  RoleTemplateListSchema,
  RoleTemplateSchema,
  TRIAL_RECEIPT_SCHEMA,
  TrialReceiptSchema,
  TrialRunRequestSchema,
  isByoaAdapterKind,
  isByoaProbeStatus,
  isCandidateStatus,
  isEmployeeStatus,
  isValidCandidateTransition,
  isValidEmployeeTransition,
  type OrgNode,
} from '../src/hiring'

describe('hiring, org governance & byoa contracts', () => {
  test('constants, capability flags, error codes, and API routes are frozen', () => {
    expect(HIRING_CAPABILITY_FLAGS).toEqual(['hiring_org_v1', 'byoa_adapters_v1'])
    expect(CANDIDATE_STATUSES).toEqual(['candidate', 'trialing', 'trial_passed', 'trial_failed', 'hired', 'rejected'])
    expect(EMPLOYEE_STATUSES).toEqual(['active', 'paused', 'archived'])
    expect(BYOA_ADAPTER_KINDS).toEqual(['claude_code', 'codex', 'openclaw', 'hermes', 'ollama', 'custom_stdio'])
    expect(BYOA_PROBE_STATUSES).toEqual(['ready', 'unreachable', 'misconfigured'])
    expect(HIRING_ERROR_CODES).toContain('org_cycle_detected')
    expect(HIRING_ERROR_CODES).toContain('idempotency_conflict')
    expect(HIRING_ERROR_CODES).toContain('reconcile_required')

    expect(HIRING_API.roles.list).toBe('GET /v1/hiring/roles')
    expect(HIRING_API.candidates.trial).toBe('POST /v1/hiring/candidates/:ref/trial')
    expect(HIRING_API.candidates.hire).toBe('POST /v1/hiring/candidates/:ref/hire')
    expect(HIRING_API.org.chart).toBe('GET /v1/org/chart')
    expect(HIRING_API.org.reporting).toBe('PATCH /v1/org/bots/:ref/reporting')
    expect(HIRING_API.org.performance).toBe('GET /v1/org/bots/:ref/performance')
    expect(HIRING_API.org.chiefOfStaffPlan).toBe('POST /v1/org/chief-of-staff/plan')
    expect(HIRING_API.byoa.list).toBe('GET /v1/byoa/adapters')
    expect(HIRING_API.byoa.probe).toBe('POST /v1/byoa/adapters/:ref/probe')
  })

  test('runtime type guards and lifecycle state transitions', () => {
    expect(isCandidateStatus('trial_passed')).toBe(true)
    expect(isCandidateStatus('archived')).toBe(false)
    expect(isEmployeeStatus('archived')).toBe(true)
    expect(isEmployeeStatus('hired')).toBe(false)
    expect(isByoaAdapterKind('claude_code')).toBe(true)
    expect(isByoaAdapterKind('unknown_runtime')).toBe(false)
    expect(isByoaProbeStatus('misconfigured')).toBe(true)
    expect(isByoaProbeStatus('mock')).toBe(false)

    expect(isValidCandidateTransition('candidate', 'trialing')).toBe(true)
    expect(isValidCandidateTransition('trialing', 'trial_passed')).toBe(true)
    expect(isValidCandidateTransition('trial_passed', 'hired')).toBe(true)
    expect(isValidCandidateTransition('hired', 'hired')).toBe(false)
    expect(isValidCandidateTransition('hired', 'rejected')).toBe(false)
    expect(isValidCandidateTransition('candidate', 'hired')).toBe(false)

    expect(isValidEmployeeTransition('active', 'paused')).toBe(true)
    expect(isValidEmployeeTransition('paused', 'active')).toBe(true)
    expect(isValidEmployeeTransition('active', 'archived')).toBe(true)
    expect(isValidEmployeeTransition('archived', 'active')).toBe(false)
  })

  test('RoleTemplate and CandidateCreateInput validate valid payloads and reject invalid ones', () => {
    const role = RoleTemplateSchema.parse({
      schema: HIRING_ROLE_TEMPLATE_SCHEMA,
      role_id: 'role_frontend_eng',
      display_name: '前端工程师',
      title: 'Frontend Engineer',
      summary: '负责 Web 工作台与组件库迭代',
      job_description: '编写 React 19 + Tailwind v4 组件并补齐测试',
      source: 'builtin',
      recommended_adapter_kind: 'claude_code',
      default_budget: { runs_per_day: 20, tokens_per_day: 200_000, warn_ratio: 0.8 },
      tags: ['web', 'react'],
    })
    expect(role.role_id).toBe('role_frontend_eng')

    const validCandidateInput = CandidateCreateInputSchema.parse({
      role_id: 'role_frontend_eng',
      display_name: 'Alice',
      job_description: '负责 Hiring Studio 前端视图',
      runtime_adapter_ref: 'adapter_claude_code',
      proposed_budget: { runs_per_hour: 5, runs_per_day: 20, max_cost_usd: 10, warn_ratio: 0.8 },
      manager_bot_ref: 'bot_chief',
    })
    expect(validCandidateInput.manager_bot_ref).toBe('bot_chief')

    expect(
      CandidateCreateInputSchema.safeParse({
        role_id: '   ',
        display_name: 'Alice',
        job_description: 'JD',
      }).success,
    ).toBe(false)

    expect(
      CandidateCreateInputSchema.safeParse({
        role_id: 'role_1',
        display_name: 'Alice',
        job_description: 'JD',
        unknown_field: true,
      }).success,
    ).toBe(false)
  })

  test('strict three-state manager_bot_ref: undefined | null | non-empty string, rejecting empty/whitespace string', () => {
    // 1. undefined (unconfigured)
    const unconfigured = OrgReportingUpdateSchema.parse({})
    expect(unconfigured.manager_bot_ref).toBeUndefined()
    expect(OrgReportingUpdateSchema.parse({ manager_bot_ref: undefined }).manager_bot_ref).toBeUndefined()

    // 2. null (explicitly reports directly to human Owner / Board)
    const directToOwner = OrgReportingUpdateSchema.parse({ manager_bot_ref: null })
    expect(directToOwner.manager_bot_ref).toBeNull()

    // 3. non-empty string (reports to another bot)
    const reportsToBot = OrgReportingUpdateSchema.parse({ manager_bot_ref: 'bot_chief_of_staff' })
    expect(reportsToBot.manager_bot_ref).toBe('bot_chief_of_staff')

    // 4. empty string & whitespace-only string MUST be rejected
    expect(OrgReportingUpdateSchema.safeParse({ manager_bot_ref: '' }).success).toBe(false)
    expect(OrgReportingUpdateSchema.safeParse({ manager_bot_ref: '   ' }).success).toBe(false)
    expect(OrgReportingUpdateSchema.safeParse({ manager_bot_ref: 123 }).success).toBe(false)

    // Same three-state enforcement in HireRequest and CandidateCreateInput
    expect(HireRequestSchema.parse({ manager_bot_ref: null }).manager_bot_ref).toBeNull()
    expect(HireRequestSchema.parse({}).manager_bot_ref).toBeUndefined()
    expect(HireRequestSchema.safeParse({ manager_bot_ref: '' }).success).toBe(false)
    expect(
      CandidateCreateInputSchema.safeParse({
        role_id: 'r1',
        display_name: 'Bob',
        job_description: 'JD',
        manager_bot_ref: '',
      }).success,
    ).toBe(false)
  })

  test('negative budget and out-of-range warn_ratio are rejected across schemas', () => {
    expect(ProposedBudgetSchema.safeParse({ runs_per_hour: -1 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ runs_per_day: -5 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ tokens_per_day: -100 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ max_cost_usd: -0.01 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ warn_ratio: 0 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ warn_ratio: -0.5 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ warn_ratio: 1.1 }).success).toBe(false)
    expect(ProposedBudgetSchema.safeParse({ runs_per_hour: 1.5 }).success).toBe(false)

    expect(HireRequestSchema.safeParse({ budget: { runs_per_day: -1 } }).success).toBe(false)
    expect(
      CandidateCreateInputSchema.safeParse({
        role_id: 'r1',
        display_name: 'Bob',
        job_description: 'JD',
        proposed_budget: { max_cost_usd: -5 },
      }).success,
    ).toBe(false)
    expect(TrialRunRequestSchema.safeParse({ prompt: 'test', max_cost_usd: -1 }).success).toBe(false)
    expect(TrialRunRequestSchema.safeParse({ prompt: 'test', timeout_ms: 0 }).success).toBe(false)

    // Zero budget caps are non-negative and allowed by schema
    expect(ProposedBudgetSchema.parse({ runs_per_hour: 0, max_cost_usd: 0, warn_ratio: 1 })).toEqual({
      runs_per_hour: 0,
      max_cost_usd: 0,
      warn_ratio: 1,
    })
  })

  test('TrialRunRequest and TrialReceipt support sandbox defaults, risk_flags, and reconcile_required', () => {
    const req = TrialRunRequestSchema.parse({ prompt: '分析仓库最近的构建回归并输出只读报告' })
    expect(req.sandbox_mode).toBe('readonly')

    const receipt = TrialReceiptSchema.parse({
      schema: TRIAL_RECEIPT_SCHEMA,
      receipt_ref: 'tr_01',
      candidate_ref: 'cand_01',
      run_ref: 'run_01',
      status: 'reconcile_required',
      output_summary: '执行器心跳中断，已转入对账状态',
      duration_ms: 12_450,
      estimated_cost: { tokens_known: 4200, unknown_calls: 1, estimated_usd: 0.03, currency: 'USD' },
      risk_flags: ['external_write_blocked'],
      created_at: '2026-11-27T05:00:00Z',
    })
    expect(receipt.status).toBe('reconcile_required')
    expect(receipt.risk_flags).toEqual(['external_write_blocked'])

    expect(
      TrialReceiptSchema.safeParse({
        ...receipt,
        duration_ms: -10,
      }).success,
    ).toBe(false)
  })

  test('CandidateView, OrgNode (with org_cycle diagnostic), OrgChartView, and BotPerformanceProjection', () => {
    const candidate = CandidateViewSchema.parse({
      schema: HIRING_CANDIDATE_SCHEMA,
      candidate_ref: 'cand_01',
      role_id: 'role_ops',
      display_name: 'Ops Agent',
      job_description: '巡检例行任务与预算水位',
      status: 'hired',
      manager_bot_ref: null,
      hired_bot_ref: 'bot_ops',
      employee_status: 'active',
      revision: 3,
      created_at: '2026-11-27T05:00:00Z',
      updated_at: '2026-11-27T05:10:00Z',
    })
    expect(candidate.employee_status).toBe('active')
    expect(EmployeeStatusUpdateSchema.parse({ status: 'archived', reason: '项目结束' }).status).toBe('archived')

    const childNode: OrgNode = {
      bot_ref: 'bot_worker',
      display_name: 'Worker',
      employee_status: 'active',
      manager_bot_ref: 'bot_lead',
      org_cycle: true,
      cycle_truncated_manager_ref: 'bot_worker',
      direct_reports: [],
    }
    const rootNode = OrgNodeSchema.parse({
      bot_ref: 'bot_lead',
      display_name: 'Lead',
      employee_status: 'active',
      manager_bot_ref: null,
      direct_reports: [childNode],
    })
    expect(rootNode.direct_reports[0]?.org_cycle).toBe(true)

    const chart = OrgChartViewSchema.parse({
      schema: ORG_CHART_SCHEMA,
      roots: [rootNode],
      total: 2,
      has_cycles: true,
      generated_at: '2026-11-27T05:20:00Z',
    })
    expect(chart.has_cycles).toBe(true)

    const perf = BotPerformanceProjectionSchema.parse({
      schema: BOT_PERFORMANCE_SCHEMA,
      bot_ref: 'bot_worker',
      window_start: '2026-11-20T00:00:00Z',
      window_end: '2026-11-27T00:00:00Z',
      total_runs: 5,
      verified_completions: 2,
      session_ended_only: 3,
      failed_runs: 0,
      unknown_runs: 0,
      approval_rejections: 1,
      avg_duration_ms: 8500,
      budget_utilization_ratio: 0.42,
      tokens_known: 15_000,
      unknown_token_calls: 0,
    })
    expect(perf.verified_completions).toBe(2)
    expect(perf.session_ended_only).toBe(3)
    expect(perf.verified_completions + perf.session_ended_only).toBe(perf.total_runs)
  })

  test('ChiefOfStaffPlanRequest and ChiefOfStaffPlanDraft require Board approval', () => {
    const planReq = ChiefOfStaffPlanRequestSchema.parse({
      objective: '每周五自动汇总发版变更并准备发布检查清单',
      max_budget: { runs_per_day: 10, max_cost_usd: 5 },
    })
    expect(planReq.objective).toContain('发版变更')

    const validDraft = {
      schema: CHIEF_OF_STAFF_PLAN_SCHEMA,
      plan_ref: 'plan_01',
      objective: planReq.objective,
      status: 'pending_board_approval' as const,
      approval_digest: 'sha256:abcdef123456',
      proposed_routines: [
        {
          display_name: '周五发版汇总',
          prompt: '汇总本周 PR 并生成检查清单',
          target_kind: 'team' as const,
          target_ref: 'team_release',
          schedule_hint: '0 17 * * 5',
        },
      ],
      proposed_playbooks: [
        {
          playbook_id: 'pb_release_prep',
          title: '发版准备流程',
          stages: [
            { stage_id: 'collect', title: '收集变更', role: 'researcher', order: 1 },
            { stage_id: 'review', title: '审批门禁', role: 'lead', order: 2, requires_gate: true },
          ],
        },
      ],
      suggested_assignees: [{ bot_ref: 'bot_release', role_id: 'role_release_mgr', rationale: '熟悉发版门禁' }],
      estimated_budget: { runs_per_day: 2, max_cost_usd: 1.5, warn_ratio: 0.8 },
      requires_board_approval: true as const,
      created_at: '2026-11-27T05:25:00Z',
    }
    expect(ChiefOfStaffPlanDraftSchema.parse(validDraft).requires_board_approval).toBe(true)

    // Must not allow bypassing Board approval
    expect(
      ChiefOfStaffPlanDraftSchema.safeParse({
        ...validDraft,
        requires_board_approval: false,
      }).success,
    ).toBe(false)
  })

  test('ByoaAdapterView, ByoaProbeResult, and { items, total } list envelopes', () => {
    const adapter = ByoaAdapterViewSchema.parse({
      schema: BYOA_ADAPTER_SCHEMA,
      adapter_ref: 'byoa_claude_code',
      kind: 'claude_code',
      display_name: 'Claude Code CLI',
      command_hint: 'claude --print',
      status: 'ready',
      capabilities: {
        supports_cancel_escalation: true,
        supports_heartbeat: true,
        supports_readonly_sandbox: true,
        supports_token_reporting: true,
      },
      env_scrub_enforced: true,
      last_probed_at: '2026-11-27T05:20:00Z',
    })
    expect(adapter.env_scrub_enforced).toBe(true)

    // env_scrub_enforced cannot be false
    expect(
      ByoaAdapterViewSchema.safeParse({
        ...adapter,
        env_scrub_enforced: false,
      }).success,
    ).toBe(false)

    const probe = ByoaProbeResultSchema.parse({
      adapter_ref: 'byoa_ollama',
      kind: 'ollama',
      status: 'unreachable',
      reason: 'connection refused at 127.0.0.1:11434',
      latency_ms: 12,
      probed_at: '2026-11-27T05:21:00Z',
    })
    expect(probe.status).toBe('unreachable')

    // List envelopes { items, total }
    const roleList = RoleTemplateListSchema.parse({ items: [], total: 0 })
    expect(roleList).toEqual({ items: [], total: 0 })

    const adapterList = ByoaAdapterListSchema.parse({ items: [adapter], total: 1 })
    expect(adapterList.total).toBe(1)
    expect(adapterList.items).toHaveLength(1)

    const candidateList = CandidateListSchema.parse({ items: [], total: 0 })
    expect(candidateList.total).toBe(0)

    const nodeList = OrgNodeListSchema.parse({ items: [], total: 0 })
    expect(nodeList.total).toBe(0)

    // Rejects negative total or missing total (bare array)
    expect(ByoaAdapterListSchema.safeParse({ items: [adapter], total: -1 }).success).toBe(false)
    expect(ByoaAdapterListSchema.safeParse([adapter]).success).toBe(false)
  })
})
