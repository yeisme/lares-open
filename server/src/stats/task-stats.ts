import { sql } from 'drizzle-orm';
import type { ControlPlane, Run } from '../core.js';
import type { RunStep } from '../artifacts.js';
import type { AssistantDb } from '../db/client.js';
import { ensureTaskCompletionStatsTables } from '../db/migrate.js';
import { ControlPlaneApiError } from '../errors.js';
import type { UsageEntry } from '../usage/index.js';
import { runDurationMs } from './rollup.js';

export const TASK_STATS_SUBJECT_KINDS = ['run', 'plan', 'swarm', 'goal', 'task'] as const;
export type TaskStatsSubjectKind = (typeof TASK_STATS_SUBJECT_KINDS)[number];
export type TaskStatsCostState = 'actual' | 'estimated' | 'unknown';

export type TaskTimingBreakdown = {
  total_ms: number;
  thinking_ms: number;
  tool_ms: number;
  approval_wait_ms: number;
  queue_ms: number;
  other_ms: number;
};

export type TaskModelUsageBreakdown = {
  model_ref: string;
  provider_ref: string | null;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  /** Nullable cost in minor units; strictly null when unknown (never fabricated as 0). */
  cost_minor: number | null;
  currency: string | null;
  cost_state: TaskStatsCostState;
  media_units: Record<string, number>;
};

export type TaskToolUsageRow = {
  tool_name: string;
  calls: number;
  succeeded: number;
  failed: number;
  success_rate: number | null;
  duration_ms: number;
};

export type TaskCodeChanges = {
  files_modified: number;
  lines_added: number;
  lines_deleted: number;
  paths: string[];
};

export type TaskArtifactStats = {
  total: number;
  by_kind: Record<string, number>;
  artifact_refs: string[];
};

export type TaskGovernanceStats = {
  human_interventions: number;
  revisions: number;
  reconciles: number;
  approvals_requested: number;
  approvals_approved: number;
  approvals_denied: number;
};

export type TaskCompletionStatsRecord = {
  schema: 'assistant.task_completion_stats.v1';
  task_ref: string;
  owner_ref: string;
  subject_kind: TaskStatsSubjectKind;
  title: string;
  status: string;
  goal_ref: string | null;
  run_ref: string | null;
  plan_ref: string | null;
  team_ref: string | null;
  bot_ref: string | null;
  timing: TaskTimingBreakdown;
  models: TaskModelUsageBreakdown[];
  tokens: {
    input: number;
    output: number;
    cached: number;
    reasoning: number;
    total: number;
  };
  media_units: Record<string, number>;
  /** Strictly null when cost is unknown or mixed; never fabricate 0. */
  cost_minor: number | null;
  currency: string | null;
  cost_state: TaskStatsCostState;
  tools: {
    total_calls: number;
    succeeded_calls: number;
    failed_calls: number;
    success_rate: number | null;
    by_tool: TaskToolUsageRow[];
  };
  code_changes: TaskCodeChanges;
  artifacts: TaskArtifactStats;
  governance: TaskGovernanceStats;
  has_completion_evidence: boolean;
  completion_evidence_refs: string[];
  started_at: string;
  completed_at: string;
  recorded_at: string;
  source: 'recorded' | 'synthesized';
};

export type TaskStatsRecordInput = {
  subject_kind?: TaskStatsSubjectKind;
  title?: string;
  status?: string;
  goal_ref?: string | null;
  run_ref?: string | null;
  plan_ref?: string | null;
  team_ref?: string | null;
  bot_ref?: string | null;
  timing?: Partial<TaskTimingBreakdown>;
  models?: Array<Partial<TaskModelUsageBreakdown> & { model_ref: string }>;
  media_units?: Record<string, number>;
  cost_minor?: number | null;
  currency?: string | null;
  cost_state?: TaskStatsCostState;
  tools?: {
    by_tool?: Array<{ tool_name: string; calls: number; succeeded?: number; failed?: number; duration_ms?: number }>;
  };
  code_changes?: Partial<TaskCodeChanges>;
  artifacts?: Partial<TaskArtifactStats>;
  governance?: Partial<TaskGovernanceStats>;
  has_completion_evidence?: boolean;
  completion_evidence_refs?: string[];
  started_at?: string;
  completed_at?: string;
};

export type TaskStatsListQuery = {
  kind?: string | null;
  days?: number;
  limit?: number;
};

const DAY_MS = 86_400_000;
const TOOL_STEP_KINDS = new Set(['tool_call', 'read', 'write', 'search']);
const THINK_STEP_KINDS = new Set(['think', 'plan']);

const nonNegInt = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : fallback;

const roundRate = (num: number, den: number): number | null =>
  den > 0 ? Math.round((num / den) * 1000) / 1000 : null;

const stepDurationMs = (step: RunStep, fallbackEndMs: number): number => {
  const start = Date.parse(step.started_at);
  const end = step.ended_at ? Date.parse(step.ended_at) : fallbackEndMs;
  const d = end - start;
  return Number.isFinite(d) && d > 0 ? Math.round(d) : 0;
};

function mergeMediaUnits(target: Record<string, number>, incoming?: Record<string, number>) {
  if (!incoming) return;
  for (const [unit, raw] of Object.entries(incoming)) {
    const val = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
    if (val > 0) target[unit] = Math.round(((target[unit] ?? 0) + val) * 1000) / 1000;
  }
}

function diffLineCounts(oldText?: string, newText?: string): { added: number; deleted: number } {
  const oldLines = oldText ? oldText.split('\n') : [];
  const newLines = newText ? newText.split('\n') : [];
  if (!oldLines.length) return { added: newLines.length, deleted: 0 };
  if (!newLines.length) return { added: 0, deleted: oldLines.length };
  // Simple line multiset diff for deterministic, fast +/- estimation without external deps
  const counts = new Map<string, number>();
  for (const line of oldLines) counts.set(line, (counts.get(line) ?? 0) + 1);
  let matched = 0;
  for (const line of newLines) {
    const c = counts.get(line) ?? 0;
    if (c > 0) {
      counts.set(line, c - 1);
      matched += 1;
    }
  }
  return { added: newLines.length - matched, deleted: oldLines.length - matched };
}

function normalizeNullableCost(
  rawCost: unknown,
  rawState?: TaskStatsCostState,
): { cost_minor: number | null; cost_state: TaskStatsCostState } {
  if (rawCost === null || rawCost === undefined || rawState === 'unknown') {
    return { cost_minor: null, cost_state: 'unknown' };
  }
  if (typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0) {
    return {
      cost_minor: Math.round(rawCost),
      cost_state: rawState === 'estimated' ? 'estimated' : 'actual',
    };
  }
  return { cost_minor: null, cost_state: 'unknown' };
}

function aggregateCostAcrossModels(models: TaskModelUsageBreakdown[]): {
  cost_minor: number | null;
  currency: string | null;
  cost_state: TaskStatsCostState;
} {
  if (models.length === 0) {
    return { cost_minor: null, currency: null, cost_state: 'unknown' };
  }
  let sum = 0;
  let hasUnknown = false;
  let hasEstimated = false;
  const currencies = new Set<string>();
  for (const m of models) {
    if (m.cost_minor === null || m.cost_state === 'unknown') {
      hasUnknown = true;
    } else {
      sum += m.cost_minor;
      if (m.cost_state === 'estimated') hasEstimated = true;
      if (m.currency) currencies.add(m.currency);
    }
  }
  if (hasUnknown || currencies.size > 1) {
    return {
      cost_minor: null,
      currency: currencies.size === 1 ? [...currencies][0]! : currencies.size > 1 ? 'mixed' : null,
      cost_state: 'unknown',
    };
  }
  return {
    cost_minor: sum,
    currency: currencies.size === 1 ? [...currencies][0]! : null,
    cost_state: hasEstimated ? 'estimated' : 'actual',
  };
}

export function renderTaskStatsMarkdown(record: TaskCompletionStatsRecord): string {
  const fmtCost =
    record.cost_minor === null
      ? 'N/A (unknown)'
      : `${record.cost_minor} ${record.currency ?? 'minor'}${record.cost_state === 'estimated' ? ' (estimated)' : ''}`;
  const fmtRate = record.tools.success_rate === null ? 'N/A' : `${Math.round(record.tools.success_rate * 1000) / 10}%`;
  const lines: string[] = [
    `# Task Completion Retrospective: ${record.title || record.task_ref}`,
    '',
    `- **Task Ref**: \`${record.task_ref}\``,
    `- **Kind**: \`${record.subject_kind}\``,
    `- **Status**: \`${record.status}\``,
    `- **Completion Evidence**: ${record.has_completion_evidence ? `Yes (${record.completion_evidence_refs.length})` : 'No'}`,
    `- **Completed At**: ${record.completed_at}`,
    '',
    '## Timing Breakdown',
    '',
    '| Phase | Duration (ms) |',
    '| --- | ---: |',
    `| Total | ${record.timing.total_ms} |`,
    `| Thinking / Planning | ${record.timing.thinking_ms} |`,
    `| Tool Execution | ${record.timing.tool_ms} |`,
    `| Approval Wait | ${record.timing.approval_wait_ms} |`,
    `| Queue Wait | ${record.timing.queue_ms} |`,
    `| Other | ${record.timing.other_ms} |`,
    '',
    '## Model, Token & Cost Breakdown',
    '',
    `- **Total Tokens**: ${record.tokens.total} (input: ${record.tokens.input}, output: ${record.tokens.output}, cached: ${record.tokens.cached}, reasoning: ${record.tokens.reasoning})`,
    `- **Total Cost**: ${fmtCost}`,
  ];
  const mediaEntries = Object.entries(record.media_units);
  if (mediaEntries.length > 0) {
    lines.push(`- **Media Units**: ${mediaEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }
  if (record.models.length > 0) {
    lines.push('', '| Model | Input | Output | Cached | Cost |', '| --- | ---: | ---: | ---: | ---: |');
    for (const m of record.models) {
      const mCost = m.cost_minor === null ? 'N/A (unknown)' : `${m.cost_minor} ${m.currency ?? 'minor'}`;
      lines.push(`| ${m.model_ref} | ${m.input_tokens} | ${m.output_tokens} | ${m.cached_tokens} | ${mCost} |`);
    }
  }
  lines.push(
    '',
    '## Tool Calls',
    '',
    `- **Calls**: ${record.tools.total_calls} (succeeded: ${record.tools.succeeded_calls}, failed: ${record.tools.failed_calls}, success rate: ${fmtRate})`,
  );
  if (record.tools.by_tool.length > 0) {
    lines.push('', '| Tool | Calls | Succeeded | Failed | Success Rate | Duration (ms) |', '| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const t of record.tools.by_tool) {
      const tRate = t.success_rate === null ? 'N/A' : `${Math.round(t.success_rate * 1000) / 10}%`;
      lines.push(`| ${t.tool_name} | ${t.calls} | ${t.succeeded} | ${t.failed} | ${tRate} | ${t.duration_ms} |`);
    }
  }
  lines.push(
    '',
    '## Code Changes & Artifacts',
    '',
    `- **Files Modified**: ${record.code_changes.files_modified} (+${record.code_changes.lines_added} / -${record.code_changes.lines_deleted})`,
    `- **Artifacts Produced**: ${record.artifacts.total}`,
    '',
    '## Governance & Closure',
    '',
    `- **Human Interventions**: ${record.governance.human_interventions}`,
    `- **Revisions**: ${record.governance.revisions}`,
    `- **Reconciles**: ${record.governance.reconciles}`,
    `- **Approvals**: ${record.governance.approvals_requested} requested (${record.governance.approvals_approved} approved, ${record.governance.approvals_denied} denied)`,
    `- **Has Completion Evidence**: ${record.has_completion_evidence ? 'true' : 'false'}`,
    '',
  );
  return lines.join('\n');
}

export class TaskStatsService {
  private db?: AssistantDb;
  private readonly records = new Map<string, TaskCompletionStatsRecord>();

  constructor(private readonly control: ControlPlane) {}

  private key(owner: string, taskRef: string) {
    return `${owner}:${taskRef}`;
  }

  private assertUnlockedWritable(owner: string) {
    this.control.assertWritable();
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(
        423,
        'device_locked',
        'Device is locked; recording task completion stats is blocked.',
        false,
        'unlock_device',
      );
    }
  }

  async attach(db: AssistantDb): Promise<void> {
    await ensureTaskCompletionStatsTables(db);
    this.db = db;
    const rows = (await db.execute(
      sql`SELECT task_ref, owner_ref, cost_minor, currency, has_completion_evidence, payload_json, completed_at, updated_at FROM assistant_task_completion_stats ORDER BY completed_at DESC`,
    )) as unknown as Array<Record<string, unknown>>;
    for (const r of rows) {
      const parsed = this.parseDbRow(r);
      if (parsed) this.records.set(this.key(parsed.owner_ref, parsed.task_ref), parsed);
    }
  }

  private parseDbRow(r: Record<string, unknown>): TaskCompletionStatsRecord | undefined {
    const raw = typeof r.payload_json === 'string' ? JSON.parse(r.payload_json) : r.payload_json;
    if (!raw || typeof raw !== 'object') return undefined;
    const payload = raw as TaskCompletionStatsRecord;
    const dbCost = r.cost_minor === null || r.cost_minor === undefined ? null : Number(r.cost_minor);
    const hasEvidence = Number(r.has_completion_evidence ?? (payload.has_completion_evidence ? 1 : 0)) === 1;
    return {
      ...payload,
      task_ref: String(r.task_ref),
      owner_ref: String(r.owner_ref),
      cost_minor: dbCost,
      currency: r.currency === null || r.currency === undefined ? payload.currency ?? null : String(r.currency),
      has_completion_evidence: hasEvidence,
      completed_at: r.completed_at ? new Date(String(r.completed_at)).toISOString() : payload.completed_at,
    };
  }

  private async loadOneFromDb(owner: string, taskRef: string): Promise<TaskCompletionStatsRecord | undefined> {
    if (!this.db) return undefined;
    const rows = (await this.db.execute(
      sql`SELECT task_ref, owner_ref, cost_minor, currency, has_completion_evidence, payload_json, completed_at, updated_at FROM assistant_task_completion_stats WHERE owner_ref = ${owner} AND task_ref = ${taskRef}`,
    )) as unknown as Array<Record<string, unknown>>;
    if (!rows[0]) return undefined;
    const parsed = this.parseDbRow(rows[0]);
    if (parsed) this.records.set(this.key(owner, taskRef), parsed);
    return parsed;
  }

  private async loadAllFromDb(owner: string): Promise<TaskCompletionStatsRecord[]> {
    if (!this.db) {
      return [...this.records.values()].filter((r) => r.owner_ref === owner);
    }
    const rows = (await this.db.execute(
      sql`SELECT task_ref, owner_ref, cost_minor, currency, has_completion_evidence, payload_json, completed_at, updated_at FROM assistant_task_completion_stats WHERE owner_ref = ${owner} ORDER BY completed_at DESC`,
    )) as unknown as Array<Record<string, unknown>>;
    const list: TaskCompletionStatsRecord[] = [];
    for (const r of rows) {
      const parsed = this.parseDbRow(r);
      if (parsed) {
        this.records.set(this.key(owner, parsed.task_ref), parsed);
        list.push(parsed);
      }
    }
    return list;
  }

  /** Synthesize a full multi-dimensional stats snapshot from ControlPlane store + optional explicit overrides. */
  async aggregate(
    owner: string,
    taskRef: string,
    input: TaskStatsRecordInput = {},
    source: 'recorded' | 'synthesized' = 'synthesized',
    nowMs = Date.now(),
  ): Promise<TaskCompletionStatsRecord | undefined> {
    const store = this.control.store;
    const directRun = store.runs.get(taskRef);
    const ownedRun = directRun?.owner_ref === owner ? directRun : undefined;
    const directTeam = store.agentTeams.get(taskRef);
    const ownedTeam = directTeam?.owner_ref === owner ? directTeam : undefined;
    const directGoal = store.goals.get(taskRef);
    const ownedGoal = directGoal?.owner_ref === owner ? directGoal : undefined;
    let ownedPlan: Awaited<ReturnType<ControlPlane['plans']['get']>> | undefined;
    try {
      ownedPlan = await this.control.plans.get(owner, taskRef);
    } catch {
      ownedPlan = undefined;
    }

    const hasExplicitInput = Object.keys(input).length > 0;
    if (!ownedRun && !ownedTeam && !ownedGoal && !ownedPlan && !hasExplicitInput) {
      return undefined;
    }

    const subjectKind: TaskStatsSubjectKind =
      input.subject_kind ??
      (ownedTeam ? 'swarm' : ownedPlan ? 'plan' : ownedGoal ? 'goal' : ownedRun ? 'run' : 'task');

    const goalRef =
      input.goal_ref !== undefined
        ? input.goal_ref
        : ownedGoal?.ref ?? ownedRun?.goal_ref ?? ownedTeam?.goal_ref ?? ownedPlan?.goal_ref ?? null;
    const teamRef =
      input.team_ref !== undefined ? input.team_ref : ownedTeam?.team_ref ?? ownedRun?.team_ref ?? null;
    const runRef = input.run_ref !== undefined ? input.run_ref : ownedRun?.ref ?? null;
    const planRef = input.plan_ref !== undefined ? input.plan_ref : ownedPlan?.plan_ref ?? null;
    const botRef = input.bot_ref !== undefined ? input.bot_ref : ownedRun?.bot_ref ?? ownedTeam?.lead_bot_ref ?? null;

    // Collect related runs for aggregation
    const relatedRuns: Run[] = [];
    if (ownedRun) {
      relatedRuns.push(ownedRun);
      for (const r of store.runs.values()) {
        if (r.owner_ref === owner && r.parent_run_ref === ownedRun.ref) relatedRuns.push(r);
      }
    } else if (ownedTeam) {
      for (const r of store.runs.values()) {
        if (r.owner_ref === owner && r.team_ref === ownedTeam.team_ref) relatedRuns.push(r);
      }
    } else if (ownedGoal) {
      for (const r of store.runs.values()) {
        if (r.owner_ref === owner && r.goal_ref === ownedGoal.ref) relatedRuns.push(r);
      }
    } else if (ownedPlan) {
      const stepRunRefs = new Set(ownedPlan.steps.map((s) => s.run_ref).filter((x): x is string => Boolean(x)));
      for (const r of store.runs.values()) {
        if (r.owner_ref === owner && (stepRunRefs.has(r.ref) || (ownedPlan.goal_ref && r.goal_ref === ownedPlan.goal_ref))) {
          relatedRuns.push(r);
        }
      }
    }
    const relatedRunRefs = new Set(relatedRuns.map((r) => r.ref));
    if (runRef) relatedRunRefs.add(runRef);

    // 1. Timing breakdown + tool calls + code diff from run steps
    let totalMs = 0;
    let thinkingMs = 0;
    let toolMs = 0;
    let approvalWaitMs = 0;
    let queueMs = 0;

    const toolMap = new Map<string, { calls: number; succeeded: number; failed: number; duration_ms: number }>();
    const changedPathSet = new Set<string>();
    let linesAdded = 0;
    let linesDeleted = 0;

    for (const r of relatedRuns) {
      totalMs += runDurationMs(r, nowMs);
      if (r.queue_enqueued_at && r.queue_claimed_at) {
        const q = Date.parse(r.queue_claimed_at) - Date.parse(r.queue_enqueued_at);
        if (Number.isFinite(q) && q > 0) queueMs += Math.round(q);
      }
      const steps = store.runSteps.get(r.ref) ?? [];
      for (const step of steps) {
        const dur = stepDurationMs(step, nowMs);
        if (THINK_STEP_KINDS.has(step.kind)) thinkingMs += dur;
        else if (step.kind === 'approval_wait') approvalWaitMs += dur;
        else if (TOOL_STEP_KINDS.has(step.kind)) toolMs += dur;

        if (step.tool_name || TOOL_STEP_KINDS.has(step.kind)) {
          const toolName = step.tool_name ?? step.kind;
          const row = toolMap.get(toolName) ?? { calls: 0, succeeded: 0, failed: 0, duration_ms: 0 };
          row.calls += 1;
          if (step.status === 'done') row.succeeded += 1;
          else if (step.status === 'failed') row.failed += 1;
          row.duration_ms += dur;
          toolMap.set(toolName, row);
        }

        if (step.diff && step.diff.length > 0) {
          for (const d of step.diff) {
            if (d.path) changedPathSet.add(d.path);
            const counts = diffLineCounts(d.old_text, d.new_text);
            linesAdded += counts.added;
            linesDeleted += counts.deleted;
          }
        }
      }
    }

    // Apply explicit timing overrides if supplied
    if (input.timing) {
      if (input.timing.thinking_ms !== undefined) thinkingMs = nonNegInt(input.timing.thinking_ms);
      if (input.timing.tool_ms !== undefined) toolMs = nonNegInt(input.timing.tool_ms);
      if (input.timing.approval_wait_ms !== undefined) approvalWaitMs = nonNegInt(input.timing.approval_wait_ms);
      if (input.timing.queue_ms !== undefined) queueMs = nonNegInt(input.timing.queue_ms);
      if (input.timing.total_ms !== undefined) totalMs = nonNegInt(input.timing.total_ms);
    }
    const accounted = thinkingMs + toolMs + approvalWaitMs + queueMs;
    if (totalMs < accounted) totalMs = accounted;
    const otherMs = input.timing?.other_ms !== undefined ? nonNegInt(input.timing.other_ms) : Math.max(0, totalMs - accounted);

    // 2. Model & token & media & nullable cost breakdown
    type ModelAcc = {
      model_ref: string;
      provider_ref: string | null;
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      reasoning_tokens: number;
      known_cost_minor: number;
      has_unknown_cost: boolean;
      has_estimated_cost: boolean;
      has_any_cost_entry: boolean;
      currencies: Set<string>;
      media_units: Record<string, number>;
    };
    const modelMap = new Map<string, ModelAcc>();
    const getModel = (modelRef: string, providerRef?: string | null): ModelAcc => {
      let acc = modelMap.get(modelRef);
      if (!acc) {
        acc = {
          model_ref: modelRef,
          provider_ref: providerRef ?? null,
          input_tokens: 0,
          output_tokens: 0,
          cached_tokens: 0,
          reasoning_tokens: 0,
          known_cost_minor: 0,
          has_unknown_cost: false,
          has_estimated_cost: false,
          has_any_cost_entry: false,
          currencies: new Set<string>(),
          media_units: {},
        };
        modelMap.set(modelRef, acc);
      } else if (!acc.provider_ref && providerRef) {
        acc.provider_ref = providerRef;
      }
      return acc;
    };

    const usageEntries: UsageEntry[] = this.control.usage
      .listUsage(owner)
      .entries.filter(
        (e) =>
          (e.run_ref && relatedRunRefs.has(e.run_ref)) ||
          (teamRef && e.team_ref === teamRef) ||
          e.run_ref === taskRef,
      );

    for (const e of usageEntries) {
      const m = getModel(e.model_ref ?? e.runtime_kind ?? 'unknown', e.provider_ref ?? null);
      m.input_tokens += nonNegInt(e.input_tokens);
      m.output_tokens += nonNegInt(e.output_tokens);
      m.cached_tokens += nonNegInt(e.cache_read_tokens) + nonNegInt(e.cache_write_tokens);
      m.reasoning_tokens += nonNegInt(e.reasoning_tokens);
      m.has_any_cost_entry = true;
      if (e.cost_state !== 'unknown' && typeof e.cost_minor === 'number' && Number.isFinite(e.cost_minor)) {
        m.known_cost_minor += Math.round(e.cost_minor);
        if (e.cost_state === 'estimated') m.has_estimated_cost = true;
        if (e.currency) m.currencies.add(e.currency);
      } else {
        m.has_unknown_cost = true;
      }
    }

    if (input.models && input.models.length > 0) {
      for (const im of input.models) {
        const m = getModel(im.model_ref, im.provider_ref ?? null);
        m.input_tokens += nonNegInt(im.input_tokens);
        m.output_tokens += nonNegInt(im.output_tokens);
        m.cached_tokens += nonNegInt(im.cached_tokens);
        m.reasoning_tokens += nonNegInt(im.reasoning_tokens);
        mergeMediaUnits(m.media_units, im.media_units);
        m.has_any_cost_entry = true;
        const norm = normalizeNullableCost(im.cost_minor, im.cost_state);
        if (norm.cost_minor === null) {
          m.has_unknown_cost = true;
        } else {
          m.known_cost_minor += norm.cost_minor;
          if (norm.cost_state === 'estimated') m.has_estimated_cost = true;
          if (im.currency) m.currencies.add(im.currency);
        }
      }
    }

    const models: TaskModelUsageBreakdown[] = [...modelMap.values()].map((m) => {
      const isUnknown = !m.has_any_cost_entry || m.has_unknown_cost || m.currencies.size > 1;
      const currency = m.currencies.size === 1 ? [...m.currencies][0]! : m.currencies.size > 1 ? 'mixed' : null;
      return {
        model_ref: m.model_ref,
        provider_ref: m.provider_ref,
        input_tokens: m.input_tokens,
        output_tokens: m.output_tokens,
        cached_tokens: m.cached_tokens,
        reasoning_tokens: m.reasoning_tokens,
        total_tokens: m.input_tokens + m.output_tokens + m.cached_tokens + m.reasoning_tokens,
        cost_minor: isUnknown ? null : m.known_cost_minor,
        currency,
        cost_state: isUnknown ? 'unknown' : m.has_estimated_cost ? 'estimated' : 'actual',
        media_units: m.media_units,
      };
    });

    const totalMediaUnits: Record<string, number> = {};
    for (const m of models) mergeMediaUnits(totalMediaUnits, m.media_units);
    mergeMediaUnits(totalMediaUnits, input.media_units);

    const tokens = models.reduce(
      (acc, m) => ({
        input: acc.input + m.input_tokens,
        output: acc.output + m.output_tokens,
        cached: acc.cached + m.cached_tokens,
        reasoning: acc.reasoning + m.reasoning_tokens,
        total: acc.total + m.total_tokens,
      }),
      { input: 0, output: 0, cached: 0, reasoning: 0, total: 0 },
    );

    // Resolve top-level nullable cost (never fabricate 0)
    let costResolved = aggregateCostAcrossModels(models);
    if (input.cost_minor !== undefined || input.cost_state !== undefined) {
      const explicit = normalizeNullableCost(input.cost_minor, input.cost_state);
      costResolved = {
        cost_minor: explicit.cost_minor,
        currency: input.currency !== undefined ? input.currency : costResolved.currency,
        cost_state: explicit.cost_state,
      };
    }

    // 3. Tool distribution (merge explicit if provided)
    if (input.tools?.by_tool) {
      for (const it of input.tools.by_tool) {
        const row = toolMap.get(it.tool_name) ?? { calls: 0, succeeded: 0, failed: 0, duration_ms: 0 };
        row.calls += nonNegInt(it.calls);
        row.succeeded += nonNegInt(it.succeeded);
        row.failed += nonNegInt(it.failed);
        row.duration_ms += nonNegInt(it.duration_ms);
        toolMap.set(it.tool_name, row);
      }
    }
    const byTool: TaskToolUsageRow[] = [...toolMap.entries()]
      .map(([tool_name, r]) => ({
        tool_name,
        calls: r.calls,
        succeeded: r.succeeded,
        failed: r.failed,
        success_rate: roundRate(r.succeeded, r.succeeded + r.failed || r.calls),
        duration_ms: r.duration_ms,
      }))
      .sort((a, b) => b.calls - a.calls || a.tool_name.localeCompare(b.tool_name));
    const totalToolCalls = byTool.reduce((s, t) => s + t.calls, 0);
    const succeededToolCalls = byTool.reduce((s, t) => s + t.succeeded, 0);
    const failedToolCalls = byTool.reduce((s, t) => s + t.failed, 0);

    // 4. Code changes
    if (input.code_changes?.paths) {
      for (const p of input.code_changes.paths) if (p) changedPathSet.add(p);
    }
    const codeChanges: TaskCodeChanges = {
      files_modified:
        input.code_changes?.files_modified !== undefined
          ? nonNegInt(input.code_changes.files_modified)
          : changedPathSet.size,
      lines_added:
        input.code_changes?.lines_added !== undefined ? nonNegInt(input.code_changes.lines_added) : linesAdded,
      lines_deleted:
        input.code_changes?.lines_deleted !== undefined ? nonNegInt(input.code_changes.lines_deleted) : linesDeleted,
      paths: [...changedPathSet].sort(),
    };

    // 5. Artifacts produced
    const artifactByKind: Record<string, number> = {};
    const artifactRefSet = new Set<string>();
    for (const a of store.artifacts.values()) {
      if (a.owner_ref !== owner || a.trashed_at) continue;
      const matched =
        (a.run_ref && relatedRunRefs.has(a.run_ref)) ||
        (teamRef && a.team_ref === teamRef) ||
        (goalRef && a.goal_ref === goalRef) ||
        a.run_ref === taskRef;
      if (!matched) continue;
      artifactRefSet.add(a.artifact_ref);
      artifactByKind[a.kind] = (artifactByKind[a.kind] ?? 0) + 1;
    }
    if (input.artifacts?.artifact_refs) {
      for (const ref of input.artifacts.artifact_refs) artifactRefSet.add(ref);
    }
    if (input.artifacts?.by_kind) {
      for (const [k, v] of Object.entries(input.artifacts.by_kind)) {
        artifactByKind[k] = nonNegInt(v);
      }
    }
    const artifacts: TaskArtifactStats = {
      total:
        input.artifacts?.total !== undefined
          ? nonNegInt(input.artifacts.total)
          : Math.max(artifactRefSet.size, Object.values(artifactByKind).reduce((s, n) => s + n, 0)),
      by_kind: artifactByKind,
      artifact_refs: [...artifactRefSet],
    };

    // 6. Governance: human interventions, revisions, reconciles, approvals
    let approvalsRequested = 0;
    let approvalsApproved = 0;
    let approvalsDenied = 0;
    for (const ap of store.approvals.values()) {
      if (ap.owner_ref !== owner) continue;
      const matched = relatedRunRefs.has(ap.run_ref) || (teamRef && ap.team_ref === teamRef);
      if (!matched) continue;
      approvalsRequested += 1;
      if (ap.status === 'approved') approvalsApproved += 1;
      else if (ap.status === 'denied') approvalsDenied += 1;
    }
    let revisions = ownedPlan ? Math.max(0, ownedPlan.revision - 1) : 0;
    let reconciles = relatedRuns.filter((r) => Boolean(r.reconcile_outcome) || r.status === 'reconcile_required').length;
    let steerEvents = 0;
    for (const ev of store.events) {
      if (ev.correlation.owner_ref !== owner) continue;
      const matched =
        ev.aggregate_ref === taskRef ||
        (ev.correlation.run_ref && relatedRunRefs.has(ev.correlation.run_ref)) ||
        (teamRef && ev.correlation.team_ref === teamRef);
      if (!matched) continue;
      if (ev.event_type.includes('reconcil')) reconciles += 1;
      if (ev.event_type.includes('revise') || ev.event_type.includes('revised')) revisions += 1;
      if (ev.event_type.includes('steer') || ev.event_type.includes('intervention')) steerEvents += 1;
    }
    const humanInterventions = approvalsApproved + approvalsDenied + steerEvents;

    const governance: TaskGovernanceStats = {
      human_interventions:
        input.governance?.human_interventions !== undefined
          ? nonNegInt(input.governance.human_interventions)
          : humanInterventions,
      revisions: input.governance?.revisions !== undefined ? nonNegInt(input.governance.revisions) : revisions,
      reconciles: input.governance?.reconciles !== undefined ? nonNegInt(input.governance.reconciles) : reconciles,
      approvals_requested:
        input.governance?.approvals_requested !== undefined
          ? nonNegInt(input.governance.approvals_requested)
          : approvalsRequested,
      approvals_approved:
        input.governance?.approvals_approved !== undefined
          ? nonNegInt(input.governance.approvals_approved)
          : approvalsApproved,
      approvals_denied:
        input.governance?.approvals_denied !== undefined
          ? nonNegInt(input.governance.approvals_denied)
          : approvalsDenied,
    };

    // 7. Completion Evidence closure flag
    const evidenceRefSet = new Set<string>(input.completion_evidence_refs ?? []);
    for (const ev of store.evidence.values()) {
      if (ev.owner_ref !== owner) continue;
      if ((goalRef && ev.goal_ref === goalRef) || ev.source_ref === taskRef || (ev.source_ref && relatedRunRefs.has(ev.source_ref))) {
        evidenceRefSet.add(ev.ref);
      }
    }
    if (ownedPlan) {
      for (const s of ownedPlan.steps) {
        if (s.status === 'completed' && s.evidence_summary?.trim()) {
          evidenceRefSet.add(`${ownedPlan.plan_ref}:${s.step_id}`);
        }
      }
    }
    const hasCompletionEvidence =
      input.has_completion_evidence !== undefined ? Boolean(input.has_completion_evidence) : evidenceRefSet.size > 0;

    const nowIso = new Date(nowMs).toISOString();
    const startedAt =
      input.started_at ??
      ownedRun?.created_at ??
      ownedPlan?.created_at ??
      ownedTeam?.created_at ??
      ownedGoal?.created_at ??
      nowIso;
    const completedAt =
      input.completed_at ??
      ownedRun?.updated_at ??
      ownedPlan?.updated_at ??
      ownedTeam?.updated_at ??
      ownedGoal?.updated_at ??
      nowIso;

    return {
      schema: 'assistant.task_completion_stats.v1',
      task_ref: taskRef,
      owner_ref: owner,
      subject_kind: subjectKind,
      title:
        input.title?.trim() ||
        ownedPlan?.title ||
        ownedGoal?.title ||
        ownedTeam?.display_name ||
        ownedRun?.summary ||
        taskRef,
      status: input.status ?? ownedRun?.status ?? ownedPlan?.status ?? ownedGoal?.status ?? ownedTeam?.state ?? 'completed',
      goal_ref: goalRef,
      run_ref: runRef,
      plan_ref: planRef,
      team_ref: teamRef,
      bot_ref: botRef,
      timing: {
        total_ms: totalMs,
        thinking_ms: thinkingMs,
        tool_ms: toolMs,
        approval_wait_ms: approvalWaitMs,
        queue_ms: queueMs,
        other_ms: otherMs,
      },
      models,
      tokens,
      media_units: totalMediaUnits,
      cost_minor: costResolved.cost_minor,
      currency: costResolved.currency,
      cost_state: costResolved.cost_state,
      tools: {
        total_calls: totalToolCalls,
        succeeded_calls: succeededToolCalls,
        failed_calls: failedToolCalls,
        success_rate: roundRate(succeededToolCalls, succeededToolCalls + failedToolCalls || totalToolCalls),
        by_tool: byTool,
      },
      code_changes: codeChanges,
      artifacts,
      governance,
      has_completion_evidence: hasCompletionEvidence,
      completion_evidence_refs: [...evidenceRefSet],
      started_at: startedAt,
      completed_at: completedAt,
      recorded_at: nowIso,
      source,
    };
  }

  async record(
    owner: string,
    taskRef: string,
    input: TaskStatsRecordInput = {},
    nowMs = Date.now(),
  ): Promise<{ created: boolean; record: TaskCompletionStatsRecord }> {
    this.assertUnlockedWritable(owner);
    if (!taskRef.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'task_ref is required.');
    }
    const existing = this.records.get(this.key(owner, taskRef)) ?? (await this.loadOneFromDb(owner, taskRef));
    const record = await this.aggregate(owner, taskRef, input, 'recorded', nowMs);
    if (!record) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Unable to synthesize or record task stats without payload or matching entity.');
    }

    if (this.db) {
      await this.db.execute(sql`
        INSERT INTO assistant_task_completion_stats (
          task_ref, owner_ref, subject_kind, title, status,
          total_duration_ms, total_tokens, cost_minor, currency,
          has_completion_evidence, payload_json, completed_at, created_at, updated_at
        ) VALUES (
          ${record.task_ref}, ${owner}, ${record.subject_kind}, ${record.title}, ${record.status},
          ${record.timing.total_ms}, ${record.tokens.total}, ${record.cost_minor}, ${record.currency},
          ${record.has_completion_evidence ? 1 : 0}, ${JSON.stringify(record)}::jsonb,
          ${record.completed_at}, ${record.recorded_at}, ${record.recorded_at}
        )
        ON CONFLICT (task_ref) DO UPDATE SET
          subject_kind = EXCLUDED.subject_kind,
          title = EXCLUDED.title,
          status = EXCLUDED.status,
          total_duration_ms = EXCLUDED.total_duration_ms,
          total_tokens = EXCLUDED.total_tokens,
          cost_minor = EXCLUDED.cost_minor,
          currency = EXCLUDED.currency,
          has_completion_evidence = EXCLUDED.has_completion_evidence,
          payload_json = EXCLUDED.payload_json,
          completed_at = EXCLUDED.completed_at,
          updated_at = EXCLUDED.updated_at
      `);
    }
    this.records.set(this.key(owner, taskRef), structuredClone(record));
    this.control.store.emit(
      'stats.task_completion.recorded',
      record.task_ref,
      {
        owner_ref: owner,
        ...(record.run_ref ? { run_ref: record.run_ref } : {}),
        ...(record.team_ref ? { team_ref: record.team_ref } : {}),
        ...(record.goal_ref ? { goal_ref: record.goal_ref } : {}),
      },
      {
        subject_kind: record.subject_kind,
        status: record.status,
        total_duration_ms: record.timing.total_ms,
        total_tokens: record.tokens.total,
        cost_minor: record.cost_minor,
        has_completion_evidence: record.has_completion_evidence,
      },
    );
    return { created: !existing, record };
  }

  async get(owner: string, taskRef: string, nowMs = Date.now()): Promise<TaskCompletionStatsRecord> {
    const cached = this.records.get(this.key(owner, taskRef));
    if (cached) return structuredClone(cached);
    const fromDb = await this.loadOneFromDb(owner, taskRef);
    if (fromDb) return structuredClone(fromDb);
    const synthesized = await this.aggregate(owner, taskRef, {}, 'synthesized', nowMs);
    if (!synthesized) {
      throw new ControlPlaneApiError(404, 'not_found', `Task stats not found for ${taskRef}.`);
    }
    return synthesized;
  }

  async list(owner: string, query: TaskStatsListQuery = {}, nowMs = Date.now()) {
    const days = Math.min(90, Math.max(1, nonNegInt(query.days, 30)));
    const limit = Math.min(200, Math.max(1, nonNegInt(query.limit, 50)));
    const kindFilter = query.kind?.trim() || undefined;
    if (kindFilter && !(TASK_STATS_SUBJECT_KINDS as readonly string[]).includes(kindFilter)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown task stats kind: ${kindFilter}.`);
    }

    const persisted = await this.loadAllFromDb(owner);
    const byRef = new Map<string, TaskCompletionStatsRecord>();
    for (const r of persisted) byRef.set(r.task_ref, r);

    // Also include synthesized stats for terminal runs not yet explicitly recorded
    for (const r of this.control.store.runs.values()) {
      if (r.owner_ref !== owner || byRef.has(r.ref)) continue;
      if (['completed', 'failed', 'cancelled', 'permission_denied'].includes(r.status)) {
        const synth = await this.aggregate(owner, r.ref, {}, 'synthesized', nowMs);
        if (synth) byRef.set(synth.task_ref, synth);
      }
    }

    const sinceMs = nowMs - days * DAY_MS;
    const filtered = [...byRef.values()]
      .filter((r) => (!kindFilter || r.subject_kind === kindFilter) && Date.parse(r.completed_at) >= sinceMs)
      .sort((a, b) => b.completed_at.localeCompare(a.completed_at));

    const items = filtered.slice(0, limit);

    let completedTasks = 0;
    let withEvidenceCount = 0;
    let totalDurationMs = 0;
    let totalTokens = 0;
    let knownCostMinor = 0;
    let costKnownTasks = 0;
    let costUnknownTasks = 0;
    const currencies = new Set<string>();
    let toolCallsSum = 0;
    let toolSucceededSum = 0;
    let totalFilesModified = 0;
    let totalLinesAdded = 0;
    let totalLinesDeleted = 0;
    let totalArtifacts = 0;
    let totalHumanInterventions = 0;

    type DayBucket = {
      date: string;
      tasks: number;
      completed: number;
      total_duration_ms: number;
      total_tokens: number;
      known_cost_minor: number | null;
      _cost_sum: number;
      _cost_known: number;
      cost_unknown_tasks: number;
      with_evidence_count: number;
    };
    const perDay = new Map<string, DayBucket>();
    const getDay = (date: string): DayBucket => {
      let b = perDay.get(date);
      if (!b) {
        b = {
          date,
          tasks: 0,
          completed: 0,
          total_duration_ms: 0,
          total_tokens: 0,
          known_cost_minor: null,
          _cost_sum: 0,
          _cost_known: 0,
          cost_unknown_tasks: 0,
          with_evidence_count: 0,
        };
        perDay.set(date, b);
      }
      return b;
    };

    for (const r of filtered) {
      const isCompleted = r.status === 'completed';
      if (isCompleted) completedTasks += 1;
      if (r.has_completion_evidence) withEvidenceCount += 1;
      totalDurationMs += r.timing.total_ms;
      totalTokens += r.tokens.total;
      if (r.cost_minor !== null) {
        knownCostMinor += r.cost_minor;
        costKnownTasks += 1;
        if (r.currency) currencies.add(r.currency);
      } else {
        costUnknownTasks += 1;
      }
      toolCallsSum += r.tools.succeeded_calls + r.tools.failed_calls || r.tools.total_calls;
      toolSucceededSum += r.tools.succeeded_calls;
      totalFilesModified += r.code_changes.files_modified;
      totalLinesAdded += r.code_changes.lines_added;
      totalLinesDeleted += r.code_changes.lines_deleted;
      totalArtifacts += r.artifacts.total;
      totalHumanInterventions += r.governance.human_interventions;

      const day = getDay(r.completed_at.slice(0, 10));
      day.tasks += 1;
      if (isCompleted) day.completed += 1;
      day.total_duration_ms += r.timing.total_ms;
      day.total_tokens += r.tokens.total;
      if (r.cost_minor !== null) {
        day._cost_sum += r.cost_minor;
        day._cost_known += 1;
      } else {
        day.cost_unknown_tasks += 1;
      }
      if (r.has_completion_evidence) day.with_evidence_count += 1;
    }

    const trends = [...perDay.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(({ _cost_sum, _cost_known, ...rest }) => ({
        ...rest,
        known_cost_minor: _cost_known > 0 && rest.cost_unknown_tasks === 0 ? _cost_sum : null,
      }));

    return {
      schema: 'assistant.task_stats_list.v1' as const,
      generated_at: new Date(nowMs).toISOString(),
      days,
      total: filtered.length,
      summary: {
        total_tasks: filtered.length,
        completed_tasks: completedTasks,
        with_evidence_count: withEvidenceCount,
        evidence_rate: roundRate(withEvidenceCount, filtered.length),
        total_duration_ms: totalDurationMs,
        avg_duration_ms: filtered.length > 0 ? Math.round(totalDurationMs / filtered.length) : null,
        total_tokens: totalTokens,
        /** Null if no tasks have known cost or if any task has unknown cost / mixed currency. */
        cost_minor: costKnownTasks > 0 && costUnknownTasks === 0 && currencies.size <= 1 ? knownCostMinor : null,
        known_cost_minor: costKnownTasks > 0 && currencies.size <= 1 ? knownCostMinor : null,
        cost_unknown_tasks: costUnknownTasks,
        currency: currencies.size === 1 ? [...currencies][0]! : currencies.size > 1 ? 'mixed' : null,
        avg_tool_success_rate: roundRate(toolSucceededSum, toolCallsSum),
        total_files_modified: totalFilesModified,
        total_lines_added: totalLinesAdded,
        total_lines_deleted: totalLinesDeleted,
        total_artifacts: totalArtifacts,
        total_human_interventions: totalHumanInterventions,
      },
      trends,
      items,
    };
  }
}

const taskStatsServices = new WeakMap<ControlPlane, TaskStatsService>();

export function taskStatsFor(control: ControlPlane): TaskStatsService {
  let svc = taskStatsServices.get(control);
  if (!svc) {
    svc = new TaskStatsService(control);
    taskStatsServices.set(control, svc);
  }
  return svc;
}

export async function attachTaskStatsDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await taskStatsFor(control).attach(db);
}
