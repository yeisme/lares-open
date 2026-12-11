import { describe, expect, it } from 'bun:test'
import {
  BtwEphemeralResponseSchema,
  ExclusiveSwarmBoardSchema,
  GitChangesSnapshotSchema,
  GitDangerousActionConfirmSchema,
  NativeAgentQuotaItemSchema,
  NativeAgentQuotaSnapshotSchema,
  QuotaMeasurementStateSchema,
  RichDocumentSchema,
  SubagentNodeSchema,
  WorkspaceSearchQuerySchema,
  supportsNativeSwarm,
} from './index'

describe('Wave M0 additive contracts (Mira Studio v7)', () => {
  it('enforces native Swarm exclusivity to agy and kimi only', () => {
    expect(supportsNativeSwarm('agy')).toBe(true)
    expect(supportsNativeSwarm('kimi')).toBe(true)
    expect(supportsNativeSwarm('claude_code')).toBe(false)
    expect(supportsNativeSwarm('codex')).toBe(false)
    expect(supportsNativeSwarm('pi')).toBe(false)

    expect(
      ExclusiveSwarmBoardSchema.safeParse({
        schema: 'lares.exclusive_swarm.v1',
        runtime: 'agy',
        title: 'App Shell Swarm',
        members: [{ name: 'lane-web', model: 'gemini-4-neon', workspace_mode: 'share', state: 'working' }],
        messages: [{ seq: 1, from: 'coordinator', to: '@lane-web', text: 'go', created_at: '2026-12-10T12:00:00Z' }],
      }).success,
    ).toBe(true)

    expect(
      ExclusiveSwarmBoardSchema.safeParse({
        schema: 'lares.exclusive_swarm.v1',
        runtime: 'claude_code',
        title: 'Invalid Swarm',
        members: [],
        messages: [],
      }).success,
    ).toBe(false)
  })

  it('enforces Subagent depth <= 2 and /btw zero main-context pollution', () => {
    expect(
      SubagentNodeSchema.safeParse({
        id: 'sa-1',
        parent_session_id: 's-1',
        depth: 2,
        role: 'Security Auditor',
        runtime: 'claude_code',
        model: 'haiku',
        status: 'done',
        brief: 'Audit pathguard',
      }).success,
    ).toBe(true)

    expect(
      SubagentNodeSchema.safeParse({
        id: 'sa-deep',
        parent_session_id: 's-1',
        depth: 3,
        role: 'Too Deep',
        runtime: 'codex',
        model: 'gpt-5.3-codex',
        status: 'working',
        brief: 'Should fail',
      }).success,
    ).toBe(false)

    expect(
      BtwEphemeralResponseSchema.safeParse({
        schema: 'lares.btw_ephemeral.v1',
        btw_id: 'btw-1',
        session_id: 's-1',
        question: 'quick check',
        answer: 'safe',
        model_used: 'haiku',
        latency_ms: 820,
        pollutes_main_context: false,
        created_at: '2026-12-10T12:00:00Z',
      }).success,
    ).toBe(true)

    expect(
      BtwEphemeralResponseSchema.safeParse({
        schema: 'lares.btw_ephemeral.v1',
        btw_id: 'btw-2',
        session_id: 's-1',
        question: 'bad',
        answer: 'bad',
        model_used: 'haiku',
        latency_ms: 100,
        pollutes_main_context: true,
        created_at: '2026-12-10T12:00:00Z',
      }).success,
    ).toBe(false)
  })

  it('validates Git Source Control, IDE search, Rich Document, and pure 7-Agent Quota schemas', () => {
    expect(
      GitChangesSnapshotSchema.safeParse({
        schema: 'lares.git_changes.v1',
        repo_root_label: '~/workspace/lares',
        branch: 'feat/mira-studio-v7',
        head_sha: '70d3ce3',
        staged: [{ path: 'a.ts', status: 'M', staged: true }],
        unstaged: [],
      }).success,
    ).toBe(true)

    expect(
      GitDangerousActionConfirmSchema.safeParse({
        action: 'force_push',
        target: 'feat/mira-studio-v7',
        confirmed_by_owner: false,
      }).success,
    ).toBe(false)

    expect(WorkspaceSearchQuerySchema.safeParse({ query: 'flushChain', regex: true }).success).toBe(true)

    expect(
      RichDocumentSchema.safeParse({
        schema: 'lares.rich_document.v1',
        title: 'ADR 0011',
        raw_markdown: '# ADR 0011',
        blocks: [
          { type: 'heading', level: 1, id: 'adr-0011', text: 'ADR 0011' },
          { type: 'callout', kind: 'IMPORTANT', text: 'Zero TipTap' },
          { type: 'math', latex: 'T \\le 16ms' },
        ],
        updated_at: '2026-12-10T12:00:00Z',
      }).success,
    ).toBe(true)

    expect(
      NativeAgentQuotaSnapshotSchema.safeParse({
        schema: 'lares.agent_quota.v1',
        generated_at: '2026-12-10T12:00:00Z',
        items: [
          {
            runtime: 'agy',
            display_name: 'Antigravity (AGY)',
            machine_ref: 'mac-studio',
            account_label: 'gemini-4-neon',
            supports_swarm: true,
            primary_window_label: '周期配额',
            primary_used_pct: 82,
            today_tokens: 540000,
          },
        ],
      }).success,
    ).toBe(true)
  })
})

describe('Quota unknown-not-zero (ADR 0012 D3.2)', () => {
  const baseItem = {
    runtime: 'codex',
    display_name: 'Codex',
    machine_ref: 'mac-studio',
    account_label: 'codex@abcd',
    supports_swarm: false,
    primary_window_label: '5h window',
    primary_used_pct: 0,
  }

  it('measurement_state is additive and defaults to unknown for payloads that predate it', () => {
    // A legacy item without the field must parse (backward compatible) and be treated as
    // unmeasured, so no existing producer breaks and no UI mistakes it for a real 0%.
    const legacy = NativeAgentQuotaItemSchema.parse(baseItem)
    expect(legacy.measurement_state).toBe('unknown')
    expect(legacy.primary_used_pct).toBe(0) // the number is still present for old consumers
    expect(NativeAgentQuotaItemSchema.safeParse(baseItem).success).toBe(true)
  })

  it('accepts exactly measured | estimated | unknown and rejects anything else', () => {
    expect(QuotaMeasurementStateSchema.options).toEqual(['measured', 'estimated', 'unknown'])
    for (const state of ['measured', 'estimated', 'unknown'] as const) {
      expect(NativeAgentQuotaItemSchema.parse({ ...baseItem, measurement_state: state }).measurement_state).toBe(state)
    }
    for (const bad of ['MEASURED', 'guessed', 'zero', '', null, 0, true]) {
      expect(NativeAgentQuotaItemSchema.safeParse({ ...baseItem, measurement_state: bad }).success).toBe(false)
    }
  })

  it('primary_used_pct stays a required 0-100 number (no silent widening of the existing field)', () => {
    const { primary_used_pct: _omit, ...withoutPct } = baseItem
    expect(NativeAgentQuotaItemSchema.safeParse(withoutPct).success).toBe(false)
    for (const bad of [-1, 100.5, NaN, '50', null]) {
      expect(NativeAgentQuotaItemSchema.safeParse({ ...baseItem, primary_used_pct: bad }).success).toBe(false)
    }
    expect(NativeAgentQuotaItemSchema.safeParse({ ...baseItem, primary_used_pct: 100, measurement_state: 'measured' }).success).toBe(true)
  })

  it('a full snapshot carries measurement_state per item and round-trips through JSON', () => {
    const snap = NativeAgentQuotaSnapshotSchema.parse({
      schema: 'lares.agent_quota.v1',
      generated_at: '2026-12-10T12:00:00Z',
      items: [
        { ...baseItem, primary_used_pct: 82, measurement_state: 'measured' },
        { ...baseItem, runtime: 'pi', display_name: 'Pi', primary_used_pct: 12, source: 'session_counter', measurement_state: 'estimated' },
        { ...baseItem, runtime: 'ollama', display_name: 'Ollama', account_label: '', primary_window_label: 'local', source: 'local_runtime' },
      ],
    })
    expect(snap.items.map((i) => i.measurement_state)).toEqual(['measured', 'estimated', 'unknown'])
    // JSON round-trip preserves the field (it is a real wire field, not a parse-time only default).
    expect(JSON.parse(JSON.stringify(snap)).items.map((i: { measurement_state: string }) => i.measurement_state)).toEqual(['measured', 'estimated', 'unknown'])
  })
})
