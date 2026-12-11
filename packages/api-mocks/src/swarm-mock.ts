import {
  SWARM_BOARD_POST_SCHEMA,
  SWARM_SITUATIONAL_BRIEF_SCHEMA,
  SWARM_VIEW_SCHEMA,
  type SwarmBoardPostInput,
  type SwarmBoardPostResult,
  type SwarmDelegatedExecution,
  type SwarmSituationalBrief,
  type SwarmViewProjection,
} from '@pa/contracts'
import { transportFailure, type TransportResult } from '@pa/api-client/transport-result'
import type {
  SwarmBoardPostOptions,
  SwarmExecutionQuery,
  SwarmSituationalBriefQuery,
  SwarmTransport,
} from '@pa/api-client/swarm-api'

const MENTION_RE = /(?:^|[\s([{"'])@([a-zA-Z0-9._-]+)/g

function extractMentions(body: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of body.matchAll(MENTION_RE)) {
    const h = (m[1] ?? '').trim()
    if (!h) continue
    const lower = h.toLowerCase()
    if (!seen.has(lower)) {
      seen.add(lower)
      out.push(h)
    }
  }
  return out
}

export class MockSwarmTransport implements SwarmTransport {
  private readonly views = new Map<string, SwarmViewProjection>()
  private readonly idempotency = new Map<string, { digest: string; result: SwarmBoardPostResult }>()
  private readonly executions = new Map<string, SwarmDelegatedExecution>()
  private deviceLocked = false

  constructor(initialViews?: SwarmViewProjection[]) {
    const nowIso = '2026-12-07T09:00:00.000Z'
    const seed: SwarmViewProjection = {
      schema: SWARM_VIEW_SCHEMA,
      team_ref: 'team_daily_steward',
      display_name: 'Daily Ops Swarm',
      purpose: 'Coordinate daily briefs, research, and release verification',
      state: 'active',
      collaboration_mode: 'parallel',
      playbook_id: 'pb_daily_brief',
      group_ref: null,
      generated_at: nowIso,
      goal: {
        goal_ref: 'goal_weekly_ops_01',
        title: 'Weekly Ops Closure',
        status: 'active',
        success_criteria: 'All pending approvals triaged with verification evidence.',
        has_completion_evidence: false,
        completion_evidence_count: 0,
      },
      workers: [
        {
          worker_ref: 'bot_hermes_steward',
          handle: 'steward',
          display_name: 'Steward',
          kind: 'bot',
          role: 'lead',
          model_ref: 'openai/gpt-5.2',
          status_light: 'working',
          active_run_ref: 'run_team_lead_04',
          worktree: null,
          duration_ms: 4200,
          tokens: { input: 1200, output: 600, cached: 400, total: 2200 },
          cost_minor: null,
          currency: null,
          last_activity_at: nowIso,
        },
        {
          worker_ref: 'bot_research_lead',
          handle: 'researcher',
          display_name: 'Researcher',
          kind: 'bot',
          role: 'member',
          model_ref: 'anthropic/claude-sonnet',
          status_light: 'waiting',
          active_run_ref: null,
          worktree: null,
          duration_ms: 1500,
          tokens: { input: 500, output: 300, cached: 0, total: 800 },
          cost_minor: null,
          currency: null,
          last_activity_at: nowIso,
        },
      ],
      work_groups: [
        {
          group_id: 'role:lead',
          title: 'Work Group: lead',
          status: 'running',
          worker_refs: ['bot_hermes_steward'],
          run_refs: ['run_team_lead_04'],
          depends_on: [],
          progress: { done: 0, total: 1 },
        },
      ],
      dependencies: [],
      board_messages: [
        {
          seq: 1,
          seq_label: '#1',
          message_ref: 'msg_swarm_seed_1',
          author: { kind: 'bot', ref: 'bot_hermes_steward', display_name: 'Steward' },
          body: '@researcher Please verify open metrics before 18:00.',
          mentions: ['researcher'],
          is_broadcast: false,
          is_done: false,
          attachments: [],
          created_at: nowIso,
        },
      ],
      artifact_timeline: [],
      orchestration: {
        status: 'idle',
        consecutive_auto_turns: 0,
        max_auto_turns: 4,
        ruling_ref: null,
      },
      summary: {
        worker_count: 2,
        working_count: 1,
        waiting_count: 1,
        blocked_count: 0,
        board_message_count: 1,
        artifact_count: 0,
        total_tokens: 3000,
        cost_minor: null,
        currency: null,
      },
    }
    for (const v of initialViews ?? [seed]) {
      this.views.set(v.team_ref, structuredClone(v))
    }
    this.executions.set('run_sub_research_05', {
      run_ref: 'run_sub_research_05',
      status: 'running',
      reconcile_required: false,
      execution_sla: null,
    })
  }

  setDeviceLocked(locked: boolean): void {
    this.deviceLocked = locked
  }

  async getSwarmView(teamRef: string): Promise<TransportResult<SwarmViewProjection>> {
    const view = this.views.get(teamRef)
    if (!view) {
      return transportFailure({ tone: 'error', code: 'not_found', message: `Team ${teamRef} not found.`, http_status: 404 })
    }
    return { ok: true, data: structuredClone(view) }
  }

  async postSwarmBoard(
    teamRef: string,
    input: SwarmBoardPostInput,
    options: SwarmBoardPostOptions = {},
  ): Promise<TransportResult<SwarmBoardPostResult>> {
    if (this.deviceLocked) {
      return transportFailure({ tone: 'error', code: 'device_locked', message: 'Device is locked.', http_status: 423 })
    }
    const view = this.views.get(teamRef)
    if (!view) {
      return transportFailure({ tone: 'error', code: 'not_found', message: `Team ${teamRef} not found.`, http_status: 404 })
    }
    const body = input.body.trim()
    if (!body) {
      return transportFailure({ tone: 'error', code: 'invalid_argument', message: 'Body is required.', http_status: 400 })
    }
    const wake = input.wake_mentions === true
    const idem = options.idempotencyKey?.trim()
    if (wake && !idem) {
      return transportFailure({
        tone: 'error',
        code: 'idempotency_key_required',
        message: 'wake_mentions=true requires an Idempotency-Key.',
        http_status: 400,
      })
    }
    const digest = JSON.stringify([teamRef, body, input.author_kind ?? 'user', input.author_ref ?? '', wake])
    const idemScope = idem ? `${teamRef}:${idem}` : undefined
    if (idemScope) {
      const prior = this.idempotency.get(idemScope)
      if (prior) {
        if (prior.digest !== digest) {
          return transportFailure({
            tone: 'error',
            code: 'idempotency_conflict',
            message: 'Same Idempotency-Key used with different payload.',
            http_status: 409,
          })
        }
        return { ok: true, data: { ...structuredClone(prior.result), replayed: true } }
      }
    }

    const orch = view.orchestration ?? { status: 'idle', consecutive_auto_turns: 0, max_auto_turns: 4, ruling_ref: null }
    if (wake && orch.status === 'suspended_for_ruling') {
      return transportFailure({
        tone: 'error',
        code: 'ruling_pending',
        message: 'Swarm board is suspended_for_ruling.',
        http_status: 409,
      })
    }
    if (input.max_auto_turns !== undefined) {
      orch.max_auto_turns = Math.max(1, Math.min(6, Math.floor(input.max_auto_turns)))
    }

    const seq = view.board_messages.length + 1
    const mentions = extractMentions(body)
    const isBroadcast = mentions.some((m) => m.toLowerCase() === 'all')
    const resolved = mentions.map((handle) => {
      const lower = handle.toLowerCase()
      if (lower === 'all') return { handle, worker_ref: 'all', matched: true }
      const hit = view.workers.find(
        (w) => w.handle === lower || w.worker_ref.toLowerCase() === lower || w.display_name.toLowerCase() === lower,
      )
      return { handle, worker_ref: hit?.worker_ref ?? null, matched: Boolean(hit) }
    })

    const createdAt = new Date().toISOString()
    const msg = {
      seq,
      seq_label: `#${seq}`,
      message_ref: `msg_swarm_mock_${seq}`,
      author: {
        kind: input.author_kind ?? ('user' as const),
        ref: input.author_ref ?? 'coordinator',
        display_name: input.author_ref ?? 'coordinator',
      },
      body,
      mentions,
      is_broadcast: isBroadcast,
      is_done: /\[done\]/i.test(body),
      attachments: [...(input.attachments ?? [])],
      created_at: createdAt,
    }
    view.board_messages.push(msg)
    view.summary.board_message_count = view.board_messages.length

    let wokenBots: SwarmBoardPostResult['woken_bots']
    if (wake) {
      const targets = isBroadcast
        ? view.workers.filter((w) => w.kind === 'bot').map((w) => w.worker_ref)
        : resolved.filter((r) => r.matched && r.worker_ref && r.worker_ref !== 'all').map((r) => r.worker_ref!)
      const startTurns = (input.author_kind ?? 'user') === 'user' ? 0 : orch.consecutive_auto_turns
      const allow = Math.max(0, orch.max_auto_turns - startTurns)
      wokenBots = targets.map((botRef, idx) =>
        idx < allow
          ? { bot_ref: botRef, status: 'enqueued' as const, message_ref: `msg_wake_${seq}_${idx}` }
          : { bot_ref: botRef, status: 'suspended_for_ruling' as const, reason: 'max_auto_turns' },
      )
      orch.consecutive_auto_turns = startTurns + Math.min(targets.length, allow)
      if (targets.length > allow) {
        orch.status = 'suspended_for_ruling'
        orch.ruling_ref = `rul_mock_${seq}`
      } else if (targets.length > 0) {
        orch.status = 'active'
      }
      view.orchestration = orch
    }

    const result: SwarmBoardPostResult = {
      schema: SWARM_BOARD_POST_SCHEMA,
      team_ref: teamRef,
      seq,
      seq_label: msg.seq_label,
      message: msg,
      resolved_mentions: resolved,
      ...(wake ? { replayed: false, woken_bots: wokenBots, orchestration: { ...orch } } : {}),
    }
    if (idemScope) this.idempotency.set(idemScope, { digest, result: structuredClone(result) })
    return { ok: true, data: result }
  }

  async getDelegatedExecution(
    runRef: string,
    options: SwarmExecutionQuery = {},
  ): Promise<TransportResult<SwarmDelegatedExecution>> {
    const exec = this.executions.get(runRef)
    if (!exec) {
      return transportFailure({ tone: 'error', code: 'not_found', message: 'Delegated execution not found.', http_status: 404 })
    }
    if (options.reconcile && exec.reconcile_required) {
      exec.reconcile_required = false
    }
    return { ok: true, data: structuredClone(exec) }
  }

  async getSituationalBrief(options: SwarmSituationalBriefQuery = {}): Promise<TransportResult<SwarmSituationalBrief>> {
    const compact = options.compact === true
    const locked = this.deviceLocked
    const activeTeams = [...this.views.values()]
      .filter((v) => !options.teamRef || v.team_ref === options.teamRef)
      .map((v) => ({
        team_ref: v.team_ref,
        display_name: v.display_name,
        state: v.state,
        ...(v.group_ref ? { group_ref: v.group_ref } : {}),
        ...(v.goal ? { goal_ref: v.goal.goal_ref } : {}),
        orchestration_status: v.orchestration?.status ?? ('idle' as const),
        workers: v.workers.map((w) => ({
          worker_ref: w.worker_ref,
          handle: w.handle,
          display_name: w.display_name,
          kind: w.kind,
          role: w.role,
          status_light: w.status_light,
          active_run_ref: w.active_run_ref,
        })),
        recent_board_posts: v.board_messages.slice(-(compact ? 2 : 5)).map((m) => ({
          seq: m.seq,
          seq_label: m.seq_label,
          author_kind: m.author.kind,
          author_name: m.author.display_name,
          body: locked ? '[redacted:device_locked]' : m.body.slice(0, compact ? 48 : 160),
          mentions: m.mentions,
          is_done: m.is_done,
          created_at: m.created_at,
        })),
      }))
    const rulings = [...this.views.values()]
      .filter((v) => v.orchestration?.status === 'suspended_for_ruling' && v.orchestration.ruling_ref)
      .map((v) => ({
        ruling_ref: v.orchestration!.ruling_ref!,
        scope_ref: v.team_ref,
        reason: 'turn_cap',
        question: locked ? '[redacted:device_locked]' : `Swarm ${v.display_name} requires ruling.`,
      }))
    const brief: SwarmSituationalBrief = {
      schema: SWARM_SITUATIONAL_BRIEF_SCHEMA,
      generated_at: new Date().toISOString(),
      workspace_ref: 'ws_personal',
      compact,
      device_locked: locked,
      redacted: locked,
      token_budget_target: compact ? 400 : 1800,
      estimated_tokens: 0,
      viewer: {
        kind: options.botRef ? 'bot' : 'human',
        ref: options.botRef ?? 'yeisme',
        can_read_memory: true,
      },
      active_goals: [...this.views.values()]
        .map((v) => v.goal)
        .filter((g): g is NonNullable<typeof g> => Boolean(g))
        .map((g) => ({
          goal_ref: g.goal_ref,
          title: locked ? '[redacted:device_locked]' : g.title,
          status: g.status,
          has_completion_evidence: g.has_completion_evidence,
        })),
      active_teams: activeTeams,
      pending_human_gates: {
        approvals: [],
        memory_proposals: [],
        rulings,
        unknown_reconcile: [],
        total: rulings.length,
      },
      shared_assets: [],
      handoff_proposals: [],
      budget_headroom: {
        currency: 'CNY',
        bot_limit_minor: 1000,
        bot_remaining_minor: 980,
        held_unknown_minor: 0,
        reconcile_required_count: 0,
      },
      fleet_summary: {
        active_threads: 0,
        blocked_panes: 0,
      },
    }
    brief.estimated_tokens = Math.ceil(JSON.stringify(brief).length / 4)
    return { ok: true, data: brief }
  }
}

export function createMockSwarmTransport(initialViews?: SwarmViewProjection[]): MockSwarmTransport {
  return new MockSwarmTransport(initialViews)
}
