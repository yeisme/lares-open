/**
 * 第一方双通道办公连接器宿主入口。
 *
 * 明确不引入被拒绝的第三方连接器包（`reject-now`）：这里是原生适配器组合根，只组合
 * 飞书长连接 / 卡片、企微·钉钉·Slack·签名 Webhook 流、邮件日历、Chrome Relay。
 * 所有凭据都以不透明 `credential_ref` 或布尔「已配置」出现，明文令牌不进入本模块。
 */
import type { ConnectorHealthState } from '../../../packages/contracts/src/connectors-v2.js';
import type { ConnectorItem, ConnectorState } from './legacy-connectors.js';
import { ChromeRelayHub, type ChromeRelayHubOptions } from '../connectors-office/chrome-relay.js';
import { FeishuOfficeAdapter, type FeishuAdapterOptions } from '../connectors-office/feishu.js';
import { MailCalendarAdapter, type MailCalendarAdapterOptions } from '../connectors-office/mail-calendar.js';
import { OfficeStreamHost, type OfficeStreamHostOptions } from '../connectors-office/streams.js';

export interface OfficeConnectorHostOptions {
  owner: string;
  feishu?: Omit<FeishuAdapterOptions, 'owner'>;
  streams?: OfficeStreamHostOptions;
  mailCalendar?: MailCalendarAdapterOptions;
  chromeRelay?: ChromeRelayHubOptions;
}

export interface OfficeConnectorHost {
  owner: string;
  feishu: FeishuOfficeAdapter;
  streams: OfficeStreamHost;
  mailCalendar: MailCalendarAdapter;
  chromeRelay?: ChromeRelayHub;
  /** 投影成 `assistant.connector.v1` 连接器列表条目 */
  connectorItems(): ConnectorItem[];
}

function legacyState(state: ConnectorHealthState): ConnectorState {
  switch (state) {
    case 'ready': return 'connected';
    case 'unconfigured': return 'not_configured';
    case 'disabled': case 'unreachable': return 'disconnected';
    case 'unknown': return 'unknown';
    default: return 'error';
  }
}

const now = () => new Date().toISOString();

export function createOfficeConnectorHost(options: OfficeConnectorHostOptions): OfficeConnectorHost {
  const feishu = new FeishuOfficeAdapter({ ...options.feishu, owner: options.owner });
  const secretEnv = { pa_native_wecom: 'LARES_WECOM_SIGNING_SECRET', pa_native_dingtalk: 'LARES_DINGTALK_SIGNING_SECRET',
    pa_native_slack: 'LARES_SLACK_SIGNING_SECRET', webhook: 'LARES_WEBHOOK_SIGNING_SECRET' } as const;
  const streams = new OfficeStreamHost({
    adapterStatus: platform => ({ configured: options.owner === (process.env.PA_OWNER_REF || 'yeisme') && !!process.env[secretEnv[platform]]?.trim() }),
    ...options.streams,
  });
  const mailCalendar = new MailCalendarAdapter(options.mailCalendar);
  const chromeRelay = options.chromeRelay ? new ChromeRelayHub(options.chromeRelay) : undefined;

  return {
    owner: options.owner,
    feishu,
    streams,
    mailCalendar,
    ...(chromeRelay ? { chromeRelay } : {}),
    connectorItems() {
      const project = (
        connectorRef: string,
        displayName: string,
        driver: ConnectorItem['driver'],
        health_state: ConnectorHealthState,
        capabilities: ConnectorItem['capabilities'],
        detail: string,
      ): ConnectorItem => ({
        schema: 'assistant.connector.v1',
        connector_ref: connectorRef,
        platform: driver.replace('pa_native_', '').replace('_', ''),
        display_name: displayName,
        driver,
        health_state,
        state: legacyState(health_state),
        detail,
        capabilities,
        updated_at: now(),
      });
      const feishuSession = feishu.getSession();
      const feishuState = feishuSession.phase === 'connected' ? 'ready'
        : feishuSession.phase === 'error' ? 'degraded' : feishuSession.phase === 'closed' ? 'unreachable'
        : feishu.credentialsStatus().bot_configured ? 'unknown' : 'unconfigured';
      const mail = mailCalendar.credentials;
      const mailReady = mail.imap_configured || mail.caldav_configured || mail.smtp_configured;
      return [
        project('cn_feishu_native', '飞书 · 原生长连接', 'pa_native_feishu', feishuState, { inbound: true, send: true, todo_sync: true }, 'WebSocket 长连接 + 交互卡片审批，无需公网 IP'),
        project('cn_wecom_stream', '企业微信 · Stream', 'pa_native_wecom', streams.health('pa_native_wecom'), { inbound: true, send: true, todo_sync: false }, 'Stream 模式回调，凭据走控制面凭据入口'),
        project('cn_dingtalk_stream', '钉钉 · Stream', 'pa_native_dingtalk', streams.health('pa_native_dingtalk'), { inbound: true, send: true, todo_sync: false }, 'Stream 模式回调，凭据走控制面凭据入口'),
        project('cn_slack_socket', 'Slack · Socket', 'pa_native_slack', streams.health('pa_native_slack'), { inbound: true, send: true, todo_sync: false }, '签名 Socket 模式，凭据走控制面凭据入口'),
        project('cn_mail_calendar_native', '邮件与日历', 'pa_native_mail_calendar', mailReady ? 'ready' : 'unconfigured', { inbound: true, send: mail.smtp_configured, todo_sync: true }, 'IMAP / CalDAV 摘要与冲突检测，外发需 Tier 2 确认'),
        project('fw_webhook', '签名 Webhook', 'webhook', streams.health('webhook'), { inbound: true, send: false, todo_sync: false }, 'HMAC-SHA256 验签 + 时间戳重放窗口'),
        ...(chromeRelay
          ? [project('cn_chrome_relay', 'Chrome 浏览器中继', 'chrome_relay', 'unknown', { inbound: false, send: true, todo_sync: false }, '本地 token 鉴权 WS 中继，敏感点击需 Tier 2 确认')]
          : []),
      ];
    },
  };
}
