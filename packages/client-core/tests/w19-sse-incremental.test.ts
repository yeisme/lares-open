import { describe, expect, test } from 'bun:test'
import {
  normalizeCapabilities,
  normalizeUiSnapshot,
  normalizeUiSnapshotSlice,
  type AssistantEvent,
  type PartialUiSnapshot,
  type UiSnapshot,
} from '@pa/contracts'
import {
  applyAssistantEvent,
  applyCapabilitiesAndSnapshot,
  createInitialWorkbenchState,
  mergeSnapshotSlice,
  type WorkbenchState,
} from '../src/index'

function makeBaseState(): WorkbenchState {
  const capabilities = normalizeCapabilities({ features: { events: true } })
  const snapshot = normalizeUiSnapshot({
    cursor: '10',
    goals: [{ ref: 'goal_1', title: 'Keep Active Goal', status: 'active', revision: 1 }],
    bots: [
      {
        bot_ref: 'bot_1',
        display_name: 'Builder',
        role_summary: 'Builds features',
        live_owner_state: 'idle',
        delivery_state: 'delivered',
        revision: 1,
      },
    ],
    agent_teams: [
      {
        team_ref: 'team_1',
        display_name: 'Alpha Swarm',
        purpose: 'Deliver R1',
        state: 'active',
        lead_bot_ref: 'bot_1',
        members: [{ member_ref: 'bot_1', kind: 'bot', role: 'lead', joined_at: '2026-12-07T00:00:00Z' }],
        policy: { max_concurrent_runs: 2, approval_tier_ceiling: 1, budget_units: 20, escalation: 'ask_approval' },
        usage: { active_runs: 0, budget_used: 0 },
        revision: 1,
      },
    ],
    runs: [
      {
        ref: 'run_1',
        goal_ref: 'goal_1',
        role: 'lead',
        status: 'running',
        revision: 1,
      },
    ],
    todos: [
      {
        todo_ref: 'todo_1',
        title: 'Initial todo',
        status: 'open',
        priority: 'medium',
        revision: 1,
      },
    ],
  })
  return applyCapabilitiesAndSnapshot(createInitialWorkbenchState(), capabilities, snapshot)
}

function evt(partial: Partial<AssistantEvent> & { event_id: string; event_type: string; aggregate_ref: string }): AssistantEvent {
  return {
    schema: 'assistant.event.v1',
    aggregate_revision: 1,
    source: 'product',
    occurred_at: '2026-12-07T09:30:00.000Z',
    cursor: '11',
    correlation: {},
    data: {},
    ...partial,
  }
}

describe('W19 client-core O(1) incremental SSE delta patching', () => {
  test('patches chat.*, team.*, bot.*, run.*, todo.*, connector.* in O(1) without requiresSnapshotResync', () => {
    let state = makeBaseState()

    // 1. chat.message_posted patches bot last_message without resync
    const chatRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_chat_1',
        event_type: 'chat.message_posted',
        aggregate_ref: 'bot_1',
        cursor: '11',
        correlation: { bot_ref: 'bot_1' },
        data: { author_kind: 'bot', body: 'Hello from Bee-Swarm' },
      }),
    )
    expect(chatRes.requiresSnapshotResync).toBe(false)
    state = chatRes.state
    expect(state.snapshot!.cursor).toBe('11')
    expect(state.snapshot!.bots[0]!.last_message?.preview).toBe('Hello from Bee-Swarm')

    // 2. team.updated patches team state & group_ref without resync
    const teamRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_team_1',
        event_type: 'team.updated',
        aggregate_ref: 'team_1',
        aggregate_revision: 2,
        cursor: '12',
        correlation: { team_ref: 'team_1' },
        data: { state: 'paused', group_ref: 'grp_99' },
      }),
    )
    expect(teamRes.requiresSnapshotResync).toBe(false)
    state = teamRes.state
    expect(state.snapshot!.agent_teams[0]!.state).toBe('paused')
    expect(state.snapshot!.agent_teams[0]!.group_ref).toBe('grp_99')

    // 3. team.swarm_board.posted advances cursor without resync
    const boardRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_board_1',
        event_type: 'team.swarm_board.posted',
        aggregate_ref: 'team_1',
        aggregate_revision: 2,
        cursor: '13',
        correlation: { team_ref: 'team_1' },
        data: { seq: 1, wake_mentions: true },
      }),
    )
    expect(boardRes.requiresSnapshotResync).toBe(false)
    state = boardRes.state

    // 4. bot.created & bot.updated patch bots without resync
    const botCreateRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_bot_create',
        event_type: 'bot.created',
        aggregate_ref: 'bot_2',
        aggregate_revision: 1,
        cursor: '14',
        data: { display_name: 'Reviewer', role_summary: 'Audits PRs', live_owner_state: 'idle' },
      }),
    )
    expect(botCreateRes.requiresSnapshotResync).toBe(false)
    state = botCreateRes.state
    expect(state.snapshot!.bots).toHaveLength(2)
    expect(state.snapshot!.bots[1]!.display_name).toBe('Reviewer')

    const botUpdateRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_bot_update',
        event_type: 'bot.updated',
        aggregate_ref: 'bot_2',
        aggregate_revision: 2,
        cursor: '15',
        data: { status_note: 'Reviewing R1', live_owner_state: 'busy' },
      }),
    )
    expect(botUpdateRes.requiresSnapshotResync).toBe(false)
    state = botUpdateRes.state
    expect(state.snapshot!.bots[1]!.live_owner_state).toBe('busy')
    expect(state.snapshot!.bots[1]!.status_note).toBe('Reviewing R1')

    // 5. New run.created + run.subagent_spawned patch runs without resync AND never auto-complete Goal
    const runNewRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_run_new',
        event_type: 'run.created',
        aggregate_ref: 'run_2',
        aggregate_revision: 1,
        cursor: '16',
        correlation: { goal_ref: 'goal_1', team_ref: 'team_1', bot_ref: 'bot_2' },
        data: { status: 'completed', summary: 'Finished slice' },
      }),
    )
    expect(runNewRes.requiresSnapshotResync).toBe(false)
    state = runNewRes.state
    expect(state.snapshot!.runs.some((r) => r.ref === 'run_2' && r.status === 'completed')).toBe(true)
    expect(state.snapshot!.goals[0]!.status).toBe('active')

    const subRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_run_sub',
        event_type: 'run.subagent_spawned',
        aggregate_ref: 'run_1',
        aggregate_revision: 1,
        cursor: '17',
        correlation: { goal_ref: 'goal_1', team_ref: 'team_1' },
        data: { child_run_ref: 'run_child_3', parent_run_ref: 'run_1', status: 'accepted' },
      }),
    )
    expect(subRes.requiresSnapshotResync).toBe(false)
    state = subRes.state
    expect(state.snapshot!.runs.some((r) => r.ref === 'run_child_3' && r.parent_run_ref === 'run_1')).toBe(true)

    // 6. todo.created, todo.updated, todo.deleted patch todos without resync
    const todoCreateRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_todo_create',
        event_type: 'todo.created',
        aggregate_ref: 'todo_2',
        aggregate_revision: 1,
        cursor: '18',
        data: { title: 'Verify SSE patch', status: 'open', priority: 'high' },
      }),
    )
    expect(todoCreateRes.requiresSnapshotResync).toBe(false)
    state = todoCreateRes.state
    expect(state.snapshot!.todos.some((t) => t.todo_ref === 'todo_2' && t.title === 'Verify SSE patch')).toBe(true)

    const todoDeleteRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_todo_del',
        event_type: 'todo.deleted',
        aggregate_ref: 'todo_2',
        aggregate_revision: 2,
        cursor: '19',
      }),
    )
    expect(todoDeleteRes.requiresSnapshotResync).toBe(false)
    state = todoDeleteRes.state
    expect(state.snapshot!.todos.some((t) => t.todo_ref === 'todo_2')).toBe(false)

    // 7. connector.* advances cursor without resync
    const connRes = applyAssistantEvent(
      state,
      evt({
        event_id: 'evt_conn_1',
        event_type: 'connector.synced',
        aggregate_ref: 'conn_feishu',
        cursor: '20',
        data: { health: 'ready' },
      }),
    )
    expect(connRes.requiresSnapshotResync).toBe(false)
    expect(connRes.state.snapshot!.cursor).toBe('20')
  })

  test('reserves full resync strictly for cursor_expired, events_lost, stream disconnect, and revision_gap recovery', () => {
    const state = makeBaseState()

    const expired = applyAssistantEvent(
      state,
      evt({ event_id: 'evt_exp', event_type: 'cursor_expired', aggregate_ref: 'stream', data: { code: 'cursor_expired' } }),
    )
    expect(expired.requiresSnapshotResync).toBe(true)
    expect(expired.state.recoveryBanner?.reason).toBe('cursor_expired')

    const lost = applyAssistantEvent(
      state,
      evt({ event_id: 'evt_lost', event_type: 'herdr.events_lost', aggregate_ref: 'pane_1', data: { events_lost: true } }),
    )
    expect(lost.requiresSnapshotResync).toBe(true)
    expect(lost.state.recoveryBanner?.reason).toBe('events_lost')

    const gap = applyAssistantEvent(
      state,
      evt({ event_id: 'evt_gap', event_type: 'run.status_changed', aggregate_ref: 'run_1', aggregate_revision: 5, data: { status: 'completed' } }),
    )
    expect(gap.refetchAggregateRef).toBe('run_1')
    expect(gap.state.recoveryBanner?.reason).toBe('revision_gap')
  })

  test('keeps unloaded snapshot sections strictly undefined (never []) across normalization, merging, and SSE events', () => {
    const slice1: PartialUiSnapshot = normalizeUiSnapshotSlice({
      cursor: '5',
      loaded_sections: ['bots'],
      bots: [{ bot_ref: 'bot_1', display_name: 'Builder', live_owner_state: 'idle', delivery_state: 'delivered' }],
    })
    expect(slice1.bots).toHaveLength(1)
    expect(slice1.runs).toBeUndefined()
    expect(slice1.todos).toBeUndefined()
    expect(slice1.agent_teams).toBeUndefined()

    const slice2: PartialUiSnapshot = normalizeUiSnapshotSlice({
      cursor: '6',
      loaded_sections: ['agent_teams'],
      agent_teams: [
        {
          team_ref: 'team_1',
          display_name: 'Hive',
          purpose: 'Ops',
          state: 'active',
          lead_bot_ref: 'bot_1',
          members: [],
          policy: { max_concurrent_runs: 1, approval_tier_ceiling: 1, budget_units: 10, escalation: 'notify' },
          usage: { active_runs: 0, budget_used: 0 },
          revision: 1,
        },
      ],
    })
    const merged = mergeSnapshotSlice(slice1, slice2)
    expect(merged.bots).toHaveLength(1)
    expect(merged.agent_teams).toHaveLength(1)
    expect(merged.todos).toBeUndefined()
    expect(merged.runs).toBeUndefined()

    // Applying todo.created and run.created to a sliced snapshot MUST leave unloaded sections undefined (never [])
    const slicedState: WorkbenchState = {
      ...createInitialWorkbenchState(),
      connection: 'synchronized',
      snapshot: merged as unknown as UiSnapshot,
    }
    const afterTodo = applyAssistantEvent(
      slicedState,
      evt({ event_id: 'evt_s_todo', event_type: 'todo.created', aggregate_ref: 'todo_9', cursor: '7', data: { title: 'Ghost' } }),
    )
    expect(afterTodo.requiresSnapshotResync).toBe(false)
    expect((afterTodo.state.snapshot as unknown as PartialUiSnapshot).todos).toBeUndefined()

    const afterRun = applyAssistantEvent(
      afterTodo.state,
      evt({ event_id: 'evt_s_run', event_type: 'run.created', aggregate_ref: 'run_9', cursor: '8', data: { status: 'running' } }),
    )
    expect(afterRun.requiresSnapshotResync).toBe(false)
    expect((afterRun.state.snapshot as unknown as PartialUiSnapshot).runs).toBeUndefined()
    expect(afterRun.state.snapshot!.cursor).toBe('8')
  })
})
