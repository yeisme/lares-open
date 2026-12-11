import {
  WorkspaceApiError,
  type AgentPane,
  type PaneLayoutInput,
  type StatsBucket,
  type StatsRollup,
  type Swimlane,
  type ThreadKind,
  type WorkspaceFile,
  type WorkspaceListing,
  type WorkspaceTransport,
} from '@pa/api-client/workspace-api'

const H = 3_600_000
const AGO = (h: number) => new Date(Date.now() - h * H).toISOString()

const bucket = (runs: number, failed: number, tokens: number, activeMin: number): StatsBucket => ({
  input_tokens: Math.round(tokens * 0.7),
  output_tokens: Math.round(tokens * 0.3),
  cache_tokens: Math.round(tokens * 0.2),
  reasoning_tokens: Math.round(tokens * 0.05),
  cost_minor: Math.round(tokens / 40),
  currency: 'CNY',
  runs,
  completed: runs - failed,
  failed,
  success_rate: runs ? (runs - failed) / runs : null,
  active_ms: activeMin * 60_000,
  queue_ms_avg: runs ? 400 + runs * 37 : null,
})

/** 演示数据：确定性（不用随机数），保证截图 / 测试稳定 */
export function mockRollup(range: '7d' | '30d'): StatsRollup {
  const n = range === '7d' ? 7 : 30
  const daily = Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.now() - (n - 1 - i) * 24 * H)
    const wave = 8 + ((i * 7) % 9)
    return { day: d.toISOString().slice(0, 10), ...bucket(wave, wave % 4 === 0 ? 2 : 1, 12_000 + wave * 3_100, 20 + wave * 5) }
  })
  return {
    range,
    since: daily[0] ? `${daily[0].day}T00:00:00.000Z` : AGO(24 * n),
    generated_at: new Date().toISOString(),
    total: bucket(daily.reduce((s, d) => s + d.runs, 0), Math.round(n * 1.3), n * 48_000, n * 95),
    per_bot: [
      { bot_ref: 'bot_research_lead', display_name: '研究组长', ...bucket(41, 3, 420_000, 610) },
      { bot_ref: 'bot_drama_writer', display_name: '剧本助手', ...bucket(27, 3, 360_000, 440) },
      { bot_ref: 'bot_media_producer', display_name: '制作助手', ...bucket(23, 5, 310_000, 380) },
      { bot_ref: 'bot_hermes_steward', display_name: '日常管家', ...bucket(63, 3, 260_000, 300) },
      { bot_ref: 'bot_external_cli_guard', display_name: '本地 CLI 会话', ...bucket(4, 2, 18_000, 25) },
    ],
    per_runtime: [
      { runtime_kind: 'pa_native', ...bucket(52, 4, 520_000, 700) },
      { runtime_kind: 'claude_code', ...bucket(16, 6, 228_000, 315) },
    ],
    daily,
  }
}

export function mockSwimlane(): Swimlane {
  const iv = (ref: string, startH: number, durMin: number, status: string, todo?: string) => ({
    run_ref: ref,
    start: AGO(startH),
    end: status === 'running' ? null : AGO(startH - durMin / 60),
    duration_ms: durMin * 60_000,
    status,
    ...(todo ? { todo_ref: todo } : {}),
  })
  return {
    from: AGO(24),
    to: new Date().toISOString(),
    lanes: [
      { bot_ref: 'bot_research_lead', display_name: '研究组长', intervals: [iv('r1', 22, 35, 'completed'), iv('r2', 15, 50, 'completed', 'todo_a'), iv('r3', 8, 20, 'failed'), iv('r4', 1, 45, 'running')] },
      { bot_ref: 'bot_drama_writer', display_name: '剧本助手', intervals: [iv('r5', 20, 90, 'completed', 'todo_b'), iv('r6', 11, 60, 'completed'), iv('r7', 5, 30, 'completed')] },
      { bot_ref: 'bot_external_cli_guard', display_name: '本地 CLI 会话', intervals: [iv('r8', 18, 10, 'failed')] },
    ],
  }
}

const SEED_PANES: AgentPane[] = [
  { pane_id: 'pane_demo_md', kind: 'agent_markdown', title: '今日计划', content: { markdown: '## 今日计划\n\n- 整理资讯 12 条\n- 校对第 4 集分镜\n- **等你确认**：周报邮件' }, pinned: true, order: 0, state: 'active', revision: 2, updated_at: AGO(1), set_by: { kind: 'agent' } },
  { pane_id: 'pane_demo_tbl', kind: 'agent_table', title: '镜头清单', content: { columns: ['镜头', '景别', '时长(s)'], rows: [[1, '全景', 4], [2, '中景', 3], [3, '特写', 2]] }, pinned: false, order: 1, state: 'active', revision: 1, updated_at: AGO(3), set_by: { kind: 'agent' } },
  { pane_id: 'pane_demo_chart', kind: 'agent_chart', title: '每日产出', content: { type: 'bar', x: ['周一', '周二', '周三', '周四'], series: [{ name: '完成', data: [4, 6, 5, 8] }] }, pinned: false, order: 2, state: 'active', revision: 1, updated_at: AGO(6), set_by: { kind: 'agent' } },
  { pane_id: 'pane_demo_tree', kind: 'agent_file_tree', title: 'Agent 目录', content: { path: '' }, pinned: false, order: 3, state: 'active', revision: 1, updated_at: AGO(9), set_by: { kind: 'agent' } },
]

const MOCK_TREE: Record<string, WorkspaceListing['entries']> = {
  '': [
    { name: '分镜', path: '分镜', kind: 'dir' },
    { name: '资讯', path: '资讯', kind: 'dir' },
  ],
  分镜: [
    { name: '第4集分镜.md', path: '分镜/art_1', kind: 'file', artifact_kind: 'markdown', size: 2310, updated_at: AGO(5) },
    { name: '镜头表.csv', path: '分镜/art_2', kind: 'file', artifact_kind: 'table', size: 880, updated_at: AGO(7) },
  ],
  资讯: [{ name: '今日摘要.md', path: '资讯/art_3', kind: 'file', artifact_kind: 'markdown', size: 1400, updated_at: AGO(2) }],
}

export class MockWorkspaceTransport implements WorkspaceTransport {
  private panes = SEED_PANES.map((p) => ({ ...p }))
  async agentPanes(_t: { kind: ThreadKind; ref: string }, includeArchived = false) {
    return this.sorted().filter((p) => includeArchived || p.state === 'active')
  }
  async setPaneLayout(_t: { kind: ThreadKind; ref: string }, l: PaneLayoutInput) {
    for (const p of this.panes) {
      if (l.pinned?.includes(p.pane_id)) p.pinned = true
      if (l.unpinned?.includes(p.pane_id)) p.pinned = false
      if (l.archive?.includes(p.pane_id)) p.state = 'archived'
    }
    l.order?.forEach((id, i) => {
      const p = this.panes.find((x) => x.pane_id === id)
      if (p) p.order = i
    })
    return this.sorted().filter((p) => p.state === 'active')
  }
  private sorted() {
    return [...this.panes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order).map((p) => ({ ...p }))
  }
  async workspaceList(_bot: string, path = ''): Promise<WorkspaceListing> {
    const entries = MOCK_TREE[path]
    if (!entries) throw new WorkspaceApiError(404, 'not_found', '目录不存在。')
    return { path, entries }
  }
  async workspaceFile(_bot: string, path: string): Promise<WorkspaceFile> {
    return { path, readable: true, artifact_kind: 'markdown', content: `# ${path}\n\n（演示内容）这是 Agent 自己整理出来的文件。`, size: 64 }
  }
  async webappHtml() {
    return '<!doctype html><body style="font:14px sans-serif;padding:12px"><h3>演示小应用</h3><p>由 Agent 生成，运行在沙箱里。</p></body>'
  }
  async statsRollup(range: '7d' | '30d') {
    return mockRollup(range)
  }
  async swimlane() {
    return mockSwimlane()
  }
}
