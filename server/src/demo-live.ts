import { resolveExtensionFlagsFromEnv } from './extensions/capability-gate.js';
import type { ControlPlane, Run } from './core.js';
import { queueFor } from './queue/service.js';
import { AgentPaneStore } from './panes/agent-panes.js';
import { residentFor } from './resident/service.js';
import { scenarioServiceFor } from './scenarios/index.js';
import { socialHub } from './social/routes.js';

const DEMO_BOTS = [
  { key: 'writer', display_name: '编剧 Bot', job: 'research', role_summary: '短剧大纲、分镜脚本与台词润色', concurrency: 2, queue: 8 },
  { key: 'director', display_name: '分镜 Bot', job: 'scheduler', role_summary: '把剧本拆成镜头表与拍摄排期', concurrency: 1, queue: 6 },
  { key: 'editor', display_name: '剪辑 Bot', job: 'archivist', role_summary: '素材归档、粗剪清单与字幕对齐', concurrency: 3, queue: 12 },
  { key: 'watcher', display_name: '巡检 Bot', job: 'inbox', role_summary: '常驻巡检收件箱与平台数据，有结果存入收件箱', concurrency: 1, queue: 4 },
] as const;

/** 开发演示数据：真实后端启动后即有 Bot、团队、并发上限与常驻 Bot；幂等，已有 Bot 时跳过。 */
export async function seedLiveDemo(control: ControlPlane, owner: string): Promise<void> {
  const hub = socialHub(control).svc;
  if (hub.listSpaces(owner).length === 0) hub.createSpace(owner, { archetype: 'company', name: '短剧工作室' });
  const mine = [...control.store.bots.values()].filter((b) => b.owner_ref === owner && !b.archived_at);
  if (mine.length >= 3) {
    remapTodoAssignees(control, owner, mine.map((b) => b.bot_ref));
    return;
  }
  const refs: string[] = [];
  for (const d of DEMO_BOTS) {
    const { bot } = control.createBot(owner, { display_name: d.display_name, job: d.job, role_summary: d.role_summary }, `demo-live-${d.key}`);
    refs.push(bot.bot_ref);
    await queueFor(control).setConcurrency(owner, bot.bot_ref, { max_concurrent_runs: d.concurrency, queue_limit: d.queue });
  }
  const team = control.createTeam(
    owner,
    {
      display_name: '短剧制作组',
      purpose: '从剧本到粗剪的短剧流水线',
      lead_bot_ref: refs[0]!,
      members: refs.slice(1).map((member_ref) => ({ member_ref, kind: 'bot' as const, role: 'member' as const })),
    },
    'demo-live-team',
  );
  residentFor(control).setResident(owner, refs[3]!, { enabled: true, interval_minutes: 60, prompt: '巡检收件箱与待办，汇总新增项并存入收件箱。' });
  seedDemoTodos(control, owner, refs);
  remapTodoAssignees(control, owner, refs);
  try { seedDemoActivity(control, owner, refs, team.team_ref); } catch (e) { console.warn('[demo-live] activity seed skipped:', (e as Error).message); }
}

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function remapTodoAssignees(control: ControlPlane, owner: string, botRefs: string[]): void {
  const live = new Set(botRefs);
  let i = 0;
  for (const t of control.store.todos.values()) {
    if (t.owner_ref === owner && t.assignee?.kind === 'bot' && !control.store.bots.has(t.assignee.ref ?? '')) {
      t.assignee = { kind: 'bot', ref: [...live][i++ % live.size] } as typeof t.assignee;
    }
  }
}

function demoRun(control: ControlPlane, owner: string, ref: string, botRef: string, patch: Partial<Run>, at: number): void {
  const t = ago(at);
  control.store.runs.set(ref, {
    ref, owner_ref: owner, goal_ref: 'goal_demo_live', role: 'implementer', status: 'completed', trigger: 'demo',
    idempotency_key: `demo-live-${ref}`, bot_ref: botRef, revision: 1, created_at: t, updated_at: t,
    dispatched_by: patch.trigger === 'resident' ? { kind: 'schedule' } : { kind: 'user' }, ...patch,
  } as Run);
}

function seedDemoActivity(control: ControlPlane, owner: string, refs: string[], teamRef: string): void {
  const [writer, director, editor, watcher] = refs as [string, string, string, string];
  const rt = control.store;
  // 并行 + 排队：编剧 2 并发、剪辑 3 并发，分镜 1 并发后面排队
  demoRun(control, owner, 'run_demo_w1', writer, { status: 'running', queue_state: 'claimed', summary: '第 3 集台词润色', team_ref: teamRef }, 12 * 60_000);
  demoRun(control, owner, 'run_demo_w2', writer, { status: 'running', queue_state: 'claimed', summary: '《逆光》大纲扩写' }, 5 * 60_000);
  demoRun(control, owner, 'run_demo_d1', director, { status: 'running', queue_state: 'claimed', summary: '第 3 集分镜拆解', team_ref: teamRef }, 8 * 60_000);
  demoRun(control, owner, 'run_demo_d2', director, { status: 'accepted', queue_state: 'queued', queue_enqueued_at: ago(3 * 60_000), summary: '第 4 集分镜' }, 3 * 60_000);
  demoRun(control, owner, 'run_demo_d3', director, { status: 'accepted', queue_state: 'queued', queue_enqueued_at: ago(2 * 60_000), summary: '拍摄排期表' }, 2 * 60_000);
  demoRun(control, owner, 'run_demo_e1', editor, { status: 'running', queue_state: 'claimed', summary: '粗剪第 1 集' }, 20 * 60_000);
  demoRun(control, owner, 'run_demo_e2', editor, { status: 'running', queue_state: 'claimed', summary: '字幕对齐' }, 6 * 60_000);
  demoRun(control, owner, 'run_demo_e3', editor, { status: 'accepted', queue_state: 'queued', queue_enqueued_at: ago(60_000), summary: '素材归档' }, 60_000);
  // 已完成：常驻巡检结果 + 一条失败，进收件箱
  demoRun(control, owner, 'run_demo_k1', watcher, { status: 'completed', trigger: 'resident', summary: '今日平台数据：播放 +12%，评论里 3 条需要回复，已整理成清单。', turn_seq: 1 }, 40 * 60_000);
  demoRun(control, owner, 'run_demo_k2', watcher, { status: 'completed', trigger: 'resident', summary: '昨日巡检：无异常。', turn_seq: 1 }, 26 * 3600_000);
  demoRun(control, owner, 'run_demo_k3', writer, { status: 'failed', summary: '第 2 集润色超时，已保留草稿。', turn_seq: 1 }, 3 * 3600_000);
  demoRun(control, owner, 'run_demo_k4', editor, { status: 'completed', summary: '第 1 集粗剪清单已出。', turn_seq: 1 }, 5 * 3600_000);
  rt.approvals.set('appr_demo_1', {
    ref: 'appr_demo_1', owner_ref: owner, run_ref: 'run_demo_d1', status: 'pending', feedback: '分镜 Bot 想把镜头表导出到共享素材库，是否允许？',
    revision: 1, created_at: ago(15 * 60_000), updated_at: ago(15 * 60_000),
  } as never);
  // 成果：音频 / 视频 / 文档夹具
  const arts = control.artifacts;
  arts.fromFixture(owner, 'chime-chord.wav', { run_ref: 'run_demo_k4', bot_ref: editor, title: '片头提示音' });
  arts.fromFixture(owner, 'morning-loop.mp3', { run_ref: 'run_demo_k1', bot_ref: watcher, title: '巡检播报小样' });
  const video = arts.fromFixture(owner, 'standup-recap.mp4', { run_ref: 'run_demo_k4', bot_ref: editor, title: '第 1 集粗剪预览' });
  const poster = arts.fromFixture(owner, 'dawn-gradient.png', { run_ref: 'run_demo_k4', bot_ref: editor, title: '第 1 集粗剪预览 · 封面' });
  const vtt = arts.createArtifact(owner, {
    kind: 'file', title: '第 1 集粗剪预览 · 字幕', mime: 'text/vtt', sensitivity: 'public', run_ref: 'run_demo_k4', bot_ref: editor,
    content: { text: 'WEBVTT\n\n00:00:00.500 --> 00:00:03.000\n第 1 集 · 开场\n\n00:00:03.200 --> 00:00:06.000\n粗剪预览，字幕由剪辑 Bot 对齐\n' },
  });
  if (video && poster) video.preview = { ...video.preview, poster_ref: poster.artifact_ref, captions: [{ artifact_ref: vtt.artifact_ref, label: '中文', srclang: 'zh', default: true }] };
  arts.fromFixture(owner, 'weekly-brief.md', { run_ref: 'run_demo_k1', bot_ref: watcher, title: '平台数据日报' });
  // 通知
  const note = (id: string, category: 'run_result' | 'resident_result' | 'bot_lifecycle', title: string, body: string, severity: 'info' | 'success' | 'warning', bot: string, at: number) =>
    rt.notifications.set(id, {
      notification_id: id, owner_ref: owner, category, severity, bot_ref: bot, created_at: ago(at), sensitivity: 'public', title,
      full_summary: body, redacted_preview: body, allowed_actions: [], revision: 1, updated_at: ago(at),
    } as never);
  note('ntf_demo_1', 'resident_result', '巡检 Bot 有新结果', '今日平台数据已存入收件箱。', 'success', watcher, 40 * 60_000);
  note('ntf_demo_2', 'run_result', '编剧 Bot 出错', '第 2 集润色超时，已保留草稿。', 'warning', writer, 3 * 3600_000);
  // 淘汰：一个闲置过久，一个已归档
  for (const [name, days, archived] of [['场记 Bot', 45, false], ['旧版配音 Bot', 70, true]] as const) {
    const { bot } = control.createBot(owner, { display_name: name, job: 'archivist', role_summary: '早期试验 Bot' }, `demo-live-old-${days}`);
    const b = rt.bots.get(bot.bot_ref)!;
    b.updated_at = ago(days * DAY);
    if (archived) b.archived_at = ago(30 * DAY);
  }
  // 7 天用量
  for (let d = 6; d >= 0; d--) {
    refs.forEach((bot, i) => {
      for (let k = 0; k < 2; k++) {
        control.usage.recordUsage(owner, {
          at: ago(d * DAY + (i * 2 + k) * 3_600_000 + 1_800_000), bot_ref: bot, runtime_kind: 'pa_native', model_ref: i % 2 ? 'claude-sonnet' : 'claude-opus',
          input_tokens: 1800 + ((d * 7 + i * 13 + k * 5) % 9) * 400, output_tokens: 600 + ((d * 3 + i * 11) % 7) * 250,
          cost_minor: 12 + ((d + i * 3 + k) % 8) * 6, currency: 'CNY', latency_ms: 2000 + ((d + i) % 5) * 900,
        } as never);
      }
    });
  }
  // agent 主动设置的工作区 pane
  const panes = new AgentPaneStore(control);
  panes.set(owner, {
    thread_kind: 'bot', thread_ref: writer, kind: 'agent_markdown', title: '本周剧本进度', pinned: true, set_by: { kind: 'agent', ref: writer },
    content: { markdown: '## 《逆光》\n- 第 1 集 定稿\n- 第 2 集 润色中\n- 第 3 集 大纲完成\n\n下一步：台词口播校对。' },
  });
  panes.set(owner, {
    thread_kind: 'bot', thread_ref: writer, kind: 'agent_table', title: '角色表', set_by: { kind: 'agent', ref: writer },
    content: { columns: ['角色', '定位', '出场集数'], rows: [['林夏', '女主', 6], ['周野', '男主', 6], ['陈姨', '配角', 3]] },
  });
  rt.commitments.set('cmt_demo_live_1', {
    ref: 'cmt_demo_live_1',
    loop_id: 'cmt_demo_live_1',
    owner_ref: owner,
    target_owner: owner,
    goal_ref: 'goal_demo_live',
    revision: 1,
    status: 'open',
    next_action: '核对第 3 集分镜表并确认配音交接',
    title: '跟进第 3 集分镜定稿与配音交接',
    objective_summary: '在第 3 集粗剪前完成分镜与配音对齐',
    redacted_preview: '个人承诺事项（锁屏保护中）',
    sensitivity: 'personal',
    due_at: ago(2 * 3600_000),
    at_risk_reasons: [],
    source_refs: [],
    updated_at: ago(2 * 3600_000),
  });
  if (resolveExtensionFlagsFromEnv().vertical_scenarios) {
    scenarioServiceFor(control).scanProactiveInitiatives(owner, { bot_ref: watcher });
  }
}

const DEMO_TODOS: Array<{ title: string; tags: string[]; priority?: 'p0' | 'p1' | 'p2' | 'p3'; bot?: number }> = [
  { title: '《逆光》第 3 集分镜脚本', tags: ['短剧', '分镜'], priority: 'p1', bot: 1 },
  { title: '第 2 集台词润色与口播校对', tags: ['短剧', '编剧'], bot: 0 },
  { title: '粗剪第 1 集并对齐字幕', tags: ['短剧', '剪辑'], bot: 2 },
  { title: '每日平台数据巡检并存入收件箱', tags: ['自动化', '巡检'], bot: 3 },
  { title: '整理素材库命名并归档', tags: ['自动化', '资料'], bot: 2 },
  { title: '发布前封面与标题 A/B 备选', tags: ['短剧', '发布'], priority: 'p3' },
];

function seedDemoTodos(control: ControlPlane, owner: string, botRefs: string[]): void {
  if (control.todos.list(owner).some((t) => t.tags?.includes('短剧'))) return;
  DEMO_TODOS.forEach((d, i) => {
    try {
      control.todos.create(owner, {
        title: d.title, tags: d.tags, ...(d.priority ? { priority: d.priority } : {}),
        ...(d.bot !== undefined && botRefs[d.bot] ? { assignee: { kind: 'bot' as const, ref: botRefs[d.bot]! } } : {}),
      } as never, `demo-live-todo-${i}`);
    } catch { /* demo seed is best-effort */ }
  });
}
