import type { StageGateInput, StagedRun, StagedRunList } from '@pa/contracts'
import { defaultBaseUrl, callOrchestration } from './orchestration-http'

/**
 * lares.staged_run.v1 传输层。
 * GET  /v1/agent-teams/:ref/staged-runs            -> { items, total }
 * GET  /v1/staged-runs/:ref                        -> StagedRun
 * POST /v1/staged-runs/:ref/stages/:stage/gate     {decision, feedback?}
 * POST /v1/staged-runs/:ref/stages/:stage/retry    （每次调用带新的 Idempotency-Key）
 * POST /v1/staged-runs/:ref/cancel
 * 旧控制面 404/405/501/503：调用方收起入口；没有 `?mode=mock` 时绝不回退假数据。
 */
export interface StagedRunsTransport {
  listByTeam(teamRef: string): Promise<StagedRunList>
  get(ref: string): Promise<StagedRun>
  gate(ref: string, stageId: string, input: StageGateInput): Promise<StagedRun>
  retry(ref: string, stageId: string): Promise<StagedRun>
  cancel(ref: string): Promise<StagedRun>
}

const enc = encodeURIComponent
/** 服务端可能直接返回 StagedRun，也可能包一层 `{ staged_run }` */
const unwrap = (r: unknown): StagedRun => (r as { staged_run?: StagedRun } | null)?.staged_run ?? (r as StagedRun)

/** 阶段还在动（轮询用）：运行中 / 等闸门 */
export const stagedRunIsLive = (r: Pick<StagedRun, 'state'>): boolean => r.state === 'running' || r.state === 'waiting_gate'

export class HttpStagedRunsTransport implements StagedRunsTransport {
  constructor(private readonly baseUrl = '') {}
  async listByTeam(teamRef: string): Promise<StagedRunList> {
    const r = await callOrchestration<Partial<StagedRunList>>(this.baseUrl, `/v1/agent-teams/${enc(teamRef)}/staged-runs`)
    const items = Array.isArray(r.items) ? r.items : []
    return { items, total: typeof r.total === 'number' ? r.total : items.length }
  }
  async get(ref: string) {
    return unwrap(await callOrchestration(this.baseUrl, `/v1/staged-runs/${enc(ref)}`))
  }
  async gate(ref: string, stageId: string, input: StageGateInput) {
    return unwrap(await callOrchestration(this.baseUrl, `/v1/staged-runs/${enc(ref)}/stages/${enc(stageId)}/gate`, { method: 'POST', body: input }))
  }
  async retry(ref: string, stageId: string) {
    return unwrap(await callOrchestration(this.baseUrl, `/v1/staged-runs/${enc(ref)}/stages/${enc(stageId)}/retry`, { method: 'POST', body: {} }))
  }
  async cancel(ref: string) {
    return unwrap(await callOrchestration(this.baseUrl, `/v1/staged-runs/${enc(ref)}/cancel`, { method: 'POST', body: {} }))
  }
}

export function createStagedRunsTransport(opts: { baseUrl?: string } = {}): StagedRunsTransport {
  return new HttpStagedRunsTransport(opts.baseUrl ?? defaultBaseUrl())
}
