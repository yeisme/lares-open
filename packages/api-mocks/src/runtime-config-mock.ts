import { jevPolicySchema, piRuntimeConfigSchema } from '@pa/contracts'
import { isMockRequested } from '@pa/api-client/mock-mode'
import { transportFailure, type TransportResult } from '@pa/api-client/transport-result'
import type { AcpAuthStatusItem, AcpLoginGuide, JevPolicy, PiRuntimeConfig, PiRuntimeConfigPatch, RuntimeConfigTransport } from '@pa/api-client/runtime-config-api'

const fixtureTime = '2026-12-01T00:00:00Z'
const runtime = (runtime_ref: string, display_name: string, login_status: AcpAuthStatusItem['login_status'], login_command: string): AcpAuthStatusItem => ({
  runtime_ref, display_name, installed: login_status !== 'not_installed', login_status, auth_state: login_status, login_command, checked_at: fixtureTime,
})
const items = [
  runtime('rt_claude_code', 'Claude Code', 'logged_in', 'claude login'),
  runtime('rt_codex', 'Codex', 'logged_in', 'codex login'),
  runtime('rt_gemini', 'Gemini', 'needs_login', 'gemini auth login'),
  runtime('rt_opencode', 'OpenCode', 'not_installed', 'opencode auth login'),
]
function success<T>(data: T): TransportResult<T> { return { ok: true, data: structuredClone(data) } }

export class MockRuntimeConfigTransport implements RuntimeConfigTransport {
  private pi: PiRuntimeConfig = {
    provider: 'anthropic', model_id: 'claude-sonnet-4-5', reasoning_effort: 'high', temperature: 0.2,
    context_window: 200000, fallback_chain: ['openai/gpt-5-mini'], updated_at: fixtureTime,
  }
  private jev: JevPolicy = {
    enabled: true, judge_model: 'gemini-2.5-flash', eval_model: 'gpt-5-mini', verifier_model: 'claude-sonnet-4-5',
    intent_routing: true, prompt_hint_assist: true, completion_gate_verify: true, max_latency_ms: 850,
  }
  constructor(search?: string) {
    if (!isMockRequested(search)) throw new Error('Mock runtime configuration requires ?mode=mock.')
  }
  async getPiConfig() { return success(this.pi) }
  async updatePiConfig(patch: PiRuntimeConfigPatch) {
    const parsed = piRuntimeConfigSchema.safeParse({ ...this.pi, ...patch, updated_at: new Date().toISOString() })
    if (!parsed.success) return transportFailure({ tone: 'error', code: 'invalid_argument', message: 'Invalid Pi config.', http_status: 400 })
    this.pi = parsed.data
    return success(this.pi)
  }
  async getJevPolicy() { return success(this.jev) }
  async updateJevPolicy(patch: Partial<JevPolicy>) {
    const parsed = jevPolicySchema.safeParse({ ...this.jev, ...patch })
    if (!parsed.success) return transportFailure({ tone: 'error', code: 'invalid_argument', message: 'Invalid JEV policy.', http_status: 400 })
    this.jev = parsed.data
    return success(this.jev)
  }
  async getAcpAuthStatus() { return success({ items }) }
  async loginAcpRuntime(runtimeRef: string): Promise<TransportResult<AcpLoginGuide>> {
    const item = items.find(row => row.runtime_ref === runtimeRef)
    if (!item) return transportFailure({ tone: 'error', code: 'not_found', message: 'Unknown ACP runtime.', http_status: 404 })
    if (!item.installed) return transportFailure({ tone: 'error', code: 'runtime_not_installed', message: 'ACP runtime is not installed.', http_status: 400 })
    const hint = 'Open the owner node terminal in Herdr.'
    return success({ ok: true, runtime_ref: runtimeRef, auth_state: item.auth_state, login_status: item.login_status,
      login_command: item.login_command, instructions: 'Run ' + item.login_command + ' in a trusted terminal.', herdr_hint: hint, herdr_command: hint })
  }
}
export function createMockRuntimeConfigTransport(search?: string): RuntimeConfigTransport {
  return new MockRuntimeConfigTransport(search)
}
