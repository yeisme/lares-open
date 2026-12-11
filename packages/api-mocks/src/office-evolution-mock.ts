import type { ChatThreadRef } from '@pa/api-client/bot-hub'
import { TransportClientError } from '@pa/api-client/errors'
import type {
  HerdrKey,
  HerdrKeyResult,
  HerdrTerminalProjection,
  MemoryDraft,
  MemoryPatch,
  PromptAppDraft,
} from '@pa/api-client/office-evolution-api'
import {
  type AgentQuestionPrompt,
  type MemoryDurability,
  type MemoryItem,
  type MemoryPage,
  type MemoryScope,
  type MemoryState,
  type OfficeArtifactItem,
  type OfficeCapabilities,
  type OfficeCapabilityKey,
  type OfficeWritebackPreview,
  type PluginItem,
  type PromptAppField,
  type PromptAppImportResult,
  type PromptAppItem,
  type PromptAppRun,
  type PromptAppToolMode,
  type RealtimeVoiceSession,
  type VoiceModality,
  buildPromptAppExport,
  promptAppMissingFields,
  selectArtifactDisplay,
  threadKeyOf,
  validatePromptAppImport,
} from '@pa/api-client/office-evolution'

/**
 * Mock 的 Office 体验面（assistant.office_evolution.v1）：记忆库、Prompt App、插件、
 * 交互式成果、云端语音会话、Agent 结构化提问、Herdr 终端投影。
 *
 * 约定与既有 mock 账本一致：
 * - 时间全部由锚点 + tick 推理，不读墙钟，所以同一场景两次跑出来一样；
 * - 写入都带幂等键 / revision，冲突抛 revision_conflict，写完不重排既有记录；
 * - 能力位缺省时抛 unsupported_contract（fail-closed），界面在 false 时根本不调用；
 * - 锁屏（device_locked）下记忆与成果正文一律遮蔽、写入拒绝，绝不"顺手放开"。
 */

export interface MockOfficeOptions {
  capabilities: OfficeCapabilities
  /** 已有的 herdr_core 能力位：终端投影与按键另走这一位，不跟 office 五项混在一起 */
  herdrCore: boolean
  writerKilled: boolean
  locked: boolean
  /** 旧控制面（agent_team_legacy）：全部 office 能力位为 false，账本仍然存在但一问就抛 */
  legacy: boolean
  /** 空态场景：不灌演示数据 */
  minimal: boolean
}

const ANCHOR = Date.parse('2026-11-09T12:00:00Z')
const MINUTE = 60_000

function fail(code: string, message: string, recovery = 'refresh_snapshot'): never {
  throw new TransportClientError({
    code: code as never,
    message,
    retryable: false,
    recovery,
    correlation_id: `corr_mock_office_${code}`,
  })
}

interface MemorySeed extends Omit<MemoryItem, 'schema'> {}
interface QuestionSeed extends AgentQuestionPrompt {}

const MEMORY_SEEDS: MemorySeed[] = [
  {
    memory_ref: 'mem_writing_digest_01',
    revision: 3,
    content: '周报口径：先写结论，再写风险，最后列下周计划；标题不超过 20 字。',
    tags: ['写作偏好', '周报'],
    durability: 'long_term',
    importance: 5,
    scope: 'public',
    state: 'active',
    source: 'manual',
    created_at: '2026-10-21T09:10:00Z',
    updated_at: '2026-11-06T11:42:00Z',
  },
  {
    memory_ref: 'mem_meeting_owner_02',
    revision: 2,
    content: '架构评审群 6 人；纪要要先发草稿给组长确认，再发到群里。',
    tags: ['会议', '飞书'],
    durability: 'long_term',
    importance: 4,
    scope: 'private',
    state: 'active',
    source: 'agent',
    origin_thread: 'team:team_research_cell',
    created_at: '2026-10-30T07:20:00Z',
    updated_at: '2026-11-08T02:08:00Z',
  },
  {
    memory_ref: 'mem_deep_work_03',
    revision: 1,
    content: '周二 10:00–11:00 是深度工作时间，不要排会。',
    tags: ['日程', '偏好'],
    durability: 'thread',
    importance: 4,
    scope: 'personal',
    state: 'needs_review',
    source: 'manual',
    created_at: '2026-11-03T12:31:00Z',
    updated_at: '2026-11-03T12:31:00Z',
  },
  {
    memory_ref: 'mem_contract_clause_04',
    revision: 4,
    content: '合同模板：违约责任不超过合同总额的 20%，付款账期不超过 45 天。',
    tags: ['合同', '法务'],
    durability: 'long_term',
    importance: 5,
    scope: 'private',
    state: 'active',
    source: 'import',
    created_at: '2026-09-18T03:04:00Z',
    updated_at: '2026-11-01T08:15:00Z',
  },
  {
    memory_ref: 'mem_voice_style_05',
    revision: 1,
    content: '口播语速偏慢，句子短一点，少用嵌套从句。',
    tags: ['语音', '偏好'],
    durability: 'session',
    importance: 2,
    scope: 'personal',
    state: 'active',
    source: 'agent',
    created_at: '2026-11-09T01:26:00Z',
    updated_at: '2026-11-09T01:26:00Z',
  },
  {
    memory_ref: 'mem_approval_flow_06',
    revision: 2,
    content: '飞书审批：单笔 ≥5000 元的报销需要两级审批，走「财务 + 直属 leader」。',
    tags: ['流程', '飞书'],
    durability: 'long_term',
    importance: 3,
    scope: 'personal',
    state: 'active',
    source: 'agent',
    created_at: '2026-10-02T05:45:00Z',
    updated_at: '2026-10-28T09:00:00Z',
  },
  {
    memory_ref: 'mem_old_contact_07',
    revision: 5,
    content: '（这条记忆已被遗忘，控制面不再保存正文）',
    tags: ['隐私'],
    durability: 'long_term',
    importance: 1,
    scope: 'private',
    state: 'forgotten',
    source: 'agent',
    created_at: '2026-08-11T10:00:00Z',
    updated_at: '2026-10-19T14:22:00Z',
  },
  {
    memory_ref: 'mem_tone_external_08',
    revision: 1,
    content: '对外一律用简体中文；给外部合作方的称呼统一用「您」。',
    tags: ['写作偏好', '对外'],
    durability: 'thread',
    importance: 3,
    scope: 'public',
    state: 'active',
    source: 'manual',
    created_at: '2026-11-07T06:12:00Z',
    updated_at: '2026-11-07T06:12:00Z',
  },
]

const WEEKLY_REPORT_FIELDS: PromptAppField[] = [
  { key: 'project', label: '项目名', kind: 'text', required: true, placeholder: '例如：Personal Assistant Canary', max_length: 40 },
  { key: 'done', label: '本周完成', kind: 'textarea', required: true, placeholder: '一行一条，直接写结果，不写过程。', max_length: 1200 },
  { key: 'next', label: '下周计划', kind: 'textarea', required: true, placeholder: '一行一条，可交付的粒度。', max_length: 1200 },
  { key: 'length', label: '篇幅', kind: 'select', required: true, options: [{ value: 'short', label: '短（≤200 字）' }, { value: 'medium', label: '中（≤500 字）' }, { value: 'long', label: '长（≤900 字）' }] },
  { key: 'risks', label: '附风险提示', kind: 'checkbox', required: false, helper: '勾上会在结尾补一段「风险与阻塞」。' },
  { key: 'team_size', label: '团队人数', kind: 'number', required: false, placeholder: '6' },
  { key: 'week_start', label: '当周起始日期', kind: 'date', required: false },
]

const MEETING_FIELDS: PromptAppField[] = [
  { key: 'transcript', label: '会议原文', kind: 'textarea', required: true, placeholder: '粘贴逐字稿或要点。', max_length: 8000 },
  { key: 'structure', label: '输出结构', kind: 'select', required: true, options: [{ value: 'decision', label: '决定 / 待办 / 悬置' }, { value: 'owner', label: '按负责人分段' }, { value: 'timeline', label: '按时间顺序' }] },
  { key: 'only_actions', label: '只保留决定与待办', kind: 'checkbox', required: false },
]

const EMAIL_FIELDS: PromptAppField[] = [
  { key: 'to', label: '收件方', kind: 'text', required: true, placeholder: '例如：合作方 · 张经理', max_length: 60 },
  { key: 'body', label: '邮件正文', kind: 'textarea', required: true, max_length: 4000 },
  { key: 'tone', label: '语气', kind: 'select', required: true, options: [{ value: 'formal', label: '正式' }, { value: 'friendly', label: '友好' }, { value: 'firm', label: '明确边界' }] },
]

const CONTRACT_FIELDS: PromptAppField[] = [
  { key: 'text', label: '合同正文', kind: 'textarea', required: true, placeholder: '粘贴需要审查的条款。', max_length: 12000 },
  { key: 'stance', label: '审查立场', kind: 'select', required: true, options: [{ value: 'buyer', label: '我方为采购方' }, { value: 'seller', label: '我方为供应方' }] },
  { key: 'penalty_cap', label: '违约金上限（%）', kind: 'number', required: false, placeholder: '20' },
  { key: 'flag_tier2', label: '标出需要人工确认的条款', kind: 'checkbox', required: false },
]

interface AppSeed {
  app_ref: string
  title: string
  summary: string
  tags: string[]
  fields: PromptAppField[]
  model: string
  tool_mode: PromptAppToolMode
  incognito: boolean
  run_count: number
  last_run_at?: string
  created_at: string
}

const APP_SEEDS: AppSeed[] = [
  {
    app_ref: 'app_weekly_report',
    title: '周报生成器',
    summary: '把本周做掉的事整理成可以直接发出去的周报：结论、风险、下周计划。',
    tags: ['周报', '写作'],
    fields: WEEKLY_REPORT_FIELDS,
    model: 'sonnet-4.5',
    tool_mode: 'read_only',
    incognito: false,
    run_count: 12,
    last_run_at: '2026-11-07T10:20:00Z',
    created_at: '2026-09-26T02:00:00Z',
  },
  {
    app_ref: 'app_meeting_minutes',
    title: '会议纪要提炼',
    summary: '从逐字稿里只留决定、待办和悬而未决的问题，按你选的结构输出。',
    tags: ['会议', '纪要'],
    fields: MEETING_FIELDS,
    model: 'sonnet-4.5',
    tool_mode: 'read_only',
    incognito: false,
    run_count: 27,
    last_run_at: '2026-11-08T02:04:00Z',
    created_at: '2026-08-31T06:30:00Z',
  },
  {
    app_ref: 'app_email_polish',
    title: '商务邮件润色',
    summary: '把话说到位又不失礼：按收件方与语气重写，保留原意。',
    tags: ['写作', '对外'],
    fields: EMAIL_FIELDS,
    model: 'gpt-5.1-mini',
    tool_mode: 'read_only',
    incognito: true,
    run_count: 8,
    last_run_at: '2026-11-05T09:41:00Z',
    created_at: '2026-10-11T03:15:00Z',
  },
  {
    app_ref: 'app_contract_review',
    title: '合同风险审查',
    summary: '逐条标出对我方不利的条款；需要人工确认的走 Tier 2，不自动改合同。',
    tags: ['合同', '法务'],
    fields: CONTRACT_FIELDS,
    model: 'sonnet-4.5',
    tool_mode: 'ask_each_time',
    incognito: true,
    run_count: 4,
    last_run_at: '2026-11-02T07:12:00Z',
    created_at: '2026-10-19T08:00:00Z',
  },
]

const ARTIFACT_HTML = [
  '<main style="font:14px/1.6 system-ui,sans-serif;padding:16px;color:hsl(220 14% 22%)">',
  '<h1 style="margin:0 0 6px;font-size:19px">Canary 周报 · 第 45 周</h1>',
  '<p style="margin:0 0 12px;color:hsl(220 9% 45%)">本周完成 3 项承诺，0 次未授权写入。</p>',
  '<ul style="margin:0;padding-left:18px">',
  '<li>Action Bridge 超时未知写入全部对账收敛</li>',
  '<li>双端唤醒唯一响应 100%</li>',
  '<li>Herdr events_lost 快照恢复演练通过</li>',
  '</ul>',
  '</main>',
].join('')

const ARTIFACT_REACT_SOURCE = [
  'export function CanaryCard({ done = 3, blocked = 0 }) {',
  '  return (',
  '    <section className="card">',
  '      <h2>Canary 指标</h2>',
  '      <p>已完成 {done} 项 · 阻塞 {blocked} 项</p>',
  '    </section>',
  '  )',
  '}',
].join('\n')

const ARTIFACT_REACT_COMPILED = [
  '<section style="font:14px/1.6 system-ui,sans-serif;border:1px solid hsl(220 14% 88%);border-radius:12px;padding:14px">',
  '<h2 style="margin:0 0 6px;font-size:16px">Canary 指标</h2>',
  '<p style="margin:0;color:hsl(220 9% 45%)">已完成 3 项 · 阻塞 0 项</p>',
  '</section>',
].join('')

const ARTIFACT_MERMAID = [
  'graph TD',
  '  A[收到周报请求] --> B{本周有素材?}',
  '  B -- 有 --> C[按记忆口径组织]',
  '  B -- 没有 --> D[向 Bot 追问]',
  '  C --> E[Tier 2 预览]',
  '  E --> F[发到飞书草稿]',
].join('\n')

const ARTIFACT_SVG = [
  '<svg viewBox="0 0 200 120" role="img" aria-label="四次 Canary 运行的成功率" style="width:100%;height:auto">',
  '  <rect x="0" y="0" width="200" height="120" rx="10" fill="none" stroke="currentColor" stroke-opacity="0.2" />',
  '  <rect x="24" y="56" width="22" height="44" rx="4" fill="currentColor" fill-opacity="0.25" />',
  '  <rect x="64" y="40" width="22" height="60" rx="4" fill="currentColor" fill-opacity="0.45" />',
  '  <rect x="104" y="28" width="22" height="72" rx="4" fill="currentColor" fill-opacity="0.65" />',
  '  <rect x="144" y="16" width="22" height="84" rx="4" fill="currentColor" />',
  '</svg>',
].join('')

const ARTIFACT_TABLE = ['项目,负责人,状态,截止', 'Canary 复盘周报,yeisme,进行中,2026-11-12', '合同审查 Prompt App,yeisme,已完成,2026-11-09', 'Herdr 恢复演练,researcher,已完成,2026-11-08', '双端唤醒压测,yeisme,待开始,2026-11-15'].join(
  '\n',
)

const ARTIFACT_MARKDOWN = [
  '# 第 45 周周报',
  '',
  '## 结论',
  '',
  'Canary 准备度的三道门都过了：对账收敛、唤醒唯一响应、Herdr 快照恢复。',
  '',
  '## 风险',
  '',
  '- 合同审查 Prompt App 还没在有真实合同的场景上跑过。',
  '- 记忆库「待复核」的 1 条来自手动录入，需要本人确认。',
  '',
  '## 下周计划',
  '',
  '1. 把周报生成器接进飞书草稿。',
  '2. 补齐语音条的打断路径。',
].join('\n')

const ARTIFACT_DIFF = [
  '--- a/docs/weekly/2026-W45.md',
  '+++ b/docs/weekly/2026-W45.md',
  '@@ -3,6 +3,8 @@',
  ' ## 结论',
  ' ',
  '-Canary 准备度：2 项通过。',
  '+Canary 准备度：3 项通过。',
  '+',
  '+新增：合同审查 Prompt App 已在 mock 控制面里跑通 4 次。',
].join('\n')

const ARTIFACT_DOC = [
  '# 架构评审纪要（草稿）',
  '',
  '**时间**：2026-11-08 10:00–11:00 · **参会**：6 人',
  '',
  '## 决定',
  '',
  '1. client/personal-assistant 拥有 Web App Shell 与语义 token；assistant 私有 socket 仍留在 agent 仓。',
  '2. Tier 2 写入必须先出预览，锁屏时一律不允许确认。',
  '',
  '## 待办',
  '',
  '- [ ] 补一条「锁屏下插件 UI 槽不渲染」的验收。',
  '- [ ] 记忆库加「遗忘」后的正文校验。',
].join('\n')

interface ArtifactSeed {
  item: Omit<OfficeArtifactItem, 'schema' | 'has_source'>
  source: string
}

const ARTIFACT_SEEDS: ArtifactSeed[] = [
  {
    item: {
      artifact_ref: 'art_office_weekly_html',
      kind: 'html',
      title: 'Canary 周报（网页版）',
      mime: 'text/html',
      revision: 2,
      digest: 'sha256:6f1a9c2b40d8',
      editable_draft: false,
      sensitivity: 'public',
      produced_by: 'bot_research_lead',
      bytes: ARTIFACT_HTML.length,
      created_at: '2026-11-08T02:12:00Z',
    },
    source: ARTIFACT_HTML,
  },
  {
    item: {
      artifact_ref: 'art_office_canary_card_react',
      kind: 'react',
      title: 'Canary 指标卡（React 组件）',
      mime: 'text/tsx',
      revision: 3,
      digest: 'sha256:1d7c44ae92f0',
      editable_draft: false,
      sensitivity: 'public',
      produced_by: 'bot_research_lead',
      bytes: ARTIFACT_REACT_SOURCE.length,
      created_at: '2026-11-08T02:14:00Z',
    },
    source: ARTIFACT_REACT_SOURCE,
  },
  {
    item: {
      artifact_ref: 'art_office_report_flow_mermaid',
      kind: 'mermaid',
      title: '周报生成流程',
      mime: 'text/vnd.mermaid',
      revision: 1,
      digest: 'sha256:9b30e5117c26',
      editable_draft: false,
      sensitivity: 'personal',
      produced_by: 'bot_hermes_steward',
      bytes: ARTIFACT_MERMAID.length,
      created_at: '2026-11-07T10:22:00Z',
    },
    source: ARTIFACT_MERMAID,
  },
  {
    item: {
      artifact_ref: 'art_office_canary_bars_svg',
      kind: 'svg',
      title: '四次 Canary 运行成功率',
      mime: 'image/svg+xml',
      revision: 1,
      digest: 'sha256:2a5be018c7d3',
      editable_draft: false,
      sensitivity: 'public',
      produced_by: 'bot_research_lead',
      bytes: ARTIFACT_SVG.length,
      created_at: '2026-11-08T02:16:00Z',
    },
    source: ARTIFACT_SVG,
  },
  {
    item: {
      artifact_ref: 'art_office_weekly_table_csv',
      kind: 'table',
      title: '本周事项清单（表格）',
      mime: 'text/csv',
      revision: 4,
      digest: 'sha256:40cc1e77b8a2',
      editable_draft: true,
      writeback_target: 'lark.sheets',
      sensitivity: 'personal',
      produced_by: 'bot_hermes_steward',
      bytes: ARTIFACT_TABLE.length,
      created_at: '2026-11-08T02:18:00Z',
    },
    source: ARTIFACT_TABLE,
  },
  {
    item: {
      artifact_ref: 'art_office_weekly_markdown',
      kind: 'markdown',
      title: '第 45 周周报（Markdown）',
      mime: 'text/markdown',
      revision: 2,
      digest: 'sha256:c81d3f6049ae',
      editable_draft: true,
      writeback_target: 'lark.doc',
      sensitivity: 'personal',
      produced_by: 'bot_hermes_steward',
      bytes: ARTIFACT_MARKDOWN.length,
      created_at: '2026-11-08T02:20:00Z',
    },
    source: ARTIFACT_MARKDOWN,
  },
  {
    item: {
      artifact_ref: 'art_office_weekly_diff',
      kind: 'diff',
      title: '周报改动差异',
      mime: 'text/x-diff',
      revision: 1,
      digest: 'sha256:5e0917bb2cd4',
      editable_draft: false,
      sensitivity: 'private',
      produced_by: 'bot_research_lead',
      bytes: ARTIFACT_DIFF.length,
      created_at: '2026-11-08T02:22:00Z',
    },
    source: ARTIFACT_DIFF,
  },
  {
    item: {
      artifact_ref: 'art_office_review_minutes_doc',
      kind: 'office_doc',
      title: '架构评审纪要（草稿）',
      mime: 'application/vnd.office.doc',
      revision: 6,
      digest: 'sha256:a7712de5f8b1',
      editable_draft: true,
      writeback_target: 'lark.doc',
      sensitivity: 'private',
      produced_by: 'bot_hermes_steward',
      bytes: ARTIFACT_DOC.length,
      created_at: '2026-11-08T03:02:00Z',
    },
    source: ARTIFACT_DOC,
  },
]

const PLUGIN_SEEDS: PluginItem[] = [
  {
    schema: 'assistant.plugin.v1',
    plugin_ref: 'plugin_feishu_digest',
    name: '飞书日报',
    version: '1.2.0',
    publisher: 'Yeisme',
    tier: 1,
    digest: 'sha256:8f4a10c7d2e9b3',
    permissions: [
      { scope: 'im:message:read', label: '读群消息', risk: 'read' },
      { scope: 'im:message:write', label: '发群消息', risk: 'write' },
    ],
    credentials: [{ ref: 'cred_feishu_bot_token', label: '机器人 Token', state: 'present' }],
    enabled: true,
    revision: 4,
    state: 'installed',
    ui_slots: [
      {
        slot_ref: 'slot_digest_status',
        title: '今日推送状态',
        height: 168,
        html: [
          '<div style="font:12px/1.6 system-ui,sans-serif">',
          '<strong>今日已推送 2 次</strong>',
          '<p style="margin:6px 0 0;opacity:.7">最近一次 09:30 · 收件群：架构评审沟通群</p>',
          '<p style="margin:6px 0 0;opacity:.7">下一班次 18:00</p>',
          '</div>',
        ].join(''),
      },
    ],
    installed_at: '2026-06-14T03:20:00Z',
  },
  {
    schema: 'assistant.plugin.v1',
    plugin_ref: 'plugin_invoice_ocr',
    name: '发票识别',
    version: '0.9.1',
    publisher: '第三方 · Ledger Labs',
    tier: 2,
    digest: 'sha256:3c92be0418ff75',
    permissions: [
      { scope: 'files:read', label: '读上传的发票图片', risk: 'read' },
      { scope: 'billing:external', label: '调用外部 OCR 接口（花钱）', risk: 'external' },
    ],
    credentials: [{ ref: 'cred_ocr_api_key', label: 'OCR API Key', state: 'expired' }],
    enabled: false,
    revision: 2,
    state: 'disabled',
    ui_slots: [
      {
        slot_ref: 'slot_invoice_hint',
        title: '识别结果',
        height: 140,
        html: '<p style="font:12px/1.6 system-ui,sans-serif;opacity:.7">还没识别过发票。密钥过期后不会自动重试。</p>',
      },
    ],
    installed_at: '2026-09-02T08:41:00Z',
  },
  {
    schema: 'assistant.plugin.v1',
    plugin_ref: 'plugin_legacy_webhook',
    name: '旧 Webhook 转发',
    version: '0.1.0',
    publisher: '未署名发布者',
    tier: 3,
    digest: 'sha256:unavailable',
    permissions: [{ scope: 'http:external', label: '向任意地址发 POST（含内网）', risk: 'external' }],
    credentials: [{ ref: 'cred_legacy_hook_url', label: '目标地址', state: 'missing' }],
    enabled: false,
    revision: 1,
    state: 'invalid',
    ui_slots: [],
    installed_at: '2026-02-19T11:05:00Z',
  },
]

const QUESTION_SEEDS: QuestionSeed[] = [
  {
    schema: 'assistant.agent_question.v1',
    question_id: 'q_weekly_send_01',
    thread_key: 'team:team_research_cell',
    bot_ref: 'bot_research_lead',
    question: '这版周报要发给谁？',
    options: [
      { option_id: 'opt_group', label: '发到架构评审群', description: '6 人小组，Tier 2，需要解锁确认', risk_tier: 2, recommended: true },
      { option_id: 'opt_draft', label: '只存成飞书草稿', description: 'Tier 1，我直接建草稿，你自己再发', risk_tier: 1, recommended: false },
      { option_id: 'opt_hold', label: '先不发，等我看完', description: '保持待确认，不动任何东西', risk_tier: 0, recommended: false },
    ],
    asked_at: '2026-11-08T02:24:00Z',
    scope: 'personal',
  },
  {
    schema: 'assistant.agent_question.v1',
    question_id: 'q_scope_confirm_02',
    thread_key: 'team:team_research_cell',
    bot_ref: 'bot_research_lead',
    question: '会议纪要要不要带逐字稿附录？',
    options: [
      { option_id: 'opt_yes', label: '带上附录', description: '全文附在末尾，体积大一倍', risk_tier: 0, recommended: false },
      { option_id: 'opt_no', label: '不带', description: '只留决定、待办与悬置问题', risk_tier: 0, recommended: true },
    ],
    asked_at: '2026-11-08T01:02:00Z',
    scope: 'public',
    answer: { option_id: 'opt_no', answered_at: '2026-11-08T01:05:00Z' },
  },
  {
    schema: 'assistant.agent_question.v1',
    question_id: 'q_contract_stance_03',
    thread_key: 'bot:bot_hermes_steward',
    bot_ref: 'bot_hermes_steward',
    question: '这份合同的审查立场是？',
    options: [
      { option_id: 'opt_buyer', label: '我方是采购方', description: '重点看交付、验收与违约', risk_tier: 0, recommended: true },
      { option_id: 'opt_seller', label: '我方是供应方', description: '重点看付款账期与责任上限', risk_tier: 0, recommended: false },
    ],
    asked_at: '2026-11-08T02:26:00Z',
    scope: 'private',
  },
]

const HERDR_PROJECTIONS: Record<string, { lines: string[]; note?: string }> = {
  pane_pa_lead_01: {
    lines: [
      '$ yeisme-agent run --goal weekly_ops --dry-run',
      '  · reading context pack (4 sources)',
      '  · planner: 3 commitments matched',
      '  ✓ drafted weekly report (1204 chars)',
      '  ? awaiting approval: send to 架构评审沟通群 (Tier 2)',
      '  · blocked: writer requires device unlock',
    ],
    note: '屏幕正文由控制面投影；本地 socket 与终端正文不归客户端所有。',
  },
  pane_pa_research_02: {
    lines: ['$ hermes serve --workspace ws_personal_assistant', '  listening on 127.0.0.1 (loopback only)', '  · 0 pending jobs', '  ready'],
    note: '空闲 pane：只有启动日志，没有交互。',
  },
  pane_pa_research_03: {
    lines: [
      '$ codex exec --sandbox workspace-write "collate review notes"',
      '  · read docs/review/*.md (7 files)',
      '  ! blocked: needs write access to docs/weekly/2026-W45.md',
      '  awaiting operator decision',
    ],
    note: '阻塞态：需要你决定是否放开写入。',
  },
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

export class MockOfficeLedger {
  private memories: MemoryItem[]
  private apps: PromptAppItem[]
  private runs: PromptAppRun[]
  private plugins: PluginItem[]
  private artifacts: Map<string, OfficeArtifactItem>
  private artifactSources = new Map<string, string>()
  private artifactWrites = new Map<string, number>()
  private questions: AgentQuestionPrompt[]
  private voice: RealtimeVoiceSession | null = null
  private tick = 0
  private readonly idempotent = new Map<string, unknown>()
  private readonly keyLog: { pane_ref: string; key: HerdrKey; at: string }[] = []
  private readonly projectionRevision = new Map<string, number>()

  constructor(private readonly opts: MockOfficeOptions) {
    const seedData = !opts.minimal
    this.memories = seedData ? clone(MEMORY_SEEDS).map((m) => ({ schema: 'assistant.memory.v1' as const, ...m })) : []
    this.apps = seedData
      ? APP_SEEDS.map((a) => ({
          schema: 'assistant.prompt_app.v1' as const,
          app_ref: a.app_ref,
          revision: 1,
          title: a.title,
          summary: a.summary,
          tags: a.tags,
          fields: a.fields,
          model: a.model,
          tool_mode: a.tool_mode,
          incognito: a.incognito,
          run_count: a.run_count,
          ...(a.last_run_at ? { last_run_at: a.last_run_at } : {}),
          state: 'ready' as const,
          created_at: a.created_at,
          updated_at: a.created_at,
        }))
      : []
    this.runs = seedData
      ? [
          {
            schema: 'assistant.prompt_app_run.v1',
            run_ref: 'par_weekly_01',
            app_ref: 'app_weekly_report',
            app_title: '周报生成器',
            inputs: { project: 'Personal Assistant Canary', length: 'medium', risks: 'on' },
            status: 'succeeded',
            output: '结论：三道门都过了。风险：合同审查还没跑真实合同。下周：接飞书草稿。',
            model: 'sonnet-4.5',
            tool_mode: 'read_only',
            incognito: false,
            scope: 'personal',
            created_at: '2026-11-07T10:20:00Z',
          },
          {
            schema: 'assistant.prompt_app_run.v1',
            run_ref: 'par_minutes_02',
            app_ref: 'app_meeting_minutes',
            app_title: '会议纪要提炼',
            inputs: { structure: 'decision', only_actions: 'on' },
            status: 'succeeded',
            output: '决定 2 条、待办 2 条、悬置 1 条（是否带逐字稿附录）。',
            model: 'sonnet-4.5',
            tool_mode: 'read_only',
            incognito: false,
            scope: 'personal',
            created_at: '2026-11-08T02:04:00Z',
          },
          {
            schema: 'assistant.prompt_app_run.v1',
            run_ref: 'par_email_03',
            app_ref: 'app_email_polish',
            app_title: '商务邮件润色',
            inputs: { to: '合作方 · 张经理', tone: 'formal' },
            status: 'succeeded',
            output: '无痕执行：结果没有写入记忆库。',
            model: 'gpt-5.1-mini',
            tool_mode: 'read_only',
            incognito: true,
            scope: 'private',
            created_at: '2026-11-05T09:41:00Z',
          },
          {
            schema: 'assistant.prompt_app_run.v1',
            run_ref: 'par_contract_04',
            app_ref: 'app_contract_review',
            app_title: '合同风险审查',
            inputs: { stance: 'buyer', penalty_cap: '20' },
            status: 'failed',
            output: '控制面拒绝了这次运行：合同正文超过 12000 字上限，请分段提交。',
            model: 'sonnet-4.5',
            tool_mode: 'ask_each_time',
            incognito: true,
            scope: 'private',
            created_at: '2026-11-02T07:12:00Z',
          },
        ]
      : []
    this.plugins = seedData ? clone(PLUGIN_SEEDS) : []
    this.artifacts = new Map()
    if (seedData) {
      for (const seed of ARTIFACT_SEEDS) {
        this.artifacts.set(seed.item.artifact_ref, { schema: 'assistant.office_artifact.v1', has_source: true, ...seed.item })
        this.artifactSources.set(seed.item.artifact_ref, seed.source)
        if (seed.item.kind === 'react') {
          const item = this.artifacts.get(seed.item.artifact_ref)!
          this.artifacts.set(item.artifact_ref, { ...item, compiled_html: ARTIFACT_REACT_COMPILED })
        }
      }
    }
    this.questions = seedData ? clone(QUESTION_SEEDS) : []
  }

  // ---- 基础 ----

  private require(key: OfficeCapabilityKey) {
    if (this.opts.legacy || !this.opts.capabilities[key]) {
      fail('unsupported_contract', `Control plane does not declare ${key}.`, 'upgrade_control_plane')
    }
  }

  private requireHerdr() {
    if (this.opts.legacy || !this.opts.herdrCore) {
      fail('unsupported_contract', 'Control plane does not declare herdr_core.', 'upgrade_control_plane')
    }
  }

  private assertWritable(what: string) {
    if (this.opts.writerKilled) fail('writer_unavailable', 'Writer kill-switch is active.')
    if (this.opts.locked) fail('device_locked', `${what} requires an unlocked device.`)
  }

  private now(): string {
    this.tick += 1
    return new Date(ANCHOR + this.tick * MINUTE).toISOString()
  }

  private replay<T>(key: string, digest: string, run: () => T): T {
    const prev = this.idempotent.get(key)
    if (prev) {
      if ((prev as { digest: string }).digest !== digest) {
        fail('idempotency_conflict', 'Idempotency key reused with a different payload.')
      }
      return clone((prev as { value: T }).value)
    }
    const value = run()
    this.idempotent.set(key, { digest, value: clone(value) })
    return value
  }

  // ---- Memory Vault ----

  listMemories(query?: string, tag?: string): MemoryPage {
    this.require('memory_vault')
    const q = (query ?? '').trim().toLowerCase()
    const t = (tag ?? '').trim()
    const all = this.memories
    const filtered = all.filter((m) => {
      if (t && !m.tags.includes(t)) return false
      if (!q) return true
      // 锁屏下不按正文检索：只比标签，免得用搜索把私密正文读出来
      if (this.opts.locked && m.scope !== 'public') return m.tags.some((x) => x.toLowerCase().includes(q))
      return m.content.toLowerCase().includes(q) || m.tags.some((x) => x.toLowerCase().includes(q))
    })
    return {
      memories: clone(filtered),
      total: all.filter((m) => m.state !== 'forgotten').length,
      forgotten: all.filter((m) => m.state === 'forgotten').length,
    }
  }

  createMemory(input: MemoryDraft & { idempotencyKey: string }): MemoryItem {
    this.require('memory_vault')
    this.assertWritable('Writing a memory')
    const content = input.content.trim()
    if (!content) fail('invalid_argument', 'Memory content is empty.', 'inspect_status')
    return this.replay(`mem_create:${input.idempotencyKey}`, content, () => {
      const now = this.now()
      const memory: MemoryItem = {
        schema: 'assistant.memory.v1',
        memory_ref: `mem_manual_${String(this.memories.length + 1).padStart(2, '0')}`,
        revision: 1,
        content,
        tags: input.tags ?? [],
        durability: (input.durability ?? 'thread') as MemoryDurability,
        importance: Math.min(5, Math.max(1, input.importance ?? 3)),
        scope: (input.scope ?? 'personal') as MemoryScope,
        state: 'active',
        source: 'manual',
        created_at: now,
        updated_at: now,
      }
      this.memories = [memory, ...this.memories]
      return memory
    })
  }

  updateMemory(input: { memoryRef: string; expectedRevision: number; patch: MemoryPatch }): MemoryItem {
    this.require('memory_vault')
    this.assertWritable('Editing a memory')
    const idx = this.memories.findIndex((m) => m.memory_ref === input.memoryRef)
    if (idx < 0) fail('not_found', 'Memory not found.', 'inspect_status')
    const current = this.memories[idx]!
    if (current.state === 'forgotten') fail('resource_terminal', 'This memory was forgotten and cannot be edited.', 'inspect_status')
    if (current.revision !== input.expectedRevision) fail('revision_conflict', 'Memory was changed elsewhere.')
    const patch = input.patch
    const next: MemoryItem = {
      ...current,
      revision: current.revision + 1,
      content: patch.content !== undefined ? patch.content.trim() || current.content : current.content,
      tags: patch.tags ?? current.tags,
      importance: patch.importance !== undefined ? Math.min(5, Math.max(1, patch.importance)) : current.importance,
      durability: (patch.durability ?? current.durability) as MemoryDurability,
      state: (patch.state ?? current.state) as MemoryState,
      updated_at: this.now(),
    }
    this.memories = this.memories.map((m, i) => (i === idx ? next : m))
    return clone(next)
  }

  forgetMemory(input: { memoryRef: string; expectedRevision: number }): MemoryItem {
    this.require('memory_vault')
    this.assertWritable('Forgetting a memory')
    const idx = this.memories.findIndex((m) => m.memory_ref === input.memoryRef)
    if (idx < 0) fail('not_found', 'Memory not found.', 'inspect_status')
    const current = this.memories[idx]!
    if (current.revision !== input.expectedRevision) fail('revision_conflict', 'Memory was changed elsewhere.')
    const next: MemoryItem = {
      ...current,
      revision: current.revision + 1,
      state: 'forgotten',
      content: '（这条记忆已被遗忘，控制面不再保存正文）',
      updated_at: this.now(),
    }
    this.memories = this.memories.map((m, i) => (i === idx ? next : m))
    return clone(next)
  }

  // ---- Prompt Apps ----

  listPromptApps(): PromptAppItem[] {
    this.require('prompt_apps')
    return clone(this.apps)
  }

  listPromptAppRuns(appRef?: string): PromptAppRun[] {
    this.require('prompt_apps')
    const runs = appRef ? this.runs.filter((r) => r.app_ref === appRef) : this.runs
    return clone(runs)
  }

  createPromptApp(draft: PromptAppDraft, idempotencyKey: string): PromptAppItem {
    this.require('prompt_apps')
    this.assertWritable('Creating a Prompt App')
    if (!draft.title.trim()) fail('invalid_argument', 'Prompt App needs a title.', 'inspect_status')
    if (draft.fields.length === 0) fail('invalid_argument', 'Prompt App needs at least one field.', 'inspect_status')
    return this.replay(`app_create:${idempotencyKey}`, JSON.stringify(draft), () => {
      const now = this.now()
      const app: PromptAppItem = {
        schema: 'assistant.prompt_app.v1',
        app_ref: `app_custom_${String(this.apps.length + 1).padStart(2, '0')}`,
        revision: 1,
        title: draft.title.trim(),
        summary: (draft.summary ?? '').trim(),
        tags: draft.tags ?? [],
        fields: draft.fields,
        model: draft.model ?? 'sonnet-4.5',
        tool_mode: (draft.tool_mode ?? 'read_only') as PromptAppToolMode,
        incognito: draft.incognito ?? false,
        run_count: 0,
        state: 'ready',
        created_at: now,
        updated_at: now,
      }
      this.apps = [app, ...this.apps]
      return app
    })
  }

  runPromptApp(input: { appRef: string; inputs: Record<string, string>; incognito?: boolean }, idempotencyKey: string): PromptAppRun {
    this.require('prompt_apps')
    this.assertWritable('Running a Prompt App')
    const app = this.apps.find((a) => a.app_ref === input.appRef)
    if (!app) fail('not_found', 'Prompt App not found.', 'inspect_status')
    const missing = promptAppMissingFields(app, input.inputs)
    if (missing.length > 0) fail('invalid_argument', `Missing required fields: ${missing.join(' / ')}`, 'inspect_status')
    return this.replay(`app_run:${idempotencyKey}`, JSON.stringify(input), () => {
      const now = this.now()
      const incognito = input.incognito ?? app.incognito
      const run: PromptAppRun = {
        schema: 'assistant.prompt_app_run.v1',
        run_ref: `par_${app.app_ref.replace(/^app_/, '')}_${String(this.runs.length + 1).padStart(2, '0')}`,
        app_ref: app.app_ref,
        app_title: app.title,
        inputs: input.inputs,
        status: 'succeeded',
        output: `${app.title}已生成（${app.model} · ${app.tool_mode}）${incognito ? '；无痕执行，结果不写记忆' : ''}。`,
        model: app.model,
        tool_mode: app.tool_mode,
        incognito,
        scope: incognito ? 'private' : 'personal',
        created_at: now,
      }
      this.runs = [run, ...this.runs]
      this.apps = this.apps.map((a) => (a.app_ref === app.app_ref ? { ...a, run_count: a.run_count + 1, last_run_at: now } : a))
      return run
    })
  }

  exportPromptAppJson(appRef: string) {
    this.require('prompt_apps')
    const app = this.apps.find((a) => a.app_ref === appRef)
    if (!app) fail('not_found', 'Prompt App not found.', 'inspect_status')
    return buildPromptAppExport([app], new Date(ANCHOR + this.tick * MINUTE).toISOString())
  }

  importPromptAppJson(json: unknown, idempotencyKey: string): PromptAppImportResult {
    this.require('prompt_apps')
    this.assertWritable('Importing Prompt Apps')
    const parsed = validatePromptAppImport(json)
    if (!parsed.ok) fail('invalid_argument', parsed.errors.join(' '), 'inspect_status')
    const result = parsed.value
    return this.replay(`app_import:${idempotencyKey}`, JSON.stringify(result.apps), () => {
      const imported: PromptAppItem[] = []
      for (const app of result.apps) {
        const exists = this.apps.some((a) => a.app_ref === app.app_ref)
        const next: PromptAppItem = {
          ...app,
          app_ref: exists ? `app_imported_${String(this.apps.length + 1).padStart(2, '0')}` : app.app_ref,
          revision: exists ? 1 : app.revision,
          run_count: 0,
          updated_at: this.now(),
        }
        this.apps = [next, ...this.apps]
        imported.push(next)
      }
      return { apps: imported, rejected: result.rejected }
    })
  }

  // ---- Plugins ----

  listPlugins(): PluginItem[] {
    this.require('plugins_v1')
    return clone(this.plugins)
  }

  togglePlugin(input: { pluginRef: string; enabled: boolean; expectedRevision: number }): PluginItem {
    this.require('plugins_v1')
    this.assertWritable('Enabling a plugin')
    const plugin = this.plugins.find((p) => p.plugin_ref === input.pluginRef)
    if (!plugin) fail('not_found', 'Plugin not found.', 'inspect_status')
    if (plugin.revision !== input.expectedRevision) fail('revision_conflict', 'Plugin was changed elsewhere.')
    if (input.enabled && plugin.tier === 3) fail('tier3_disabled', 'Tier 3 plugins cannot be enabled.')
    if (input.enabled && plugin.state === 'invalid') fail('permission_denied', 'This plugin failed digest validation.')
    if (input.enabled && plugin.credentials.some((c) => c.state !== 'present')) {
      fail('permission_denied', 'Plugin is missing a credential.')
    }
    const next: PluginItem = {
      ...plugin,
      enabled: input.enabled,
      revision: plugin.revision + 1,
      state: input.enabled ? 'installed' : 'disabled',
    }
    this.plugins = this.plugins.map((p) => (p.plugin_ref === plugin.plugin_ref ? next : p))
    return clone(next)
  }

  // ---- Office Canvas ----

  listOfficeArtifacts(): OfficeArtifactItem[] {
    this.require('interactive_artifacts')
    return clone([...this.artifacts.values()])
  }

  getOfficeArtifactSource(artifactRef: string): string {
    this.require('interactive_artifacts')
    const item = this.artifacts.get(artifactRef)
    if (!item) fail('not_found', 'Office artifact not found.', 'inspect_status')
    // 锁屏下私密成果连源码都不返回
    const display = selectArtifactDisplay(item, this.opts.locked)
    if (!display.visible) fail('device_locked', 'Artifact source is redacted while the device is locked.')
    return this.artifactSources.get(artifactRef) ?? ''
  }

  submitOfficeWriteback(input: { artifactRef: string; expectedRevision: number }): OfficeWritebackPreview {
    this.require('interactive_artifacts')
    const item = this.artifacts.get(input.artifactRef)
    if (!item) fail('not_found', 'Office artifact not found.', 'inspect_status')
    if (!item.editable_draft) fail('permission_denied', 'This artifact is not an editable draft.')
    if (this.opts.locked) fail('device_locked', 'Writeback requires an unlocked device.')
    if (item.revision !== input.expectedRevision) fail('revision_conflict', 'Artifact changed elsewhere.')
    const writes = (this.artifactWrites.get(item.artifact_ref) ?? 0) + 1
    this.artifactWrites.set(item.artifact_ref, writes)
    return {
      schema: 'assistant.office_writeback_preview.v1',
      preview_ref: `wb_${item.artifact_ref.replace(/^art_office_/, '')}_${String(writes).padStart(2, '0')}`,
      artifact_ref: item.artifact_ref,
      artifact_title: item.title,
      revision: item.revision,
      risk_tier: 2,
      requires_unlock: true,
      target_owner: item.writeback_target ?? 'unspecified',
      payload_digest: item.digest,
      preview_title: `写回「${item.title}」`,
      preview_summary: `目标：${item.writeback_target ?? '未声明'} · Tier 2 · 需要解锁后确认；客户端不会自己提交。`,
      status: 'awaiting_approval',
    }
  }

  // ---- Realtime voice ----

  startRealtimeVoiceSession(modality: VoiceModality, idempotencyKey: string): RealtimeVoiceSession {
    this.require('realtime_multimodal')
    if (this.opts.writerKilled) fail('writer_unavailable', 'Writer kill-switch is active.')
    return this.replay(`voice_start:${idempotencyKey}`, modality, () => {
      const now = this.now()
      const session: RealtimeVoiceSession = {
        schema: 'assistant.realtime_voice.v1',
        session_id: `voice_${String(this.tick).padStart(4, '0')}`,
        state: this.opts.locked ? 'muted_locked' : 'listening',
        modality,
        started_at: now,
        updated_at: now,
        transcript_preview: this.opts.locked ? '' : '（正在听）把周报发到架构评审群。',
        vision_frames: modality === 'audio_vision' ? 3 : 0,
      }
      this.voice = session
      return session
    })
  }

  interruptRealtimeVoiceSession(sessionId: string): RealtimeVoiceSession {
    this.require('realtime_multimodal')
    if (!this.voice || this.voice.session_id !== sessionId) {
      fail('not_found', 'No such voice session.', 'inspect_status')
    }
    const now = this.now()
    const next: RealtimeVoiceSession = {
      ...this.voice!,
      state: this.opts.locked ? 'muted_locked' : 'interrupted',
      updated_at: now,
    }
    this.voice = next
    return clone(next)
  }

  currentVoiceSession(): RealtimeVoiceSession | null {
    return this.voice ? clone(this.voice) : null
  }

  // ---- Agent questions ----

  listAgentQuestions(thread: ChatThreadRef): AgentQuestionPrompt[] {
    this.require('interactive_artifacts')
    const key = threadKeyOf(thread)
    return clone(this.questions.filter((q) => q.thread_key === key && !q.answer))
  }

  answerAgentQuestion(input: { thread: ChatThreadRef; questionId: string; optionId: string }): AgentQuestionPrompt {
    this.require('interactive_artifacts')
    this.assertWritable('Answering an agent question')
    const key = threadKeyOf(input.thread)
    const idx = this.questions.findIndex((q) => q.question_id === input.questionId && q.thread_key === key)
    if (idx < 0) fail('not_found', 'Question not found on this thread.', 'inspect_status')
    const current = this.questions[idx]!
    if (current.answer) fail('resource_terminal', 'This question was already answered.', 'inspect_status')
    const option = current.options.find((o) => o.option_id === input.optionId)
    if (!option) fail('invalid_argument', 'Unknown option.', 'inspect_status')
    if (option.risk_tier === 3) fail('tier3_disabled', 'Tier 3 options are blocked.')
    if (option.risk_tier === 2 && this.opts.locked) fail('device_locked', 'Tier 2 options require an unlocked device.')
    const next: AgentQuestionPrompt = { ...current, answer: { option_id: option.option_id, answered_at: this.now() } }
    this.questions = this.questions.map((q, i) => (i === idx ? next : q))
    return clone(next)
  }

  // ---- Herdr terminal projection ----

  getHerdrTerminalProjection(paneRef: string): HerdrTerminalProjection {
    this.requireHerdr()
    const seed = HERDR_PROJECTIONS[paneRef]
    return {
      schema: 'assistant.herdr_terminal_projection.v1',
      pane_ref: paneRef,
      workspace_ref: 'ws_personal_assistant',
      state: seed ? 'projected' : 'unknown',
      resume_capability: seed ? 'available' : 'unknown',
      lines: seed?.lines ?? [],
      cursor_line: seed ? seed.lines.length - 1 : 0,
      ...(seed?.note ? { note: seed.note } : { note: '控制面没有为这个 pane 提供屏幕投影。' }),
    }
  }

  sendHerdrKey(paneRef: string, key: HerdrKey): HerdrKeyResult {
    this.requireHerdr()
    this.assertWritable('Sending a key to a pane')
    const revision = (this.projectionRevision.get(paneRef) ?? 0) + 1
    this.projectionRevision.set(paneRef, revision)
    this.keyLog.push({ pane_ref: paneRef, key, at: this.now() })
    return { pane_ref: paneRef, accepted: true, projection_revision: revision }
  }

  sentKeys(): { pane_ref: string; key: HerdrKey; at: string }[] {
    return clone(this.keyLog)
  }
}
