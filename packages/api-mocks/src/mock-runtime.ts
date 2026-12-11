import {
  type CommandStatus,
  type ConnectorItem,
  type RuntimeItem,
  type SlashCommandItem,
  type ThreadCommandsItem,
  normalizeConnector,
  normalizeRuntime,
} from '@pa/contracts'
import type { ChatThreadRef } from '@pa/api-client/bot-hub'
import { presetConnectorSeeds } from './tooling-presets-mock'

/**
 * Mock 运行时与连接器（assistant.runtime.v1 / assistant.connector.v1）。
 * 命令表与后端 `src/runtime/registry.ts`、`drivers.ts` 保持一致；结果都带「（模拟）」。
 */

const at = '2026-11-08T03:00:00Z'

export const MOCK_CONTROL_COMMANDS: SlashCommandItem[] = [
  { name: 'help', description: '列出这里能用的命令', scope: 'client', danger: false },
  { name: 'clear', description: '清空输入框与本地草稿（不删除记录）', scope: 'client', danger: false },
  { name: 'status', description: '查看 Bot、运行时与当前任务的状态', scope: 'control_plane', danger: false },
  { name: 'todo', description: '新建一条待办，指派给当前对象', hint: '待办标题', scope: 'control_plane', danger: false },
  { name: 'goal', description: '新建一个目标', hint: '目标标题', scope: 'control_plane', danger: false },
  { name: 'dispatch', description: '把一件事派给编队开工', hint: '要做的事', scope: 'control_plane', danger: false },
  { name: 'artifacts', description: '列出最近的成果', scope: 'control_plane', danger: false },
  { name: 'stop', description: '停止当前对象正在跑的任务', scope: 'control_plane', danger: false },
  { name: 'stop-all', description: '停止你名下所有正在跑的任务', scope: 'control_plane', danger: true },
]

const FAKE_COMMANDS: [string, string, string?][] = [
  ['new', '开一个新话题（不删除旧记录）'],
  ['compact', '把前面的对话压缩成摘要'],
  ['model', '查看或切换模型', '模型名'],
  ['mode', '切换工作模式', 'ask | code | plan'],
  ['plan', '先列计划再动手', '要做的事'],
  ['review', '请 Bot 复查最近的成果'],
  ['init', '为当前对象写一份工作说明'],
]

export const FAKE_RESULTS: Record<string, (args: string) => { status: CommandStatus; text: string }> = {
  new: () => ({ status: 'done', text: '（模拟）已开新话题，之前的记录还在。' }),
  compact: () => ({ status: 'done', text: '（模拟）已把前面的对话压缩成 3 行摘要。' }),
  model: (a) => ({ status: 'done', text: a ? `（模拟）已切到模型「${a}」。` : '（模拟）可用模型：fake-small、fake-large；当前 fake-small。' }),
  mode: (a) =>
    /^(ask|code|plan)$/.test(a)
      ? { status: 'done', text: `（模拟）已切到 ${a} 模式。` }
      : { status: 'rejected', text: '（模拟）模式只能是 ask、code 或 plan。' },
  plan: (a) => ({ status: 'done', text: `（模拟）计划：1. 弄清「${a || '这件事'}」的范围 2. 找资料 3. 出初稿 4. 等你确认。` }),
  review: () => ({ status: 'done', text: '（模拟）复查完了：最近的成果没有发现明显问题。' }),
  init: () => ({ status: 'done', text: '（模拟）已写好工作说明：先确认目标，再动手，结束时只报「本次结束」。' }),
}

export function mockRuntimes(): RuntimeItem[] {
  return [
    normalizeRuntime({
      runtime_ref: 'rt_fake',
      kind: 'fake',
      display_name: '模拟运行时',
      state: 'ready',
      detail: '本地演示：回复与步骤都是合成的',
      available_commands: FAKE_COMMANDS.map(([name, description, hint]) => ({
        name,
        description,
        ...(hint ? { input: { hint } } : {}),
        scope: 'runtime',
        runtime_ref: 'rt_fake',
      })),
      updated_at: at,
    }),
    normalizeRuntime({ runtime_ref: 'rt_codex', kind: 'codex', display_name: 'Codex', state: 'disabled', detail: '设置 PA_RUNTIME_CODEX=1 才启用（会消耗模型额度）', available_commands: [], updated_at: at }),
    normalizeRuntime({ runtime_ref: 'rt_claude_code', kind: 'claude_code', display_name: 'Claude Code', state: 'disabled', detail: '需要 ACP 适配器', available_commands: [], updated_at: at }),
  ]
}

export function mockThreadCommands(thread: ChatThreadRef, runtimeRef = 'rt_fake'): ThreadCommandsItem {
  const rt = mockRuntimes().find((r) => r.runtime_ref === runtimeRef)
  const taken = new Set(MOCK_CONTROL_COMMANDS.map((c) => c.name))
  const own = (rt?.available_commands ?? []).filter((c) => !taken.has(c.name))
  return { thread: { kind: thread.kind, ref: thread.ref }, runtime_ref: runtimeRef, commands: [...MOCK_CONTROL_COMMANDS, ...own] }
}

export function mockConnectors(lastSeen?: string): ConnectorItem[] {
  return [
    normalizeConnector({
      connector_ref: 'cn_fake_feishu',
      platform: 'feishu',
      display_name: '飞书（模拟）',
      driver: 'fake',
      state: 'connected',
      detail: '本地演示：消息不会离开本机',
      account_label: '演示群 · 小组周会',
      last_seen_at: lastSeen,
      capabilities: { inbound: true, send: true, todo_sync: true },
      updated_at: at,
    }),
    normalizeConnector({
      connector_ref: 'cn_hermes_feishu',
      platform: 'feishu',
      display_name: '飞书（Hermes 网关）',
      driver: 'hermes_gateway',
      state: 'disconnected',
      detail: '网关在跑，但飞书还没配好凭据',
      capabilities: { inbound: false, send: false, todo_sync: false },
      setup_hint: 'hermes gateway setup',
      updated_at: at,
    }),
    normalizeConnector({
      connector_ref: 'cn_openclaw',
      platform: 'openclaw',
      display_name: 'OpenClaw',
      driver: 'openclaw',
      state: 'not_installed',
      detail: '本机没有找到 openclaw 命令',
      capabilities: { inbound: false, send: false, todo_sync: false },
      setup_hint: 'npm install -g openclaw',
      updated_at: at,
    }),
    // 预设模板连接器（仅 mock）：状态各异，last_seen_at 锚定在快照时间附近
    ...presetConnectorSeeds(at).map((c) => normalizeConnector({ ...c, updated_at: at })),
  ]
}
