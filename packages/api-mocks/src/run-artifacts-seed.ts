/**
 * mock 种子步骤与成果：与控制面 src/artifacts-seed.ts 同形（同一批 ref、时间与夹具），
 * 让 ?mode=mock 下调度台、回放与成果库开箱就有内容。
 */
export type SeedStep = { kind: string; title: string; status: string; at: string; end?: string; tool?: string; art?: string[]; detail?: string; diff?: { path: string; old_text?: string; new_text: string }[]; entries?: { content: string; status: string; priority?: string }[] }
export type SeedArt = {
  ref: string
  file?: string
  link?: { title: string; url: string }
  title?: string
  at: string
  run?: string
  bot?: string
  team?: string
  goal?: string
  private?: boolean
}

export const SEED_ARTS: SeedArt[] = [
  { ref: 'art_seed_weekly_brief', file: 'weekly-brief.md', at: '2026-11-08T01:58:00Z', run: 'run_lead_01', bot: 'bot_hermes_steward', team: 'team_daily_steward', goal: 'goal_weekly_ops_01' },
  { ref: 'art_seed_morning_loop', file: 'morning-loop.mp3', at: '2026-11-08T01:59:00Z', run: 'run_lead_01', bot: 'bot_hermes_steward', team: 'team_daily_steward', goal: 'goal_weekly_ops_01' },
  { ref: 'art_seed_standup', file: 'standup-recap.mp4', at: '2026-11-07T09:12:00Z', bot: 'bot_hermes_steward', team: 'team_daily_steward' },
  { ref: 'art_seed_layout', file: 'desk-layout.svg', at: '2026-11-07T20:11:00Z', bot: 'bot_pinax_archivist', private: true, title: '会议室工位示意（私密）' },
  { ref: 'art_seed_dedupe', file: 'dedupe-notes.ts', at: '2026-11-07T20:14:00Z', bot: 'bot_pinax_archivist' },
  { ref: 'art_seed_fractal', file: 'fractal-study.png', at: '2026-11-08T02:04:00Z', run: 'run_team_lead_04', bot: 'bot_research_lead', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_gradient', file: 'dawn-gradient.png', at: '2026-11-08T02:05:00Z', run: 'run_team_lead_04', bot: 'bot_research_lead', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_link', link: { title: '官方文档：上下文打包说明', url: 'https://example.com/docs/context-pack' }, at: '2026-11-08T02:03:00Z', run: 'run_sub_research_05', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_notes', file: 'research-notes.md', at: '2026-11-08T02:06:00Z', run: 'run_sub_research_05', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_expense', file: 'expense-summary.csv', at: '2026-11-08T02:07:00Z', run: 'run_sub_research_06', team: 'team_research_cell', goal: 'goal_pinax_review_02', private: true },
  { ref: 'art_seed_chime', file: 'chime-chord.wav', at: '2026-11-07T23:41:00Z', bot: 'bot_hermes_steward' },
  { ref: 'art_seed_cells', file: 'cell-pattern.png', at: '2026-11-07T09:05:00Z', bot: 'bot_pinax_archivist', team: 'team_daily_steward' },
  { ref: 'art_seed_model_blocky', file: 'bot-blocky.glb', at: '2026-11-07T21:30:00Z', bot: 'bot_external_cli_guard' },
  { ref: 'art_seed_model_plant', file: 'prop-plant.glb', at: '2026-11-07T21:32:00Z' },
  { ref: 'art_seed_testcard', file: 'test-card.png', at: '2026-11-08T01:20:00Z', run: 'run_ext_denied_03', goal: 'goal_pinax_review_02' },
]

export const SEED_STEPS: Record<string, SeedStep[]> = {
  run_lead_01: [
    { kind: 'plan', title: '计划 3/3', status: 'done', at: '2026-11-08T01:46:00Z', end: '2026-11-08T01:47:10Z', entries: [
      { content: '汇总本周运行数据', status: 'completed', priority: 'high' },
      { content: '整理会议纪要要点', status: 'completed', priority: 'medium' },
      { content: '起草并交付运营简报', status: 'completed', priority: 'medium' },
    ] },
    { kind: 'search', title: '检索本周运行记录与会议纪要', status: 'done', at: '2026-11-08T01:47:10Z', end: '2026-11-08T01:49:30Z', tool: 'notes.search' },
    { kind: 'read', title: '阅读 6 条纪要与 3 条运行摘要', status: 'done', at: '2026-11-08T01:49:30Z', end: '2026-11-08T01:53:00Z', tool: 'notes.read', detail: 'notes/2026-w45/standup-mon.md\nnotes/2026-w45/standup-wed.md\nruns/summary-3.json' },
    { kind: 'write', title: '起草本周运营简报', status: 'done', at: '2026-11-08T01:53:00Z', end: '2026-11-08T01:58:00Z', tool: 'doc.write', art: ['art_seed_weekly_brief'], diff: [
      { path: 'briefs/weekly.md', old_text: '# 周报\n\n本周：待补充\n', new_text: '# 周报\n\n本周：运行 12 次，9 次成功，2 次待核对，1 次中断\n下周：补齐中断那次的对账\n' },
    ] },
    { kind: 'output', title: '交付简报并配一段播报', status: 'done', at: '2026-11-08T01:58:00Z', end: '2026-11-08T01:59:00Z', art: ['art_seed_morning_loop'] },
  ],
  run_unknown_02: [
    { kind: 'plan', title: '准备同步日程', status: 'done', at: '2026-11-08T01:50:00Z', end: '2026-11-08T01:50:40Z' },
    { kind: 'tool_call', title: '写入日历时连接中断，结果未知', status: 'unknown', at: '2026-11-08T01:50:40Z', end: '2026-11-08T01:51:30Z', tool: 'calendar.write' },
  ],
  run_ext_denied_03: [
    { kind: 'plan', title: '准备接管外部会话', status: 'done', at: '2026-11-08T01:15:00Z', end: '2026-11-08T01:15:20Z' },
    { kind: 'tool_call', title: '截取会话画面用于核对', status: 'done', at: '2026-11-08T01:15:20Z', end: '2026-11-08T01:19:50Z', tool: 'screen.capture', art: ['art_seed_testcard'] },
    { kind: 'handoff', title: '外部 CLI 持有会话，接管被拒绝', status: 'failed', at: '2026-11-08T01:19:50Z', end: '2026-11-08T01:20:00Z' },
  ],
  run_team_lead_04: [
    { kind: 'plan', title: '计划 2/3', status: 'done', at: '2026-11-08T02:01:00Z', end: '2026-11-08T02:01:50Z', entries: [
      { content: '派人查近两周会议纪要', status: 'completed' },
      { content: '派人读私密笔记分区', status: 'completed' },
      { content: '合并两路结论', status: 'in_progress' },
    ] },
    { kind: 'subagent', title: '派 researcher 查近两周会议纪要', status: 'done', at: '2026-11-08T02:01:50Z', end: '2026-11-08T02:02:00Z' },
    { kind: 'subagent', title: '派 researcher 读私密笔记分区', status: 'done', at: '2026-11-08T02:02:00Z', end: '2026-11-08T02:02:30Z' },
    { kind: 'tool_call', title: '生成纹理与配色参考图', status: 'done', at: '2026-11-08T02:02:30Z', end: '2026-11-08T02:05:00Z', tool: 'image.generate', art: ['art_seed_fractal', 'art_seed_gradient'] },
    { kind: 'think', title: '等两路结果回来再合并结论', status: 'running', at: '2026-11-08T02:05:00Z' },
  ],
  run_sub_research_05: [
    { kind: 'search', title: '搜索会议纪要与公开资料', status: 'done', at: '2026-11-08T02:02:00Z', end: '2026-11-08T02:03:00Z', tool: 'web.search', art: ['art_seed_link'] },
    { kind: 'read', title: '比对三份来源的日期与结论', status: 'done', at: '2026-11-08T02:03:00Z', end: '2026-11-08T02:05:30Z', tool: 'web.read' },
    { kind: 'write', title: '写调研笔记', status: 'done', at: '2026-11-08T02:05:30Z', end: '2026-11-08T02:06:00Z', tool: 'doc.write', art: ['art_seed_notes'] },
    { kind: 'output', title: '整理来源清单，准备交回组长', status: 'running', at: '2026-11-08T02:06:00Z' },
  ],
  run_sub_research_06: [
    { kind: 'search', title: '定位私密分区里的评审笔记', status: 'done', at: '2026-11-08T02:02:30Z', end: '2026-11-08T02:04:00Z', tool: 'notes.search' },
    { kind: 'write', title: '把可公开的部分整理成表', status: 'done', at: '2026-11-08T02:04:00Z', end: '2026-11-08T02:07:00Z', tool: 'sheet.write', art: ['art_seed_expense'] },
    { kind: 'approval_wait', title: '读取私密正文需要你批准', status: 'running', at: '2026-11-08T02:08:00Z' },
  ],
}

/** 会话里贴出的附件（追加在各会话末尾）：线程 → [时间, 作者 Bot, 正文, 成果] */
export const SEED_ATTACHMENTS: { kind: 'bot' | 'team'; ref: string; at: string; bot: string; body: string; refs: string[] }[] = [
  { kind: 'bot', ref: 'bot_hermes_steward', at: '2026-11-08T02:06:00Z', bot: 'bot_hermes_steward', body: '周报初稿和播报小样放这里了，发出去之前还是等你看。', refs: ['art_seed_weekly_brief', 'art_seed_morning_loop'] },
  { kind: 'bot', ref: 'bot_pinax_archivist', at: '2026-11-08T01:41:00Z', bot: 'bot_pinax_archivist', body: '顺手写了个去重脚本，只读，不会改笔记库。', refs: ['art_seed_dedupe', 'art_seed_layout'] },
  { kind: 'team', ref: 'team_research_cell', at: '2026-11-08T02:09:00Z', bot: 'bot_research_lead', body: '纪要那一路的调研笔记和来源先贴上来。', refs: ['art_seed_notes', 'art_seed_link', 'art_seed_fractal'] },
  { kind: 'team', ref: 'team_daily_steward', at: '2026-11-08T01:42:00Z', bot: 'bot_hermes_steward', body: '昨天晨会的回顾短片，三分钟能看完。', refs: ['art_seed_standup'] },
]

/** fake 脚本：与控制面 LEAD_SCRIPT / RESEARCH_SCRIPT 同形 */
export type ScriptStep = { kind: string; title: string; tool?: string; produce?: string[]; link?: { title: string; url: string } }
export const LEAD_SCRIPT: ScriptStep[] = [
  { kind: 'plan', title: '拆解任务，列出三个要核对的来源' },
  { kind: 'search', title: '检索相关笔记与日程', tool: 'notes.search' },
  { kind: 'read', title: '阅读 4 条笔记与 2 封邮件摘要', tool: 'notes.read' },
  { kind: 'tool_call', title: '生成配色参考图', tool: 'image.generate', produce: ['dawn-gradient.png'] },
  { kind: 'write', title: '起草运营简报', tool: 'doc.write', produce: ['weekly-brief.md'] },
  { kind: 'output', title: '整理成果并配一段播报', produce: ['morning-loop.mp3'] },
]
export const RESEARCH_SCRIPT: ScriptStep[] = [
  { kind: 'search', title: '搜索公开资料', tool: 'web.search', link: { title: '官方文档：上下文打包说明', url: 'https://example.com/docs/context-pack' } },
  { kind: 'read', title: '比对三份来源的日期与结论', tool: 'web.read' },
  { kind: 'write', title: '把结论整理成表', tool: 'sheet.write', produce: ['expense-summary.csv'] },
  { kind: 'output', title: '回传调研笔记给组长', produce: ['research-notes.md'] },
]

/** 回复附件关键词：与控制面 fakeReplyAttachment 同一组规则 */
export const REPLY_ATTACHMENT_RULES: [RegExp, string][] = [
  [/视频|短片|video/i, 'standup-recap.mp4'],
  [/音|声|播报|audio|music/i, 'chime-chord.wav'],
  [/图|画|配色|image|picture/i, 'cell-pattern.png'],
  [/表|报销|csv|table/i, 'expense-summary.csv'],
  [/代码|脚本|code|script/i, 'dedupe-notes.ts'],
  [/简报|报告|总结|笔记|report|brief|notes/i, 'weekly-brief.md'],
]
