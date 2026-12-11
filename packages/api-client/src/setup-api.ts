import type { BotTemplate, BotTemplateList, TeamFromPlaybookInput } from '@pa/contracts'
import { defaultBaseUrl, callOrchestration } from './orchestration-http'

/**
 * lares.bot_template.v1 与「从剧本创建团队」传输层。
 * GET  /v1/bot-templates                  -> { items, total }
 * POST /v1/agent-teams/from-playbook      TeamFromPlaybookInput -> { team?: { team_ref }, team_ref? }
 * 旧控制面 404/405/501/503：调用方隐藏模板行、退回现有建队表单。
 */
export interface SetupTransport {
  listBotTemplates(): Promise<BotTemplateList>
  createTeamFromPlaybook(input: TeamFromPlaybookInput): Promise<{ team_ref: string | null }>
}

export class HttpSetupTransport implements SetupTransport {
  constructor(private readonly baseUrl = '') {}
  async listBotTemplates(): Promise<BotTemplateList> {
    const r = await callOrchestration<Partial<BotTemplateList>>(this.baseUrl, '/v1/bot-templates')
    const items = (Array.isArray(r.items) ? r.items : []).filter((t): t is BotTemplate => Boolean(t) && typeof t.template_id === 'string' && typeof t.display_name === 'string')
    return { items, total: typeof r.total === 'number' ? r.total : items.length }
  }
  async createTeamFromPlaybook(input: TeamFromPlaybookInput) {
    const r = await callOrchestration<{ team?: { team_ref?: string }; team_ref?: string }>(this.baseUrl, '/v1/agent-teams/from-playbook', { method: 'POST', body: input })
    return { team_ref: r.team?.team_ref ?? r.team_ref ?? null }
  }
}

export function createSetupTransport(opts: { baseUrl?: string } = {}): SetupTransport {
  return new HttpSetupTransport(opts.baseUrl ?? defaultBaseUrl())
}
