import type { StageGateInput, StagedRun, StagedRunList, StagedRunStage } from '@pa/contracts'
import { STAGED_RUN_SCHEMA } from '@pa/contracts'
import { OrchestrationApiError } from '@pa/api-client/orchestration-http'
import { type StagedRunsTransport } from '@pa/api-client/staged-runs-api'


// ------------------------------------------------------------------ 演示（仅 ?mode=mock）

const MOCK_AT = '2026-11-26T01:00:00.000Z'

/** 演示数据：一条在「实现」闸门等人的分阶段运行，挂在 team_research_cell 上；写操作只改内存 */
export class MockStagedRunsTransport implements StagedRunsTransport {
  private rows: StagedRun[]
  constructor(private readonly now: () => number = Date.now) {
    const st = (s: Partial<StagedRunStage> & Pick<StagedRunStage, 'stage_id' | 'title' | 'role' | 'order' | 'state'>): StagedRunStage => ({ ...s })
    this.rows = [
      {
        schema: STAGED_RUN_SCHEMA,
        staged_run_ref: 'srun_mock_1',
        team_ref: 'team_research_cell',
        root_run_ref: 'run_mock_root_1',
        playbook_id: 'research-implement-review',
        state: 'waiting_gate',
        current_stage_id: 'implement',
        stages: [
          st({ stage_id: 'research', title: '调研', role: 'researcher', order: 1, state: 'ended', run_ref: 'run_mock_stage_1', member_ref: 'bot_research_lead', started_at: MOCK_AT, ended_at: MOCK_AT }),
          st({ stage_id: 'implement', title: '实现', role: 'implementer', order: 2, state: 'waiting_gate', member_ref: 'bot_research_lead', gate: { reason: '下一阶段需要 Tier 2 审批，等你确认' } }),
          st({ stage_id: 'review', title: '评审', role: 'reviewer', order: 3, state: 'pending' }),
        ],
        revision: 3,
        created_at: MOCK_AT,
        updated_at: MOCK_AT,
      },
    ]
  }
  private find(ref: string) {
    const r = this.rows.find((x) => x.staged_run_ref === ref)
    if (!r) throw new OrchestrationApiError(404, 'not_found', '分阶段运行不存在。')
    return r
  }
  private stage(r: StagedRun, id: string) {
    const s = r.stages.find((x) => x.stage_id === id)
    if (!s) throw new OrchestrationApiError(404, 'not_found', '阶段不存在。')
    return s
  }
  private touch(r: StagedRun) {
    r.revision += 1
    r.updated_at = new Date(this.now()).toISOString()
    return structuredClone(r)
  }
  async listByTeam(teamRef: string): Promise<StagedRunList> {
    const items = this.rows.filter((r) => r.team_ref === teamRef).map((r) => structuredClone(r))
    return { items, total: items.length }
  }
  async get(ref: string) {
    return structuredClone(this.find(ref))
  }
  async gate(ref: string, stageId: string, input: StageGateInput) {
    const r = this.find(ref)
    const s = this.stage(r, stageId)
    if (s.state !== 'waiting_gate') throw new OrchestrationApiError(409, 'stage_not_waiting', '这个阶段不在等闸门。')
    s.gate = { ...(s.gate ?? { reason: '' }), decision: input.decision, decided_by: 'you', decided_at: new Date(this.now()).toISOString() }
    if (input.decision === 'approve') {
      s.state = 'running'
      s.run_ref = `run_mock_stage_${r.stages.indexOf(s) + 1}`
      r.state = 'running'
    } else {
      // 与服务端一致：驳回 = 这一阶段和整条分阶段运行都取消，不会自动重试
      s.state = 'cancelled'
      s.reason = input.feedback?.trim() || '已驳回'
      r.state = 'cancelled'
      for (const x of r.stages) if (x.state === 'pending' || x.state === 'running' || x.state === 'waiting_gate') x.state = 'cancelled'
    }
    return this.touch(r)
  }
  async retry(ref: string, stageId: string) {
    const r = this.find(ref)
    const s = this.stage(r, stageId)
    if (s.state !== 'failed') throw new OrchestrationApiError(409, 'stage_not_failed', '只有失败的阶段可以重试。')
    s.state = 'running'
    delete s.reason
    r.state = 'running'
    return this.touch(r)
  }
  async cancel(ref: string) {
    const r = this.find(ref)
    if (r.state === 'ended' || r.state === 'cancelled') throw new OrchestrationApiError(409, 'already_terminal', '已经结束了。')
    r.state = 'cancelled'
    for (const s of r.stages) if (s.state === 'pending' || s.state === 'running' || s.state === 'waiting_gate') s.state = 'cancelled'
    return this.touch(r)
  }
}
