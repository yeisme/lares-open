import type { BotJob, ChatEventType, Store } from './core.js';
import { validateAppearance, type BotAppearance } from './appearance.js';

/** 示例外观：管家戴耳机、自带一个「挥手致意」动作；归档助手戴眼镜站着。研究组长不设，走客户端默认外观。 */
const SEED_APPEARANCE: Record<string, BotAppearance> = {
  bot_hermes_steward: validateAppearance({
    v: 1,
    body: { head: 'round', torso: 'capsule', limbs: 'stub', ears: 'cat', size: 1, proportions: { head: 1.05, torso: 1, arm: 1 } },
    palette: { hue: 168, accent_hue: 38, tone: 'pastel' },
    face: { eyes: 'arcs', mouth: 'smile' },
    accessories: ['headset'],
    posture: 'seated',
    actions: [
      {
        id: 'act_hello',
        name: '挥手致意',
        duration_ms: 1400,
        loop: false,
        tracks: [
          { joint: 'arm_r', channel: 'rz', keys: [[0, 0], [0.25, 2.4], [1, 0]] },
          { joint: 'forearm_r', channel: 'rz', keys: [[0, 0], [0.35, 0.5], [0.55, -0.4], [0.75, 0.5], [1, 0]] },
          { joint: 'head', channel: 'rz', keys: [[0, 0], [0.4, -0.15], [1, 0]] },
        ],
      },
    ],
    bindings: { done: 'act_hello' },
  }),
  bot_pinax_archivist: validateAppearance({
    v: 1,
    body: { head: 'box', torso: 'pear', limbs: 'long', ears: 'none', size: 1.05, proportions: { head: 0.95, torso: 1.1, arm: 1 } },
    palette: { hue: 262, accent_hue: 200, tone: 'matte' },
    face: { eyes: 'dots', mouth: 'line' },
    accessories: ['glasses', 'scarf'],
    posture: 'standing',
    actions: [],
    bindings: { idle: 'think' },
  }),
  // 示例：外观换成导入的 GLB（fixtures/media/bot-blocky.glb，节点名即关节表），自带片段 Wave 绑到完成
  bot_external_cli_guard: validateAppearance({
    v: 1,
    body: { head: 'box', torso: 'box', limbs: 'stub' },
    palette: { hue: 350, accent_hue: 42 },
    face: { eyes: 'dots' },
    model_ref: 'art_seed_model_blocky',
    bindings: { done: 'clip:Wave', idle: 'clip:Nod' },
  }),
};

type SeedMessage =
  | { at: string; from: 'user'; text: string }
  | { at: string; from: 'bot'; text: string; bot?: string }
  | { at: string; from: 'system'; event: ChatEventType; text: string; refs?: Record<string, string> };

const BOT_PROFILE: Record<string, { job: BotJob; hue: number; editable: boolean }> = {
  bot_hermes_steward: { job: 'chief_of_staff', hue: 168, editable: true },
  bot_pinax_archivist: { job: 'archivist', hue: 262, editable: true },
  bot_research_lead: { job: 'research', hue: 214, editable: true },
  bot_external_cli_guard: { job: 'custom', hue: 350, editable: false },
};

const BOT_THREADS: Record<string, SeedMessage[]> = {
  bot_hermes_steward: [
    { at: '2026-11-07T23:40:00Z', from: 'user', text: '明天上午帮我盯一下周报，别又拖到下午。' },
    { at: '2026-11-07T23:40:20Z', from: 'bot', text: '好，我把周报放进明早的第一优先级，10 点前没动静我会提醒你。' },
    { at: '2026-11-08T01:30:00Z', from: 'system', event: 'run_started', text: '开始对账本周运行数据，准备周报材料。', refs: { run_ref: 'run_lead_01', goal_ref: 'goal_weekly_ops_01' } },
    { at: '2026-11-08T01:52:00Z', from: 'bot', text: '材料基本齐了，就差评审纪要那一条，发出去之前得你点头。' },
    { at: '2026-11-08T01:53:00Z', from: 'system', event: 'approval_requested', text: '想向架构评审群发《双仓边界纪要》，等你批准。', refs: { approval_ref: 'pai_tier2_msg_01', goal_ref: 'goal_pinax_review_02' } },
    { at: '2026-11-08T02:05:00Z', from: 'user', text: '先放着，我看完纪要再说。' },
    { at: '2026-11-08T02:05:30Z', from: 'bot', text: '行，我不会动它。你看完告诉我一声。' },
  ],
  bot_pinax_archivist: [
    { at: '2026-11-07T20:10:00Z', from: 'bot', text: '昨晚的会议记录我归好档了，一共 6 条，其中 2 条标成了待确认。' },
    { at: '2026-11-07T20:12:00Z', from: 'user', text: '待确认的是哪两条？' },
    { at: '2026-11-07T20:12:40Z', from: 'bot', text: '一条是 Android 前台服务的清单，一条是周三走查的会议室，来源里写得不太清楚。' },
    { at: '2026-11-08T01:38:00Z', from: 'system', event: 'memory_updated', text: '更新了记忆：你偏好把走查类会议放在下午 3 点。', refs: { goal_ref: 'goal_schedule_sync_03' } },
    { at: '2026-11-08T01:40:00Z', from: 'bot', text: '这条我先当提案存着，你确认之后才算数。' },
  ],
  bot_research_lead: [
    { at: '2026-11-08T01:58:00Z', from: 'user', text: '把近两周 Pinax 里和评审相关的笔记梳理一下，要带来源。' },
    { at: '2026-11-08T01:58:40Z', from: 'bot', text: '收到，我拆成两路：一路查会议纪要，一路查私密分区。' },
    { at: '2026-11-08T02:01:00Z', from: 'system', event: 'run_started', text: '开始拆分「Pinax 笔记复盘」。', refs: { run_ref: 'run_team_lead_04', goal_ref: 'goal_pinax_review_02', team_ref: 'team_research_cell' } },
    { at: '2026-11-08T02:02:30Z', from: 'system', event: 'handoff', text: '把私密笔记那一路交给了 researcher，正在等你批准读取权限。', refs: { run_ref: 'run_sub_research_06', team_ref: 'team_research_cell' } },
    { at: '2026-11-08T02:07:30Z', from: 'bot', text: '会议纪要那路已经出了一版，私密分区还卡在审批上。' },
  ],
};

const TEAM_THREADS: Record<string, SeedMessage[]> = {
  team_daily_steward: [
    { at: '2026-11-07T09:00:00Z', from: 'user', text: '今天的日程和提醒大家对一下，有冲突就在这里说。' },
    { at: '2026-11-07T09:01:00Z', from: 'bot', bot: 'bot_hermes_steward', text: '我看了一遍，15:00 的走查和另一场会撞了，我先标出来。' },
    { at: '2026-11-07T09:03:00Z', from: 'system', event: 'handoff', text: '把冲突的会议交给归档助手核对来源。', refs: { bot_ref: 'bot_pinax_archivist', team_ref: 'team_daily_steward' } },
    { at: '2026-11-07T09:10:00Z', from: 'bot', bot: 'bot_pinax_archivist', text: '核对完了，是旧纪要里的时间没更新，实际不冲突。' },
    { at: '2026-11-08T01:38:00Z', from: 'system', event: 'memory_updated', text: '归档助手记下了新的会议偏好（待你确认）。', refs: { bot_ref: 'bot_pinax_archivist', team_ref: 'team_daily_steward' } },
    { at: '2026-11-08T01:40:00Z', from: 'bot', bot: 'bot_hermes_steward', text: '周报今天上午我来推，评审群那条消息等你批。' },
  ],
  team_research_cell: [
    { at: '2026-11-05T14:00:00Z', from: 'system', event: 'member_added', text: '研究小组组长建组，两位 researcher 加入。', refs: { bot_ref: 'bot_research_lead', team_ref: 'team_research_cell' } },
    { at: '2026-11-08T02:00:00Z', from: 'user', text: '这次复盘要快，今天内给我一个带来源的结论。' },
    { at: '2026-11-08T02:00:40Z', from: 'bot', bot: 'bot_research_lead', text: '明白，我现在就拆。' },
    { at: '2026-11-08T02:01:00Z', from: 'system', event: 'dispatched', text: '已派给研究小组组长：「整理架构评审纪要」。', refs: { run_ref: 'run_team_lead_04', goal_ref: 'goal_pinax_review_02', team_ref: 'team_research_cell', bot_ref: 'bot_research_lead' } },
    { at: '2026-11-08T02:02:00Z', from: 'system', event: 'handoff', text: '正在询问 researcher：近两周的会议纪要…', refs: { run_ref: 'run_sub_research_05', team_ref: 'team_research_cell', goal_ref: 'goal_pinax_review_02' } },
    { at: '2026-11-08T02:02:30Z', from: 'system', event: 'subagent_spawned', text: '又派生一个子任务，去读私密笔记分区。', refs: { run_ref: 'run_sub_research_06', team_ref: 'team_research_cell', goal_ref: 'goal_pinax_review_02' } },
    { at: '2026-11-08T02:08:00Z', from: 'system', event: 'approval_requested', text: '私密分区读取需要你批准后才能继续。', refs: { approval_ref: 'pai_tier2_msg_01', run_ref: 'run_sub_research_06', team_ref: 'team_research_cell' } },
  ],
};

function seedThread(store: Store, kind: 'bot' | 'team', ref: string, items: SeedMessage[], leadBot?: string) {
  items.forEach((m, i) => {
    const message_ref = `msg_seed_${ref}_${i + 1}`;
    const created_at = m.at;
    if (m.from === 'user') {
      store.addChatMessage(kind, ref, { message_ref, created_at, author: { kind: 'user' }, kind: 'text', body: m.text, delivery_state: 'delivered' });
    } else if (m.from === 'bot') {
      const botRef = m.bot ?? leadBot ?? ref;
      store.addChatMessage(kind, ref, { message_ref, created_at, author: { kind: 'bot', ref: botRef }, kind: 'text', body: m.text });
    } else {
      store.addChatMessage(kind, ref, {
        message_ref,
        created_at,
        author: { kind: 'system' },
        kind: 'event',
        body: m.text,
        event: { type: m.event, refs: { ...(m.refs ?? {}) } },
      });
    }
  });
}

/** Seeds Bot hub fields and transcripts for the demo workbench (no events emitted). */
export function seedBotHub(store: Store): void {
  for (const [ref, profile] of Object.entries(BOT_PROFILE)) {
    const bot = store.bots.get(ref);
    if (!bot) continue;
    bot.job = profile.job;
    bot.avatar_hue = profile.hue;
    bot.revision = 1;
    bot.editable = profile.editable;
    if (SEED_APPEARANCE[ref]) bot.appearance = SEED_APPEARANCE[ref];
  }
  for (const [ref, items] of Object.entries(BOT_THREADS)) seedThread(store, 'bot', ref, items);
  for (const [ref, items] of Object.entries(TEAM_THREADS)) {
    seedThread(store, 'team', ref, items, store.agentTeams.get(ref)?.lead_bot_ref);
  }
}
