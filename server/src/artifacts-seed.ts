import { fixtureEntry, fixtureSize, type RunStep, type StepKind, type StepStatus, type StoredArtifact } from './artifacts.js';
import type { Store } from './core.js';

/**
 * 种子步骤与成果（不发事件）：让基地、回放与成果库开箱就有内容。
 * 时间与 bot-hub-seed 的会话对齐；步骤标题都是安全摘要。
 */

type SeedStep = { kind: StepKind; title: string; status: StepStatus; at: string; end?: string; tool?: string; art?: string[] };
type SeedArt = { ref: string; file?: string; link?: { title: string; url: string }; title?: string; at: string; run?: string; bot?: string; team?: string; goal?: string; sensitivity?: 'public'|'private' };

const ARTS: SeedArt[] = [
  { ref: 'art_seed_weekly_brief', file: 'weekly-brief.md', at: '2026-11-08T01:58:00Z', run: 'run_lead_01', bot: 'bot_hermes_steward', team: 'team_daily_steward', goal: 'goal_weekly_ops_01' },
  { ref: 'art_seed_morning_loop', file: 'morning-loop.mp3', at: '2026-11-08T01:59:00Z', run: 'run_lead_01', bot: 'bot_hermes_steward', team: 'team_daily_steward', goal: 'goal_weekly_ops_01' },
  { ref: 'art_seed_standup', file: 'standup-recap.mp4', at: '2026-11-07T09:12:00Z', bot: 'bot_hermes_steward', team: 'team_daily_steward' },
  { ref: 'art_seed_layout', file: 'desk-layout.svg', at: '2026-11-07T20:11:00Z', bot: 'bot_pinax_archivist', sensitivity: 'private', title: '会议室工位示意（私密）' },
  { ref: 'art_seed_dedupe', file: 'dedupe-notes.ts', at: '2026-11-07T20:14:00Z', bot: 'bot_pinax_archivist' },
  { ref: 'art_seed_fractal', file: 'fractal-study.png', at: '2026-11-08T02:04:00Z', run: 'run_team_lead_04', bot: 'bot_research_lead', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_gradient', file: 'dawn-gradient.png', at: '2026-11-08T02:05:00Z', run: 'run_team_lead_04', bot: 'bot_research_lead', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_link', link: { title: '官方文档：上下文打包说明', url: 'https://example.com/docs/context-pack' }, at: '2026-11-08T02:03:00Z', run: 'run_sub_research_05', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_notes', file: 'research-notes.md', at: '2026-11-08T02:06:00Z', run: 'run_sub_research_05', team: 'team_research_cell', goal: 'goal_pinax_review_02' },
  { ref: 'art_seed_expense', file: 'expense-summary.csv', at: '2026-11-08T02:07:00Z', run: 'run_sub_research_06', team: 'team_research_cell', goal: 'goal_pinax_review_02', sensitivity: 'private' },
  { ref: 'art_seed_chime', file: 'chime-chord.wav', at: '2026-11-07T23:41:00Z', bot: 'bot_hermes_steward' },
  { ref: 'art_seed_cells', file: 'cell-pattern.png', at: '2026-11-07T09:05:00Z', bot: 'bot_pinax_archivist', team: 'team_daily_steward' },
  { ref: 'art_seed_model_blocky', file: 'bot-blocky.glb', at: '2026-11-07T21:30:00Z', bot: 'bot_external_cli_guard' },
  { ref: 'art_seed_model_plant', file: 'prop-plant.glb', at: '2026-11-07T21:32:00Z' },
  { ref: 'art_seed_testcard', file: 'test-card.png', at: '2026-11-08T01:20:00Z', run: 'run_ext_denied_03', goal: 'goal_pinax_review_02' },
];

const STEPS: Record<string, SeedStep[]> = {
  run_lead_01: [
    { kind: 'plan', title: '拆解周报：数据、纪要、待办三块', status: 'done', at: '2026-11-08T01:46:00Z', end: '2026-11-08T01:47:10Z' },
    { kind: 'search', title: '检索本周运行记录与会议纪要', status: 'done', at: '2026-11-08T01:47:10Z', end: '2026-11-08T01:49:30Z', tool: 'notes.search' },
    { kind: 'read', title: '阅读 6 条纪要与 3 条运行摘要', status: 'done', at: '2026-11-08T01:49:30Z', end: '2026-11-08T01:53:00Z', tool: 'notes.read' },
    { kind: 'write', title: '起草本周运营简报', status: 'done', at: '2026-11-08T01:53:00Z', end: '2026-11-08T01:58:00Z', tool: 'doc.write', art: ['art_seed_weekly_brief'] },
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
    { kind: 'plan', title: '把复盘拆成会议纪要与私密分区两路', status: 'done', at: '2026-11-08T02:01:00Z', end: '2026-11-08T02:01:50Z' },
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
};

export function seedRunArtifacts(store: Store, owner: string): void {
  for (const a of ARTS) {
    const entry = a.file ? fixtureEntry(a.file) : undefined;
    if (a.file && !entry) continue;
    const artifact: StoredArtifact = {
      schema: 'assistant.artifact.v1',
      artifact_ref: a.ref,
      kind: entry?.kind ?? 'web_link',
      title: a.title ?? entry?.title ?? a.link!.title,
      mime: entry?.mime ?? 'text/uri-list',
      size_bytes: a.file ? fixtureSize(a.file) : 0,
      created_at: a.at,
      ...(a.run ? { run_ref: a.run } : {}),
      ...(a.bot ? { bot_ref: a.bot } : {}),
      ...(a.team ? { team_ref: a.team } : {}),
      ...(a.goal ? { goal_ref: a.goal } : {}),
      sensitivity: a.sensitivity ?? 'public',
      preview: entry ? { ...entry.preview } : { site: new URL(a.link!.url).hostname, url: a.link!.url },
      content_path: `/v1/artifacts/${a.ref}/content`,
      owner_ref: owner,
      ...(a.file ? { content: { fixture: a.file } } : {}),
    };
    store.artifacts.set(a.ref, artifact);
  }
  for (const [runRef, steps] of Object.entries(STEPS)) {
    if (!store.runs.has(runRef)) continue;
    const list: RunStep[] = steps.map((s, i) => ({
      schema: 'assistant.run_step.v1',
      step_ref: `step_seed_${runRef}_${i + 1}`,
      run_ref: runRef,
      seq: i + 1,
      kind: s.kind,
      title: s.title,
      status: s.status,
      started_at: s.at,
      ...(s.end ? { ended_at: s.end } : {}),
      ...(s.tool ? { tool_name: s.tool } : {}),
      artifact_refs: (s.art ?? []).filter((r) => store.artifacts.has(r)),
      source: 'hermes',
    }));
    for (const step of list) for (const r of step.artifact_refs) {
      const art = store.artifacts.get(r);
      if (art) art.step_ref = step.step_ref;
    }
    store.runSteps.set(runRef, list);
  }
  // 会话里的附件：与上面的成果对齐，追加在各会话末尾
  const attach = (kind: 'bot'|'team', ref: string, at: string, botRef: string, body: string, refs: string[]) => {
    if (!store.chatMessages.has(`${kind}:${ref}`)) return;
    store.addChatMessage(kind, ref, {
      message_ref: `msg_seed_${ref}_att_${refs[0]}`,
      created_at: at,
      author: { kind: 'bot', ref: botRef },
      kind: 'text',
      body,
      attachments: refs.filter((r) => store.artifacts.has(r)),
    });
  };
  attach('bot', 'bot_hermes_steward', '2026-11-08T02:06:00Z', 'bot_hermes_steward', '周报初稿和播报小样放这里了，发出去之前还是等你看。', ['art_seed_weekly_brief', 'art_seed_morning_loop']);
  attach('bot', 'bot_pinax_archivist', '2026-11-08T01:41:00Z', 'bot_pinax_archivist', '顺手写了个去重脚本，只读，不会改笔记库。', ['art_seed_dedupe', 'art_seed_layout']);
  attach('team', 'team_research_cell', '2026-11-08T02:09:00Z', 'bot_research_lead', '纪要那一路的调研笔记和来源先贴上来。', ['art_seed_notes', 'art_seed_link', 'art_seed_fractal']);
  attach('team', 'team_daily_steward', '2026-11-08T01:42:00Z', 'bot_hermes_steward', '昨天晨会的回顾短片，三分钟能看完。', ['art_seed_standup']);
}
