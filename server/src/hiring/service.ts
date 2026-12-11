import { createHash } from 'node:crypto';
import {
  BOT_PERFORMANCE_SCHEMA,
  BotPerformanceProjectionSchema,
  CHIEF_OF_STAFF_PLAN_SCHEMA,
  CandidateCreateInputSchema,
  CandidateViewSchema,
  ChiefOfStaffPlanDraftSchema,
  ChiefOfStaffPlanRequestSchema,
  EmployeeStatusUpdateSchema,
  HIRING_CANDIDATE_SCHEMA,
  HireRequestSchema,
  ORG_CHART_SCHEMA,
  OrgChartViewSchema,
  OrgReportingUpdateSchema,
  TRIAL_RECEIPT_SCHEMA,
  TrialReceiptSchema,
  TrialRunRequestSchema,
  isValidCandidateTransition,
  isValidEmployeeTransition,
  type BotPerformanceProjection,
  type CandidateView,
  type ChiefOfStaffPlanDraft,
  type EmployeeStatus,
  type HiringListEnvelope,
  type ManagerBotRef,
  type OrgChartView,
  type OrgNode,
  type ProposedBudget,
  type ProposedPlaybookDraft,
  type ProposedRoutineDraft,
  type SuggestedAssignee,
  type TrialReceipt,
  type TrialRunRequest,
} from '../../../packages/contracts/src/hiring.js';
import type { BotProfile, ControlPlane } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { ControlPlaneApiError } from '../errors.js';
import { budgetsEnabled, budgetsFor } from '../routines/budgets.js';
import { routinesEnabled, routinesFor } from '../routines/service.js';
import { ByoaAdapterRegistry, type ByoaRegistryOptions } from './byoa.js';
import { BUILTIN_ROLE_TEMPLATES, getRoleTemplate } from './roles.js';
import { HiringPersistenceStore } from './store.js';

// ---------------------------------------------------------------- Helpers

const makeRef = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function classifyZodError(issues: readonly { path: readonly PropertyKey[]; message: string }[]): ControlPlaneApiError {
  const first = issues[0];
  const pathStr = first ? first.path.map(String).join('.') : '';
  const msg = first ? `${pathStr ? `${pathStr}: ` : ''}${first.message}` : 'Invalid request payload.';
  if (pathStr.includes('budget') || pathStr.includes('max_cost_usd') || pathStr.includes('warn_ratio') || pathStr.includes('runs_per_') || pathStr.includes('tokens_per_day')) {
    return new ControlPlaneApiError(400, 'budget_limit_invalid', msg);
  }
  if (pathStr.includes('manager_bot_ref')) {
    return new ControlPlaneApiError(400, 'invalid_manager_ref', msg);
  }
  return new ControlPlaneApiError(400, 'invalid_argument', msg);
}

// ---------------------------------------------------------------- Store & Domain Records

export interface HiredEmployeeRecord {
  bot_ref: string;
  owner_ref: string;
  candidate_ref: string;
  role_id: string;
  display_name: string;
  role_summary?: string;
  employee_status: EmployeeStatus;
  manager_bot_ref?: string | null;
  runtime_adapter_ref?: string;
  team_ref?: string;
  budget?: ProposedBudget;
  created_at: string;
  updated_at: string;
}

export interface EmployeeRoutineRecord {
  routine_ref: string;
  owner_ref: string;
  target_kind: 'bot' | 'team';
  target_ref?: string;
  display_name: string;
  prompt: string;
  schedule_hint: string;
  state: 'active' | 'paused';
  source_plan_ref?: string;
  created_at: string;
}

export interface EmployeePlaybookRecord {
  playbook_ref: string;
  owner_ref: string;
  playbook_id: string;
  title: string;
  stages: ProposedPlaybookDraft['stages'];
  source_plan_ref?: string;
  created_at: string;
}

export interface EmployeeArtifactRecord {
  artifact_ref: string;
  owner_ref: string;
  bot_ref: string;
  title: string;
  summary: string;
  created_at: string;
}

export interface BotRunMetricRecord {
  run_ref: string;
  owner_ref: string;
  bot_ref: string;
  status: 'completed' | 'session_ended' | 'failed' | 'unknown';
  /** Must be explicitly present and true to count toward `verified_completions`. */
  completion_evidence?: { evidence_ref: string; verified: boolean };
  approval_rejected?: boolean;
  duration_ms?: number;
  tokens_known?: number;
  unknown_token_call?: boolean;
  cost_usd?: number;
  recorded_at: string;
}

export interface StoredPlanRecord {
  owner_ref: string;
  draft: ChiefOfStaffPlanDraft;
}

export interface IdempotencyRecord {
  digest: string;
  candidate_ref: string;
}

export interface TrialExecutionContext {
  owner_ref: string;
  candidate: CandidateView;
  request: TrialRunRequest;
  sandbox_policy: {
    readonly: boolean;
    allow_external_writes: false;
    timeout_ms: number;
    max_tokens?: number;
    max_cost_usd?: number;
  };
}

export interface TrialExecutionOutcome {
  /**
   * - `completed`: trial finished cleanly
   * - `failed`: trial failed deterministically
   * - `unknown`: executor disconnected / lost heartbeat -> maps to `reconcile_required`, NO auto-retry
   */
  executor_state: 'completed' | 'failed' | 'unknown';
  output_summary: string;
  duration_ms: number;
  tokens_known?: number;
  unknown_calls?: number;
  estimated_usd?: number;
  attempted_external_write?: boolean;
  attempted_non_sandbox_mutation?: boolean;
  risk_flags?: string[];
  run_ref?: string;
}

export type TrialExecutorFn = (ctx: TrialExecutionContext) => Promise<TrialExecutionOutcome> | TrialExecutionOutcome;

export interface HiringOrgStore {
  candidates: Map<string, CandidateView>;
  idempotency: Map<string, IdempotencyRecord>;
  trialReceipts: Map<string, TrialReceipt[]>;
  employees: Map<string, HiredEmployeeRecord>;
  budgets: Map<string, ProposedBudget>;
  routines: Map<string, EmployeeRoutineRecord>;
  playbooks: Map<string, EmployeePlaybookRecord>;
  artifacts: Map<string, EmployeeArtifactRecord[]>;
  runMetrics: BotRunMetricRecord[];
  plans: Map<string, StoredPlanRecord>;
  persistence?: HiringPersistenceStore;
}

export function createHiringOrgStore(persistence?: HiringPersistenceStore): HiringOrgStore {
  return {
    candidates: new Map(),
    idempotency: new Map(),
    trialReceipts: new Map(),
    employees: new Map(),
    budgets: new Map(),
    routines: new Map(),
    playbooks: new Map(),
    artifacts: new Map(),
    runMetrics: [],
    plans: new Map(),
    ...(persistence ? { persistence } : {}),
  };
}

export interface HiringServiceOptions {
  now?: () => Date;
  trialExecutor?: TrialExecutorFn;
  ownerBudgetCeiling?: ProposedBudget;
  onBotHired?: (employee: HiredEmployeeRecord, budget?: ProposedBudget) => void;
  onPauseBotRoutines?: (owner: string, botRef: string) => void;
}

export interface OrgGovernanceOptions {
  now?: () => Date;
  onPlanProposed?: (owner: string, plan: ChiefOfStaffPlanDraft) => void;
  onMaterializeRoutine?: (owner: string, routine: EmployeeRoutineRecord) => void;
  onMaterializePlaybook?: (owner: string, playbook: EmployeePlaybookRecord) => void;
}

const DEFAULT_TRIAL_TIMEOUT_MS = 60_000;

function defaultTrialExecutor(ctx: TrialExecutionContext): TrialExecutionOutcome {
  const lower = ctx.request.prompt.toLowerCase();
  const attemptedExternalWrite =
    /\b(write_external|http_post_external|git_push|delete_prod|modify_outside_sandbox)\b/i.test(lower);
  return {
    executor_state: 'completed',
    output_summary: `Readonly trial completed for ${ctx.candidate.display_name} (${ctx.candidate.role_id}).`,
    duration_ms: 120,
    tokens_known: 850,
    unknown_calls: 0,
    estimated_usd: 0.004,
    attempted_external_write: attemptedExternalWrite,
  };
}

// ---------------------------------------------------------------- OrgGovernanceService

export class OrgGovernanceService {
  private readonly now: () => Date;
  private readonly onPlanProposed?: (owner: string, plan: ChiefOfStaffPlanDraft) => void;
  private readonly onMaterializeRoutine?: (owner: string, routine: EmployeeRoutineRecord) => void;
  private readonly onMaterializePlaybook?: (owner: string, playbook: EmployeePlaybookRecord) => void;

  constructor(
    readonly store: HiringOrgStore,
    opts: OrgGovernanceOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.onPlanProposed = opts.onPlanProposed;
    this.onMaterializeRoutine = opts.onMaterializeRoutine;
    this.onMaterializePlaybook = opts.onMaterializePlaybook;
  }

  /**
   * Validates strict 3-state `manager_bot_ref` (`undefined | null | non-empty string`)
   * and enforces directed-graph acyclicity for `botRef -> managerRef`.
   */
  validateManagerRef(owner: string, botRef: string, managerRef: ManagerBotRef): void {
    if (managerRef === undefined || managerRef === null) return;
    if (typeof managerRef !== 'string' || managerRef.trim().length === 0) {
      throw new ControlPlaneApiError(400, 'invalid_manager_ref', 'manager_bot_ref must be a non-empty string, null, or undefined.');
    }
    if (managerRef === botRef) {
      throw new ControlPlaneApiError(422, 'org_cycle_detected', `Employee "${botRef}" cannot report to itself.`);
    }
    const target = this.store.employees.get(managerRef);
    if (!target || target.owner_ref !== owner) {
      throw new ControlPlaneApiError(400, 'invalid_manager_ref', `Manager bot "${managerRef}" was not found for this owner.`);
    }

    // Walk ancestor chain from `managerRef` upward; if we encounter `botRef`, setting `botRef -> managerRef` creates a cycle.
    const visited = new Set<string>([botRef]);
    let cursor: string | null | undefined = managerRef;
    while (typeof cursor === 'string' && cursor.length > 0) {
      if (visited.has(cursor)) {
        throw new ControlPlaneApiError(
          422,
          'org_cycle_detected',
          `Setting manager_bot_ref of "${botRef}" to "${managerRef}" creates a reporting cycle.`,
        );
      }
      visited.add(cursor);
      const node = this.store.employees.get(cursor);
      if (!node || node.owner_ref !== owner) break;
      cursor = node.manager_bot_ref;
    }
  }

  updateReporting(owner: string, botRef: string, rawInput: unknown): HiredEmployeeRecord {
    const employee = this.store.employees.get(botRef);
    if (!employee || employee.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Employee "${botRef}" was not found.`);
    }

    const parsed = OrgReportingUpdateSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw classifyZodError(parsed.error.issues);
    }

    const nextManager = parsed.data.manager_bot_ref;
    this.validateManagerRef(owner, botRef, nextManager);

    const updated: HiredEmployeeRecord = {
      ...employee,
      updated_at: this.now().toISOString(),
    };
    if (nextManager === undefined) {
      delete updated.manager_bot_ref;
    } else {
      updated.manager_bot_ref = nextManager;
    }
    this.store.employees.set(botRef, updated);
    this.store.persistence?.persistEmployee(updated);

    // Keep linked candidate view synchronized if present.
    const linkedCandidate = this.store.candidates.get(employee.candidate_ref);
    if (linkedCandidate && linkedCandidate.owner_ref === owner) {
      const nextCandidate: CandidateView = {
        ...linkedCandidate,
        updated_at: updated.updated_at,
      };
      if (nextManager === undefined) {
        delete nextCandidate.manager_bot_ref;
      } else {
        nextCandidate.manager_bot_ref = nextManager;
      }
      this.store.candidates.set(linkedCandidate.candidate_ref, nextCandidate);
      this.store.persistence?.persistCandidate(nextCandidate);
    }

    return { ...updated };
  }

  /**
   * Builds the owner's Org Chart tree projection.
   * Defensive against historical dirty/corrupted cycles: truncates cycle edges, attaches
   * `org_cycle: true` + `cycle_truncated_manager_ref`, and never recurses infinitely.
   */
  getOrgChart(owner: string): OrgChartView {
    const ownerEmployees = [...this.store.employees.values()].filter((e) => e.owner_ref === owner);
    const byRef = new Map<string, HiredEmployeeRecord>();
    for (const emp of ownerEmployees) {
      byRef.set(emp.bot_ref, emp);
    }

    // Detect and cut cycle edges deterministically before constructing the tree.
    const effectiveParent = new Map<string, string | null | undefined>();
    const truncatedByRef = new Map<string, string>();
    let hasCycles = false;

    for (const emp of ownerEmployees) {
      const rawParent = emp.manager_bot_ref;
      if (typeof rawParent === 'string' && byRef.has(rawParent)) {
        effectiveParent.set(emp.bot_ref, rawParent);
      } else {
        effectiveParent.set(emp.bot_ref, rawParent);
      }
    }

    // Standard 3-color cycle detection on the functional graph (each node has at most 1 outgoing manager edge).
    // 0 = unvisited, 1 = visiting (on current stack), 2 = done
    const color = new Map<string, 0 | 1 | 2>();
    for (const emp of ownerEmployees) {
      if ((color.get(emp.bot_ref) ?? 0) !== 0) continue;
      const path: string[] = [];
      let curr: string | null | undefined = emp.bot_ref;
      while (typeof curr === 'string' && byRef.has(curr)) {
        const state = color.get(curr) ?? 0;
        if (state === 2) break;
        if (state === 1) {
          // Cycle detected! Cut the back-edge on the last node in `path` (which points to `curr`).
          hasCycles = true;
          const culprit = path[path.length - 1]!;
          truncatedByRef.set(culprit, curr);
          effectiveParent.set(culprit, undefined);
          break;
        }
        color.set(curr, 1);
        path.push(curr);
        const parent = effectiveParent.get(curr);
        curr = typeof parent === 'string' && byRef.has(parent) ? parent : undefined;
      }
      for (const visitedRef of path) {
        color.set(visitedRef, 2);
      }
    }

    const childrenByManager = new Map<string, HiredEmployeeRecord[]>();
    const rootRecords: HiredEmployeeRecord[] = [];
    for (const emp of ownerEmployees) {
      const parent = effectiveParent.get(emp.bot_ref);
      if (typeof parent === 'string' && byRef.has(parent)) {
        const list = childrenByManager.get(parent) ?? [];
        list.push(emp);
        childrenByManager.set(parent, list);
      } else {
        rootRecords.push(emp);
      }
    }

    const emitted = new Set<string>();
    const buildNode = (emp: HiredEmployeeRecord): OrgNode => {
      emitted.add(emp.bot_ref);
      const children = (childrenByManager.get(emp.bot_ref) ?? [])
        .filter((child) => !emitted.has(child.bot_ref))
        .map((child) => buildNode(child));
      const truncatedManager = truncatedByRef.get(emp.bot_ref);
      const node: OrgNode = {
        bot_ref: emp.bot_ref,
        display_name: emp.display_name,
        ...(emp.role_id ? { role_id: emp.role_id } : {}),
        ...(emp.role_summary ? { role_summary: emp.role_summary } : {}),
        employee_status: emp.employee_status,
        ...(emp.manager_bot_ref !== undefined ? { manager_bot_ref: emp.manager_bot_ref } : {}),
        ...(emp.runtime_adapter_ref ? { runtime_adapter_ref: emp.runtime_adapter_ref } : {}),
        ...(truncatedManager
          ? { org_cycle: true, cycle_truncated_manager_ref: truncatedManager }
          : {}),
        direct_reports: children,
      };
      return node;
    };

    const roots = rootRecords.map((emp) => buildNode(emp));
    // Safety net: ensure any unvisited node (should not happen after edge cuts) is included as root.
    for (const emp of ownerEmployees) {
      if (!emitted.has(emp.bot_ref)) {
        hasCycles = true;
        roots.push(buildNode(emp));
      }
    }

    return OrgChartViewSchema.parse({
      schema: ORG_CHART_SCHEMA,
      roots,
      total: ownerEmployees.length,
      has_cycles: hasCycles,
      generated_at: this.now().toISOString(),
    });
  }

  /**
   * Read-only performance ROI aggregation for a hired employee.
   * Strictly separates `verified_completions` (explicit `CompletionEvidence`) from `session_ended_only`.
   */
  getBotPerformance(
    owner: string,
    botRef: string,
    window: { window_start?: string; window_end?: string } = {},
  ): BotPerformanceProjection {
    const employee = this.store.employees.get(botRef);
    if (!employee || employee.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Employee "${botRef}" was not found.`);
    }

    const endMs = window.window_end ? Date.parse(window.window_end) : this.now().getTime();
    const startMs = window.window_start ? Date.parse(window.window_start) : endMs - 7 * 86_400_000;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid performance query window.');
    }

    const runs = this.store.runMetrics.filter((r) => {
      if (r.owner_ref !== owner || r.bot_ref !== botRef) return false;
      const ts = Date.parse(r.recorded_at);
      return Number.isFinite(ts) && ts >= startMs && ts <= endMs;
    });

    let verifiedCompletions = 0;
    let sessionEndedOnly = 0;
    let failedRuns = 0;
    let unknownRuns = 0;
    let approvalRejections = 0;
    let durationSum = 0;
    let durationCount = 0;
    let tokensKnown = 0;
    let unknownTokenCalls = 0;
    let costUsdSum = 0;

    for (const run of runs) {
      if (run.approval_rejected) approvalRejections += 1;
      if (typeof run.duration_ms === 'number' && Number.isFinite(run.duration_ms) && run.duration_ms >= 0) {
        durationSum += run.duration_ms;
        durationCount += 1;
      }
      if (typeof run.tokens_known === 'number' && Number.isFinite(run.tokens_known) && run.tokens_known >= 0) {
        tokensKnown += Math.round(run.tokens_known);
      }
      if (run.unknown_token_call) {
        unknownTokenCalls += 1;
      }
      if (typeof run.cost_usd === 'number' && Number.isFinite(run.cost_usd) && run.cost_usd >= 0) {
        costUsdSum += run.cost_usd;
      }

      if (run.status === 'failed') {
        failedRuns += 1;
      } else if (run.status === 'unknown') {
        unknownRuns += 1;
      } else if (run.status === 'completed' && run.completion_evidence?.verified === true) {
        verifiedCompletions += 1;
      } else {
        // `session_ended` or `completed` without verified CompletionEvidence NEVER counts as verified completion.
        sessionEndedOnly += 1;
      }
    }

    const budget = this.store.budgets.get(botRef) ?? employee.budget;
    let budgetUtilizationRatio: number | null = null;
    if (budget) {
      const ratios: number[] = [];
      if (budget.runs_per_day && budget.runs_per_day > 0) {
        ratios.push(runs.length / budget.runs_per_day);
      }
      if (budget.tokens_per_day && budget.tokens_per_day > 0) {
        ratios.push(tokensKnown / budget.tokens_per_day);
      }
      if (budget.max_cost_usd && budget.max_cost_usd > 0) {
        ratios.push(costUsdSum / budget.max_cost_usd);
      }
      if (ratios.length > 0) {
        budgetUtilizationRatio = Math.round(Math.max(...ratios) * 10_000) / 10_000;
      }
    }

    return BotPerformanceProjectionSchema.parse({
      schema: BOT_PERFORMANCE_SCHEMA,
      bot_ref: botRef,
      window_start: new Date(startMs).toISOString(),
      window_end: new Date(endMs).toISOString(),
      total_runs: runs.length,
      verified_completions: verifiedCompletions,
      session_ended_only: sessionEndedOnly,
      failed_runs: failedRuns,
      unknown_runs: unknownRuns,
      approval_rejections: approvalRejections,
      avg_duration_ms: durationCount > 0 ? Math.round((durationSum / durationCount) * 100) / 100 : null,
      budget_utilization_ratio: budgetUtilizationRatio,
      tokens_known: tokensKnown,
      unknown_token_calls: unknownTokenCalls,
    });
  }

  /**
   * Generates a Board-approval-required Intent Contract draft for a high-level objective.
   * Produces ZERO side effects (no Routine, Playbook, or Run created) until approved with matching `approval_digest`.
   */
  createChiefOfStaffPlan(owner: string, rawRequest: unknown): ChiefOfStaffPlanDraft {
    const parsed = ChiefOfStaffPlanRequestSchema.safeParse(rawRequest ?? {});
    if (!parsed.success) {
      throw classifyZodError(parsed.error.issues);
    }

    const req = parsed.data;
    const activeEmployees = [...this.store.employees.values()].filter(
      (e) => e.owner_ref === owner && e.employee_status === 'active',
    );
    const findAssignee = (roleId: string) => activeEmployees.find((e) => e.role_id === roleId);

    const leadEmp = findAssignee('role_chief_of_staff') ?? activeEmployees[0];
    const engEmp = findAssignee('role_fullstack_engineer');
    const qaEmp = findAssignee('role_qa_verifier');

    const suggestedAssignees: SuggestedAssignee[] = [
      {
        ...(leadEmp ? { bot_ref: leadEmp.bot_ref } : {}),
        role_id: 'role_chief_of_staff',
        rationale: '统筹目标拆解、阶段推进与董事会审批汇总。',
      },
      {
        ...(engEmp ? { bot_ref: engEmp.bot_ref } : {}),
        role_id: 'role_fullstack_engineer',
        rationale: '负责目标中的核心交付与技术实现。',
      },
      {
        ...(qaEmp ? { bot_ref: qaEmp.bot_ref } : {}),
        role_id: 'role_qa_verifier',
        rationale: '独立验收交付证据并把关上线质量。',
      },
    ];

    const proposedRoutines: ProposedRoutineDraft[] = [
      {
        display_name: `进度巡检：${req.objective.slice(0, 32)}`,
        prompt: `围绕目标「${req.objective}」检查各阶段完成证据与阻塞项，向 Owner 汇总状态。`,
        target_kind: req.preferred_team_ref ? 'team' : 'bot',
        ...(req.preferred_team_ref
          ? { target_ref: req.preferred_team_ref }
          : leadEmp
            ? { target_ref: leadEmp.bot_ref }
            : {}),
        suggested_role_id: 'role_chief_of_staff',
        schedule_hint: '0 9 * * 1-5',
      },
    ];

    const proposedPlaybooks: ProposedPlaybookDraft[] = [
      {
        playbook_id: makeRef('pb'),
        title: `目标执行编排：${req.objective.slice(0, 40)}`,
        stages: [
          {
            stage_id: 'stage_scope',
            title: '需求澄清与方案拆解',
            role: 'role_chief_of_staff',
            order: 1,
            ...(leadEmp ? { suggested_bot_ref: leadEmp.bot_ref } : {}),
            requires_gate: true,
          },
          {
            stage_id: 'stage_execute',
            title: '核心任务执行',
            role: 'role_fullstack_engineer',
            order: 2,
            ...(engEmp ? { suggested_bot_ref: engEmp.bot_ref } : {}),
          },
          {
            stage_id: 'stage_verify',
            title: '独立验收与证据归档',
            role: 'role_qa_verifier',
            order: 3,
            ...(qaEmp ? { suggested_bot_ref: qaEmp.bot_ref } : {}),
            requires_gate: true,
          },
        ],
      },
    ];

    const estimatedBudget: ProposedBudget = {
      runs_per_day: Math.min(req.max_budget?.runs_per_day ?? 12, 12),
      tokens_per_day: Math.min(req.max_budget?.tokens_per_day ?? 250_000, 250_000),
      max_cost_usd: Math.min(req.max_budget?.max_cost_usd ?? 10, 10),
      warn_ratio: req.max_budget?.warn_ratio ?? 0.8,
    };

    const digestPayload = {
      objective: req.objective,
      proposed_routines: proposedRoutines,
      proposed_playbooks: proposedPlaybooks,
      suggested_assignees: suggestedAssignees,
      estimated_budget: estimatedBudget,
    };
    const approvalDigest = `sha256:${sha256Hex(canonicalJson(digestPayload))}`;
    const createdAt = this.now();
    const expiresAt = new Date(createdAt.getTime() + 72 * 3_600_000);

    const draft = ChiefOfStaffPlanDraftSchema.parse({
      schema: CHIEF_OF_STAFF_PLAN_SCHEMA,
      plan_ref: makeRef('plan'),
      objective: req.objective,
      status: 'pending_board_approval',
      approval_digest: approvalDigest,
      proposed_routines: proposedRoutines,
      proposed_playbooks: proposedPlaybooks,
      suggested_assignees: suggestedAssignees,
      estimated_budget: estimatedBudget,
      requires_board_approval: true,
      created_at: createdAt.toISOString(),
      expires_at: req.deadline_at ?? expiresAt.toISOString(),
    });

    this.store.plans.set(draft.plan_ref, { owner_ref: owner, draft });
    this.onPlanProposed?.(owner, draft);
    return structuredClone(draft);
  }

  getChiefOfStaffPlan(owner: string, planRef: string): ChiefOfStaffPlanDraft {
    const rec = this.store.plans.get(planRef);
    if (!rec || rec.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Plan "${planRef}" was not found.`);
    }
    return structuredClone(rec.draft);
  }

  /**
   * Atomically materializes proposed Routines and Playbooks only after explicit Board approval
   * with a matching `approval_digest`.
   */
  approveChiefOfStaffPlan(
    owner: string,
    planRef: string,
    approvalDigest: string | undefined,
  ): {
    plan: ChiefOfStaffPlanDraft;
    created_routines: EmployeeRoutineRecord[];
    created_playbooks: EmployeePlaybookRecord[];
  } {
    const rec = this.store.plans.get(planRef);
    if (!rec || rec.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Plan "${planRef}" was not found.`);
    }
    if (rec.draft.status !== 'pending_board_approval') {
      throw new ControlPlaneApiError(
        409,
        'invalid_candidate_state',
        `Plan "${planRef}" is already "${rec.draft.status}" and cannot be approved.`,
      );
    }
    if (!approvalDigest || !approvalDigest.trim()) {
      throw new ControlPlaneApiError(400, 'approval_required', 'approval_digest is required to approve a Chief of Staff plan.');
    }
    if (approvalDigest.trim() !== rec.draft.approval_digest) {
      throw new ControlPlaneApiError(
        409,
        'approval_digest_mismatch',
        'Provided approval_digest does not match the Intent Contract draft.',
      );
    }

    const nowIso = this.now().toISOString();
    const createdRoutines: EmployeeRoutineRecord[] = [];
    const createdPlaybooks: EmployeePlaybookRecord[] = [];

    try {
      for (const r of rec.draft.proposed_routines) {
        const routine: EmployeeRoutineRecord = {
          routine_ref: makeRef('rt'),
          owner_ref: owner,
          target_kind: r.target_kind,
          ...(r.target_ref ? { target_ref: r.target_ref } : {}),
          display_name: r.display_name,
          prompt: r.prompt,
          schedule_hint: r.schedule_hint,
          state: 'active',
          source_plan_ref: planRef,
          created_at: nowIso,
        };
        this.store.routines.set(routine.routine_ref, routine);
        this.onMaterializeRoutine?.(owner, routine);
        createdRoutines.push(routine);
      }

      for (const p of rec.draft.proposed_playbooks) {
        const playbook: EmployeePlaybookRecord = {
          playbook_ref: makeRef('plb'),
          owner_ref: owner,
          playbook_id: p.playbook_id,
          title: p.title,
          stages: structuredClone(p.stages),
          source_plan_ref: planRef,
          created_at: nowIso,
        };
        this.store.playbooks.set(playbook.playbook_ref, playbook);
        this.onMaterializePlaybook?.(owner, playbook);
        createdPlaybooks.push(playbook);
      }

      rec.draft = {
        ...rec.draft,
        status: 'approved',
      };
    } catch (err) {
      // Atomic rollback on materialization failure.
      for (const r of createdRoutines) this.store.routines.delete(r.routine_ref);
      for (const p of createdPlaybooks) this.store.playbooks.delete(p.playbook_ref);
      throw err;
    }

    return {
      plan: structuredClone(rec.draft),
      created_routines: createdRoutines.map((r) => ({ ...r })),
      created_playbooks: createdPlaybooks.map((p) => structuredClone(p)),
    };
  }

  rejectChiefOfStaffPlan(owner: string, planRef: string): ChiefOfStaffPlanDraft {
    const rec = this.store.plans.get(planRef);
    if (!rec || rec.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Plan "${planRef}" was not found.`);
    }
    if (rec.draft.status !== 'pending_board_approval') {
      throw new ControlPlaneApiError(
        409,
        'invalid_candidate_state',
        `Plan "${planRef}" is already "${rec.draft.status}".`,
      );
    }
    rec.draft = { ...rec.draft, status: 'rejected' };
    return structuredClone(rec.draft);
  }
}

// ---------------------------------------------------------------- HiringService

export class HiringService {
  private readonly now: () => Date;
  private readonly trialExecutor: TrialExecutorFn;
  private readonly ownerBudgetCeiling?: ProposedBudget;
  private readonly onBotHired?: (employee: HiredEmployeeRecord, budget?: ProposedBudget) => void;
  private readonly onPauseBotRoutines?: (owner: string, botRef: string) => void;

  constructor(
    readonly store: HiringOrgStore,
    readonly org: OrgGovernanceService,
    opts: HiringServiceOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.trialExecutor = opts.trialExecutor ?? defaultTrialExecutor;
    this.ownerBudgetCeiling = opts.ownerBudgetCeiling;
    this.onBotHired = opts.onBotHired;
    this.onPauseBotRoutines = opts.onPauseBotRoutines;
  }

  listCandidates(owner: string): HiringListEnvelope<CandidateView> {
    const items = [...this.store.candidates.values()]
      .filter((c) => c.owner_ref === owner)
      .map((c) => structuredClone(c));
    return { items, total: items.length };
  }

  getCandidate(owner: string, candidateRef: string): CandidateView {
    const candidate = this.store.candidates.get(candidateRef);
    if (!candidate || candidate.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Candidate "${candidateRef}" was not found.`);
    }
    return structuredClone(candidate);
  }

  createCandidate(
    owner: string,
    rawInput: unknown,
    idempotencyKey: string | undefined,
  ): { candidate: CandidateView; replayed: boolean } {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Idempotency-Key header is required.');
    }

    const parsed = CandidateCreateInputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw classifyZodError(parsed.error.issues);
    }
    const input = parsed.data;
    this.assertBudgetWithinCeiling(input.proposed_budget);

    const idemKey = `${owner}\u0000${key}`;
    const digest = sha256Hex(canonicalJson(input));
    const existing = this.store.idempotency.get(idemKey);
    if (existing) {
      if (existing.digest !== digest) {
        throw new ControlPlaneApiError(
          409,
          'idempotency_conflict',
          'Idempotency-Key was already used with a different request payload.',
        );
      }
      const existingCandidate = this.store.candidates.get(existing.candidate_ref);
      if (!existingCandidate || existingCandidate.owner_ref !== owner) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Idempotency record references an unavailable candidate.');
      }
      return { candidate: structuredClone(existingCandidate), replayed: true };
    }

    const nowIso = this.now().toISOString();
    const candidateRef = makeRef('cand');
    const candidate = CandidateViewSchema.parse({
      schema: HIRING_CANDIDATE_SCHEMA,
      candidate_ref: candidateRef,
      owner_ref: owner,
      role_id: input.role_id,
      display_name: input.display_name,
      job_description: input.job_description,
      status: 'candidate',
      ...(input.runtime_adapter_ref ? { runtime_adapter_ref: input.runtime_adapter_ref } : {}),
      ...(input.proposed_budget ? { proposed_budget: input.proposed_budget } : {}),
      ...(input.manager_bot_ref !== undefined ? { manager_bot_ref: input.manager_bot_ref } : {}),
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
    });

    this.store.candidates.set(candidateRef, candidate);
    this.store.idempotency.set(idemKey, { digest, candidate_ref: candidateRef });
    this.store.persistence?.persistCandidate(candidate);
    return { candidate: structuredClone(candidate), replayed: false };
  }

  async runTrial(
    owner: string,
    candidateRef: string,
    rawRequest: unknown,
  ): Promise<{ candidate: CandidateView; receipt: TrialReceipt }> {
    const candidate = this.store.candidates.get(candidateRef);
    if (!candidate || candidate.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Candidate "${candidateRef}" was not found.`);
    }
    if (!isValidCandidateTransition(candidate.status, 'trialing')) {
      throw new ControlPlaneApiError(
        409,
        'invalid_candidate_state',
        `Cannot start trial when candidate status is "${candidate.status}".`,
      );
    }

    const parsed = TrialRunRequestSchema.safeParse(rawRequest ?? {});
    if (!parsed.success) {
      throw classifyZodError(parsed.error.issues);
    }
    const req = parsed.data;

    // Transition to `trialing` before executing.
    const trialingCandidate: CandidateView = {
      ...candidate,
      status: 'trialing',
      revision: candidate.revision + 1,
      updated_at: this.now().toISOString(),
    };
    this.store.candidates.set(candidateRef, trialingCandidate);
    this.store.persistence?.persistCandidate(trialingCandidate);

    let outcome: TrialExecutionOutcome;
    try {
      outcome = await this.trialExecutor({
        owner_ref: owner,
        candidate: structuredClone(trialingCandidate),
        request: req,
        sandbox_policy: {
          readonly: req.sandbox_mode === 'readonly',
          allow_external_writes: false,
          timeout_ms: req.timeout_ms ?? DEFAULT_TRIAL_TIMEOUT_MS,
          ...(req.max_tokens !== undefined ? { max_tokens: req.max_tokens } : {}),
          ...(req.max_cost_usd !== undefined ? { max_cost_usd: req.max_cost_usd } : {}),
        },
      });
    } catch (err) {
      // Unknown executor failure -> reconcile_required, NEVER auto-retry.
      outcome = {
        executor_state: 'unknown',
        output_summary: err instanceof Error ? err.message : 'Trial executor disconnected.',
        duration_ms: 0,
        unknown_calls: 1,
        risk_flags: ['executor_disconnected'],
      };
    }

    const riskFlags = new Set<string>(outcome.risk_flags ?? []);
    let receiptStatus: TrialReceipt['status'];
    let nextCandidateStatus: CandidateView['status'];

    if (outcome.attempted_external_write || outcome.attempted_non_sandbox_mutation) {
      // Proactive Hard-Stop blocks external writes / non-sandbox mutations with zero external side effects.
      if (outcome.attempted_external_write) riskFlags.add('external_write_blocked');
      if (outcome.attempted_non_sandbox_mutation) riskFlags.add('non_sandbox_mutation_blocked');
      riskFlags.add('proactive_hard_stop');
      receiptStatus = 'blocked';
      nextCandidateStatus = 'trial_failed';
    } else if (outcome.executor_state === 'unknown') {
      // Unknown executor state -> reconcile_required, never auto-retry.
      riskFlags.add('reconcile_required');
      receiptStatus = 'reconcile_required';
      nextCandidateStatus = 'trial_failed';
    } else if (outcome.executor_state === 'failed') {
      receiptStatus = 'failed';
      nextCandidateStatus = 'trial_failed';
    } else {
      receiptStatus = 'passed';
      nextCandidateStatus = 'trial_passed';
    }

    const nowIso = this.now().toISOString();
    const receipt = Object.freeze(
      TrialReceiptSchema.parse({
        schema: TRIAL_RECEIPT_SCHEMA,
        receipt_ref: makeRef('tr'),
        candidate_ref: candidateRef,
        ...(outcome.run_ref ? { run_ref: outcome.run_ref } : { run_ref: makeRef('run_trial') }),
        status: receiptStatus,
        output_summary: outcome.output_summary,
        duration_ms: Math.max(0, Math.round(outcome.duration_ms)),
        estimated_cost: {
          ...(outcome.tokens_known !== undefined ? { tokens_known: outcome.tokens_known } : {}),
          ...(outcome.unknown_calls !== undefined ? { unknown_calls: outcome.unknown_calls } : {}),
          ...(outcome.estimated_usd !== undefined ? { estimated_usd: outcome.estimated_usd } : {}),
          currency: 'USD',
        },
        risk_flags: [...riskFlags],
        created_at: nowIso,
      }),
    );

    const receipts = this.store.trialReceipts.get(candidateRef) ?? [];
    receipts.push(receipt);
    this.store.trialReceipts.set(candidateRef, receipts);
    this.store.persistence?.persistTrial(owner, receipt);

    const finishedCandidate: CandidateView = {
      ...trialingCandidate,
      status: nextCandidateStatus,
      last_trial_receipt: structuredClone(receipt),
      revision: trialingCandidate.revision + 1,
      updated_at: nowIso,
    };
    this.store.candidates.set(candidateRef, finishedCandidate);
    this.store.persistence?.persistCandidate(finishedCandidate);

    return {
      candidate: structuredClone(finishedCandidate),
      receipt: structuredClone(receipt),
    };
  }

  hireCandidate(
    owner: string,
    candidateRef: string,
    rawRequest: unknown = {},
  ): {
    candidate: CandidateView;
    employee: HiredEmployeeRecord;
    budget?: ProposedBudget;
  } {
    const candidate = this.store.candidates.get(candidateRef);
    if (!candidate || candidate.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Candidate "${candidateRef}" was not found.`);
    }
    if (candidate.status === 'hired') {
      throw new ControlPlaneApiError(409, 'candidate_already_hired', `Candidate "${candidateRef}" is already hired.`);
    }
    if (!isValidCandidateTransition(candidate.status, 'hired')) {
      throw new ControlPlaneApiError(
        409,
        'invalid_candidate_state',
        `Candidate "${candidateRef}" must pass trial before hiring (current status: "${candidate.status}").`,
      );
    }

    const parsed = HireRequestSchema.safeParse(rawRequest ?? {});
    if (!parsed.success) {
      throw classifyZodError(parsed.error.issues);
    }
    const req = parsed.data;

    const effectiveBudget = req.budget ?? candidate.proposed_budget;
    this.assertBudgetWithinCeiling(effectiveBudget);

    const hasManagerOverride = Object.prototype.hasOwnProperty.call(req, 'manager_bot_ref');
    const effectiveManager: ManagerBotRef = hasManagerOverride ? req.manager_bot_ref : candidate.manager_bot_ref;
    const botRef = makeRef('bot');

    // Validate reporting line before mutating any state.
    this.org.validateManagerRef(owner, botRef, effectiveManager);

    const nowIso = this.now().toISOString();
    const roleTpl = getRoleTemplate(candidate.role_id);
    const employee: HiredEmployeeRecord = {
      bot_ref: botRef,
      owner_ref: owner,
      candidate_ref: candidateRef,
      role_id: candidate.role_id,
      display_name: req.display_name ?? candidate.display_name,
      ...(roleTpl ? { role_summary: roleTpl.summary } : {}),
      employee_status: 'active',
      ...(effectiveManager !== undefined ? { manager_bot_ref: effectiveManager } : {}),
      ...(req.runtime_adapter_ref ?? candidate.runtime_adapter_ref
        ? { runtime_adapter_ref: req.runtime_adapter_ref ?? candidate.runtime_adapter_ref }
        : {}),
      ...(req.team_ref ? { team_ref: req.team_ref } : {}),
      ...(effectiveBudget ? { budget: { ...effectiveBudget } } : {}),
      created_at: nowIso,
      updated_at: nowIso,
    };

    const nextCandidate: CandidateView = {
      ...candidate,
      display_name: employee.display_name,
      status: 'hired',
      hired_bot_ref: botRef,
      employee_status: 'active',
      ...(effectiveManager !== undefined ? { manager_bot_ref: effectiveManager } : {}),
      ...(employee.runtime_adapter_ref ? { runtime_adapter_ref: employee.runtime_adapter_ref } : {}),
      ...(effectiveBudget ? { proposed_budget: { ...effectiveBudget } } : {}),
      revision: candidate.revision + 1,
      updated_at: nowIso,
    };

    // Atomic transaction with rollback if external hook fails.
    const prevCandidate = this.store.candidates.get(candidateRef);
    try {
      this.store.employees.set(botRef, employee);
      if (effectiveBudget) {
        this.store.budgets.set(botRef, { ...effectiveBudget });
      }
      this.store.candidates.set(candidateRef, nextCandidate);
      this.onBotHired?.(employee, effectiveBudget);
      this.store.persistence?.persistEmployee(employee);
      this.store.persistence?.persistCandidate(nextCandidate);
    } catch (err) {
      this.store.employees.delete(botRef);
      this.store.budgets.delete(botRef);
      if (prevCandidate) this.store.candidates.set(candidateRef, prevCandidate);
      throw err;
    }

    return {
      candidate: structuredClone(nextCandidate),
      employee: { ...employee },
      ...(effectiveBudget ? { budget: { ...effectiveBudget } } : {}),
    };
  }

  rejectCandidate(owner: string, candidateRef: string): CandidateView {
    const candidate = this.store.candidates.get(candidateRef);
    if (!candidate || candidate.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Candidate "${candidateRef}" was not found.`);
    }
    if (!isValidCandidateTransition(candidate.status, 'rejected')) {
      throw new ControlPlaneApiError(
        409,
        'invalid_candidate_state',
        `Cannot reject candidate "${candidateRef}" from status "${candidate.status}".`,
      );
    }
    const updated: CandidateView = {
      ...candidate,
      status: 'rejected',
      revision: candidate.revision + 1,
      updated_at: this.now().toISOString(),
    };
    this.store.candidates.set(candidateRef, updated);
    this.store.persistence?.persistCandidate(updated);
    return structuredClone(updated);
  }

  updateEmployeeStatus(owner: string, botRef: string, rawUpdate: unknown): HiredEmployeeRecord {
    const employee = this.store.employees.get(botRef);
    if (!employee || employee.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Employee "${botRef}" was not found.`);
    }

    const parsed = EmployeeStatusUpdateSchema.safeParse(rawUpdate ?? {});
    if (!parsed.success) {
      throw classifyZodError(parsed.error.issues);
    }
    const nextStatus = parsed.data.status;

    if (nextStatus !== employee.employee_status && !isValidEmployeeTransition(employee.employee_status, nextStatus)) {
      throw new ControlPlaneApiError(
        409,
        'invalid_candidate_state',
        `Cannot transition employee "${botRef}" from "${employee.employee_status}" to "${nextStatus}".`,
      );
    }

    const updated: HiredEmployeeRecord = {
      ...employee,
      employee_status: nextStatus,
      updated_at: this.now().toISOString(),
    };
    this.store.employees.set(botRef, updated);
    this.store.persistence?.persistEmployee(updated);

    const linkedCandidate = this.store.candidates.get(employee.candidate_ref);
    if (linkedCandidate && linkedCandidate.owner_ref === owner) {
      const nextLinkedCandidate: CandidateView = {
        ...linkedCandidate,
        employee_status: nextStatus,
        revision: linkedCandidate.revision + 1,
        updated_at: updated.updated_at,
      };
      this.store.candidates.set(linkedCandidate.candidate_ref, nextLinkedCandidate);
      this.store.persistence?.persistCandidate(nextLinkedCandidate);
    }

    // When archived, pause all associated automated routines while preserving all historical runs, receipts, and artifacts.
    if (nextStatus === 'archived') {
      for (const routine of this.store.routines.values()) {
        if (routine.owner_ref === owner && routine.target_kind === 'bot' && routine.target_ref === botRef) {
          routine.state = 'paused';
        }
      }
      this.onPauseBotRoutines?.(owner, botRef);
    }

    return { ...updated };
  }

  getEmployeeArtifacts(owner: string, botRef: string): HiringListEnvelope<EmployeeArtifactRecord> {
    const employee = this.store.employees.get(botRef);
    if (!employee || employee.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Employee "${botRef}" was not found.`);
    }
    const items = (this.store.artifacts.get(botRef) ?? []).map((a) => ({ ...a }));
    return { items, total: items.length };
  }

  getCandidateTrialReceipts(owner: string, candidateRef: string): HiringListEnvelope<TrialReceipt> {
    const candidate = this.store.candidates.get(candidateRef);
    if (!candidate || candidate.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', `Candidate "${candidateRef}" was not found.`);
    }
    const items = (this.store.trialReceipts.get(candidateRef) ?? []).map((r) => structuredClone(r));
    return { items, total: items.length };
  }

  private assertBudgetWithinCeiling(budget: ProposedBudget | undefined): void {
    if (!budget || !this.ownerBudgetCeiling) return;
    const c = this.ownerBudgetCeiling;
    if (c.runs_per_hour !== undefined && budget.runs_per_hour !== undefined && budget.runs_per_hour > c.runs_per_hour) {
      throw new ControlPlaneApiError(400, 'budget_limit_invalid', `runs_per_hour exceeds owner ceiling (${c.runs_per_hour}).`);
    }
    if (c.runs_per_day !== undefined && budget.runs_per_day !== undefined && budget.runs_per_day > c.runs_per_day) {
      throw new ControlPlaneApiError(400, 'budget_limit_invalid', `runs_per_day exceeds owner ceiling (${c.runs_per_day}).`);
    }
    if (c.tokens_per_day !== undefined && budget.tokens_per_day !== undefined && budget.tokens_per_day > c.tokens_per_day) {
      throw new ControlPlaneApiError(400, 'budget_limit_invalid', `tokens_per_day exceeds owner ceiling (${c.tokens_per_day}).`);
    }
    if (c.max_cost_usd !== undefined && budget.max_cost_usd !== undefined && budget.max_cost_usd > c.max_cost_usd) {
      throw new ControlPlaneApiError(400, 'budget_limit_invalid', `max_cost_usd exceeds owner ceiling (${c.max_cost_usd}).`);
    }
  }
}

// ---------------------------------------------------------------- ControlPlane Context Registry

export interface HiringOrgContext {
  store: HiringOrgStore;
  persistence: HiringPersistenceStore;
  hiring: HiringService;
  org: OrgGovernanceService;
  byoa: ByoaAdapterRegistry;
}

export interface CreateHiringOrgContextOptions {
  persistence?: HiringPersistenceStore;
  hiring?: HiringServiceOptions;
  org?: OrgGovernanceOptions;
  byoa?: ByoaRegistryOptions;
}

export function createHiringOrgContext(opts: CreateHiringOrgContextOptions = {}): HiringOrgContext {
  const persistence = opts.persistence ?? new HiringPersistenceStore();
  const store = createHiringOrgStore(persistence);
  const org = new OrgGovernanceService(store, opts.org);
  const hiring = new HiringService(store, org, opts.hiring);
  const byoa = new ByoaAdapterRegistry(opts.byoa);
  return { store, persistence, hiring, org, byoa };
}

function avatarHueFor(botRef: string): number {
  let hash = 0;
  for (const ch of botRef) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 360;
}

const contexts = new WeakMap<ControlPlane, HiringOrgContext>();

export function hiringFor(control: ControlPlane): HiringOrgContext {
  let ctx = contexts.get(control);
  if (!ctx) {
    ctx = createHiringOrgContext({
      hiring: {
        onBotHired: (employee, budget) => {
          const existing = control.store.bots.get(employee.bot_ref);
          if (existing) {
            const activated: BotProfile = {
              ...existing,
              display_name: employee.display_name,
              role_summary: employee.role_summary ?? existing.role_summary,
              updated_at: employee.updated_at,
              revision: (existing.revision ?? 1) + 1,
            };
            delete activated.archived_at;
            control.store.bots.set(employee.bot_ref, activated);
            control.store.emit(
              'bot.updated',
              employee.bot_ref,
              { bot_ref: employee.bot_ref, owner_ref: employee.owner_ref },
              { display_name: activated.display_name, role_id: employee.role_id },
              activated.revision ?? 1,
            );
          } else {
            const bot: BotProfile = {
              bot_ref: employee.bot_ref,
              owner_ref: employee.owner_ref,
              display_name: employee.display_name,
              role_summary: employee.role_summary ?? '',
              authority: 'product_run_facade',
              canonical_chat_ref: `chat_${employee.bot_ref}`,
              live_owner_state: 'idle',
              delivery_state: 'completed',
              status_note: '已录用数字员工。',
              updated_at: employee.updated_at,
              job: 'custom',
              avatar_hue: avatarHueFor(employee.bot_ref),
              revision: 1,
              editable: true,
            };
            control.store.bots.set(employee.bot_ref, bot);
            control.store.emit(
              'bot.created',
              employee.bot_ref,
              { bot_ref: employee.bot_ref, owner_ref: employee.owner_ref },
              { display_name: bot.display_name, job: bot.job, role_id: employee.role_id },
              1,
            );
          }
          control.store.onMutation();

          if (
            budget &&
            budgetsEnabled() &&
            (budget.runs_per_hour !== undefined ||
              budget.runs_per_day !== undefined ||
              budget.tokens_per_day !== undefined)
          ) {
            budgetsFor(control).put(employee.owner_ref, 'bot', employee.bot_ref, {
              ...(budget.runs_per_hour !== undefined ? { runs_per_hour: budget.runs_per_hour } : {}),
              ...(budget.runs_per_day !== undefined ? { runs_per_day: budget.runs_per_day } : {}),
              ...(budget.tokens_per_day !== undefined ? { tokens_per_day: budget.tokens_per_day } : {}),
              ...(budget.warn_ratio !== undefined ? { warn_ratio: budget.warn_ratio } : {}),
            });
          }
        },
        onPauseBotRoutines: (owner, botRef) => {
          if (!routinesEnabled()) return;
          const svc = routinesFor(control);
          for (const routine of svc.list(owner, { target_ref: botRef, state: 'active' }).items) {
            if (routine.source === 'routine') {
              svc.setState(owner, routine.routine_ref, 'paused');
            }
          }
        },
      },
      org: {
        onMaterializeRoutine: (owner, routine) => {
          if (!routinesEnabled()) return;
          const svc = routinesFor(control);
          let target: { kind: 'bot' | 'team'; ref: string } | undefined;
          if (routine.target_kind === 'team' && routine.target_ref) {
            const team = control.store.agentTeams.get(routine.target_ref);
            if (team && team.owner_ref === owner) {
              target = { kind: 'team', ref: routine.target_ref };
            }
          } else if (routine.target_ref) {
            const bot = control.store.bots.get(routine.target_ref);
            if (bot && bot.owner_ref === owner && !bot.archived_at) {
              target = { kind: 'bot', ref: routine.target_ref };
            }
          }
          if (!target) {
            const fallbackBot = [...control.store.bots.values()].find(
              (b) => b.owner_ref === owner && !b.archived_at,
            );
            if (fallbackBot) {
              target = { kind: 'bot', ref: fallbackBot.bot_ref };
            }
          }
          if (!target) return;

          const triggers = routine.schedule_hint
            ? [{ kind: 'cron' as const, expr: routine.schedule_hint, timezone: 'UTC' }]
            : [];
          try {
            svc.create(owner, {
              display_name: routine.display_name,
              prompt: routine.prompt,
              target,
              triggers,
              state: routine.state,
            });
          } catch (err) {
            // If schedule_hint is not a strict 5-field cron, fall back to a manual-only routine rather than failing approval.
            if (err instanceof ControlPlaneApiError && err.code === 'invalid_argument' && triggers.length > 0) {
              svc.create(owner, {
                display_name: routine.display_name,
                prompt: routine.prompt,
                target,
                triggers: [],
                state: routine.state,
              });
            } else {
              throw err;
            }
          }
        },
      },
    });
    contexts.set(control, ctx);
  }
  return ctx;
}

export async function attachHiringDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  const ctx = hiringFor(control);
  await ctx.persistence.attach(db, ctx.store);
}

export { BUILTIN_ROLE_TEMPLATES };
