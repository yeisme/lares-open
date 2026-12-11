import type { BotTemplate, BotTemplateList, TeamFromPlaybookInput } from '@pa/contracts'
import { type SetupTransport } from '@pa/api-client/setup-api'

export class MockSetupTransport implements SetupTransport {
  private seq = 0
  async listBotTemplates(): Promise<BotTemplateList> {
    const items: BotTemplate[] = [
      { template_id: 'tpl_daily_digest', display_name: '每日资讯员', job: 'research', role_summary: '每天整理一份值得细看的资讯要点，带来源。' },
      { template_id: 'tpl_expense_helper', display_name: '报销小助手', job: 'expenses', role_summary: '整理票据，生成报销清单草稿。' },
      { template_id: 'tpl_meeting_archivist', display_name: '会议归档员', job: 'archivist', role_summary: '把会议记录归档成可检索的笔记。' },
    ]
    return { items, total: items.length }
  }
  async createTeamFromPlaybook(input: TeamFromPlaybookInput) {
    this.seq += 1
    return { team_ref: `team_mock_pb_${this.seq}_${input.playbook_id}` }
  }
}
