/**
 * assistant.connector.v1：外部消息平台连接器（飞书等）的状态投影。
 *
 * 控制面不持有任何平台凭据，也不代发真实消息：
 * - hermes_gateway：只读 HERMES_HOME/gateway_state.json，映射各平台状态；配置要用户自己运行 `hermes gateway setup`；
 * - openclaw：只探测 openclaw 命令是否存在；接入 channel 列表前一律不声明能力；
 * - fake：HERMES_MODE=fake 时的「飞书（模拟）」，test-message 可用，入站「待办：…」会生成待办。
 */
import type { ConnectorHealthState } from '../../../packages/contracts/src/connectors-v2.js';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CONNECTOR_STATES = ['connected', 'disconnected', 'not_configured', 'not_installed', 'error', 'unknown'] as const;
export type ConnectorState = (typeof CONNECTOR_STATES)[number];
/** 明确不含 openconnector / @oomol-lab/open-connector */
export type ConnectorDriver =
  | 'pa_native_feishu'
  | 'pa_native_wecom'
  | 'pa_native_dingtalk'
  | 'pa_native_slack'
  | 'pa_native_mail_calendar'
  | 'chrome_relay'
  | 'mcp_gateway'
  | 'webhook'
  | 'hermes_gateway'
  | 'openclaw'
  | 'fake';

export type ConnectorItem = {
  schema: 'assistant.connector.v1';
  connector_ref: string;
  platform: string;
  display_name: string;
  driver: ConnectorDriver;
  state: ConnectorState;
  health_state?: ConnectorHealthState;
  detail?: string;
  account_label?: string;
  last_seen_at?: string;
  capabilities: { inbound: boolean; send: boolean; todo_sync: boolean };
  setup_hint?: string;
  updated_at: string;
};

const PLATFORM_LABEL: Record<string, string> = {
  feishu: '飞书',
  slack: 'Slack',
  telegram: 'Telegram',
  wecom: '企业微信',
  dingtalk: '钉钉',
  discord: 'Discord',
  api_server: 'Hermes API Server',
};

const HERMES_STATE: Record<string, ConnectorState> = {
  connected: 'connected',
  running: 'connected',
  disconnected: 'disconnected',
  error: 'error',
  failed: 'error',
};

const now = () => new Date().toISOString();
const NO_CAPS = { inbound: false, send: false, todo_sync: false };

function pidAlive(pid: unknown) {
  if (typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Hermes 网关：只读状态文件；缺失或读不懂时给 unknown，不猜 */
export function probeHermesGateway(home = process.env.HERMES_HOME ?? join(homedir(), '.hermes')): ConnectorItem[] {
  const file = join(home, 'gateway_state.json');
  const base = { schema: 'assistant.connector.v1' as const, driver: 'hermes_gateway' as const, setup_hint: 'hermes gateway setup', updated_at: now() };
  const feishuUnknown = (detail: string): ConnectorItem[] => [
    { ...base, connector_ref: 'cn_hermes_feishu', platform: 'feishu', display_name: '飞书 · Hermes', state: 'unknown', detail, capabilities: NO_CAPS },
  ];
  if (!existsSync(file)) return feishuUnknown('没有找到 Hermes 网关状态文件');
  let raw: { pid?: unknown; gateway_state?: string; platforms?: Record<string, { state?: string; error_message?: string|null; updated_at?: string }> };
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return feishuUnknown('Hermes 网关状态文件读不懂');
  }
  const alive = pidAlive(raw.pid);
  const platforms = { feishu: {}, ...(raw.platforms ?? {}) } as NonNullable<typeof raw.platforms>;
  return Object.entries(platforms)
    .filter(([p]) => p !== 'api_server')
    .map(([platform, p]) => {
      const mapped = p.state ? HERMES_STATE[p.state] ?? 'unknown' : 'not_configured';
      // 网关进程不在了，平台记录的「已连接」不能再信
      const state: ConnectorState = !alive && mapped === 'connected' ? 'unknown' : mapped;
      const detail = !alive
        ? 'Hermes 网关进程未在运行'
        : p.error_message
          ? `平台报错：${p.error_message.slice(0, 120)}`
          : state === 'connected'
            ? '经 Hermes 网关收发'
            : state === 'not_configured'
              ? '网关里还没配置这个平台'
              : '网关在运行，平台未连上';
      return {
        ...base,
        connector_ref: `cn_hermes_${platform}`,
        platform,
        display_name: `${PLATFORM_LABEL[platform] ?? platform} · Hermes`,
        state,
        detail,
        ...(p.updated_at ? { last_seen_at: p.updated_at } : {}),
        capabilities: state === 'connected' ? { inbound: true, send: true, todo_sync: false } : NO_CAPS,
      };
    });
}

/** OpenClaw：只探测是否安装；channel 列表接入前不声明任何能力 */
export function probeOpenClaw(bin = process.env.PA_OPENCLAW_BIN ?? 'openclaw'): ConnectorItem {
  const installed = Boolean(Bun.which(bin));
  return {
    schema: 'assistant.connector.v1',
    connector_ref: 'cn_openclaw',
    platform: 'openclaw',
    display_name: 'OpenClaw 渠道',
    driver: 'openclaw',
    state: installed ? 'unknown' : 'not_installed',
    detail: installed ? '已安装；渠道列表待接入，复用 OpenClaw 的飞书等渠道' : '本机没有 openclaw 命令',
    capabilities: NO_CAPS,
    setup_hint: installed ? 'openclaw channels list' : '安装 OpenClaw 后运行 openclaw onboard',
    updated_at: now(),
  };
}

export const FAKE_CONNECTOR_REF = 'cn_fake_feishu';

export function fakeConnector(lastSeen?: string): ConnectorItem {
  return {
    schema: 'assistant.connector.v1',
    connector_ref: FAKE_CONNECTOR_REF,
    platform: 'feishu',
    display_name: '飞书（模拟）',
    driver: 'fake',
    state: 'connected',
    detail: '本地演示：消息不会离开本机',
    account_label: '演示群 · 小组周会',
    ...(lastSeen ? { last_seen_at: lastSeen } : {}),
    capabilities: { inbound: true, send: true, todo_sync: true },
    updated_at: now(),
  };
}

/** 入站「待办：xxx」或「TODO: xxx」→ 待办标题；其它返回 undefined */
export function todoFromInbound(text: string): string | undefined {
  const m = text.trim().match(/^(?:待办|todo)[:：]\s*(.+)$/i);
  return m?.[1]?.trim().slice(0, 200) || undefined;
}
