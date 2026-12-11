import type {
  BotToolPolicy,
  BotToolPolicyPatch,
  ConnectorDraft,
  ConnectorFramework,
  ConnectorItem,
  McpServerDraft,
  McpServerItem,
  SkillItem,
  StatsRollup,
} from '@pa/contracts'

/**
 * assistant.tooling.v1 的传输接口：统计汇总、Skills、MCP、Bot 工具策略、连接器接入。
 * 写入都带 If-Match（revision）或幂等键；冲突抛 revision_conflict；写入后调用方重拉，不做乐观更新。
 * 缺 capability 时 mock 抛 capability_missing；UI 在未声明时根本不调用。
 */
export interface ToolingTransport {
  getStatsRollup(): Promise<StatsRollup>
  listSkills(): Promise<{ skills: SkillItem[] }>
  setSkillState(ref: string, state: 'enabled' | 'disabled', opts: { expectedRevision: number }): Promise<SkillItem>
  listMcpServers(): Promise<{ servers: McpServerItem[] }>
  setMcpServerEnabled(ref: string, enabled: boolean, opts: { expectedRevision: number }): Promise<McpServerItem>
  probeMcpServer(ref: string): Promise<McpServerItem>
  addMcpServer(draft: McpServerDraft, opts: { idempotencyKey: string }): Promise<McpServerItem>
  getBotToolPolicy(botRef: string): Promise<BotToolPolicy>
  updateBotToolPolicy(botRef: string, patch: BotToolPolicyPatch, opts: { expectedRevision: number; by?: 'user' | 'agent' }): Promise<BotToolPolicy>
  /** 「交给 Agent 配置」：控制面让 Bot 自己挑一份工具，返回提议（不直接生效） */
  suggestBotToolPolicy(botRef: string): Promise<BotToolPolicyPatch>
  listConnectorFrameworks(): Promise<{ frameworks: ConnectorFramework[] }>
  createConnector(draft: ConnectorDraft, opts: { idempotencyKey: string }): Promise<ConnectorItem>
  removeConnector(ref: string): Promise<void>
}
