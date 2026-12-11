import type { AgentTeam, ChatMessage, ControlPlane, Run } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { gatewayBudgetLimits } from '../gateway/budget.js';
import { budgetsFor } from '../routines/budgets.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import { threadKey } from '../shared/threads.js';
import { runDurationMs } from '../stats/rollup.js';
import { collaborationFor, teamsFor } from './service.js';

export type SwarmWorkerStatusLight = 'working' | 'waiting' | 'blocked' | 'paused' | 'failed' | 'idle';

export type SwarmGoalProjection = {
  goal_ref: string;
  title: string;
  status: string;
  success_criteria: string;
  has_completion_evidence: boolean;
  completion_evidence_count: number;
};

export type SwarmWorkerWorktreeProjection = {
  worktree_ref: string;
  branch: string;
  base_branch: string;
  path_label: string;
  lease_status: string;
  ahead_count: number;
  behind_count: number;
  dirty_file_count: number;
};

export type SwarmWorkerProjection = {
  worker_ref: string;
  handle: string;
  display_name: string;
  kind: 'bot' | 'herdr_agent';
  role: 'lead' | 'member' | 'reviewer';
  model_ref: string | null;
  status_light: SwarmWorkerStatusLight;
  active_run_ref: string | null;
  worktree: SwarmWorkerWorktreeProjection | null;
  duration_ms: number;
  tokens: {
    input: number;
    output: number;
    cached: number;
    total: number;
  };
  /** Strictly null when unknown; never fabricated as 0. */
  cost_minor: number | null;
  currency: string | null;
  last_activity_at: string | null;
};

export type SwarmWorkGroupProjection = {
  group_id: string;
  title: string;
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'idle';
  worker_refs: string[];
  run_refs: string[];
  depends_on: string[];
  progress: {
    done: number;
    total: number;
  };
};

export type SwarmBoardMessageProjection = {
  seq: number;
  seq_label: string;
  message_ref: string;
  author: {
    kind: ChatMessage['author']['kind'];
    ref: string | null;
    display_name: string;
  };
  body: string;
  mentions: string[];
  is_broadcast: boolean;
  is_done: boolean;
  attachments: string[];
  created_at: string;
};

export type SwarmArtifactTimelineItem = {
  artifact_ref: string;
  kind: string;
  title: string;
  mime: string;
  size_bytes: number;
  worker_ref: string | null;
  run_ref: string | null;
  thumb_path: string | null;
  content_path: string;
  is_visual: boolean;
  created_at: string;
};

export type SwarmBoardOrchestrationProjection = {
  status: 'idle' | 'active' | 'suspended_for_ruling';
  consecutive_auto_turns: number;
  max_auto_turns: number;
  ruling_ref: string | null;
};

export type SwarmViewProjection = {
  schema: 'assistant.swarm_view.v1';
  team_ref: string;
  display_name: string;
  purpose: string;
  state: AgentTeam['state'];
  collaboration_mode: string | null;
  playbook_id: string | null;
  group_ref: string | null;
  generated_at: string;
  goal: SwarmGoalProjection | null;
  workers: SwarmWorkerProjection[];
  work_groups: SwarmWorkGroupProjection[];
  dependencies: Array<{ from: string; to: string; kind: string; status: string }>;
  board_messages: SwarmBoardMessageProjection[];
  artifact_timeline: SwarmArtifactTimelineItem[];
  orchestration: SwarmBoardOrchestrationProjection;
  summary: {
    worker_count: number;
    working_count: number;
    waiting_count: number;
    blocked_count: number;
    board_message_count: number;
    artifact_count: number;
    total_tokens: number;
    cost_minor: number | null;
    currency: string | null;
  };
};

export type SwarmBoardPostInput = {
  body?: string;
  author_kind?: 'user' | 'bot' | 'system';
  author_ref?: string;
  attachments?: string[];
  wake_mentions?: boolean;
  max_auto_turns?: number;
};

export type SwarmBoardWokenBot = {
  bot_ref: string;
  status: 'enqueued' | 'skipped' | 'suspended_for_ruling' | 'budget_exceeded';
  message_ref?: string;
  reservation_ref?: string;
  reason?: string;
};

export type SwarmBoardPendingRuling = {
  ruling_ref: string;
  team_ref: string;
  reason: 'turn_cap';
  question: string;
  created_at: string;
};

type SwarmBoardOrchRecord = {
  owner_ref: string;
  team_ref: string;
  status: 'idle' | 'active' | 'suspended_for_ruling';
  consecutive_auto_turns: number;
  max_auto_turns: number;
  pending_ruling: SwarmBoardPendingRuling | null;
};

const DEFAULT_MAX_AUTO_TURNS = 4;
const orchestrationStores = new WeakMap<ControlPlane, Map<string, SwarmBoardOrchRecord>>();

function orchStoreFor(control: ControlPlane): Map<string, SwarmBoardOrchRecord> {
  let map = orchestrationStores.get(control);
  if (!map) {
    map = new Map();
    orchestrationStores.set(control, map);
  }
  return map;
}

function getOrCreateOrch(control: ControlPlane, owner: string, teamRef: string): SwarmBoardOrchRecord {
  const map = orchStoreFor(control);
  const key = `${owner}:${teamRef}`;
  let record = map.get(key);
  if (!record) {
    record = {
      owner_ref: owner,
      team_ref: teamRef,
      status: 'idle',
      consecutive_auto_turns: 0,
      max_auto_turns: DEFAULT_MAX_AUTO_TURNS,
      pending_ruling: null,
    };
    map.set(key, record);
  }
  return record;
}

export function getSwarmBoardOrchestration(
  control: ControlPlane,
  owner: string,
  teamRef: string,
): SwarmBoardOrchestrationProjection {
  const rec = orchStoreFor(control).get(`${owner}:${teamRef}`);
  if (!rec) {
    return { status: 'idle', consecutive_auto_turns: 0, max_auto_turns: DEFAULT_MAX_AUTO_TURNS, ruling_ref: null };
  }
  return {
    status: rec.status,
    consecutive_auto_turns: rec.consecutive_auto_turns,
    max_auto_turns: rec.max_auto_turns,
    ruling_ref: rec.pending_ruling?.ruling_ref ?? null,
  };
}

export function listSwarmBoardPendingRulings(control: ControlPlane, owner: string): SwarmBoardPendingRuling[] {
  const out: SwarmBoardPendingRuling[] = [];
  for (const rec of orchStoreFor(control).values()) {
    if (rec.owner_ref === owner && rec.status === 'suspended_for_ruling' && rec.pending_ruling) {
      out.push({ ...rec.pending_ruling });
    }
  }
  return out;
}

export function resolveSwarmBoardRuling(
  control: ControlPlane,
  owner: string,
  teamRef: string,
  decision: 'continue' | 'stop',
): SwarmBoardOrchestrationProjection {
  const rec = getOrCreateOrch(control, owner, teamRef);
  rec.pending_ruling = null;
  rec.consecutive_auto_turns = 0;
  rec.status = decision === 'continue' ? 'active' : 'idle';
  return getSwarmBoardOrchestration(control, owner, teamRef);
}

function clampAutoTurns(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(6, Math.floor(raw)));
}

function wakeEstimateMinor(): number {
  const raw = process.env.LARES_SWARM_WAKE_ESTIMATE_MINOR;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0) return parsed;
  }
  return 10;
}

const ACTIVE_RUN_STATUSES = new Set(['accepted', 'running']);
const BLOCKED_RUN_STATUSES = new Set(['waiting_approval', 'unknown', 'reconcile_required']);
const FAILED_RUN_STATUSES = new Set(['failed', 'permission_denied']);
const VISUAL_ARTIFACT_KINDS = new Set(['image', 'video', 'model']);
const MENTION_RE = /(?:^|[\s([{"'])@([a-zA-Z0-9._-]+)/g;

export function extractBoardMentions(body: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(MENTION_RE)) {
    const handle = (match[1] ?? '').trim();
    if (!handle) continue;
    const lower = handle.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(handle);
    }
  }
  return out;
}

function toHandle(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || raw.trim().toLowerCase();
}

function resolveAuthorDisplayName(control: ControlPlane, author: ChatMessage['author']): string {
  if (author.kind === 'bot' && author.ref) {
    return control.store.bots.get(author.ref)?.display_name ?? author.ref;
  }
  if (author.kind === 'user') return author.ref ?? 'coordinator';
  if (author.kind === 'system') return author.ref ?? 'system';
  return author.ref ?? 'external';
}

function projectBoardMessage(control: ControlPlane, msg: ChatMessage): SwarmBoardMessageProjection {
  const mentions = extractBoardMentions(msg.body);
  const lowerMentions = mentions.map((m) => m.toLowerCase());
  return {
    seq: msg.seq,
    seq_label: `#${msg.seq}`,
    message_ref: msg.message_ref,
    author: {
      kind: msg.author.kind,
      ref: msg.author.ref ?? null,
      display_name: resolveAuthorDisplayName(control, msg.author),
    },
    body: msg.body,
    mentions,
    is_broadcast: lowerMentions.includes('all'),
    is_done: /\[done\]/i.test(msg.body),
    attachments: [...(msg.attachments ?? [])],
    created_at: msg.created_at,
  };
}

function workerStatusLight(teamState: AgentTeam['state'], workerRuns: Run[], botLiveState?: string): SwarmWorkerStatusLight {
  if (teamState === 'paused') return 'paused';
  if (workerRuns.some((r) => ACTIVE_RUN_STATUSES.has(r.status))) return 'working';
  if (workerRuns.some((r) => BLOCKED_RUN_STATUSES.has(r.status))) return 'blocked';
  if (workerRuns.some((r) => r.queue_state === 'queued')) return 'waiting';
  if (workerRuns.length > 0 && workerRuns.every((r) => FAILED_RUN_STATUSES.has(r.status))) return 'failed';
  if (botLiveState === 'busy') return 'working';
  if (workerRuns.length > 0) return 'waiting';
  return 'idle';
}

export function projectSwarmView(control: ControlPlane, owner: string, teamRef: string, nowMs = Date.now()): SwarmViewProjection {
  const team = teamsFor(control).get(owner, teamRef);
  const store = control.store;

  // 1. Goal projection
  let goal: SwarmGoalProjection | null = null;
  if (team.goal_ref) {
    const g = store.goals.get(team.goal_ref);
    if (g && g.owner_ref === owner) {
      let evCount = 0;
      for (const ev of store.evidence.values()) {
        if (ev.owner_ref === owner && ev.goal_ref === g.ref) evCount += 1;
      }
      goal = {
        goal_ref: g.ref,
        title: g.title,
        status: g.status,
        success_criteria: g.success_criteria,
        has_completion_evidence: evCount > 0,
        completion_evidence_count: evCount,
      };
    }
  }

  // 2. Collect team runs & usage entries
  const teamRuns = [...store.runs.values()].filter((r) => r.owner_ref === owner && r.team_ref === teamRef);
  const teamRunRefs = new Set(teamRuns.map((r) => r.ref));
  const usageEntries = control.usage
    .listUsage(owner)
    .entries.filter((e) => e.team_ref === teamRef || (e.run_ref && teamRunRefs.has(e.run_ref)));

  // 3. Project workers roster
  const workers: SwarmWorkerProjection[] = team.members.map((member) => {
    const bot = member.kind === 'bot' ? store.bots.get(member.member_ref) : undefined;
    const herdr = member.kind === 'herdr_agent' ? store.herdrPanes.get(member.member_ref) : undefined;
    const displayName = bot?.display_name ?? herdr?.agent_ref ?? member.member_ref;
    const workerRuns = teamRuns
      .filter((r) => r.bot_ref === member.member_ref || (member.role === 'lead' && !r.bot_ref))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const workerRunRefSet = new Set(workerRuns.map((r) => r.ref));
    const activeRun = workerRuns.find((r) => ACTIVE_RUN_STATUSES.has(r.status) || BLOCKED_RUN_STATUSES.has(r.status)) ?? null;

    // Resolve worktree (never expose local_dir)
    const wtRef = activeRun?.worktree_ref ?? workerRuns.find((r) => r.worktree_ref)?.worktree_ref;
    let wt = wtRef ? store.worktrees.get(wtRef) : undefined;
    if (!wt) {
      wt = [...store.worktrees.values()].find(
        (w) =>
          w.owner_ref === owner &&
          (w.team_ref === teamRef || (w.active_writer_run_ref && workerRunRefSet.has(w.active_writer_run_ref))),
      );
    }
    const worktree: SwarmWorkerWorktreeProjection | null = wt
      ? {
          worktree_ref: wt.worktree_ref,
          branch: wt.branch,
          base_branch: wt.base_branch,
          path_label: wt.worktree_path_label,
          lease_status: wt.lease_status,
          ahead_count: wt.ahead_count,
          behind_count: wt.behind_count,
          dirty_file_count: wt.dirty_file_count,
        }
      : null;

    // Aggregate usage for this worker
    const workerUsage = usageEntries.filter(
      (e) => e.bot_ref === member.member_ref || (e.run_ref && workerRunRefSet.has(e.run_ref)),
    );
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedTokens = 0;
    let knownCost = 0;
    let hasUnknownCost = false;
    let hasAnyCost = false;
    const currencies = new Set<string>();
    let latestModel: string | null = bot?.model_override?.model ?? null;

    for (const e of workerUsage) {
      inputTokens += e.input_tokens ?? 0;
      outputTokens += e.output_tokens ?? 0;
      cachedTokens += (e.cache_read_tokens ?? 0) + (e.cache_write_tokens ?? 0);
      if (!latestModel && e.model_ref) latestModel = e.model_ref;
      hasAnyCost = true;
      if (e.cost_state !== 'unknown' && typeof e.cost_minor === 'number' && Number.isFinite(e.cost_minor)) {
        knownCost += Math.round(e.cost_minor);
        if (e.currency) currencies.add(e.currency);
      } else {
        hasUnknownCost = true;
      }
    }

    const durationMs = workerRuns.reduce((sum, r) => sum + runDurationMs(r, nowMs), 0);
    const costMinor = hasAnyCost && !hasUnknownCost && currencies.size <= 1 ? knownCost : null;
    const currency = currencies.size === 1 ? [...currencies][0]! : currencies.size > 1 ? 'mixed' : null;
    const lastActivityAt = workerRuns[0]?.updated_at ?? bot?.updated_at ?? member.joined_at ?? null;

    return {
      worker_ref: member.member_ref,
      handle: toHandle(bot?.display_name ?? member.member_ref),
      display_name: displayName,
      kind: member.kind,
      role: member.role,
      model_ref: latestModel,
      status_light: workerStatusLight(team.state, workerRuns, bot?.live_owner_state),
      active_run_ref: activeRun?.ref ?? null,
      worktree,
      duration_ms: durationMs,
      tokens: {
        input: inputTokens,
        output: outputTokens,
        cached: cachedTokens,
        total: inputTokens + outputTokens + cachedTokens,
      },
      cost_minor: costMinor,
      currency,
      last_activity_at: lastActivityAt,
    };
  });

  // 4. Work groups & dependencies
  const dependencies: Array<{ from: string; to: string; kind: string; status: string }> = [];
  for (const dep of team.dependencies ?? []) {
    const raw = dep as Record<string, unknown>;
    dependencies.push({
      from: String(raw.from ?? raw.from_ref ?? raw.source ?? ''),
      to: String(raw.to ?? raw.to_ref ?? raw.target ?? ''),
      kind: String(raw.kind ?? raw.type ?? 'depends_on'),
      status: String(raw.status ?? 'active'),
    });
  }
  for (const ho of team.handoffs ?? []) {
    const raw = ho as Record<string, unknown>;
    dependencies.push({
      from: String(raw.from_member_ref ?? raw.from ?? ''),
      to: String(raw.to_member_ref ?? raw.to ?? ''),
      kind: 'handoff',
      status: String(raw.status ?? 'active'),
    });
  }

  const groupMap = new Map<string, SwarmWorkGroupProjection>();
  for (const r of teamRuns) {
    const groupId = r.parent_run_ref ? `group:${r.parent_run_ref}` : `role:${r.role}`;
    const existing = groupMap.get(groupId) ?? {
      group_id: groupId,
      title: r.parent_run_ref ? `Subtask Group (${r.parent_run_ref})` : `Work Group: ${r.role}`,
      status: 'idle' as SwarmWorkGroupProjection['status'],
      worker_refs: [],
      run_refs: [],
      depends_on: r.parent_run_ref ? [r.parent_run_ref] : [],
      progress: { done: 0, total: 0 },
    };
    existing.run_refs.push(r.ref);
    if (r.bot_ref && !existing.worker_refs.includes(r.bot_ref)) existing.worker_refs.push(r.bot_ref);
    existing.progress.total += 1;
    if (r.status === 'completed') existing.progress.done += 1;
    groupMap.set(groupId, existing);
  }
  if (groupMap.size === 0) {
    groupMap.set('group:primary', {
      group_id: 'group:primary',
      title: team.display_name,
      status: team.state === 'paused' ? 'waiting' : 'idle',
      worker_refs: workers.map((w) => w.worker_ref),
      run_refs: [],
      depends_on: [],
      progress: { done: 0, total: 0 },
    });
  }
  const workGroups: SwarmWorkGroupProjection[] = [...groupMap.values()].map((g) => {
    const runsInGroup = teamRuns.filter((r) => g.run_refs.includes(r.ref));
    let status: SwarmWorkGroupProjection['status'] = g.status;
    if (runsInGroup.some((r) => ACTIVE_RUN_STATUSES.has(r.status))) status = 'running';
    else if (runsInGroup.some((r) => BLOCKED_RUN_STATUSES.has(r.status))) status = 'waiting';
    else if (runsInGroup.some((r) => FAILED_RUN_STATUSES.has(r.status))) status = 'failed';
    else if (runsInGroup.length > 0 && runsInGroup.every((r) => r.status === 'completed')) status = 'completed';
    return { ...g, status };
  });

  // 5. Shared @mention board messages
  const rawMessages = store.chatMessages.get(threadKey('team', teamRef)) ?? [];
  const boardMessages = rawMessages.map((m) => projectBoardMessage(control, m));

  // 6. Artifact timeline
  const locked = store.deviceLocked.get(owner) ?? false;
  const artifactTimeline: SwarmArtifactTimelineItem[] = [];
  for (const a of store.artifacts.values()) {
    if (a.owner_ref !== owner || a.trashed_at) continue;
    const belongs =
      a.team_ref === teamRef ||
      (a.run_ref && teamRunRefs.has(a.run_ref)) ||
      (team.goal_ref && a.goal_ref === team.goal_ref);
    if (!belongs) continue;
    const projected = control.artifacts.project(a, locked);
    artifactTimeline.push({
      artifact_ref: projected.artifact_ref,
      kind: projected.kind,
      title: projected.title,
      mime: projected.mime,
      size_bytes: projected.size_bytes,
      worker_ref: projected.bot_ref ?? null,
      run_ref: projected.run_ref ?? null,
      thumb_path: projected.preview.thumb_path ?? null,
      content_path: projected.content_path,
      is_visual: VISUAL_ARTIFACT_KINDS.has(projected.kind),
      created_at: projected.created_at,
    });
  }
  artifactTimeline.sort((a, b) => a.created_at.localeCompare(b.created_at));

  // 7. Summary
  const totalTokens = workers.reduce((s, w) => s + w.tokens.total, 0);
  const costCurrencies = new Set(workers.map((w) => w.currency).filter((c): c is string => Boolean(c)));
  const allWorkersCostKnown = workers.length > 0 && workers.every((w) => w.cost_minor !== null);
  const summaryCostMinor =
    allWorkersCostKnown && costCurrencies.size <= 1
      ? workers.reduce((s, w) => s + (w.cost_minor ?? 0), 0)
      : null;

  return {
    schema: 'assistant.swarm_view.v1',
    team_ref: team.team_ref,
    display_name: team.display_name,
    purpose: team.purpose,
    state: team.state,
    collaboration_mode: team.collaboration_mode ?? null,
    playbook_id: team.playbook_id ?? null,
    group_ref: team.group_ref ?? null,
    generated_at: new Date(nowMs).toISOString(),
    goal,
    workers,
    work_groups: workGroups,
    dependencies,
    board_messages: boardMessages,
    artifact_timeline: artifactTimeline,
    orchestration: getSwarmBoardOrchestration(control, owner, team.team_ref),
    summary: {
      worker_count: workers.length,
      working_count: workers.filter((w) => w.status_light === 'working').length,
      waiting_count: workers.filter((w) => w.status_light === 'waiting').length,
      blocked_count: workers.filter((w) => w.status_light === 'blocked').length,
      board_message_count: boardMessages.length,
      artifact_count: artifactTimeline.length,
      total_tokens: totalTokens,
      cost_minor: summaryCostMinor,
      currency: costCurrencies.size === 1 ? [...costCurrencies][0]! : costCurrencies.size > 1 ? 'mixed' : null,
    },
  };
}

const pendingBoardPosts = new WeakMap<ControlPlane, Map<string, Promise<void>>>();

export async function postSwarmBoardMessage(
  control: ControlPlane,
  owner: string,
  teamRef: string,
  input: SwarmBoardPostInput,
  idempotencyKey?: string,
) {
  let pending = pendingBoardPosts.get(control);
  if (!pending) {
    pending = new Map();
    pendingBoardPosts.set(control, pending);
  }
  const partition = JSON.stringify([owner, teamRef]);
  const previous = pending.get(partition) ?? Promise.resolve();
  const operation = previous.then(() => writeBoardMessage(control, owner, teamRef, input, idempotencyKey));
  const settled = operation.then(() => {}, () => {});
  pending.set(partition, settled);
  try {
    return await operation;
  } finally {
    if (pending.get(partition) === settled) pending.delete(partition);
  }
}

function assertBoardUnlocked(control: ControlPlane, owner: string) {
  if (control.store.deviceLocked.get(owner)) {
    throw new ControlPlaneApiError(
      423,
      'device_locked',
      'Device is locked; posting to swarm board is blocked.',
      false,
      'unlock_device',
    );
  }
}

async function writeBoardMessage(
  control: ControlPlane,
  owner: string,
  teamRef: string,
  input: SwarmBoardPostInput,
  idempotencyKey?: string,
) {
  control.assertWritable();
  assertBoardUnlocked(control, owner);
  const team = teamsFor(control).require(owner, teamRef);
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Swarm board message body is required.');
  }
  const authorKind = input.author_kind === 'bot' || input.author_kind === 'system' ? input.author_kind : 'user';
  const authorRef = input.author_ref?.trim() || (authorKind === 'user' ? owner : undefined);
  const attachments = Array.isArray(input.attachments)
    ? input.attachments.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
  const wakeMentions = input.wake_mentions === true;

  // Match @mentions against team roster (by handle, member_ref, or display_name)
  const rawMentions = extractBoardMentions(body);
  const roster = team.members.map((m) => {
    const bot = m.kind === 'bot' ? control.store.bots.get(m.member_ref) : undefined;
    const displayName = bot?.display_name ?? m.member_ref;
    return {
      worker_ref: m.member_ref,
      kind: m.kind,
      handle: toHandle(displayName),
      display_name_lower: displayName.toLowerCase(),
      ref_lower: m.member_ref.toLowerCase(),
    };
  });
  const resolvedMentions = rawMentions.map((mention) => {
    const lower = mention.toLowerCase();
    if (lower === 'all') {
      return { handle: mention, worker_ref: 'all', matched: true };
    }
    const found = roster.find(
      (r) => r.handle === lower || r.ref_lower === lower || r.display_name_lower === lower,
    );
    return {
      handle: mention,
      worker_ref: found?.worker_ref ?? null,
      matched: Boolean(found),
    };
  });

  // Keyed posts replay the original board message. Waking bots always requires a key.
  const idem = idempotencyKey?.trim();
  if (wakeMentions && !idem) {
    throw new ControlPlaneApiError(
      400,
      'idempotency_key_required',
      'Swarm board post with wake_mentions=true requires an Idempotency-Key.',
    );
  }
  const idemScope = `${owner}:team:${teamRef}:swarm-board-post:${idem}`;
  const digest = computeDigest(
    JSON.stringify([teamRef, body, authorKind, authorRef ?? '', attachments, wakeMentions, input.max_auto_turns ?? null]),
  );
  const existing = idem ? control.store.mutationIdempotency.get(idemScope) : undefined;
  if (existing) {
    if (existing.digest !== digest) {
      throw new ControlPlaneApiError(
        409,
        'idempotency_conflict',
        'Same Idempotency-Key used with a different swarm board payload.',
      );
    }
    return { ...(existing.result as Record<string, unknown>), replayed: true };
  }

  if (!wakeMentions) {
    const created = control.store.addChatMessage('team', teamRef, {
      author: { kind: authorKind, ...(authorRef ? { ref: authorRef } : {}) },
      kind: 'text',
      body,
      delivery_state: 'delivered',
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    control.store.onMutation();
    const projected = projectBoardMessage(control, created);
    control.store.emit(
      'team.swarm_board.posted',
      teamRef,
      { owner_ref: owner, team_ref: teamRef, ...(team.goal_ref ? { goal_ref: team.goal_ref } : {}) },
      {
        seq: projected.seq,
        message_ref: projected.message_ref,
        mentions: projected.mentions,
        is_broadcast: projected.is_broadcast,
      },
      team.revision,
    );
    const result = {
      schema: 'assistant.swarm_board_post.v1' as const,
      team_ref: teamRef,
      seq: projected.seq,
      seq_label: projected.seq_label,
      message: projected,
      resolved_mentions: resolvedMentions,
      ...(idem ? { replayed: false } : {}),
    };
    if (idem) control.store.mutationIdempotency.set(idemScope, { digest, result });
    return result;
  }

  if (team.state !== 'active') {
    throw new ControlPlaneApiError(409, 'team_paused', 'Agent team is paused; cannot wake mentioned bots.');
  }

  const orch = getOrCreateOrch(control, owner, teamRef);
  if (input.max_auto_turns !== undefined) {
    orch.max_auto_turns = clampAutoTurns(input.max_auto_turns, orch.max_auto_turns);
  }
  if (orch.status === 'suspended_for_ruling') {
    throw new ControlPlaneApiError(
      409,
      'ruling_pending',
      'Swarm board auto-wake is suspended_for_ruling; resolve the human ruling before waking more bots.',
      false,
      'review_ruling',
      undefined,
      { status: 'suspended_for_ruling', team_ref: teamRef, ruling_ref: orch.pending_ruling?.ruling_ref ?? null },
    );
  }
  if (team.group_ref) {
    const linkedGroup = collaborationFor(control).social.svc.repo.get('group', team.group_ref, owner);
    if (linkedGroup) {
      const socialOrch = collaborationFor(control).social.svc.orch(owner, team.group_ref);
      if (socialOrch.status === 'suspended_for_ruling') {
        throw new ControlPlaneApiError(
          409,
          'ruling_pending',
          'Linked group orchestration is suspended_for_ruling.',
          false,
          'review_ruling',
          undefined,
          { status: 'suspended_for_ruling', team_ref: teamRef, group_ref: team.group_ref, ruling_ref: socialOrch.pending_ruling?.ruling_ref ?? null },
        );
      }
    }
  }

  // Human posts reset consecutive bot-to-bot auto-turn count (same contract as group-thread.ts).
  const startingAutoTurns = authorKind === 'user' ? 0 : orch.consecutive_auto_turns;
  const isBroadcast = rawMentions.some((m) => m.toLowerCase() === 'all');
  const candidateBotRefs: string[] = [];
  const seenTargets = new Set<string>();
  const addTarget = (ref: string | null) => {
    if (!ref || seenTargets.has(ref)) return;
    if (authorKind === 'bot' && authorRef === ref) return;
    const member = roster.find((r) => r.worker_ref === ref && r.kind === 'bot');
    if (!member) return;
    const bot = control.store.bots.get(ref);
    if (!bot || bot.owner_ref !== owner || bot.archived_at) return;
    seenTargets.add(ref);
    candidateBotRefs.push(ref);
  };
  if (isBroadcast) {
    for (const member of roster) {
      if (member.kind === 'bot') addTarget(member.worker_ref);
    }
  } else {
    for (const resolved of resolvedMentions) {
      if (resolved.matched && resolved.worker_ref && resolved.worker_ref !== 'all') {
        addTarget(resolved.worker_ref);
      }
    }
  }

  const remainingAllowance = Math.max(0, orch.max_auto_turns - startingAutoTurns);
  const withinBudgetCap = candidateBotRefs.slice(0, remainingAllowance);
  const exceededByBreaker = candidateBotRefs.slice(remainingAllowance);

  // Separate reconcile-blocked bots before reserving budget (never blindly wake unknown state).
  const readyToReserve: string[] = [];
  const preSkipped: SwarmBoardWokenBot[] = [];
  for (const botRef of withinBudgetCap) {
    const bot = control.store.bots.get(botRef)!;
    const hasUnknownRun = [...control.store.runs.values()].some(
      (r) => r.owner_ref === owner && r.bot_ref === botRef && (r.status === 'unknown' || r.status === 'reconcile_required'),
    );
    if (bot.delivery_state === 'unknown' || hasUnknownRun) {
      preSkipped.push({ bot_ref: botRef, status: 'skipped', reason: 'reconcile_required' });
      continue;
    }
    readyToReserve.push(botRef);
  }

  // 4-level budget reservation preflight (workspace | team | bot | run) BEFORE mutating or enqueuing turns.
  const limits = gatewayBudgetLimits();
  const estimate = wakeEstimateMinor();
  const acquiredReservations: Array<{ bot_ref: string; reservation_ref: string }> = [];
  try {
    for (const botRef of readyToReserve) {
      budgetsFor(control).assertAllowed(owner, { team_ref: teamRef, bot_ref: botRef });
      const wakeRunRef = id('run_wake');
      const rsv = await control.gateway.reservations.reserve(owner, wakeRunRef, botRef, estimate, limits, teamRef);
      acquiredReservations.push({ bot_ref: botRef, reservation_ref: rsv.reservation_ref });
    }
    // A lock can arrive while budget reservations are pending.
    assertBoardUnlocked(control, owner);
  } catch (err) {
    // Atomically release any earlier reservations in this batch before failing closed.
    for (const acq of acquiredReservations) {
      try {
        await control.gateway.reservations.update(owner, acq.reservation_ref, (ledger) => ledger.release(acq.reservation_ref));
      } catch {
        // Ignore cleanup failure when rethrowing preflight error.
      }
    }
    throw err;
  }

  // Persist board post once preflight passes.
  const created = control.store.addChatMessage('team', teamRef, {
    author: { kind: authorKind, ...(authorRef ? { ref: authorRef } : {}) },
    kind: 'text',
    body,
    delivery_state: 'delivered',
    ...(attachments.length > 0 ? { attachments } : {}),
  });
  control.store.onMutation();
  const projected = projectBoardMessage(control, created);

  // Enqueue turns on reserved bots.
  const wokenBots: SwarmBoardWokenBot[] = [...preSkipped];
  let enqueuedCount = 0;
  for (const acq of acquiredReservations) {
    const wakeBody = `[Swarm #${projected.seq} · ${team.display_name}] ${projected.author.display_name}: ${body}`.slice(0, 3900);
    try {
      const sent = control.sendBotMessage(owner, acq.bot_ref, { body: wakeBody }, `${idem}:wake:${acq.bot_ref}`);
      enqueuedCount += 1;
      wokenBots.push({
        bot_ref: acq.bot_ref,
        status: 'enqueued',
        message_ref: sent.message.message_ref,
        reservation_ref: acq.reservation_ref,
      });
    } catch (err) {
      try {
        await control.gateway.reservations.update(owner, acq.reservation_ref, (ledger) => ledger.release(acq.reservation_ref));
      } catch {
        // Ignore release error on busy skip.
      }
      wokenBots.push({
        bot_ref: acq.bot_ref,
        status: 'skipped',
        reason: err instanceof ControlPlaneApiError ? err.code : 'dispatch_failed',
      });
    }
  }

  orch.consecutive_auto_turns = startingAutoTurns + enqueuedCount;
  if (exceededByBreaker.length > 0) {
    orch.status = 'suspended_for_ruling';
    orch.pending_ruling = {
      ruling_ref: id('rul'),
      team_ref: teamRef,
      reason: 'turn_cap',
      question: `Swarm ${team.display_name} reached max_auto_turns (${orch.max_auto_turns}); human ruling required before waking more bots.`,
      created_at: now(),
    };
    for (const botRef of exceededByBreaker) {
      wokenBots.push({ bot_ref: botRef, status: 'suspended_for_ruling', reason: 'max_auto_turns' });
    }
    control.store.emit(
      'team.swarm_board.suspended_for_ruling',
      teamRef,
      { owner_ref: owner, team_ref: teamRef, ...(team.goal_ref ? { goal_ref: team.goal_ref } : {}) },
      {
        ruling_ref: orch.pending_ruling.ruling_ref,
        reason: 'turn_cap',
        consecutive_auto_turns: orch.consecutive_auto_turns,
        max_auto_turns: orch.max_auto_turns,
      },
      team.revision,
    );
  } else if (enqueuedCount > 0) {
    orch.status = 'active';
  }

  const orchestration = getSwarmBoardOrchestration(control, owner, teamRef);
  control.store.emit(
    'team.swarm_board.posted',
    teamRef,
    { owner_ref: owner, team_ref: teamRef, ...(team.goal_ref ? { goal_ref: team.goal_ref } : {}) },
    {
      seq: projected.seq,
      message_ref: projected.message_ref,
      mentions: projected.mentions,
      is_broadcast: projected.is_broadcast,
      wake_mentions: true,
      woken_count: enqueuedCount,
      orchestration_status: orchestration.status,
    },
    team.revision,
  );

  const result = {
    schema: 'assistant.swarm_board_post.v1' as const,
    team_ref: teamRef,
    seq: projected.seq,
    seq_label: projected.seq_label,
    message: projected,
    resolved_mentions: resolvedMentions,
    replayed: false,
    woken_bots: wokenBots,
    orchestration,
  };
  control.store.mutationIdempotency.set(idemScope, { digest, result });
  return result;
}

export { projectSwarmView as buildSwarmViewProjection };
