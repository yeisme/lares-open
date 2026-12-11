/**
 * Mock 专用的连接器框架目录补充（assistant.tooling.v1）：
 * - MIRRORED_FRAMEWORKS：与 server/src/tooling/index.ts 里的原生框架保持一致（mock 之前缺的 7 个）；
 * - PRESET_FRAMEWORKS：预设模板（kind=preset），控制面没有对应驱动，所以只出现在 mock；
 *   live 模式的目录由控制面决定，客户端不会凭空补这些条目。
 */

export const MIRRORED_FRAMEWORKS: Record<string, unknown>[] = [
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
]

export const PRESET_FRAMEWORKS: Record<string, unknown>[] = [
  {
    framework_ref: 'fw_preset_github',
    kind: 'preset',
    display_name: 'GitHub',
    summary: '把仓库的 Issue、PR 评论与 CI 结果接进来，可转为待办；写回评论需要你确认。',
    origin: 'native',
    license: 'MIT',
    homepage: 'https://docs.github.com/en/apps',
    platforms: ['github'],
    state: 'ready',
    setup_steps: ['在 GitHub 创建 Fine-grained token，只勾选需要的仓库', '在控制面凭据入口录入 token', '选择要订阅的仓库与事件'],
    fields: [
      { key: 'repo', label: '仓库（owner/name）', kind: 'text', required: true, placeholder: 'yeisme/lares' },
      { key: 'token', label: 'Access Token', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_gitea',
    kind: 'preset',
    display_name: 'Gitea',
    summary: '自托管 Gitea：议题、合并请求与 Actions 状态同步，与 Gitea MCP 共用同一实例。',
    origin: 'reuse',
    license: 'MIT',
    homepage: 'https://about.gitea.com',
    platforms: ['gitea'],
    state: 'needs_setup',
    detail: '还没有登记 Gitea 实例地址',
    setup_steps: ['在 Gitea 用户设置里创建应用令牌', '在控制面凭据入口录入令牌', '填入实例地址并选择仓库'],
    fields: [
      { key: 'base_url', label: '实例地址', kind: 'text', required: true, placeholder: 'https://git.example.com' },
      { key: 'token', label: '应用令牌', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_notion',
    kind: 'preset',
    display_name: 'Notion',
    summary: '读取共享给集成的页面与数据库，把数据库条目同步为待办；写入前需要摘要确认。',
    origin: 'native',
    homepage: 'https://developers.notion.com',
    platforms: ['notion'],
    state: 'needs_setup',
    setup_steps: ['在 Notion 创建内部集成', '把目标页面或数据库共享给该集成', '在控制面凭据入口录入集成密钥'],
    fields: [
      { key: 'database_id', label: '数据库 ID', kind: 'text', placeholder: '可选，留空只读页面' },
      { key: 'integration_secret', label: '集成密钥', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_linear',
    kind: 'preset',
    display_name: 'Linear',
    summary: '同步 Linear 的 Issue 与周期，状态变化进入收件箱；创建 Issue 属于对外写入。',
    origin: 'native',
    homepage: 'https://linear.app/developers',
    platforms: ['linear'],
    state: 'ready',
    setup_steps: ['在 Linear 设置里创建 Personal API key', '在控制面凭据入口录入', '选择团队'],
    fields: [
      { key: 'team_key', label: '团队标识', kind: 'text', placeholder: 'ENG' },
      { key: 'api_key', label: 'API Key', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_gdrive',
    kind: 'preset',
    display_name: 'Google Drive',
    summary: '只读索引云端文件与变更，交给 Pinax 建立来源；不会修改或删除文件。',
    origin: 'native',
    homepage: 'https://developers.google.com/drive',
    platforms: ['gdrive'],
    state: 'not_installed',
    detail: '控制面未安装 Google 驱动',
    install_hint: 'lares driver add gdrive',
    setup_steps: ['在控制面安装 Google Drive 驱动', '完成 OAuth 授权（只读范围）', '选择要索引的文件夹'],
    fields: [
      { key: 'folder', label: '文件夹路径', kind: 'text', placeholder: '/工作/发票' },
      { key: 'refresh_token', label: 'OAuth Refresh Token', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_telegram',
    kind: 'preset',
    display_name: 'Telegram',
    summary: 'Telegram Bot 长轮询收发消息，适合手机上随手丢一句话变成待办。',
    origin: 'native',
    license: 'MIT',
    homepage: 'https://core.telegram.org/bots/api',
    platforms: ['telegram'],
    state: 'ready',
    setup_steps: ['向 @BotFather 申请 Bot 并拿到 token', '在控制面凭据入口录入 token', '给 Bot 发一条消息完成配对'],
    fields: [
      { key: 'chat_label', label: '会话备注', kind: 'text', placeholder: '例如：我的收藏夹' },
      { key: 'bot_token', label: 'Bot Token', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_discord',
    kind: 'preset',
    display_name: 'Discord',
    summary: 'Discord Bot 接入服务器频道，入站消息归一化后路由到 Bot 线程。',
    origin: 'native',
    homepage: 'https://discord.com/developers/docs',
    platforms: ['discord'],
    state: 'needs_setup',
    setup_steps: ['在 Discord Developer Portal 创建应用与 Bot', '邀请 Bot 进入服务器并授予读写频道权限', '在控制面凭据入口录入 Bot Token'],
    fields: [
      { key: 'guild_label', label: '服务器备注', kind: 'text' },
      { key: 'bot_token', label: 'Bot Token', kind: 'secret', required: true },
    ],
  },
  {
    framework_ref: 'fw_preset_rss',
    kind: 'preset',
    display_name: 'RSS / Atom 订阅',
    summary: '定时拉取订阅源，新条目进入收件箱；只读，不需要任何凭据。',
    origin: 'native',
    license: 'MIT',
    homepage: 'https://www.rssboard.org/rss-specification',
    platforms: ['rss'],
    state: 'ready',
    setup_steps: ['填入订阅源地址', '选择拉取间隔', '新条目会出现在收件箱'],
    fields: [
      { key: 'feed_url', label: '订阅源地址', kind: 'text', required: true, placeholder: 'https://example.com/feed.xml' },
      { key: 'interval', label: '拉取间隔', kind: 'select', options: ['15m', '1h', '6h', '1d'] },
    ],
  },
]

/** 预设连接器的 mock 条目：状态各异（connected / error / disconnected / not_configured / not_installed） */
export function presetConnectorSeeds(anchorIso: string): Record<string, unknown>[] {
  const t = Date.parse(anchorIso)
  const ago = (ms: number) => new Date(t - ms).toISOString()
  const MIN = 60_000
  const HOUR = 60 * MIN
  const caps = (inbound: boolean, send: boolean, todo_sync: boolean) => ({ inbound, send, todo_sync })
  return [
    { connector_ref: 'cn_preset_github', platform: 'github', display_name: 'GitHub · yeisme/lares', driver: 'preset', state: 'connected', detail: '已订阅 Issue 与 PR 评论', account_label: 'yeisme', last_seen_at: ago(4 * MIN), capabilities: caps(true, false, true) },
    { connector_ref: 'cn_preset_telegram', platform: 'telegram', display_name: 'Telegram Bot', driver: 'preset', state: 'connected', detail: '长轮询正常', account_label: '@yeisme_helper_bot', last_seen_at: ago(37 * MIN), capabilities: caps(true, true, true) },
    { connector_ref: 'cn_preset_linear', platform: 'linear', display_name: 'Linear · ENG', driver: 'preset', state: 'error', detail: 'API Key 被拒绝（401），请在控制面更换', account_label: 'ENG 团队', last_seen_at: ago(26 * HOUR), capabilities: caps(true, false, true), setup_hint: '控制面 → 凭据 → linear.api_key' },
    { connector_ref: 'cn_preset_discord', platform: 'discord', display_name: 'Discord · 开发者社区', driver: 'preset', state: 'disconnected', detail: 'Bot 已被移出服务器', account_label: '开发者社区', last_seen_at: ago(3 * 24 * HOUR), capabilities: caps(false, false, false) },
    { connector_ref: 'cn_preset_notion', platform: 'notion', display_name: 'Notion 工作区', driver: 'preset', state: 'not_configured', detail: '还没有把页面共享给集成', capabilities: caps(false, false, false), setup_hint: '控制面 → 凭据 → notion.integration_secret' },
    { connector_ref: 'cn_preset_gdrive', platform: 'gdrive', display_name: 'Google Drive', driver: 'preset', state: 'not_installed', detail: '控制面未安装 Google 驱动', capabilities: caps(false, false, false), setup_hint: 'lares driver add gdrive' },
  ]
}
