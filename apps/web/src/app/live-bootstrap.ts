import { z } from 'zod'
import { apiRequest, isExplicitMockMode, type TransportResult } from './api-transport'
import { appStore, type MiraBootstrapSnapshot } from './app-store'
import { getControlPlaneStream, type ControlPlaneStream } from './control-plane-stream'

const MiraBootstrapQuotaItemSchema = z.object({
  runtime: z.string(),
  display_name: z.string(),
  machine_ref: z.string(),
  account_label: z.string().default(''),
  supports_swarm: z.boolean().default(false),
  primary_window_label: z.string().default(''),
  primary_used_pct: z.number().min(0).max(100).nullable().optional().transform((v) => v ?? null),
  measurement_state: z.enum(['measured', 'estimated', 'unknown']).optional().default('unknown'),
  resets_at: z.string().optional(),
  secondary_summary: z.string().default(''),
  today_tokens: z.number().int().nonnegative().default(0),
  source: z.string().default('native_probe'),
})

export const MiraBootstrapSchema = z.object({
  schema: z.literal('lares.mira_bootstrap.v1'),
  generated_at: z.string(),
  workspace_root: z.string(),
  is_repository: z.boolean(),
  git_summary: z
    .object({
      branch: z.string().optional(),
      head_sha: z.string().optional(),
      ahead: z.number().optional(),
      behind: z.number().optional(),
      staged_count: z.number().optional(),
      unstaged_count: z.number().optional(),
      untracked_count: z.number().optional(),
      conflicted_count: z.number().optional(),
      worktree_count: z.number().optional(),
    })
    .default({}),
  quota: z.object({
    schema: z.literal('lares.agent_quota.v1'),
    generated_at: z.string(),
    items: z.array(MiraBootstrapQuotaItemSchema),
  }),
  ssh_hosts: z
    .array(
      z.object({
        alias: z.string(),
        hostname: z.string().optional(),
        user: z.string().optional(),
        port: z.number().optional(),
      }),
    )
    .default([]),
  subagents: z
    .object({
      total_sessions: z.number().int().nonnegative().default(0),
      working: z.number().int().nonnegative().default(0),
      tree: z.array(z.unknown()).default([]),
    })
    .default({ total_sessions: 0, working: 0, tree: [] }),
  swarm_supported_runtimes: z.array(z.string()).default(['agy', 'kimi']),
  worktree_leases: z.number().int().nonnegative().default(0),
})

export interface LiveBootstrapOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  search?: string
  stream?: ControlPlaneStream
}

/**
 * Fetches GET /api/v1/mira/bootstrap and updates appStore.
 * Strictly Fail-Closed: when unreachable and URL does not contain ?mode=mock,
 * NEVER fabricates mock agents, fake git changes, or fake quota numbers.
 */
export async function runLiveBootstrap(
  options: LiveBootstrapOptions = {},
): Promise<TransportResult<MiraBootstrapSnapshot>> {
  appStore.setBootstrapLoading()

  const result = await apiRequest<MiraBootstrapSnapshot>('/mira/bootstrap', {
    method: 'GET',
    schema: MiraBootstrapSchema,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  })

  if (result.ok) {
    appStore.setBootstrapSuccess(result.data)
    return result
  }

  // Strictly Fail-Closed unless explicitly opted into ?mode=mock
  if (!isExplicitMockMode(options.search)) {
    appStore.setBootstrapError(result.error)
    return result
  }

  // Only when ?mode=mock is explicitly present in URL: return minimal empty-honest mock envelope
  const mockSnapshot: MiraBootstrapSnapshot = {
    schema: 'lares.mira_bootstrap.v1',
    generated_at: new Date().toISOString(),
    workspace_root: 'mock-workspace',
    is_repository: false,
    git_summary: {},
    quota: {
      schema: 'lares.agent_quota.v1',
      generated_at: new Date().toISOString(),
      items: [],
    },
    ssh_hosts: [],
    subagents: { total_sessions: 0, working: 0, tree: [] },
    swarm_supported_runtimes: ['agy', 'kimi'],
    worktree_leases: 0,
  }
  appStore.setBootstrapSuccess(mockSnapshot)
  return { ok: true, data: mockSnapshot, status: 200 }
}

let streamWired = false

export function startControlPlaneRuntime(options: LiveBootstrapOptions = {}): ControlPlaneStream {
  const stream = options.stream ?? getControlPlaneStream({ fetchImpl: options.fetchImpl })
  if (!streamWired) {
    streamWired = true
    stream.subscribe({
      onStateChange: (nextState, reason, error) => {
        appStore.setConnectionState(nextState, reason, error)
      },
      onBatch: (batch) => {
        appStore.appendStreamEvents(batch.events, batch.lastSeq)
      },
    })
  }
  if (!stream.isStarted()) {
    stream.start()
  }
  void runLiveBootstrap(options)
  return stream
}

export function resetRuntimeWiringForTests(): void {
  streamWired = false
}
