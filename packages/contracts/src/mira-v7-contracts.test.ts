import { describe, expect, it } from 'bun:test'
import {
  BtwEphemeralResponseSchema,
  ExclusiveSwarmBoardSchema,
  GitChangesSnapshotSchema,
  GitDangerousActionConfirmSchema,
  NativeAgentQuotaSnapshotSchema,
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
