import type { AgentRuntimeId } from '@pa/contracts'

export type PlaybookWorkspaceMode = 'worktree' | 'sandbox' | 'inherit'

export type GoalStatus = 'active' | 'blocked' | 'unknown' | 'done'

export interface CompletionEvidence {
  testsPassed: boolean
  typecheckPassed: boolean
  lintPassed: boolean
  artifactPath: string | null
  verifier: string | null
  verifiedAt: string | null
  verified: boolean
}

export interface GoalItem {
  id: string
  title: string
  owner: string
  status: GoalStatus
  progressPct: number
  updatedAt: string
  reconcileReason?: string
  evidence: CompletionEvidence
}

export type PlanNodeStatus = 'pending' | 'working' | 'done' | 'blocked' | 'unknown'

export interface PlanDagNode {
  id: string
  title: string
  status: PlanNodeStatus
  dependsOn: string[]
  runtime: AgentRuntimeId
  owner: string
  durationMs: number | null
  detail: string
  reconcileHint?: string
}

export interface PlanDagSpec {
  id: string
  goalId: string
  title: string
  nodes: PlanDagNode[]
}

export type PlaybookCategory =
  | 'code-review'
  | 'debugging'
  | 'release'
  | 'security'
  | 'docs'
  | 'qa'
  | 'maintenance'
  | 'incident'

export interface PlaybookParameter {
  key: string
  label: string
  defaultValue: string
  placeholder: string
  required: boolean
}

export interface PlaybookDefinition {
  id: string
  name: string
  category: PlaybookCategory
  description: string
  defaultRuntime: AgentRuntimeId
  defaultWorkspaceMode: PlaybookWorkspaceMode
  estimatedMinutes: number
  steps: string[]
  parameters: PlaybookParameter[]
}

export interface CronPreset {
  id: string
  label: string
  expression: string
  summaryZh: string
  summaryEn: string
}

export interface ApprovalPolicyRule {
  id: string
  title: string
  description: string
  enabled: boolean
  effect: 'allow' | 'owner_confirm' | 'block'
  scope: string
}

export interface EvidenceArtifactItem {
  name: string
  kind: 'screenshot' | 'trace' | 'report' | 'diff'
  sizeBytes: number
  sha256: string
}

export interface EvidencePack {
  runId: string
  goalTitle: string
  dirPath: string
  createdAt: string
  dlpRedacted: boolean
  redactedCount: number
  summaryJson: string
  commandTxt: string
  stdoutLog: string
  stderrLog: string
  artifacts: EvidenceArtifactItem[]
}

export interface RunStepSnapshot {
  stepId: string
  label: string
  status: 'done' | 'failed' | 'blocked' | 'unknown'
  durationMs: number
  tokens: number
}

export interface RunComparisonRecord {
  runId: string
  label: string
  runtime: AgentRuntimeId
  createdAt: string
  totalDurationMs: number
  totalTokens: number
  steps: RunStepSnapshot[]
}

export interface WebhookDeliveryLog {
  id: string
  timestamp: string
  statusCode: number
  latencyMs: number
  matchedPlaybook: string
  outcome: 'dispatched' | 'filtered' | 'blocked'
}

export interface WebhookTriggerRecord {
  id: string
  name: string
  eventType: string
  endpoint: string
  enabled: boolean
  targetPlaybookId: string
  payloadSchema: string
  samplePayload: string
  deliveries: WebhookDeliveryLog[]
}

export type MemoryNamespace = 'decisions' | 'conventions' | 'incidents' | 'preferences'

export interface MemoryEntry {
  id: string
  namespace: MemoryNamespace
  title: string
  summary: string
  citations: string[]
  confidence: number
  updatedAt: string
}

export interface PromptTemplate {
  id: string
  title: string
  category: string
  description: string
  body: string
}

export interface SlashCommandEntry {
  command: '/plan' | '/goal' | '/btw' | '/compact' | '/review' | '/verify'
  args: string
  capabilityScope: string
  summary: string
  example: string
}

export function isPlaybookMockMode(mockMode?: boolean, queryOverride?: string): boolean {
  if (typeof mockMode === 'boolean') return mockMode
  const search =
    queryOverride ?? (typeof window !== 'undefined' ? window.location.search : '')
  if (!search) return false
  return new URLSearchParams(search).get('mode') === 'mock'
}

export const MOCK_GOALS: GoalItem[] = [
  {
    id: 'goal-v2-release',
    title: '完成 Workflow Playbook v2 前端工作台交付',
    owner: 'codex-lane-2',
    status: 'active',
    progressPct: 80,
    updatedAt: '2026-12-11T14:30:00Z',
    evidence: {
      testsPassed: true,
      typecheckPassed: true,
      lintPassed: false,
      artifactPath: null,
      verifier: null,
      verifiedAt: null,
      verified: false,
    },
  },
  {
    id: 'goal-dlp-gate',
    title: '集成证据包自动脱敏与 Fail-Closed 门禁校验',
    owner: 'claude-reviewer',
    status: 'done',
    progressPct: 100,
    updatedAt: '2026-12-11T12:15:00Z',
    evidence: {
      testsPassed: true,
      typecheckPassed: true,
      lintPassed: true,
      artifactPath: 'temp/integration-test-runs/run-20261211-dlp/summary.json',
      verifier: 'ci-gate-bot',
      verifiedAt: '2026-12-11T12:14:22Z',
      verified: true,
    },
  },
  {
    id: 'goal-node-tunnel',
    title: 'lares-node 远端隧道状态核验',
    owner: 'agy-coordinator',
    status: 'unknown',
    progressPct: 55,
    updatedAt: '2026-12-11T11:40:00Z',
    reconcileReason: '控制面心跳超时，节点状态未知（禁止自动重试副作用）',
    evidence: {
      testsPassed: false,
      typecheckPassed: true,
      lintPassed: true,
      artifactPath: null,
      verifier: null,
      verifiedAt: null,
      verified: false,
    },
  },
  {
    id: 'goal-worktree-isolation',
    title: '多泳道 Git Worktree 文件租约隔离',
    owner: 'kimi-worker',
    status: 'blocked',
    progressPct: 65,
    updatedAt: '2026-12-11T10:05:00Z',
    evidence: {
      testsPassed: true,
      typecheckPassed: false,
      lintPassed: true,
      artifactPath: null,
      verifier: null,
      verifiedAt: null,
      verified: false,
    },
  },
]

export const MOCK_PLAN_DAG: PlanDagSpec = {
  id: 'plan-playbook-v2',
  goalId: 'goal-v2-release',
  title: 'Playbook Studio v2 多阶段执行 DAG',
  nodes: [
    {
      id: 'node-spec',
      title: '读取契约与租约边界',
      status: 'done',
      dependsOn: [],
      runtime: 'agy',
      owner: 'architect',
      durationMs: 1840,
      detail: '确认仅写入 apps/web/src/features/playbooks/ 与 playbooks.test.tsx。',
    },
    {
      id: 'node-ui',
      title: '实现 13 个工作台组件',
      status: 'working',
      dependsOn: ['node-spec'],
      runtime: 'codex',
      owner: 'lane-2-worker',
      durationMs: 14200,
      detail: '使用 Tailwind v4 语义令牌与纯 SVG 构建交互视图。',
    },
    {
      id: 'node-gate-css',
      title: 'UI 选择器与零硬编码门禁',
      status: 'pending',
      dependsOn: ['node-ui'],
      runtime: 'pi',
      owner: 'gate-runner',
      durationMs: null,
      detail: '运行 node scripts/check-ui-selectors.mjs 验证 0 违规。',
    },
    {
      id: 'node-tsc',
      title: 'TypeScript 严格类型检查',
      status: 'pending',
      dependsOn: ['node-ui'],
      runtime: 'pi',
      owner: 'gate-runner',
      durationMs: null,
      detail: '运行 bunx tsc --noEmit -p apps/web/tsconfig.json。',
    },
    {
      id: 'node-reconcile',
      title: '远端节点产物对账',
      status: 'unknown',
      dependsOn: ['node-spec'],
      runtime: 'kimi',
      owner: 'node-monitor',
      durationMs: null,
      detail: '等待控制面与 lares-node 心跳对齐。',
      reconcileHint: '状态未知时仅允许显式对账，禁止自动重试。',
    },
    {
      id: 'node-evidence',
      title: '生成脱敏集成证据包',
      status: 'blocked',
      dependsOn: ['node-gate-css', 'node-tsc', 'node-reconcile'],
      runtime: 'claude_code',
      owner: 'qa-verifier',
      durationMs: null,
      detail: '依赖前序门禁与对账完成后写入 temp/integration-test-runs/。',
    },
  ],
}

export const MOCK_PLAYBOOKS: PlaybookDefinition[] = [
  {
    id: 'pb-pr-review',
    name: 'PR Review',
    category: 'code-review',
    description: '对拉取请求执行 diff 审阅、不变量检查、类型门禁与风险摘要生成。',
    defaultRuntime: 'claude_code',
    defaultWorkspaceMode: 'worktree',
    estimatedMinutes: 6,
    steps: ['拉取 PR Diff', '校验模块边界', '运行单测与类型检查', '输出结构化评审意见'],
    parameters: [
      { key: 'pr_ref', label: 'PR 编号或分支', defaultValue: 'PR-412', placeholder: 'PR-412', required: true },
      { key: 'focus_scope', label: '重点检查域', defaultValue: 'apps/web/src/features/playbooks', placeholder: 'src/', required: false },
    ],
  },
  {
    id: 'pb-bug-triage',
    name: 'Bug Triage',
    category: 'debugging',
    description: '复现故障堆栈、定位最小失败用例并分派修复任务或对账诊断。',
    defaultRuntime: 'codex',
    defaultWorkspaceMode: 'sandbox',
    estimatedMinutes: 8,
    steps: ['收集失败日志', '构建最小复现', '定位根因模块', '生成修复建议'],
    parameters: [
      { key: 'issue_id', label: 'Issue ID', defaultValue: 'BUG-1094', placeholder: 'BUG-1094', required: true },
      { key: 'log_path', label: '日志路径', defaultValue: 'temp/integration-test-runs/latest/stderr.log', placeholder: 'logs/err.log', required: false },
    ],
  },
  {
    id: 'pb-release-cut',
    name: 'Release Cut',
    category: 'release',
    description: '执行发布前全量门禁、生成变更日志并打包可验证的发行产物。',
    defaultRuntime: 'agy',
    defaultWorkspaceMode: 'worktree',
    estimatedMinutes: 12,
    steps: ['冻结发布分支', '运行全量 verify', '生成 Release Notes', '归档签名证据'],
    parameters: [
      { key: 'version_tag', label: '目标版本号', defaultValue: 'v2.4.0-rc.1', placeholder: 'v2.4.0', required: true },
      { key: 'channel', label: '发布通道', defaultValue: 'staging', placeholder: 'staging | prod', required: true },
    ],
  },
  {
    id: 'pb-security-audit',
    name: 'Security Audit',
    category: 'security',
    description: '扫描硬编码凭据、越权路径、DLP 脱敏规则与依赖安全公告。',
    defaultRuntime: 'claude_code',
    defaultWorkspaceMode: 'sandbox',
    estimatedMinutes: 10,
    steps: ['静态密钥扫描', '校验路径沙箱', '检查 DLP 脱敏覆盖', '输出安全审计报告'],
    parameters: [
      { key: 'target_dir', label: '扫描目录', defaultValue: 'apps/web/src', placeholder: 'apps/web', required: true },
    ],
  },
  {
    id: 'pb-docs-sync',
    name: 'Docs Sync',
    category: 'docs',
    description: '同步最新 CLI 契约、API Schema 与工作台使用说明至仓库文档。',
    defaultRuntime: 'gemini',
    defaultWorkspaceMode: 'inherit',
    estimatedMinutes: 5,
    steps: ['比对契约变更', '更新文档章节', '校验内部链接', '提交文档同步 PR'],
    parameters: [
      { key: 'doc_scope', label: '文档范围', defaultValue: 'docs/playbooks.md', placeholder: 'docs/', required: true },
    ],
  },
  {
    id: 'pb-visual-qa',
    name: 'Visual QA',
    category: 'qa',
    description: '检查暗色/亮色语义令牌、无障碍对比度及 UI 选择器门禁合规性。',
    defaultRuntime: 'kimi',
    defaultWorkspaceMode: 'worktree',
    estimatedMinutes: 7,
    steps: ['运行 check-ui-selectors', '检查语义令牌覆盖', '截图回归对比', '生成视觉 QA 报告'],
    parameters: [
      { key: 'route_url', label: '目标路由', defaultValue: '/studio/playbooks?mode=mock', placeholder: '/studio', required: true },
    ],
  },
  {
    id: 'pb-dependency-upgrade',
    name: 'Dependency Upgrade',
    category: 'maintenance',
    description: '安全评估锁定依赖小版本升级，验证构建与单测零回归。',
    defaultRuntime: 'pi',
    defaultWorkspaceMode: 'worktree',
    estimatedMinutes: 9,
    steps: ['检查过时依赖', '更新 lockfile', '运行 typecheck 与单测', '输出升级差异报告'],
    parameters: [
      { key: 'package_name', label: '目标包名', defaultValue: 'lucide-react', placeholder: 'package-name', required: true },
    ],
  },
  {
    id: 'pb-incident-postmortem',
    name: 'Incident Postmortem',
    category: 'incident',
    description: '汇总故障时间线、影响面与根因，并沉淀预防性回归检查清单。',
    defaultRuntime: 'ollama',
    defaultWorkspaceMode: 'inherit',
    estimatedMinutes: 6,
    steps: ['聚合时间线事件', '分析根因与触发条件', '制定防复发措施', '写入长期记忆库'],
    parameters: [
      { key: 'incident_id', label: '事件编号', defaultValue: 'INC-2026-089', placeholder: 'INC-...', required: true },
    ],
  },
]

export const CRON_PRESETS: CronPreset[] = [
  {
    id: 'every-15m',
    label: 'Every 15m',
    expression: '*/15 * * * *',
    summaryZh: '每 15 分钟执行一次',
    summaryEn: 'Every 15 minutes',
  },
  {
    id: 'hourly',
    label: 'Hourly',
    expression: '0 * * * *',
    summaryZh: '每小时整点执行',
    summaryEn: 'At minute 0 of every hour',
  },
  {
    id: 'daily-0900',
    label: 'Daily 09:00',
    expression: '0 9 * * *',
    summaryZh: '每天 09:00 执行',
    summaryEn: 'Daily at 09:00',
  },
  {
    id: 'weekly-mon',
    label: 'Weekly Mon',
    expression: '0 9 * * 1',
    summaryZh: '每周一 09:00 执行',
    summaryEn: 'Every Monday at 09:00',
  },
]

export const MOCK_POLICY_RULES: ApprovalPolicyRule[] = [
  {
    id: 'auto_allow_read',
    title: 'Auto-allow Read',
    description: '工作区内只读文件读取、git status 与日志查看自动放行。',
    enabled: true,
    effect: 'allow',
    scope: 'workspace:read',
  },
  {
    id: 'owner_confirm_destructive',
    title: 'Owner-confirm Destructive',
    description: '删除分支、force push、生产发布等破坏性操作必须由主人显式确认。',
    enabled: true,
    effect: 'owner_confirm',
    scope: 'vcs:destructive',
  },
  {
    id: 'block_outside_worktree',
    title: 'Block Outside Worktree',
    description: '拦截越出当前 Git Worktree 租约边界的写入或敏感系统路径访问。',
    enabled: true,
    effect: 'block',
    scope: 'fs:boundary',
  },
]

export const MOCK_EVIDENCE_PACKS: EvidencePack[] = [
  {
    runId: 'run-20261211-playbook-v2',
    goalTitle: '完成 Workflow Playbook v2 前端工作台交付',
    dirPath: 'temp/integration-test-runs/run-20261211-playbook-v2/',
    createdAt: '2026-12-11T14:28:10Z',
    dlpRedacted: true,
    redactedCount: 3,
    summaryJson: JSON.stringify(
      {
        run_id: 'run-20261211-playbook-v2',
        status: 'passed',
        checks: {
          ui_selectors: '0 violations',
          tsc_no_emit: '0 errors',
          unit_tests: '18 passed, 0 failed',
        },
        dlp_redacted: true,
        redacted_fields: ['LARES_API_TOKEN', 'SSH_AUTH_SOCK', 'OWNER_EMAIL'],
      },
      null,
      2,
    ),
    commandTxt: 'bun test apps/web/src/__tests__/playbooks.test.tsx && node scripts/check-ui-selectors.mjs',
    stdoutLog: [
      '[14:28:01] Running UI style & token gate...',
      '[14:28:02] UI style & token gate passed (0 naked selectors, 0 hardcoded hex colors).',
      '[14:28:05] bun test v1.3.0',
      '[14:28:09] 18 pass, 0 fail across 1 file',
      '[14:28:10] DLP sanitizer: redacted 3 sensitive tokens before archival.',
    ].join('\n'),
    stderrLog: '(empty — 0 warnings, 0 errors)',
    artifacts: [
      {
        name: 'summary.json',
        kind: 'report',
        sizeBytes: 1420,
        sha256: 'e3b0c44298fc1c149afbf4c8996fb924',
      },
      {
        name: 'playbooks-workspace-dark.png',
        kind: 'screenshot',
        sizeBytes: 184320,
        sha256: '8f434346648f6b96df89dda901c5176b',
      },
      {
        name: 'dag-execution-trace.json',
        kind: 'trace',
        sizeBytes: 9840,
        sha256: '2c26b46b68ffc68ff99b453c1d304134',
      },
    ],
  },
  {
    runId: 'run-20261211-dlp',
    goalTitle: '集成证据包自动脱敏与 Fail-Closed 门禁校验',
    dirPath: 'temp/integration-test-runs/run-20261211-dlp/',
    createdAt: '2026-12-11T12:14:22Z',
    dlpRedacted: true,
    redactedCount: 5,
    summaryJson: JSON.stringify(
      {
        run_id: 'run-20261211-dlp',
        status: 'passed',
        dlp_redacted: true,
        redacted_count: 5,
      },
      null,
      2,
    ),
    commandTxt: 'bun run verify --scope dlp-evidence',
    stdoutLog: '[12:14:20] DLP verification suite passed (5/5 patterns masked).',
    stderrLog: '(empty)',
    artifacts: [
      {
        name: 'dlp-audit.diff',
        kind: 'diff',
        sizeBytes: 3120,
        sha256: '4b227777d4dd1fc61c6f884f48641d02',
      },
    ],
  },
]

export const MOCK_RUN_COMPARISONS: RunComparisonRecord[] = [
  {
    runId: 'run-20261211-baseline',
    label: 'Run A · Baseline (PR-408)',
    runtime: 'codex',
    createdAt: '2026-12-11T09:10:00Z',
    totalDurationMs: 24800,
    totalTokens: 18400,
    steps: [
      { stepId: 's1', label: '契约与租约检查', status: 'done', durationMs: 2100, tokens: 1800 },
      { stepId: 's2', label: '组件生成与样式令牌', status: 'done', durationMs: 14200, tokens: 11400 },
      { stepId: 's3', label: 'TypeScript 编译校验', status: 'failed', durationMs: 5300, tokens: 3200 },
      { stepId: 's4', label: '集成证据归档', status: 'blocked', durationMs: 3200, tokens: 2000 },
    ],
  },
  {
    runId: 'run-20261211-candidate',
    label: 'Run B · Candidate (PR-412)',
    runtime: 'agy',
    createdAt: '2026-12-11T14:28:10Z',
    totalDurationMs: 19350,
    totalTokens: 15100,
    steps: [
      { stepId: 's1', label: '契约与租约检查', status: 'done', durationMs: 1840, tokens: 1500 },
      { stepId: 's2', label: '组件生成与样式令牌', status: 'done', durationMs: 11200, tokens: 9200 },
      { stepId: 's3', label: 'TypeScript 编译校验', status: 'done', durationMs: 4110, tokens: 2800 },
      { stepId: 's4', label: '集成证据归档', status: 'done', durationMs: 2200, tokens: 1600 },
    ],
  },
]

export const MOCK_WEBHOOK_TRIGGERS: WebhookTriggerRecord[] = [
  {
    id: 'wh-pr-opened',
    name: 'GitHub PR Opened',
    eventType: 'github.pull_request.opened',
    endpoint: 'http://127.0.0.1:8787/hooks/github-pr',
    enabled: true,
    targetPlaybookId: 'pb-pr-review',
    payloadSchema: JSON.stringify(
      {
        type: 'object',
        required: ['repository', 'pr_number', 'head_sha'],
        properties: {
          repository: { type: 'string' },
          pr_number: { type: 'integer' },
          head_sha: { type: 'string' },
        },
      },
      null,
      2,
    ),
    samplePayload: JSON.stringify(
      {
        repository: 'yeisme/lares',
        pr_number: 412,
        head_sha: 'a91f3c2d',
      },
      null,
      2,
    ),
    deliveries: [
      {
        id: 'del-101',
        timestamp: '2026-12-11T14:12:00Z',
        statusCode: 202,
        latencyMs: 38,
        matchedPlaybook: 'PR Review',
        outcome: 'dispatched',
      },
    ],
  },
  {
    id: 'wh-ci-failed',
    name: 'CI Gate Failure',
    eventType: 'ci.check_suite.failed',
    endpoint: 'http://127.0.0.1:8787/hooks/ci-failure',
    enabled: true,
    targetPlaybookId: 'pb-bug-triage',
    payloadSchema: JSON.stringify(
      {
        type: 'object',
        required: ['workflow', 'run_id', 'branch'],
        properties: {
          workflow: { type: 'string' },
          run_id: { type: 'string' },
          branch: { type: 'string' },
        },
      },
      null,
      2,
    ),
    samplePayload: JSON.stringify(
      {
        workflow: 'web-verify',
        run_id: 'run-9918',
        branch: 'feat/workflow-playbook-v2',
      },
      null,
      2,
    ),
    deliveries: [
      {
        id: 'del-102',
        timestamp: '2026-12-11T11:45:00Z',
        statusCode: 202,
        latencyMs: 44,
        matchedPlaybook: 'Bug Triage',
        outcome: 'dispatched',
      },
    ],
  },
]

export const MOCK_MEMORY_ENTRIES: MemoryEntry[] = [
  {
    id: 'mem-1',
    namespace: 'decisions',
    title: 'Web 端禁止硬编码 Hex 与裸 CSS 选择器',
    summary: '所有样式必须使用 Tailwind v4 语义令牌并通过 scripts/check-ui-selectors.mjs 门禁。',
    citations: ['AGENTS.md', 'scripts/check-ui-selectors.mjs'],
    confidence: 0.99,
    updatedAt: '2026-12-11T09:00:00Z',
  },
  {
    id: 'mem-2',
    namespace: 'conventions',
    title: '状态未知只对账、禁止盲目重试',
    summary: '当节点或目标处于 unknown 状态时，UI 仅暴露 Reconcile（对账）操作，避免重复副作用。',
    citations: ['AGENTS.md', 'UnknownState.tsx'],
    confidence: 0.97,
    updatedAt: '2026-12-11T10:30:00Z',
  },
  {
    id: 'mem-3',
    namespace: 'incidents',
    title: 'jsdom 受控输入框需同时触发 input 与 change',
    summary: '单元测试模拟用户输入时应同时派发 fireEvent.input 和 fireEvent.change 以确保 React 19 状态同步。',
    citations: ['orchestration.test.tsx'],
    confidence: 0.94,
    updatedAt: '2026-12-10T18:20:00Z',
  },
  {
    id: 'mem-4',
    namespace: 'preferences',
    title: '数值对比列统一使用 tabular-nums 对齐',
    summary: '耗时、Token 增量、百分比与时间戳在对比表格中需启用 tabular-nums 保证纵列对齐。',
    citations: ['ui-spec-frontend-workflow'],
    confidence: 0.92,
    updatedAt: '2026-12-10T16:10:00Z',
  },
]

export const MOCK_PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'tpl-pr-review',
    title: 'Playbook PR 深度审阅模板',
    category: 'code-review',
    description: '提取目标分支、文件租约与验证命令，生成严格对齐不变量的审阅提示词。',
    body: [
      '请审阅分支 {{branch_name}} 上的变更（关联目标：{{goal_id}}）。',
      '1. 确认所有改动均限制在 {{file_lease}} 租约目录内；',
      '2. 验证已通过 {{verify_command}} 且输出 0 错误；',
      '3. 汇报潜在回归风险与缺失的 CompletionEvidence。',
    ].join('\n'),
  },
  {
    id: 'tpl-incident-triage',
    title: '故障对账与根因定位模板',
    category: 'incident',
    description: '用于 unknown 状态对账或 CI 失败后的结构化排查指令。',
    body: [
      '针对异常运行 {{run_id}}（节点：{{node_name}}）执行只读对账：',
      '- 读取 {{log_path}} 中的最后 100 行上下文；',
      '- 严禁自动重试写操作，仅输出当前真实状态与建议下一步。',
    ].join('\n'),
  },
]

export const SLASH_COMMANDS: SlashCommandEntry[] = [
  {
    command: '/plan',
    args: '[goal_summary]',
    capabilityScope: 'planning:read-only',
    summary: '进入结构化规划模式，拆分依赖 DAG 与文件租约边界。',
    example: '/plan 拆分 Playbook v2 的 13 个前端组件并明确测试计划',
  },
  {
    command: '/goal',
    args: '<goal_title> [--evidence-required]',
    capabilityScope: 'goal:lifecycle',
    summary: '注册长程目标并绑定 CompletionEvidence 验收门禁。',
    example: '/goal 完成 Playbook Studio v2 交付 --evidence-required',
  },
  {
    command: '/btw',
    args: '<side_question>',
    capabilityScope: 'ephemeral:side-channel',
    summary: '发起不污染主上下文的临时旁路问答（全运行时通用）。',
    example: '/btw check-ui-selectors.mjs 允许哪些语义令牌？',
  },
  {
    command: '/compact',
    args: '[focus_topic]',
    capabilityScope: 'context:memory',
    summary: '压缩当前对话上下文并保留关键决策与未完成检查项。',
    example: '/compact 保留 Lane 2 组件清单与门禁结果',
  },
  {
    command: '/review',
    args: '[pr_or_diff_ref]',
    capabilityScope: 'vcs:read-only',
    summary: '以高级审阅者视角检查 diff、不变量合规性与测试覆盖度。',
    example: '/review HEAD~1..HEAD',
  },
  {
    command: '/verify',
    args: '[suite_name]',
    capabilityScope: 'qa:gate',
    summary: '运行 UI 门禁、TypeScript 校验与单元测试并归档证据包。',
    example: '/verify playbooks',
  },
]
