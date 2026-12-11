/**
 * `assistant.tooling.v1` 服务端实现 + Memory Vault + Prompt Apps + HTTP 路由分发。
 *
 * 对齐 `client/personal-assistant/docs/integration/tooling-stats-backend-handoff.md`：
 * - 统计汇总 fail-closed：`unknown` / `reconcile_required` 的 Run 只计入 `unknown`，绝不并入成功或失败；
 * - Skills / MCP / Bot 工具策略 / 连接器框架的写接口都校验 `Idempotency-Key` 或 `If-Match`，
 *   并写入 `assistant.audit_entry.v1`；
 * - MCP 只回 `endpoint_label`（命令名或主机名）与 `auth: none | set | missing`，凭据值永不出现；
 * - 连接器框架目录不含被拒绝的第三方连接器包（框架目已强制过滤），`homepage` 只接受 `https://`，`config` 中的 secret 字段被剥离；
 * - Memory Vault 支持 incognito 全跳过，剥离 `sk-*` / `Bearer` 明文密钥；
 * - Prompt Apps 插值 `{{var}}`、校验必填、尊重 `incognito` 与 `tool_mode`，记录 `assistant.prompt_app_run.v1`。
 */
import { createHash } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const optStr = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const strList = (v: unknown, max = 40, len = 120): string[] =>
  (Array.isArray(v) ? v : []).map((x) => optStr(x, len)).filter((x): x is string => Boolean(x)).slice(0, max);

export const PLAINTEXT_SECRET_RE = [
  /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}/,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
  /(?:^|[^A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{16,}/,
  /(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{12,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export function containsPlaintextSecret(value: string): boolean {
  return PLAINTEXT_SECRET_RE.some((re) => re.test(value));
}

/** 剥离明文密钥；返回 content 与 redacted_preview。 */
export function scrubSecrets(value: string): { content: string; scrubbed: boolean } {
  let out = value;
  for (const re of PLAINTEXT_SECRET_RE) out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), '[redacted]');
  return { content: out, scrubbed: out !== value };
}

// ============================================================================
// Audit
// ============================================================================

export interface AuditEntry {
  schema: 'assistant.audit_entry.v1';
  entry_ref: string;
  seq: number;
  occurred_at: string;
  actor: { kind: 'user' | 'bot' | 'agent' | 'system'; ref?: string };
  event_type: string;
  aggregate_kind: string;
  aggregate_ref: string;
  summary: string;
  outcome: 'ok' | 'denied' | 'failed' | 'unknown';
  detail: Record<string, unknown>;
  correlation_id?: string;
}

export class ToolingAuditLog {
  private readonly entries: AuditEntry[] = [];
  private onAppend?: (entry: AuditEntry) => void;

  setOnAppend(fn: ((entry: AuditEntry) => void) | undefined): void {
    this.onAppend = fn;
  }

  append(input: Omit<AuditEntry, 'schema' | 'entry_ref' | 'seq' | 'occurred_at'>): AuditEntry {
    const entry: AuditEntry = {
      schema: 'assistant.audit_entry.v1',
      entry_ref: id('aud'),
      seq: this.entries.length + 1,
      occurred_at: now(),
      ...input,
    };
    this.entries.push(entry);
    this.onAppend?.(entry);
    return entry;
  }

  list(limit = 200): AuditEntry[] {
    return this.entries.slice(-limit).map((e) => ({ ...e }));
  }

  clear(): void {
    this.entries.length = 0;
  }
}

// ============================================================================
// Stats rollup (assistant.stats_rollup.v1)
// ============================================================================

export type StatsDimension = 'bot' | 'runtime' | 'connector' | 'team';
export type StatsToolKind = 'builtin' | 'skill' | 'mcp';

export interface StatsToolCall {
  kind: StatsToolKind;
  name: string;
  label?: string;
  failed?: boolean;
  bot_ref?: string;
  at: string;
}

export interface StatsRunRecord {
  run_ref: string;
  status: string;
  started_at: string;
  finished_at?: string;
  bot_ref?: string;
  runtime_kind?: string;
  connector_ref?: string;
  team_ref?: string;
  approval_wait_ms?: number;
  tools?: StatsToolCall[];
}

export interface StatsRollupSource {
  runs?: StatsRunRecord[];
  todos?: Array<{ todo_ref: string; status: string; created_at: string; completed_at?: string }>;
  decisions?: Array<{ decision_ref: string; decided_at: string }>;
}

export interface ConnectorStatsSource {
  connector_ref: string;
  platform?: string;
  display_name?: string;
  messages_in?: number;
  last_active_at?: string;
}

export interface StatsDay {
  day: string;
  completed: number;
  failed: number;
  cancelled: number;
  unknown: number;
  todos_created: number;
  todos_done: number;
  decisions: number;
  tool_calls?: number;
  approvals?: number;
  approval_wait_p50_ms?: number;
}

export interface StatsBreakdownRow {
  dimension: StatsDimension;
  key: string;
  label: string;
  completed: number;
  failed: number;
  unknown: number;
  todos_done: number;
  median_run_ms?: number;
  messages_in?: number;
  last_active_at?: string;
  tool_calls?: number;
  approval_wait_p50_ms?: number;
}

export interface StatsToolRow {
  kind: StatsToolKind;
  name: string;
  label: string;
  calls: number;
  failed?: number;
  bots?: number;
  last_used_at?: string;
}

export interface StatsRollup {
  schema: 'assistant.stats_rollup.v1';
  generated_at: string;
  days: StatsDay[];
  breakdown: StatsBreakdownRow[];
  heatmap?: number[][];
  tools?: StatsToolRow[];
}

const SUCCESS_STATUSES = new Set(['completed', 'succeeded', 'done']);
const FAILED_STATUSES = new Set(['failed', 'error']);
const CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'rejected', 'denied']);

type Outcome = 'completed' | 'failed' | 'cancelled' | 'unknown';

/** unknown / reconcile_required / 任何未知取值都只算 unknown：既不算成功也不算失败。 */
export function classifyRunOutcome(status: string): Outcome {
  const s = String(status ?? '').toLowerCase();
  if (SUCCESS_STATUSES.has(s)) return 'completed';
  if (FAILED_STATUSES.has(s)) return 'failed';
  if (CANCELLED_STATUSES.has(s)) return 'cancelled';
  return 'unknown';
}

const localDay = (iso: string): string | undefined => {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return undefined;
  const d = new Date(at);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/** 本地周一 = 0 … 周日 = 6 */
const localWeekdayIndex = (iso: string): { weekday: number; hour: number } | undefined => {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return undefined;
  const d = new Date(at);
  return { weekday: (d.getDay() + 6) % 7, hour: d.getHours() };
};

const median = (values: number[]): number | undefined => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
};

export interface StatsSuccessRate {
  completed: number;
  failed: number;
  unknown: number;
  /** 成功率的唯一分母：completed + failed（unknown 被严格排除） */
  denominator: number;
  /** 0..1；分母为 0 时为 undefined（不编造 0%） */
  rate: number | undefined;
}

export function computeSuccessRate(days: StatsDay[]): StatsSuccessRate {
  const completed = days.reduce((sum, d) => sum + d.completed, 0);
  const failed = days.reduce((sum, d) => sum + d.failed, 0);
  const unknown = days.reduce((sum, d) => sum + d.unknown, 0);
  const denominator = completed + failed;
  return { completed, failed, unknown, denominator, rate: denominator > 0 ? completed / denominator : undefined };
}

// ============================================================================
// Skills / MCP / Bot tool policy / Connector frameworks
// ============================================================================

export type SkillSource = 'yeisme' | 'imported' | 'local' | 'agent_made';
export type SkillState = 'enabled' | 'disabled' | 'invalid';

export interface SkillItem {
  skill_ref: string;
  name: string;
  display_name: string;
  description: string;
  source: SkillSource;
  version?: string;
  state: SkillState;
  detail?: string;
  used_by: string[];
  updated_at: string;
  revision: number;
}

export type McpTransport = 'stdio' | 'http' | 'sse';
export type McpState = 'connected' | 'disconnected' | 'error' | 'disabled';
export type ToolRisk = 'read' | 'write' | 'external' | 'unknown';

export interface McpToolItem {
  name: string;
  description?: string;
  risk: ToolRisk;
}

export interface McpServerItem {
  server_ref: string;
  display_name: string;
  transport: McpTransport;
  endpoint_label?: string;
  state: McpState;
  detail?: string;
  auth: 'none' | 'set' | 'missing';
  tools: McpToolItem[];
  last_checked_at?: string;
  used_by: string[];
  revision: number;
}

export interface McpServerDraft {
  display_name: string;
  transport: McpTransport;
  endpoint: string;
  /** 只报告是否已设置，不接收凭据值 */
  auth?: 'none' | 'set' | 'missing';
}

export const BUILTIN_TOOLS = [
  'web_search',
  'web_fetch',
  'files_read',
  'files_write',
  'shell',
  'todos',
  'artifacts',
  'send_message',
  'memory_recall',
  'memory_save',
  'chrome_relay',
  'vision_extract',
  'ecosystem_delegate',
] as const;
export type BuiltinTool = (typeof BUILTIN_TOOLS)[number];
/**
 * 内置工具的执行状态 —— 镜像 `@pa/contracts` `BUILTIN_TOOL_STATUS`（单一真源，一致性由 server/tests/ecosystem-delegators.test.ts 断言）。
 * `ecosystem_delegate` 尚未接任何执行器：打开开关不会有任何运行时行为，UI 必须渲染为不可用。
 */
export const BUILTIN_TOOL_STATUS: Record<BuiltinTool, 'available' | 'not_implemented'> = {
  web_search: 'available',
  web_fetch: 'available',
  files_read: 'available',
  files_write: 'available',
  shell: 'available',
  todos: 'available',
  artifacts: 'available',
  send_message: 'available',
  memory_recall: 'available',
  memory_save: 'available',
  chrome_relay: 'available',
  vision_extract: 'available',
  ecosystem_delegate: 'not_implemented',
};
export const TOOL_APPROVALS = ['never', 'write', 'always'] as const;
export type ToolApproval = (typeof TOOL_APPROVALS)[number];

export interface BotMcpGrant {
  server_ref: string;
  tools: string[];
}

export interface BotToolPolicy {
  bot_ref: string;
  /** Storage-only ownership marker; omitted from ordinary API-created policies. */
  owner_ref?: string;
  builtin: BuiltinTool[];
  skills: string[];
  mcp: BotMcpGrant[];
  approval: ToolApproval;
  configured_by: 'user' | 'agent' | 'default';
  updated_at: string;
  revision: number;
}

export type BotToolPolicyPatch = Partial<Pick<BotToolPolicy, 'builtin' | 'skills' | 'mcp' | 'approval'>>;

export type ConnectorFrameworkKind = 'native' | 'feishu_ws' | 'wecom_stream' | 'dingtalk_stream' | 'mail_calendar' | 'chrome_relay' | 'mcp_gateway' | 'hermes_gateway' | 'openclaw' | 'webhook';
export type FrameworkState = 'ready' | 'needs_setup' | 'not_installed' | 'unsupported';

export interface FrameworkField {
  key: string;
  label: string;
  kind: 'text' | 'select' | 'secret';
  options?: string[];
  placeholder?: string;
  required?: boolean;
}

export interface ConnectorFramework {
  framework_ref: string;
  kind: ConnectorFrameworkKind;
  display_name: string;
  summary: string;
  origin: 'native' | 'reuse';
  license?: string;
  homepage?: string;
  platforms: string[];
  state: FrameworkState;
  detail?: string;
  install_hint?: string;
  setup_steps: string[];
  fields: FrameworkField[];
}

export interface ManagedConnectorItem {
  schema: 'assistant.connector.v1';
  connector_ref: string;
  framework_ref: string;
  platform: string;
  display_name: string;
  config: Record<string, string>;
  state: 'needs_setup' | 'connected' | 'disconnected' | 'error';
  removable: true;
  revision: number;
  created_at: string;
  updated_at: string;
}

const CONNECTOR_FRAMEWORKS: ConnectorFramework[] = [
  {
    framework_ref: 'fw_feishu_native',
    kind: 'feishu_ws',
    display_name: '飞书 / Lark 原生长连接',
    summary: 'WebSocket 长连接免公网 IP，支持 im.message.receive_v1 入站与交互卡片审批回调（payload_digest 校验）。',
    origin: 'native',
    platforms: ['feishu', 'lark'],
    state: 'ready',
    detail: '第一方原生适配器，无第三方连接器依赖。',
    setup_steps: ['在飞书开放平台创建企业自建应用', '在控制面凭据入口录入 app_id / app_secret', '开启长连接并订阅 im.message.receive_v1 与 card.action.trigger'],
    fields: [
      { key: 'app_id', label: 'App ID', kind: 'text', required: true },
      { key: 'app_secret', label: 'App Secret', kind: 'secret', required: true },
      { key: 'identity', label: '写身份', kind: 'select', options: ['bot_identity', 'user_identity'] },
    ],
  },
  {
    framework_ref: 'fw_wecom_stream',
    kind: 'wecom_stream',
    display_name: '企业微信 Stream',
    summary: '企微 Stream 模式回调入站，HMAC-SHA256 验签后归一化为 connector_inbound。',
    origin: 'native',
    platforms: ['wecom'],
    state: 'needs_setup',
    setup_steps: ['在企业微信管理后台创建自建应用', '在控制面凭据入口录入 corp_id / agent_secret', '把控制面 URL 配置为 Stream 回调地址'],
    fields: [
      { key: 'corp_id', label: 'Corp ID', kind: 'text', required: true },
      { key: 'agent_secret', label: 'Agent Secret', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_dingtalk_stream',
    kind: 'dingtalk_stream',
    display_name: '钉钉 Stream',
    summary: '钉钉 Stream 模式回调入站，归一化后路由到待办或 Bot 线程。',
    origin: 'native',
    platforms: ['dingtalk'],
    state: 'needs_setup',
    setup_steps: ['在钉钉开放平台创建企业内部应用', '在控制面凭据入口录入 client_id / client_secret', '开启 Stream 模式'],
    fields: [
      { key: 'client_id', label: 'Client ID', kind: 'text', required: true },
      { key: 'client_secret', label: 'Client Secret', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_slack_socket',
    kind: 'native',
    display_name: 'Slack 签名 Socket',
    summary: 'Slack 签名请求验签 + Socket 模式入站，出站走受治理回执。',
    origin: 'native',
    platforms: ['slack'],
    state: 'needs_setup',
    setup_steps: ['在 Slack 后台创建 App', '在控制面凭据入口录入 signing_secret 与 bot token', '启用 Socket 模式'],
    fields: [
      { key: 'workspace', label: 'Workspace', kind: 'text' },
      { key: 'signing_secret', label: 'Signing Secret', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_mail_calendar',
    kind: 'mail_calendar',
    display_name: '邮件与日历（IMAP / SMTP / CalDAV）',
    summary: 'IMAP 未读摘要、CalDAV 日程与冲突检测；草稿 Tier 1，外发 Tier 2 摘要确认。',
    origin: 'native',
    platforms: ['imap', 'smtp', 'caldav'],
    state: 'needs_setup',
    setup_steps: ['准备 IMAP / SMTP / CalDAV 地址与账号', '在控制面凭据入口录入密码或应用专用密码', '先跑一次只读摘要确认连通'],
    fields: [
      { key: 'imap_host', label: 'IMAP Host', kind: 'text', required: true },
      { key: 'smtp_host', label: 'SMTP Host', kind: 'text' },
      { key: 'caldav_url', label: 'CalDAV URL', kind: 'text' },
      { key: 'password', label: '密码 / 应用专用密码', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_chrome_relay',
    kind: 'chrome_relay',
    display_name: 'Chrome 浏览器中继',
    summary: '本地 token 鉴权 WS 中继，域名白名单、结构化动作回执；提交/支付点击需 Tier 2 确认。',
    origin: 'native',
    platforms: ['chrome'],
    state: 'needs_setup',
    setup_steps: ['在控制面生成一次性中继 token', '在本机 Chrome 打开中继扩展并填入 token', '配置域名白名单后先跑 readDom 冒烟'],
    fields: [
      { key: 'allowlist', label: '域名白名单（逗号分隔）', kind: 'text', placeholder: 'example.com, docs.example.com' },
      { key: 'relay_token', label: '中继 Token', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_mcp_gateway',
    kind: 'mcp_gateway',
    display_name: '个人 MCP Gateway',
    summary: '复用个人 MCP Gateway 的 gateway_tools_search / gateway_tools_call，带 call_ref 对账语义。',
    origin: 'reuse',
    license: 'MIT',
    homepage: 'https://github.com/yeisme/yeisme-agent',
    platforms: ['mcp'],
    state: 'ready',
    install_hint: 'gateway --version',
    setup_steps: ['安装个人 MCP Gateway', '在控制面登记 gateway 地址与 key 引用'],
    fields: [{ key: 'gateway_url', label: 'Gateway URL', kind: 'text', placeholder: 'http://127.0.0.1:8720' }],
  },
  {
    framework_ref: 'fw_webhook',
    kind: 'webhook',
    display_name: '签名 Webhook',
    summary: 'HMAC-SHA256 验签 + 时间戳重放窗口的通用入站通道。',
    origin: 'native',
    platforms: ['webhook'],
    state: 'ready',
    setup_steps: ['在控制面凭据入口生成 webhook secret', '把控制面回调地址交给上游系统', '按 X-Signature / X-Timestamp 头签名'],
    fields: [{ key: 'path_label', label: '路径标签', kind: 'text', placeholder: 'ops-alerts' }],
  },
  {
    framework_ref: 'fw_openclaw',
    kind: 'openclaw',
    display_name: 'OpenClaw 渠道（旧版兼容）',
    summary: '复用 OpenClaw 渠道；仅在已安装时探测，不声明未接入渠道的能力。',
    origin: 'reuse',
    license: 'MIT',
    homepage: 'https://github.com/steipete/openclaw',
    platforms: ['feishu', 'slack'],
    state: 'not_installed',
    detail: 'legacy_optional',
    install_hint: 'openclaw onboard',
    setup_steps: ['安装 OpenClaw', '运行 openclaw onboard', '回到控制面刷新连接器状态'],
    fields: [],
  },
];

const DEFAULT_POLICY_TOOLS: BuiltinTool[] = ['web_search', 'web_fetch', 'files_read', 'todos', 'artifacts', 'memory_recall', 'memory_save'];

function endpointLabel(transport: McpTransport, endpoint: string): string | undefined {
  const value = String(endpoint ?? '').trim();
  if (!value) return undefined;
  if (transport === 'stdio') {
    const first = value.split(/\s+/)[0] ?? '';
    const base = first.split('/').pop() ?? '';
    return base.replace(/\.(?:exe|cmd|bat|sh|mjs|cjs|js|py)$/i, '').slice(0, 80) || undefined;
  }
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    // 主机名 + 端口；凭据、路径与查询串一律丢弃
    return url.host.toLowerCase().slice(0, 80) || undefined;
  } catch {
    return undefined;
  }
}

export interface ToolingPersistHook {
  onSkillPut?: (owner: string, item: SkillItem) => void;
  onMcpPut?: (owner: string, item: McpServerItem, endpoint?: string) => void;
  onPolicyPut?: (owner: string, item: BotToolPolicy) => void;
  onConnectorPut?: (owner: string, item: ManagedConnectorItem) => void;
  onConnectorDelete?: (owner: string, ref: string) => void;
}

export interface ToolingHubOptions {
  audit?: ToolingAuditLog;
  now?: () => string;
  persist?: ToolingPersistHook;
}

export class ToolingAndKnowledgeHub {
  readonly audit: ToolingAuditLog;
  private readonly skills = new Map<string, SkillItem>();
  private readonly mcpServers = new Map<string, McpServerItem>();
  private readonly mcpEndpoints = new Map<string, string>();
  private readonly policies = new Map<string, BotToolPolicy>();
  private readonly policyOwners = new Map<string, Set<string>>();
  private readonly connectors = new Map<string, ManagedConnectorItem>();
  private readonly idempotency = new Map<string, { digest: string; result: unknown }>();
  private readonly now: () => string;
  private persist?: ToolingPersistHook;

  constructor(options: ToolingHubOptions = {}) {
    this.audit = options.audit ?? new ToolingAuditLog();
    this.now = options.now ?? now;
    this.persist = options.persist;
  }

  setPersistHook(hook: ToolingPersistHook | undefined): void {
    this.persist = hook;
  }

  hydrateFromStorage(data: {
    skills?: SkillItem[];
    mcpServers?: Array<{ server: McpServerItem; endpoint?: string }>;
    policies?: BotToolPolicy[];
    connectors?: ManagedConnectorItem[];
  }): void {
    for (const s of data.skills ?? []) this.skills.set(s.skill_ref, { ...s });
    for (const m of data.mcpServers ?? []) {
      this.mcpServers.set(m.server.server_ref, { ...m.server, tools: m.server.tools.map((t) => ({ ...t })) });
      if (m.endpoint) this.mcpEndpoints.set(m.server.server_ref, m.endpoint);
    }
    for (const p of data.policies ?? []) {
      const owner = p.owner_ref;
      if (!owner) continue;
      this.policies.set(this.policyKey(owner, p.bot_ref), { ...p });
      let owners = this.policyOwners.get(p.bot_ref);
      if (!owners) {
        owners = new Set();
        this.policyOwners.set(p.bot_ref, owners);
      }
      owners.add(owner);
    }
    for (const c of data.connectors ?? []) this.connectors.set(c.connector_ref, { ...c, config: { ...c.config } });
  }

  getMcpEndpoint(serverRef: string): string | undefined {
    return this.mcpEndpoints.get(serverRef);
  }

  // ---------------------------------------------------------------- stats

  statsRollup(owner: string, source: StatsRollupSource, connectors: ConnectorStatsSource[] = [], daysWindow = 30): StatsRollup {
    const window = Math.min(120, Math.max(1, Math.trunc(daysWindow)));
    const generatedAt = this.now();
    const dayKeys: string[] = [];
    for (let i = window - 1; i >= 0; i -= 1) {
      dayKeys.push(localDay(new Date(Date.parse(generatedAt) - i * 86_400_000).toISOString())!);
    }
    const dayMap = new Map<string, StatsDay>();
    for (const key of dayKeys) {
      dayMap.set(key, { day: key, completed: 0, failed: 0, cancelled: 0, unknown: 0, todos_created: 0, todos_done: 0, decisions: 0 });
    }
    const heatmap: number[][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
    const breakdown = new Map<string, { row: StatsBreakdownRow; durations: number[]; waits: number[] }>();
    const waitsByDay = new Map<string, number[]>();
    const toolAgg = new Map<string, { row: StatsToolRow; bots: Set<string> }>();
    let heatmapTouched = false;

    const rowFor = (dimension: StatsDimension, key: string, label: string) => {
      const mapKey = `${dimension}:${key}`;
      let entry = breakdown.get(mapKey);
      if (!entry) {
        entry = {
          row: { dimension, key, label, completed: 0, failed: 0, unknown: 0, todos_done: 0 },
          durations: [],
          waits: [],
        };
        breakdown.set(mapKey, entry);
      }
      return entry;
    };

    for (const run of source.runs ?? []) {
      const day = localDay(run.started_at);
      if (!day) continue;
      const bucket = dayMap.get(day);
      if (!bucket) continue; // 窗口外的历史不混入本期
      const outcome = classifyRunOutcome(run.status);
      bucket[outcome] += 1;
      const finished = run.finished_at ? Date.parse(run.finished_at) : undefined;
      const started = Date.parse(run.started_at);
      const duration = finished !== undefined && Number.isFinite(finished) && Number.isFinite(started) ? Math.max(0, finished - started) : undefined;
      if (typeof run.approval_wait_ms === 'number' && Number.isFinite(run.approval_wait_ms) && run.approval_wait_ms >= 0) {
        const waits = waitsByDay.get(day) ?? [];
        waits.push(run.approval_wait_ms);
        waitsByDay.set(day, waits);
        bucket.approvals = (bucket.approvals ?? 0) + 1;
      }
      const spot = localWeekdayIndex(run.started_at);
      if (spot) {
        heatmap[spot.weekday]![spot.hour]! += 1;
        heatmapTouched = true;
      }
      const targets: Array<[StatsDimension, string | undefined, string]> = [
        ['bot', run.bot_ref, run.bot_ref ?? 'unassigned'],
        ['runtime', run.runtime_kind, run.runtime_kind ?? 'unknown'],
        ['connector', run.connector_ref, run.connector_ref ?? 'direct'],
        ['team', run.team_ref, run.team_ref ?? 'solo'],
      ];
      for (const [dimension, key, rowLabel] of targets) {
        if (!key) continue;
        const entry = rowFor(dimension, key, rowLabel);
        // 分解行只有 completed / failed / unknown（契约如此）；cancelled 不进入分解
        if (outcome === 'completed') entry.row.completed += 1;
        else if (outcome === 'failed') entry.row.failed += 1;
        else if (outcome === 'unknown') entry.row.unknown += 1;
        if (duration !== undefined) entry.durations.push(duration);
      }
      for (const call of run.tools ?? []) {
        const name = optStr(call.name, 120);
        if (!name) continue;
        bucket.tool_calls = (bucket.tool_calls ?? 0) + 1;
        const mapKey = `${call.kind}:${name}`;
        let agg = toolAgg.get(mapKey);
        if (!agg) {
          agg = { row: { kind: call.kind, name, label: call.label ?? name, calls: 0, failed: 0, bots: 0 }, bots: new Set() };
          toolAgg.set(mapKey, agg);
        }
        agg.row.calls += 1;
        if (call.failed === true) agg.row.failed = (agg.row.failed ?? 0) + 1;
        if (call.bot_ref) agg.bots.add(call.bot_ref);
        if (!agg.row.last_used_at || Date.parse(call.at) > Date.parse(agg.row.last_used_at)) agg.row.last_used_at = call.at;
        for (const [dimension, key, rowLabel] of targets) {
          if (!key) continue;
          const entry = rowFor(dimension, key, rowLabel);
          entry.row.tool_calls = (entry.row.tool_calls ?? 0) + 1;
        }
      }
    }

    for (const todo of source.todos ?? []) {
      const createdDay = localDay(todo.created_at);
      if (createdDay && dayMap.has(createdDay)) dayMap.get(createdDay)!.todos_created += 1;
      if (todo.status === 'done' && todo.completed_at) {
        const doneDay = localDay(todo.completed_at);
        if (doneDay && dayMap.has(doneDay)) dayMap.get(doneDay)!.todos_done += 1;
      }
    }
    for (const decision of source.decisions ?? []) {
      const day = localDay(decision.decided_at);
      if (day && dayMap.has(day)) dayMap.get(day)!.decisions += 1;
    }

    for (const entry of breakdown.values()) {
      const medianRun = median(entry.durations);
      if (medianRun !== undefined) entry.row.median_run_ms = medianRun;
      const medianWait = median(entry.waits);
      if (medianWait !== undefined) entry.row.approval_wait_p50_ms = medianWait;
    }

    for (const connector of connectors) {
      const key = optStr(connector.connector_ref, 80);
      if (!key) continue;
      const entry = rowFor('connector', key, connector.display_name ?? connector.platform ?? key);
      if (typeof connector.messages_in === 'number' && Number.isInteger(connector.messages_in) && connector.messages_in >= 0) {
        entry.row.messages_in = connector.messages_in;
      }
      if (connector.last_active_at) entry.row.last_active_at = connector.last_active_at;
    }

    for (const day of dayMap.values()) {
      const medianWait = median(waitsByDay.get(day.day) ?? []);
      if (medianWait !== undefined) day.approval_wait_p50_ms = medianWait;
    }

    const tools: StatsToolRow[] = [...toolAgg.values()]
      .map((agg) => ({ ...agg.row, bots: agg.bots.size }))
      .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

    const rollup: StatsRollup = {
      schema: 'assistant.stats_rollup.v1',
      generated_at: generatedAt,
      days: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
      breakdown: [...breakdown.values()].map((e) => e.row).sort((a, b) => a.dimension.localeCompare(b.dimension) || b.completed - a.completed),
      ...(heatmapTouched ? { heatmap } : {}),
      tools,
    };
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'stats.rollup.read',
      aggregate_kind: 'stats',
      aggregate_ref: owner,
      summary: `Read stats rollup for ${window} days`,
      outcome: 'ok',
      detail: { days: window, heatmap: heatmapTouched, tools: tools.length },
    });
    return rollup;
  }

  // --------------------------------------------------------------- skills

  /** 仅用于播种/测试注入；生产由运行时目录扫描提供。 */
  seedSkills(items: Array<Partial<SkillItem> & { skill_ref: string; name: string }>): SkillItem[] {
    for (const raw of items) {
      const existing = this.skills.get(raw.skill_ref);
      const item: SkillItem = {
        skill_ref: raw.skill_ref,
        name: raw.name,
        display_name: raw.display_name ?? raw.name,
        description: raw.description ?? '',
        source: raw.source ?? 'local',
        ...(raw.version ? { version: raw.version } : {}),
        state: raw.state ?? 'enabled',
        ...(raw.detail ? { detail: raw.detail } : {}),
        used_by: raw.used_by ?? [],
        updated_at: raw.updated_at ?? this.now(),
        revision: existing?.revision ?? raw.revision ?? 1,
      };
      this.skills.set(item.skill_ref, item);
      this.persist?.onSkillPut?.('system', item);
    }
    return this.listSkills().skills;
  }

  listSkills(): { skills: SkillItem[] } {
    return { skills: [...this.skills.values()].map((s) => ({ ...s })).sort((a, b) => a.skill_ref.localeCompare(b.skill_ref)) };
  }

  patchSkill(
    owner: string,
    skillRef: string,
    patch: { state?: string },
    ifMatchRevision?: string | number,
  ): { skill: SkillItem } {
    const skill = this.skills.get(skillRef);
    if (!skill) throw new ControlPlaneApiError(404, 'invalid_argument', 'Skill not found.');
    const revision = this.requireIfMatch(ifMatchRevision, 'skill');
    if (skill.state === 'invalid') {
      throw new ControlPlaneApiError(409, 'invalid_state', 'An invalid skill cannot be toggled; fix its SKILL.md first.', false, 'fix_skill_manifest');
    }
    if (patch.state !== 'enabled' && patch.state !== 'disabled') {
      throw new ControlPlaneApiError(400, 'invalid_argument', "Skill state must be 'enabled' or 'disabled'.");
    }
    if (skill.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Skill changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    const before = skill.state;
    skill.state = patch.state;
    skill.revision += 1;
    skill.updated_at = this.now();
    this.persist?.onSkillPut?.(owner, skill);
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'skill.updated',
      aggregate_kind: 'skill',
      aggregate_ref: skill.skill_ref,
      summary: `Skill ${skill.name}: ${before} → ${skill.state}`,
      outcome: 'ok',
      detail: { before, after: skill.state, revision: skill.revision },
    });
    return { skill: { ...skill } };
  }

  // ------------------------------------------------------------------ mcp

  listMcpServers(): { servers: McpServerItem[] } {
    return { servers: [...this.mcpServers.values()].map((s) => ({ ...s, tools: s.tools.map((t) => ({ ...t })) })) };
  }

  addMcpServerForTest(server: Omit<McpServerItem, 'revision'> & { revision?: number }): McpServerItem {
    const item: McpServerItem = {
      ...server,
      endpoint_label: server.endpoint_label ?? endpointLabel(server.transport, ''),
      revision: server.revision ?? 1,
    };
    this.mcpServers.set(item.server_ref, item);
    return { ...item };
  }

  createMcpServer(owner: string, draft: McpServerDraft, idempotencyKey?: string): { server: McpServerItem } {
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating an MCP server requires an Idempotency-Key.');
    }
    const displayName = optStr(draft?.display_name, 60);
    const endpoint = optStr(draft?.endpoint, 400);
    if (!displayName || !endpoint) throw new ControlPlaneApiError(400, 'invalid_argument', 'MCP server draft requires display_name and endpoint.');
    if (draft.transport !== 'stdio' && draft.transport !== 'http' && draft.transport !== 'sse') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'MCP transport must be stdio, http or sse.');
    }
    const digest = sha256(JSON.stringify({ display_name: displayName, transport: draft.transport, endpoint }));
    const replay = this.idempotency.get(`mcp:${owner}:${idempotencyKey}`);
    if (replay) {
      if (replay.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different MCP server payload.');
      return { server: this.mcpServers.get(replay.result as string)! };
    }
    if (containsPlaintextSecret(endpoint)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'MCP endpoint must not contain a plaintext credential; use the credential entry.', false, 'configure_credentials');
    }
    const server: McpServerItem = {
      server_ref: id('mcp'),
      display_name: displayName,
      transport: draft.transport,
      endpoint_label: endpointLabel(draft.transport, endpoint),
      state: 'disconnected',
      detail: '已登记，等待首次探测',
      auth: draft.auth ?? 'missing',
      tools: [],
      used_by: [],
      revision: 1,
    };
    this.mcpServers.set(server.server_ref, server);
    this.mcpEndpoints.set(server.server_ref, endpoint);
    this.persist?.onMcpPut?.(owner, server, endpoint);
    this.idempotency.set(`mcp:${owner}:${idempotencyKey}`, { digest, result: server.server_ref });
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'mcp_server.created',
      aggregate_kind: 'mcp_server',
      aggregate_ref: server.server_ref,
      summary: `Registered MCP server ${server.display_name}`,
      outcome: 'ok',
      detail: { transport: server.transport, endpoint_label: server.endpoint_label ?? '' },
    });
    return { server: { ...server } };
  }

  patchMcpServer(
    owner: string,
    serverRef: string,
    patch: { enabled?: boolean },
    ifMatchRevision?: string | number,
  ): { server: McpServerItem } {
    const server = this.mcpServers.get(serverRef);
    if (!server) throw new ControlPlaneApiError(404, 'invalid_argument', 'MCP server not found.');
    const revision = this.requireIfMatch(ifMatchRevision, 'mcp server');
    if (server.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'MCP server changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    if (typeof patch?.enabled !== 'boolean') throw new ControlPlaneApiError(400, 'invalid_argument', 'MCP server patch requires enabled: boolean.');
    server.state = patch.enabled ? 'disconnected' : 'disabled';
    server.detail = patch.enabled ? '已启用，等待探测' : '已禁用';
    server.revision += 1;
    this.persist?.onMcpPut?.(owner, server, this.mcpEndpoints.get(server.server_ref));
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'mcp_server.updated',
      aggregate_kind: 'mcp_server',
      aggregate_ref: server.server_ref,
      summary: `MCP server ${server.display_name} ${patch.enabled ? 'enabled' : 'disabled'}`,
      outcome: 'ok',
      detail: { enabled: patch.enabled, revision: server.revision },
    });
    return { server: { ...server } };
  }

  /** 探测：只刷新状态与工具清单；`endpoint_label` 永远只给主机名/命令名。 */
  probeMcpServer(
    owner: string,
    serverRef: string,
    probe?: (server: McpServerItem) => { ok: boolean; tools?: McpToolItem[]; detail?: string; auth?: 'none' | 'set' | 'missing' },
  ): { server: McpServerItem } {
    const server = this.mcpServers.get(serverRef);
    if (!server) throw new ControlPlaneApiError(404, 'invalid_argument', 'MCP server not found.');
    if (server.state === 'disabled') {
      throw new ControlPlaneApiError(409, 'invalid_state', 'A disabled MCP server cannot be probed.', false, 'enable_first');
    }
    const result = probe?.(server) ?? { ok: false, detail: 'probe_runner_unavailable' };
    server.state = result.ok ? 'connected' : 'error';
    server.detail = result.detail ?? (result.ok ? '探测成功' : '探测失败');
    if (result.tools) server.tools = result.tools.map((t) => ({ ...t })).slice(0, 200);
    if (result.auth) server.auth = result.auth;
    server.last_checked_at = this.now();
    server.revision += 1;
    this.persist?.onMcpPut?.(owner, server, this.mcpEndpoints.get(server.server_ref));
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'mcp_server.probed',
      aggregate_kind: 'mcp_server',
      aggregate_ref: server.server_ref,
      summary: `Probed MCP server ${server.display_name}: ${server.state}`,
      outcome: result.ok ? 'ok' : 'failed',
      detail: { state: server.state, tools: server.tools.length },
    });
    return { server: { ...server } };
  }

  // ------------------------------------------------------- bot tool policy

  getBotToolPolicy(owner: string, botRef: string): { policy: BotToolPolicy } {
    return { policy: { ...this.ensurePolicy(owner, botRef) } };
  }

  private policyKey(owner: string, botRef: string): string {
    return `${owner}:${botRef}`;
  }

  /** 返回被 store 持有的可写对象；读接口必须返回副本，否则补丁会丢在副本上。 */
  private ensurePolicy(owner: string, botRef: string): BotToolPolicy {
    const key = this.policyKey(owner, botRef);
    const existing = this.policies.get(key);
    if (existing) return existing;
    const owners = this.policyOwners.get(botRef);
    if (owners && owners.size > 0 && !owners.has(owner)) {
      throw new ControlPlaneApiError(404, 'not_found', 'Bot tool policy not found.');
    }
    const policy: BotToolPolicy = {
      bot_ref: botRef,
      builtin: [...DEFAULT_POLICY_TOOLS],
      skills: [],
      mcp: [],
      approval: 'write',
      configured_by: 'default',
      updated_at: this.now(),
      revision: 1,
    };
    this.policies.set(key, policy);
    let policyOwnerSet = owners;
    if (!policyOwnerSet) {
      policyOwnerSet = new Set();
      this.policyOwners.set(botRef, policyOwnerSet);
    }
    policyOwnerSet.add(owner);
    return policy;
  }

  patchBotToolPolicy(
    owner: string,
    botRef: string,
    patch: BotToolPolicyPatch,
    configuredBy: 'user' | 'agent' = 'user',
    ifMatchRevision?: string | number,
  ): { policy: BotToolPolicy } {
    const policy = this.ensurePolicy(owner, botRef);
    const revision = this.requireIfMatch(ifMatchRevision, 'bot tool policy');
    if (policy.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Bot tool policy changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    if (patch.builtin) {
      const unknown = patch.builtin.filter((t) => !(BUILTIN_TOOLS as readonly string[]).includes(t));
      if (unknown.length) throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown builtin tools: ${unknown.join(', ')}.`);
      // 未接执行器的工具不允许新开；已开的保留在策略里（允许关掉），但它在运行时不产生任何效果。
      const notImplemented = patch.builtin.filter(
        (t) => BUILTIN_TOOL_STATUS[t] === 'not_implemented' && !policy.builtin.includes(t),
      );
      if (notImplemented.length) {
        throw new ControlPlaneApiError(
          409,
          'not_implemented',
          `These builtin tools have no executor wired yet: ${notImplemented.join(', ')}.`,
          false,
          'remove_unimplemented_tools',
        );
      }
      policy.builtin = [...new Set(patch.builtin)].slice(0, BUILTIN_TOOLS.length);
    }
    if (patch.skills) {
      for (const ref of patch.skills) {
        const skill = this.skills.get(ref);
        if (skill && skill.state === 'invalid') {
          throw new ControlPlaneApiError(409, 'invalid_state', `Skill ${ref} is invalid and cannot be granted.`, false, 'fix_skill_manifest');
        }
      }
      policy.skills = [...new Set(patch.skills)].slice(0, 60);
    }
    if (patch.mcp) {
      for (const grant of patch.mcp) {
        if (!optStr(grant?.server_ref, 80)) throw new ControlPlaneApiError(400, 'invalid_argument', 'MCP grants require server_ref.');
      }
      policy.mcp = patch.mcp.map((g) => ({ server_ref: g.server_ref, tools: strList(g.tools, 200, 64) }));
    }
    if (patch.approval) {
      if (!(TOOL_APPROVALS as readonly string[]).includes(patch.approval)) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Approval must be never, write or always.');
      }
      policy.approval = patch.approval;
    }
    policy.configured_by = configuredBy;
    policy.revision += 1;
    policy.updated_at = this.now();
    this.persist?.onPolicyPut?.(owner, policy);
    this.audit.append({
      actor: { kind: configuredBy === 'agent' ? 'agent' : 'user', ref: owner },
      event_type: 'bot_tool_policy.updated',
      aggregate_kind: 'bot',
      aggregate_ref: botRef,
      summary: `Bot tool policy updated (${configuredBy})`,
      outcome: 'ok',
      detail: { approval: policy.approval, builtin: policy.builtin.length, skills: policy.skills.length, revision: policy.revision },
    });
    return { policy: { ...policy } };
  }

  /** 只读建议：永远不写库，也不改 revision。 */
  suggestBotToolPolicy(owner: string, botRef: string): { suggestion: BotToolPolicyPatch } {
    const policy = { ...this.ensurePolicy(owner, botRef) };
    const enabledSkills = [...this.skills.values()].filter((s) => s.state === 'enabled').map((s) => s.skill_ref);
    const suggestion: BotToolPolicyPatch = {
      builtin: [...new Set<BuiltinTool>([...policy.builtin, 'memory_save', 'artifacts'])],
      skills: [...new Set([...policy.skills, ...enabledSkills])].slice(0, 60),
      approval: policy.approval === 'never' ? 'write' : policy.approval,
    };
    this.audit.append({
      actor: { kind: 'agent', ref: 'tooling' },
      event_type: 'bot_tool_policy.suggested',
      aggregate_kind: 'bot',
      aggregate_ref: botRef,
      summary: 'Read-only bot tool policy suggestion',
      outcome: 'ok',
      detail: { suggested_skills: suggestion.skills?.length ?? 0 },
    });
    return { suggestion };
  }

  // --------------------------------------------------- connector frameworks

  listConnectorFrameworks(): { frameworks: ConnectorFramework[] } {
    return {
      frameworks: CONNECTOR_FRAMEWORKS.filter((f) => !f.framework_ref.includes('openconnector')).map((f) => ({
        ...f,
        fields: f.fields.map((x) => ({ ...x })),
        setup_steps: [...f.setup_steps],
        platforms: [...f.platforms],
      })),
    };
  }

  listConnectors(owner: string): { connectors: ManagedConnectorItem[] } {
    void owner;
    return { connectors: [...this.connectors.values()].map((c) => ({ ...c, config: { ...c.config } })) };
  }

  createConnector(owner: string, draft: unknown, idempotencyKey?: string): { connector: ManagedConnectorItem; stripped_fields: string[] } {
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a connector requires an Idempotency-Key.');
    }
    const d = rec(draft);
    const frameworkRef = optStr(d.framework_ref, 80);
    const framework = CONNECTOR_FRAMEWORKS.find((f) => f.framework_ref === frameworkRef);
    if (!framework) throw new ControlPlaneApiError(400, 'invalid_argument', 'Unknown connector framework_ref.');
    if (framework.state === 'unsupported') {
      throw new ControlPlaneApiError(409, 'invalid_state', 'This framework is unsupported in this build.', false, 'choose_supported_framework');
    }
    const platform = optStr(d.platform, 40) ?? framework.platforms[0] ?? 'unknown';
    const displayName = optStr(d.display_name, 60) ?? `${framework.display_name} · ${platform}`;
    const secretKeys = new Set(framework.fields.filter((f) => f.kind === 'secret').map((f) => f.key));
    const stripped: string[] = [];
    const config: Record<string, string> = {};
    for (const [key, value] of Object.entries(rec(d.config))) {
      const text = optStr(value, 400);
      if (!text) continue;
      const looksSecret = secretKeys.has(key) || /(?:secret|token|password|api_key|apikey|credential)/i.test(key) || containsPlaintextSecret(text);
      if (looksSecret) {
        stripped.push(key);
        continue;
      }
      config[key] = text;
    }
    const digest = sha256(JSON.stringify({ framework_ref: frameworkRef, platform, display_name: displayName, config }));
    const replay = this.idempotency.get(`connector:${owner}:${idempotencyKey}`);
    if (replay) {
      if (replay.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different connector payload.');
      const existing = this.connectors.get(replay.result as string)!;
      return { connector: { ...existing, config: { ...existing.config } }, stripped_fields: [] };
    }
    const at = this.now();
    const connector: ManagedConnectorItem = {
      schema: 'assistant.connector.v1',
      connector_ref: id('cn'),
      framework_ref: framework.framework_ref,
      platform,
      display_name: displayName,
      config,
      state: 'needs_setup',
      removable: true,
      revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.connectors.set(connector.connector_ref, connector);
    this.persist?.onConnectorPut?.(owner, connector);
    this.idempotency.set(`connector:${owner}:${idempotencyKey}`, { digest, result: connector.connector_ref });
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'connector.created',
      aggregate_kind: 'connector',
      aggregate_ref: connector.connector_ref,
      summary: `Created ${framework.display_name} connector for ${platform}`,
      outcome: 'ok',
      detail: { framework_ref: framework.framework_ref, stripped_fields: stripped.length },
    });
    return { connector: { ...connector, config: { ...connector.config } }, stripped_fields: stripped };
  }

  deleteConnector(owner: string, ref: string): { deleted: true; connector_ref: string } {
    const connector = this.connectors.get(ref);
    if (!connector) {
      // 内置连接器不经过本接口创建：一律 403，绝不允许从客户端移除
      throw new ControlPlaneApiError(403, 'permission_denied', 'Only connectors created through this endpoint can be removed.', false, 'manage_builtin_connector_elsewhere');
    }
    if (connector.removable !== true) {
      throw new ControlPlaneApiError(403, 'permission_denied', 'Built-in connectors cannot be removed.', false, 'manage_builtin_connector_elsewhere');
    }
    this.connectors.delete(ref);
    this.persist?.onConnectorDelete?.(owner, ref);
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'connector.deleted',
      aggregate_kind: 'connector',
      aggregate_ref: ref,
      summary: `Deleted connector ${connector.display_name}`,
      outcome: 'ok',
      detail: { framework_ref: connector.framework_ref },
    });
    return { deleted: true, connector_ref: ref };
  }

  private requireIfMatch(ifMatch: string | number | undefined, label: string): number {
    if (ifMatch === undefined || ifMatch === null || ifMatch === '') {
      throw new ControlPlaneApiError(428, 'precondition_required', `This write requires If-Match with the ${label} revision.`, false, 'send_if_match');
    }
    const revision = Number(ifMatch);
    if (!Number.isInteger(revision) || revision < 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'If-Match must be a non-negative integer revision.');
    }
    return revision;
  }
}

// ============================================================================
// Memory Vault (assistant.memory.v1)
// ============================================================================

export type MemorySensitivity = 'public' | 'personal' | 'sensitive' | 'private' | 'secret';
export type MemoryState = 'active' | 'forgotten';
export type MemoryDurability = 'permanent' | 'temporary';
export type MemorySource = 'chat' | 'manual' | 'auto' | 'pinax_synced';

export interface MemoryItem {
  schema: 'assistant.memory.v1';
  memory_ref: string;
  content: string;
  content_redacted: boolean;
  redacted_preview: string;
  importance: number;
  durability: MemoryDurability;
  source: MemorySource;
  state: MemoryState;
  tags: string[];
  sensitivity: MemorySensitivity;
  thread_ref?: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface MemoryDraft {
  content: string;
  importance?: number;
  durability?: MemoryDurability;
  tags?: string[];
  sensitivity?: MemorySensitivity;
}

export interface MemoryPatch {
  content?: string;
  importance?: number;
  durability?: MemoryDurability;
  tags?: string[];
  sensitivity?: MemorySensitivity;
}

const SENSITIVITIES: readonly MemorySensitivity[] = ['public', 'personal', 'sensitive', 'private', 'secret'];
const DURABILITIES: readonly MemoryDurability[] = ['permanent', 'temporary'];

export class MemoryVaultService {
  readonly audit: ToolingAuditLog;
  private readonly memories = new Map<string, MemoryItem>();
  private readonly idempotency = new Map<string, { digest: string; result: unknown }>();
  private readonly now: () => string;
  private onMemoryPut?: (owner: string, item: MemoryItem) => void;

  constructor(options: { audit?: ToolingAuditLog; now?: () => string; onMemoryPut?: (owner: string, item: MemoryItem) => void } = {}) {
    this.audit = options.audit ?? new ToolingAuditLog();
    this.now = options.now ?? now;
    this.onMemoryPut = options.onMemoryPut;
  }

  setPersistHook(fn: ((owner: string, item: MemoryItem) => void) | undefined): void {
    this.onMemoryPut = fn;
  }

  hydrateFromStorage(items: MemoryItem[]): void {
    for (const item of items) this.memories.set(item.memory_ref, { ...item, tags: [...item.tags] });
  }

  listMemories(owner: string, filter: { query?: string; tag?: string; locked?: boolean } = {}): { memories: MemoryItem[] } {
    void owner;
    const query = optStr(filter.query, 120)?.toLowerCase();
    const tag = optStr(filter.tag, 40);
    const locked = filter.locked === true;
    const memories = [...this.memories.values()]
      .filter((m) => (tag ? m.tags.includes(tag) : true))
      .filter((m) => (query ? m.content.toLowerCase().includes(query) || m.tags.some((t) => t.includes(query)) : true))
      .map((m) => this.project(m, locked))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { memories };
  }

  getMemory(owner: string, ref: string, locked = false): MemoryItem {
    void owner;
    const item = this.memories.get(ref);
    if (!item) throw new ControlPlaneApiError(404, 'invalid_argument', 'Memory not found.');
    return this.project(item, locked);
  }

  createMemory(owner: string, draft: MemoryDraft, idempotencyKey?: string): { memory: MemoryItem } {
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a memory requires an Idempotency-Key.');
    }
    const rawContent = typeof draft?.content === 'string' ? draft.content.trim() : '';
    if (!rawContent) throw new ControlPlaneApiError(400, 'invalid_argument', 'Memory content is required.');
    const scrubbed = scrubSecrets(rawContent.slice(0, 4000));
    const tagList = strList(draft.tags, 12, 40).map((t) => t.replace(/^#/, ''));
    const digest = sha256(JSON.stringify({ content: scrubbed.content, tags: tagList, importance: draft.importance ?? 0.5 }));
    const replay = this.idempotency.get(`memory:${owner}:${idempotencyKey}`);
    if (replay) {
      if (replay.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different memory payload.');
      return { memory: this.project(this.memories.get(replay.result as string)!, false) };
    }
    const at = this.now();
    const memory: MemoryItem = {
      schema: 'assistant.memory.v1',
      memory_ref: id('mem'),
      content: scrubbed.content,
      content_redacted: scrubbed.scrubbed,
      redacted_preview: scrubbed.scrubbed ? '这条记忆含明文密钥，已剥离后保存。' : scrubbed.content.slice(0, 120),
      importance: Math.min(1, Math.max(0, typeof draft.importance === 'number' && Number.isFinite(draft.importance) ? draft.importance : 0.5)),
      durability: DURABILITIES.includes(draft.durability as MemoryDurability) ? (draft.durability as MemoryDurability) : 'permanent',
      source: 'manual',
      state: 'active',
      tags: tagList,
      sensitivity: SENSITIVITIES.includes(draft.sensitivity as MemorySensitivity) ? (draft.sensitivity as MemorySensitivity) : 'secret',
      revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.memories.set(memory.memory_ref, memory);
    this.onMemoryPut?.(owner, memory);
    this.idempotency.set(`memory:${owner}:${idempotencyKey}`, { digest, result: memory.memory_ref });
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'memory.created',
      aggregate_kind: 'memory',
      aggregate_ref: memory.memory_ref,
      summary: 'Memory saved',
      outcome: 'ok',
      detail: { tags: memory.tags.length, redacted: memory.content_redacted, sensitivity: memory.sensitivity },
    });
    return { memory: this.project(memory, false) };
  }

  patchMemory(owner: string, ref: string, patch: MemoryPatch, ifMatchRevision?: string | number): { memory: MemoryItem } {
    const memory = this.memories.get(ref);
    if (!memory || memory.state === 'forgotten') throw new ControlPlaneApiError(404, 'invalid_argument', 'Memory not found.');
    const revision = this.requireIfMatch(ifMatchRevision, 'memory');
    if (memory.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Memory changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    if (patch.content !== undefined) {
      const scrubbed = scrubSecrets(String(patch.content).slice(0, 4000));
      if (!scrubbed.content.trim()) throw new ControlPlaneApiError(400, 'invalid_argument', 'Memory content cannot be empty.');
      memory.content = scrubbed.content;
      memory.content_redacted = scrubbed.scrubbed;
      memory.redacted_preview = scrubbed.scrubbed ? '这条记忆含明文密钥，已剥离后保存。' : scrubbed.content.slice(0, 120);
    }
    if (patch.importance !== undefined) {
      if (typeof patch.importance !== 'number' || !Number.isFinite(patch.importance)) throw new ControlPlaneApiError(400, 'invalid_argument', 'importance must be a number.');
      memory.importance = Math.min(1, Math.max(0, patch.importance));
    }
    if (patch.durability !== undefined && DURABILITIES.includes(patch.durability)) memory.durability = patch.durability;
    if (patch.tags !== undefined) memory.tags = strList(patch.tags, 12, 40).map((t) => t.replace(/^#/, ''));
    if (patch.sensitivity !== undefined && SENSITIVITIES.includes(patch.sensitivity)) memory.sensitivity = patch.sensitivity;
    memory.revision += 1;
    memory.updated_at = this.now();
    this.onMemoryPut?.(owner, memory);
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'memory.updated',
      aggregate_kind: 'memory',
      aggregate_ref: memory.memory_ref,
      summary: 'Memory updated',
      outcome: 'ok',
      detail: { revision: memory.revision },
    });
    return { memory: this.project(memory, false) };
  }

  /** 遗忘 = 标记 forgotten 并清空正文，保留可审计的外壳。 */
  forgetMemory(owner: string, ref: string, ifMatchRevision?: string | number): { memory: MemoryItem } {
    const memory = this.memories.get(ref);
    if (!memory) throw new ControlPlaneApiError(404, 'invalid_argument', 'Memory not found.');
    const revision = this.requireIfMatch(ifMatchRevision, 'memory');
    if (memory.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Memory changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    memory.state = 'forgotten';
    memory.content = '';
    memory.content_redacted = false;
    memory.redacted_preview = '已遗忘';
    memory.tags = [];
    memory.revision += 1;
    memory.updated_at = this.now();
    this.onMemoryPut?.(owner, memory);
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'memory.forgotten',
      aggregate_kind: 'memory',
      aggregate_ref: memory.memory_ref,
      summary: 'Memory forgotten and content cleared',
      outcome: 'ok',
      detail: { revision: memory.revision },
    });
    return { memory: this.project(memory, false) };
  }

  /** incognito 会话完全跳过：不读、不抽、不写。 */
  extractFromTurn(
    owner: string,
    threadRef: string,
    text: string,
    incognito: boolean,
  ): { skipped: boolean; reason?: 'incognito'; memories: MemoryItem[] } {
    void owner;
    if (incognito) {
      return { skipped: true, reason: 'incognito', memories: [] };
    }
    const source = String(text ?? '').slice(0, 4000);
    const candidates = source
      .split(/[。！？!?\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6 && s.length <= 300)
      .slice(0, 5);
    const created: MemoryItem[] = [];
    for (const candidate of candidates) {
      if (containsPlaintextSecret(candidate)) continue;
      const scrubbed = scrubSecrets(candidate);
      const at = this.now();
      const memory: MemoryItem = {
        schema: 'assistant.memory.v1',
        memory_ref: id('mem'),
        content: scrubbed.content,
        content_redacted: false,
        redacted_preview: scrubbed.content.slice(0, 120),
        importance: 0.4,
        durability: 'temporary',
        source: 'auto',
        state: 'active',
        tags: ['auto_extract'],
        sensitivity: 'personal',
        thread_ref: optStr(threadRef, 96) ?? 'thread_unknown',
        revision: 1,
        created_at: at,
        updated_at: at,
      };
      // 完全重复的内容不再重复入库
      if ([...this.memories.values()].some((m) => m.state === 'active' && m.content === memory.content)) continue;
      this.memories.set(memory.memory_ref, memory);
      this.onMemoryPut?.(owner, memory);
      created.push(this.project(memory, false));
    }
    if (created.length > 0) {
      this.audit.append({
        actor: { kind: 'agent', ref: 'memory-extractor' },
        event_type: 'memory.extracted',
        aggregate_kind: 'thread',
        aggregate_ref: optStr(threadRef, 96) ?? 'thread_unknown',
        summary: `Extracted ${created.length} memories from a turn`,
        outcome: 'ok',
        detail: { count: created.length },
      });
    }
    return { skipped: false, memories: created };
  }

  private project(memory: MemoryItem, locked: boolean): MemoryItem {
    const redact = memory.state === 'forgotten' ? false : memory.content_redacted || (locked && memory.sensitivity !== 'public');
    return {
      ...memory,
      content: redact ? '' : memory.content,
      content_redacted: redact,
      redacted_preview: memory.state === 'forgotten' ? '已遗忘' : memory.redacted_preview,
      tags: [...memory.tags],
    };
  }

  private requireIfMatch(ifMatch: string | number | undefined, label: string): number {
    if (ifMatch === undefined || ifMatch === null || ifMatch === '') {
      throw new ControlPlaneApiError(428, 'precondition_required', `This write requires If-Match with the ${label} revision.`, false, 'send_if_match');
    }
    const revision = Number(ifMatch);
    if (!Number.isInteger(revision) || revision < 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'If-Match must be a non-negative integer revision.');
    }
    return revision;
  }
}

// ============================================================================
// Prompt Apps (assistant.prompt_app.v1)
// ============================================================================

export type PromptFieldKind = 'text' | 'textarea' | 'select' | 'checkbox' | 'number' | 'date' | 'file' | 'image';
export type PromptToolMode = 'auto' | 'manual' | 'none';
export type PromptReasoningLevel = 'off' | 'low' | 'medium' | 'high';
export type PromptAppState = 'ready' | 'disabled' | 'invalid';
export type CommandStatus = 'accepted' | 'done' | 'rejected' | 'unknown';

export interface PromptAppField {
  name: string;
  label: string;
  kind: PromptFieldKind;
  default_value?: string;
  required: boolean;
  options?: string[];
}

export interface PromptAppItem {
  schema: 'assistant.prompt_app.v1';
  app_ref: string;
  name: string;
  category?: string;
  description: string;
  template: string;
  fields: PromptAppField[];
  model_ref?: string;
  tool_mode: PromptToolMode;
  allowed_tools: string[];
  reasoning_level: PromptReasoningLevel;
  incognito: boolean;
  hotkey?: string;
  pinned: boolean;
  state: PromptAppState;
  revision: number;
  updated_at: string;
}

export interface PromptAppInput {
  name: string;
  description?: string;
  category?: string;
  template: string;
  fields?: Array<Partial<PromptAppField>>;
  model_ref?: string;
  tool_mode?: PromptToolMode;
  allowed_tools?: string[];
  reasoning_level?: PromptReasoningLevel;
  incognito?: boolean;
  hotkey?: string;
  pinned?: boolean;
}

export type PromptAppPatch = Partial<Omit<PromptAppInput, 'fields'>> & { fields?: Array<Partial<PromptAppField>>; state?: PromptAppState };

export interface PromptAppRunItem {
  schema: 'assistant.prompt_app_run.v1';
  execution_ref: string;
  app_ref: string;
  status: CommandStatus;
  sensitivity: MemorySensitivity;
  output_preview: string;
  redacted_preview: string;
  artifact_refs: string[];
  incognito: boolean;
  tool_mode: PromptToolMode;
  resolved_prompt: string;
  created_at: string;
}

const FIELD_KINDS: readonly PromptFieldKind[] = ['text', 'textarea', 'select', 'checkbox', 'number', 'date', 'file', 'image'];
const TOOL_MODES: readonly PromptToolMode[] = ['auto', 'manual', 'none'];
const REASONING_LEVELS: readonly PromptReasoningLevel[] = ['off', 'low', 'medium', 'high'];
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]{0,39})\s*\}\}/g;

export function extractTemplatePlaceholders(template: string): string[] {
  const seen = new Set<string>();
  const re = new RegExp(PLACEHOLDER_RE.source, 'g');
  for (let m = re.exec(template); m !== null; m = re.exec(template)) {
    if (m[1]) seen.add(m[1]);
  }
  return [...seen];
}

function normalizeField(raw: Partial<PromptAppField>): PromptAppField | undefined {
  const name = optStr(raw?.name, 40);
  if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/.test(name)) return undefined;
  const kind = FIELD_KINDS.includes(raw.kind as PromptFieldKind) ? (raw.kind as PromptFieldKind) : 'text';
  const def = optStr(raw.default_value, 500);
  return {
    name,
    label: optStr(raw.label, 60) ?? name,
    kind,
    ...(def && !containsPlaintextSecret(def) ? { default_value: def } : {}),
    required: raw.required === true,
    ...(kind === 'select' ? { options: strList(raw.options, 30, 60) } : {}),
  };
}

export class PromptAppService {
  readonly audit: ToolingAuditLog;
  private readonly apps = new Map<string, PromptAppItem>();
  private readonly runs: PromptAppRunItem[] = [];
  private readonly idempotency = new Map<string, { digest: string; result: unknown }>();
  private readonly now: () => string;
  private onAppPut?: (owner: string, item: PromptAppItem) => void;
  private onAppDelete?: (owner: string, ref: string) => void;

  constructor(options: {
    audit?: ToolingAuditLog;
    now?: () => string;
    onAppPut?: (owner: string, item: PromptAppItem) => void;
    onAppDelete?: (owner: string, ref: string) => void;
  } = {}) {
    this.audit = options.audit ?? new ToolingAuditLog();
    this.now = options.now ?? now;
    this.onAppPut = options.onAppPut;
    this.onAppDelete = options.onAppDelete;
  }

  setPersistHook(
    onAppPut: ((owner: string, item: PromptAppItem) => void) | undefined,
    onAppDelete: ((owner: string, ref: string) => void) | undefined,
  ): void {
    this.onAppPut = onAppPut;
    this.onAppDelete = onAppDelete;
  }

  hydrateFromStorage(items: PromptAppItem[]): void {
    for (const item of items) this.apps.set(item.app_ref, { ...item, fields: item.fields.map((f) => ({ ...f })) });
  }

  listPromptApps(owner: string): { apps: PromptAppItem[] } {
    void owner;
    return { apps: [...this.apps.values()].map((a) => ({ ...a, fields: a.fields.map((f) => ({ ...f })) })).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  getPromptApp(owner: string, ref: string): PromptAppItem {
    void owner;
    const app = this.apps.get(ref);
    if (!app) throw new ControlPlaneApiError(404, 'invalid_argument', 'Prompt app not found.');
    return { ...app, fields: app.fields.map((f) => ({ ...f })) };
  }

  createPromptApp(owner: string, input: PromptAppInput, idempotencyKey?: string): { app: PromptAppItem } {
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a prompt app requires an Idempotency-Key.');
    }
    const app = this.buildApp(input, 1);
    const digest = sha256(JSON.stringify({ name: app.name, template: app.template, fields: app.fields }));
    const replay = this.idempotency.get(`prompt_app:${owner}:${idempotencyKey}`);
    if (replay) {
      if (replay.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different prompt app payload.');
      return { app: this.getPromptApp(owner, replay.result as string) };
    }
    const stored: PromptAppItem = { ...app, app_ref: id('app'), updated_at: this.now() };
    this.apps.set(stored.app_ref, stored);
    this.onAppPut?.(owner, stored);
    this.idempotency.set(`prompt_app:${owner}:${idempotencyKey}`, { digest, result: stored.app_ref });
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'prompt_app.created',
      aggregate_kind: 'prompt_app',
      aggregate_ref: stored.app_ref,
      summary: `Prompt app created: ${stored.name}`,
      outcome: 'ok',
      detail: { fields: stored.fields.length, tool_mode: stored.tool_mode, incognito: stored.incognito },
    });
    return { app: this.getPromptApp(owner, stored.app_ref) };
  }

  patchPromptApp(owner: string, ref: string, patch: PromptAppPatch, ifMatchRevision?: string | number): { app: PromptAppItem } {
    const existing = this.apps.get(ref);
    if (!existing) throw new ControlPlaneApiError(404, 'invalid_argument', 'Prompt app not found.');
    const revision = this.requireIfMatch(ifMatchRevision, 'prompt app');
    if (existing.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Prompt app changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    const merged = this.buildApp(
      {
        name: patch.name ?? existing.name,
        description: patch.description ?? existing.description,
        ...(patch.category ?? existing.category ? { category: patch.category ?? existing.category } : {}),
        template: patch.template ?? existing.template,
        fields: patch.fields ?? existing.fields,
        ...(patch.model_ref ?? existing.model_ref ? { model_ref: patch.model_ref ?? existing.model_ref } : {}),
        tool_mode: patch.tool_mode ?? existing.tool_mode,
        allowed_tools: patch.allowed_tools ?? existing.allowed_tools,
        reasoning_level: patch.reasoning_level ?? existing.reasoning_level,
        incognito: patch.incognito ?? existing.incognito,
        ...(patch.hotkey ?? existing.hotkey ? { hotkey: patch.hotkey ?? existing.hotkey } : {}),
        pinned: patch.pinned ?? existing.pinned,
      },
      existing.revision + 1,
    );
    const updated: PromptAppItem = {
      ...merged,
      app_ref: existing.app_ref,
      created_at: undefined,
      state: patch.state ?? merged.state,
      updated_at: this.now(),
    } as PromptAppItem;
    delete (updated as { created_at?: string }).created_at;
    this.apps.set(ref, updated);
    this.onAppPut?.(owner, updated);
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'prompt_app.updated',
      aggregate_kind: 'prompt_app',
      aggregate_ref: ref,
      summary: `Prompt app updated: ${updated.name}`,
      outcome: 'ok',
      detail: { revision: updated.revision, state: updated.state },
    });
    return { app: this.getPromptApp(owner, ref) };
  }

  deletePromptApp(owner: string, ref: string, ifMatchRevision?: string | number): { deleted: true; app_ref: string } {
    const existing = this.apps.get(ref);
    if (!existing) throw new ControlPlaneApiError(404, 'invalid_argument', 'Prompt app not found.');
    const revision = this.requireIfMatch(ifMatchRevision, 'prompt app');
    if (existing.revision !== revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Prompt app changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    this.apps.delete(ref);
    this.onAppDelete?.(owner, ref);
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'prompt_app.deleted',
      aggregate_kind: 'prompt_app',
      aggregate_ref: ref,
      summary: `Prompt app deleted: ${existing.name}`,
      outcome: 'ok',
      detail: {},
    });
    return { deleted: true, app_ref: ref };
  }

  runPromptApp(
    owner: string,
    ref: string,
    inputs: Record<string, unknown>,
    idempotencyKey?: string,
  ): { run: PromptAppRunItem; app: PromptAppItem } {
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Running a prompt app requires an Idempotency-Key.');
    }
    const app = this.getPromptApp(owner, ref);
    if (app.state !== 'ready') {
      throw new ControlPlaneApiError(409, 'invalid_state', 'Only ready prompt apps can run.', false, 'fix_prompt_app');
    }
    const values: Record<string, string> = {};
    for (const field of app.fields) {
      const raw = inputs?.[field.name];
      const text = raw === undefined || raw === null ? undefined : String(raw).slice(0, 2000);
      const value = text ?? field.default_value;
      if (field.required && (value === undefined || value.trim() === '')) {
        throw new ControlPlaneApiError(400, 'invalid_argument', `Prompt app input "${field.label}" is required.`);
      }
      if (value !== undefined) values[field.name] = value;
    }
    const missing = extractTemplatePlaceholders(app.template).filter((name) => !(name in values));
    if (missing.length > 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Prompt app is missing inputs: ${missing.join(', ')}.`);
    }
    const resolved = app.template.replace(new RegExp(PLACEHOLDER_RE.source, 'g'), (_, name: string) => values[name] ?? '');
    const digest = sha256(JSON.stringify({ app_ref: ref, values }));
    const replay = this.idempotency.get(`prompt_app_run:${owner}:${idempotencyKey}`);
    if (replay) {
      if (replay.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with different prompt app inputs.');
      const previous = this.runs.find((r) => r.execution_ref === (replay.result as string));
      if (previous) return { run: { ...previous }, app };
    }
    const scrubbed = scrubSecrets(resolved);
    const run: PromptAppRunItem = {
      schema: 'assistant.prompt_app_run.v1',
      execution_ref: id('exec'),
      app_ref: ref,
      status: 'accepted',
      sensitivity: app.incognito ? 'secret' : 'personal',
      output_preview: scrubbed.content.slice(0, 400),
      redacted_preview: app.incognito ? '无痕微应用执行（不写入记忆）' : '微应用执行记录',
      artifact_refs: [],
      incognito: app.incognito,
      tool_mode: app.tool_mode,
      resolved_prompt: scrubbed.content.slice(0, 4000),
      created_at: this.now(),
    };
    this.runs.push(run);
    this.idempotency.set(`prompt_app_run:${owner}:${idempotencyKey}`, { digest, result: run.execution_ref });
    this.audit.append({
      actor: { kind: 'user', ref: owner },
      event_type: 'prompt_app.run',
      aggregate_kind: 'prompt_app',
      aggregate_ref: ref,
      summary: `Prompt app ran: ${app.name}`,
      outcome: 'ok',
      detail: { tool_mode: app.tool_mode, incognito: app.incognito, input_fields: Object.keys(values).length },
    });
    return { run: { ...run }, app };
  }

  listRuns(owner: string): { runs: PromptAppRunItem[] } {
    void owner;
    return { runs: this.runs.map((r) => ({ ...r })) };
  }

  private buildApp(input: PromptAppInput, revision: number): PromptAppItem {
    const name = optStr(input?.name, 80);
    if (!name) throw new ControlPlaneApiError(400, 'invalid_argument', 'Prompt app name is required.');
    const template = typeof input?.template === 'string' ? input.template.slice(0, 8000) : '';
    if (!template.trim()) throw new ControlPlaneApiError(400, 'invalid_argument', 'Prompt app template is required.');
    if (containsPlaintextSecret(template)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Prompt app template appears to contain a plaintext secret.', false, 'remove_secret');
    }
    const fields = (input.fields ?? []).map(normalizeField).filter((f): f is PromptAppField => Boolean(f)).slice(0, 24);
    const placeholders = extractTemplatePlaceholders(template);
    const declared = new Set(fields.map((f) => f.name));
    const undeclared = placeholders.filter((p) => !declared.has(p));
    const hotkey = optStr(input.hotkey, 32);
    const state: PromptAppState = undeclared.length > 0 ? 'invalid' : 'ready';
    return {
      schema: 'assistant.prompt_app.v1',
      app_ref: 'app_pending',
      name,
      ...(optStr(input.category, 40) ? { category: optStr(input.category, 40) } : {}),
      description: optStr(input.description, 300) ?? '',
      template,
      fields,
      ...(optStr(input.model_ref, 80) ? { model_ref: optStr(input.model_ref, 80) } : {}),
      tool_mode: TOOL_MODES.includes(input.tool_mode as PromptToolMode) ? (input.tool_mode as PromptToolMode) : 'none',
      allowed_tools: strList(input.allowed_tools, 40, 64),
      reasoning_level: REASONING_LEVELS.includes(input.reasoning_level as PromptReasoningLevel)
        ? (input.reasoning_level as PromptReasoningLevel)
        : 'off',
      incognito: input.incognito === true,
      ...(hotkey && /^[A-Za-z0-9+_-]{2,32}$/.test(hotkey) ? { hotkey } : {}),
      pinned: input.pinned === true,
      state,
      revision,
      updated_at: this.now(),
    };
  }

  private requireIfMatch(ifMatch: string | number | undefined, label: string): number {
    if (ifMatch === undefined || ifMatch === null || ifMatch === '') {
      throw new ControlPlaneApiError(428, 'precondition_required', `This write requires If-Match with the ${label} revision.`, false, 'send_if_match');
    }
    const revision = Number(ifMatch);
    if (!Number.isInteger(revision) || revision < 0) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'If-Match must be a non-negative integer revision.');
    }
    return revision;
  }
}

// ============================================================================
// HTTP routes
// ============================================================================

export interface OfficeToolingRouteContext {
  tooling: ToolingAndKnowledgeHub;
  memory?: MemoryVaultService;
  promptApps?: PromptAppService;
  statsSource?: (owner: string, days: number) => { source: StatsRollupSource; connectors: ConnectorStatsSource[] };
  mcpProbe?: (server: McpServerItem) => Promise<{ ok: boolean; tools?: McpToolItem[]; detail?: string; auth?: 'none' | 'set' | 'missing' }> | { ok: boolean; tools?: McpToolItem[]; detail?: string; auth?: 'none' | 'set' | 'missing' };
}

function errorResponse(error: ControlPlaneApiError): Response {
  return Response.json(
    {
      error: error.code,
      message: error.message,
      retryable: error.retryable,
      recovery: error.recovery,
      correlation_id: error.correlation_id,
      ...(error.details ? { details: error.details } : {}),
    },
    { status: error.status },
  );
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

async function readBody(request: Request): Promise<Rec> {
  try {
    return rec(await request.json());
  } catch {
    return {};
  }
}

/**
 * 办公 / 工具 / 连接器路由分发：命中返回 Response，未命中返回 undefined（交给后续路由）。
 * 所有写接口都从 `Idempotency-Key` / `If-Match` 头（或 body 的 expected_revision）取守卫。
 */
export async function handleOfficeToolingAndConnectorRoutes(
  request: Request,
  url: URL,
  owner: string,
  ctx: OfficeToolingRouteContext,
): Promise<Response | undefined> {
  const method = request.method.toUpperCase();
  const ifMatch = request.headers.get('If-Match') ?? undefined;
  const idempotencyKey = request.headers.get('Idempotency-Key') ?? undefined;
  try {
    // ---------- stats ----------
    if (url.pathname === '/v1/stats/rollup' && method === 'GET') {
      const days = Number(url.searchParams.get('days') ?? '30');
      const window = Number.isFinite(days) && days > 0 ? Math.min(120, Math.trunc(days)) : 30;
      const source = ctx.statsSource?.(owner, window) ?? { source: {}, connectors: [] };
      return json(ctx.tooling.statsRollup(owner, source.source, source.connectors, window));
    }

    // ---------- skills ----------
    if (url.pathname === '/v1/skills' && method === 'GET') return json(ctx.tooling.listSkills());
    const skillMatch = url.pathname.match(/^\/v1\/skills\/([^/]+)$/);
    if (skillMatch && method === 'PATCH') {
      const body = await readBody(request);
      return json(ctx.tooling.patchSkill(owner, decodeURIComponent(skillMatch[1]!), { state: body.state as string }, ifMatch));
    }

    // ---------- mcp ----------
    if (url.pathname === '/v1/mcp-servers' && method === 'GET') return json(ctx.tooling.listMcpServers());
    if (url.pathname === '/v1/mcp-servers' && method === 'POST') {
      const body = await readBody(request);
      // SAFETY: runtime boundary — body is untrusted JSON; createMcpServer validates every field
      return json(ctx.tooling.createMcpServer(owner, body as unknown as McpServerDraft, idempotencyKey), 201);
    }
    const mcpMatch = url.pathname.match(/^\/v1\/mcp-servers\/([^/]+)$/);
    if (mcpMatch && method === 'PATCH') {
      const body = await readBody(request);
      return json(ctx.tooling.patchMcpServer(owner, decodeURIComponent(mcpMatch[1]!), { enabled: body.enabled === true }, ifMatch));
    }
    const mcpProbe = url.pathname.match(/^\/v1\/mcp-servers\/([^/]+)\/probe$/);
    if (mcpProbe && method === 'POST') {
      const serverRef = decodeURIComponent(mcpProbe[1]!);
      if (ctx.mcpProbe) {
        const existing = ctx.tooling.listMcpServers().servers.find((s) => s.server_ref === serverRef);
        if (!existing) throw new ControlPlaneApiError(404, 'invalid_argument', 'MCP server not found.');
        if (existing.state === 'disabled') {
          throw new ControlPlaneApiError(409, 'invalid_state', 'A disabled MCP server cannot be probed.', false, 'enable_first');
        }
        const probeOutcome = await ctx.mcpProbe(existing);
        return json(ctx.tooling.probeMcpServer(owner, serverRef, () => probeOutcome));
      }
      return json(ctx.tooling.probeMcpServer(owner, serverRef));
    }

    // ---------- bot tool policy ----------
    const botTools = url.pathname.match(/^\/v1\/bots\/([^/]+)\/tools$/);
    if (botTools && method === 'GET') return json(ctx.tooling.getBotToolPolicy(owner, decodeURIComponent(botTools[1]!)));
    if (botTools && method === 'PATCH') {
      const body = await readBody(request);
      const configuredBy = body.configured_by === 'agent' ? 'agent' : 'user';
      const expected = body.expected_revision === undefined ? ifMatch : Number(body.expected_revision);
      return json(ctx.tooling.patchBotToolPolicy(owner, decodeURIComponent(botTools[1]!), body as BotToolPolicyPatch, configuredBy, expected));
    }
    const botSuggest = url.pathname.match(/^\/v1\/bots\/([^/]+)\/tools\/suggest$/);
    if (botSuggest && method === 'POST') return json(ctx.tooling.suggestBotToolPolicy(owner, decodeURIComponent(botSuggest[1]!)));

    // ---------- connector frameworks / connectors ----------
    if (url.pathname === '/v1/connector-frameworks' && method === 'GET') return json(ctx.tooling.listConnectorFrameworks());
    if (url.pathname === '/v1/connectors' && method === 'GET') return json(ctx.tooling.listConnectors(owner));
    if (url.pathname === '/v1/connectors' && method === 'POST') {
      const body = await readBody(request);
      return json(ctx.tooling.createConnector(owner, body, idempotencyKey), 201);
    }
    const connectorMatch = url.pathname.match(/^\/v1\/connectors\/([^/]+)$/);
    if (connectorMatch && method === 'DELETE') return json(ctx.tooling.deleteConnector(owner, decodeURIComponent(connectorMatch[1]!)));

    // ---------- memories ----------
    if (ctx.memory) {
      const memory = ctx.memory;
      if (url.pathname === '/v1/memories' && method === 'GET') {
        return json(
          memory.listMemories(owner, {
            query: url.searchParams.get('q') ?? undefined,
            tag: url.searchParams.get('tag') ?? undefined,
            locked: url.searchParams.get('locked') === 'true',
          }),
        );
      }
      if (url.pathname === '/v1/memories' && method === 'POST') {
        const body = await readBody(request);
        // SAFETY: runtime boundary — body is untrusted JSON; createMemory validates content/tags/sensitivity
        return json(memory.createMemory(owner, body as unknown as MemoryDraft, idempotencyKey), 201);
      }
      const memoryMatch = url.pathname.match(/^\/v1\/memories\/([^/]+)$/);
      if (memoryMatch && method === 'PATCH') {
        const body = await readBody(request);
        return json(memory.patchMemory(owner, decodeURIComponent(memoryMatch[1]!), body as MemoryPatch, ifMatch));
      }
      if (memoryMatch && method === 'DELETE') {
        return json(memory.forgetMemory(owner, decodeURIComponent(memoryMatch[1]!), ifMatch));
      }
    }

    // ---------- prompt apps ----------
    if (ctx.promptApps) {
      const apps = ctx.promptApps;
      if (url.pathname === '/v1/prompt-apps' && method === 'GET') return json(apps.listPromptApps(owner));
      if (url.pathname === '/v1/prompt-apps' && method === 'POST') {
        const body = await readBody(request);
        // SAFETY: runtime boundary — body is untrusted JSON; buildApp validates name/template/fields
        return json(apps.createPromptApp(owner, body as unknown as PromptAppInput, idempotencyKey), 201);
      }
      const runMatch = url.pathname.match(/^\/v1\/prompt-apps\/([^/]+)\/run$/);
      if (runMatch && method === 'POST') {
        const body = await readBody(request);
        return json(apps.runPromptApp(owner, decodeURIComponent(runMatch[1]!), rec(body.inputs), idempotencyKey), 202);
      }
      const appMatch = url.pathname.match(/^\/v1\/prompt-apps\/([^/]+)$/);
      if (appMatch && method === 'PATCH') {
        const body = await readBody(request);
        return json(apps.patchPromptApp(owner, decodeURIComponent(appMatch[1]!), body as PromptAppPatch, ifMatch));
      }
      if (appMatch && method === 'DELETE') {
        return json(apps.deletePromptApp(owner, decodeURIComponent(appMatch[1]!), ifMatch));
      }
    }

    return undefined;
  } catch (error) {
    if (error instanceof ControlPlaneApiError) return errorResponse(error);
    return Response.json({ error: 'internal_error', message: error instanceof Error ? error.message : 'request_failed' }, { status: 500 });
  }
}
