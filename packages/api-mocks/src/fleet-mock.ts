import {
  FLEET_PRIORITY,
  countThreads,
  heatOfSample,
  normalizeArtifact,
  normalizeFleetEvent,
  normalizeOverview,
  normalizeTodo,
  quotaAttentionItems,
  type ArtifactItem,
  type FleetEvent,
  type FleetForward,
  type FleetListeningPort,
  type FleetMachine,
  type FleetOverview,
  type FleetPlacement,
  type FleetQuota,
  type FleetSample,
  type FleetTelemetry,
  type FleetThread,
  type FleetTranscriptItem,
  type FleetTranscriptSnapshot,
  type ForwardExposure,
  type ForwardProtocol,
  type ForwardTicket,
  type MachineKind,
  type RemoteFsEntry,
  type RemoteFsFile,
  type RemoteFsRoot,
  type RemoteGitDiff,
  type ThreadStatus,
  type TodoItem,
} from '@pa/contracts'
import {
  FleetApiError,
  utf8ToBase64,
  type DispatchInput,
  type FleetProbe,
  type FleetSubscriber,
  type FleetTransport,
  type TerminalHandlers,
  type TerminalOpenOptions,
  type TerminalSession,
} from '@pa/api-client/fleet-api'

/** 小而稳定的伪随机：同一个种子永远同一串数（演示数据与单测都靠它） */
export function seeded(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Seed {
  ref: string
  label: string
  kind: MachineKind
  os: string
  arch: string
  runtimes: string[]
  cpu: number
  mem: number
  ncpu: number
  state?: FleetMachine['state']
  local?: boolean
}

const R3 = ['claude', 'codex', 'pi']
const SEEDS: Seed[] = [
  { ref: 'mach_local', label: '这台机器', kind: 'laptop', os: 'darwin', arch: 'arm64', runtimes: ['claude', 'codex', 'pi', 'opencode'], cpu: 48, mem: 62, ncpu: 12, local: true },
  { ref: 'mach_cc01', label: 'cc-01', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 34, mem: 41, ncpu: 8 },
  { ref: 'mach_cc02', label: 'cc-02', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 29, mem: 38, ncpu: 8 },
  { ref: 'mach_cc03', label: 'cc-03', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 71, mem: 66, ncpu: 8 },
  { ref: 'mach_cc04', label: 'cc-04', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: ['claude', 'codex'], cpu: 22, mem: 35, ncpu: 8 },
  { ref: 'mach_cc05', label: 'cc-05', kind: 'vm', os: 'linux', arch: 'arm64', runtimes: ['claude', 'gemini'], cpu: 41, mem: 47, ncpu: 4 },
  { ref: 'mach_cc06', label: 'cc-06', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 18, mem: 30, ncpu: 8 },
  { ref: 'mach_cc07', label: 'cc-07', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 93, mem: 84, ncpu: 8 },
  { ref: 'mach_cc08', label: 'cc-08', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: ['codex', 'pi'], cpu: 27, mem: 44, ncpu: 8 },
  { ref: 'mach_cc09', label: 'cc-09', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 0, mem: 0, ncpu: 8, state: 'offline' },
  { ref: 'mach_cc10', label: 'cc-10', kind: 'vm', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 33, mem: 36, ncpu: 8 },
  { ref: 'mach_mini', label: 'Mac mini', kind: 'desktop', os: 'darwin', arch: 'arm64', runtimes: ['claude', 'codex'], cpu: 31, mem: 52, ncpu: 10 },
  { ref: 'mach_studio', label: 'Mac Studio', kind: 'desktop', os: 'darwin', arch: 'arm64', runtimes: ['claude', 'codex', 'pi'], cpu: 90, mem: 78, ncpu: 24 },
  { ref: 'mach_win', label: 'Windows 服务器', kind: 'server', os: 'windows', arch: 'amd64', runtimes: ['claude', 'codex'], cpu: 66, mem: 71, ncpu: 16 },
  { ref: 'mach_build', label: 'build-srv', kind: 'server', os: 'linux', arch: 'amd64', runtimes: ['claude', 'pi'], cpu: 37, mem: 49, ncpu: 32 },
  { ref: 'mach_ws01', label: 'ws-01', kind: 'desktop', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 25, mem: 40, ncpu: 12 },
  { ref: 'mach_ws02', label: 'ws-02', kind: 'desktop', os: 'linux', arch: 'amd64', runtimes: R3, cpu: 30, mem: 45, ncpu: 12 },
  { ref: 'mach_ws03', label: 'ws-03', kind: 'desktop', os: 'linux', arch: 'amd64', runtimes: ['claude', 'codex'], cpu: 20, mem: 33, ncpu: 8 },
  { ref: 'mach_ws04', label: 'ws-04', kind: 'desktop', os: 'linux', arch: 'amd64', runtimes: ['claude'], cpu: 14, mem: 28, ncpu: 8 },
  { ref: 'mach_ws05', label: 'ws-05', kind: 'desktop', os: 'linux', arch: 'amd64', runtimes: ['claude', 'pi'], cpu: 0, mem: 0, ncpu: 8, state: 'offline' },
]

/** [machine, runtime, 标题, 项目, 状态]；22 个在跑 + 3 个等你 + 4 个已汇报 + 若干收尾的 */
const THREADS: [string, string, string, string, ThreadStatus][] = [
  ['mach_local', 'claude', '把 Bots 侧栏接上机群线程', 'personal-assistant', 'running'],
  ['mach_local', 'codex', '审阅幕织导演台的 e2e 失败', 'muweave', 'running'],
  ['mach_cc01', 'claude', '重写分镜表的批量应用', 'scaena', 'running'],
  ['mach_cc01', 'codex', '给 auctra 补一份夹具', 'auctra', 'running'],
  ['mach_cc02', 'claude', '整理 eikona 的费用上限文档', 'eikona', 'running'],
  ['mach_cc03', 'codex', '排查 sonora 渲染排队', 'sonora', 'running'],
  ['mach_cc03', 'pi', '迁移 aigora 路由表', 'aigora', 'running'],
  ['mach_cc03', 'claude', '写 anatomia 的接入说明', 'anatomia', 'running'],
  ['mach_cc04', 'claude', '修 skillctl 的同步漏洞', 'skillctl', 'running'],
  ['mach_cc05', 'gemini', '调研可用的视频模型', 'scaena', 'running'],
  ['mach_cc06', 'codex', '把 drivebridge 的上传改成分片', 'drivebridge', 'running'],
  ['mach_cc07', 'claude', '全量回归 personal-assistant', 'personal-assistant', 'running'],
  ['mach_cc07', 'codex', '压测 Hub 的事件流', 'personal-assistant', 'running'],
  ['mach_cc07', 'pi', '生成 3D 导演台示例片场', 'muweave', 'running'],
  ['mach_cc08', 'codex', '补全 contract 测试', 'auctra', 'running'],
  ['mach_mini', 'claude', '整理资产中心的版本栈', 'muweave', 'running'],
  ['mach_studio', 'claude', '渲染一集漫剧的预览', 'scaena', 'running'],
  ['mach_studio', 'codex', '烘焙飞行轨迹', 'muweave', 'running'],
  ['mach_win', 'claude', '适配 Windows 路径分隔符', 'skillctl', 'running'],
  ['mach_build', 'pi', '构建发布包', 'drivebridge', 'running'],
  ['mach_ws01', 'claude', '审计日志的筛选改版', 'personal-assistant', 'running'],
  ['mach_ws02', 'codex', '重构任务看板拖拽', 'personal-assistant', 'running'],
  ['mach_cc02', 'claude', '等你确认：是否删除旧迁移', 'eikona', 'needs_you'],
  ['mach_cc06', 'codex', '等你确认：外部写入预览', 'drivebridge', 'needs_you'],
  ['mach_ws03', 'claude', '等你选方案：缓存策略', 'aigora', 'needs_you'],
  ['mach_cc01', 'claude', '已汇报：分镜表导入脚本', 'scaena', 'reported'],
  ['mach_cc04', 'codex', '已汇报：Go 依赖升级', 'skillctl', 'reported'],
  ['mach_mini', 'codex', '已汇报：资产标签清理', 'muweave', 'reported'],
  ['mach_ws04', 'claude', '已汇报：README 校对', 'anatomia', 'reported'],
  ['mach_cc10', 'pi', '用量报表脚本', 'personal-assistant', 'idle'],
  ['mach_ws01', 'codex', '旧分支清理', 'personal-assistant', 'settled'],
]

const PROJECT_DIR: Record<string, string> = {}
const projectCwd = (p: string) => (PROJECT_DIR[p] ??= `~/work/${p}`)

const iso = (ms: number) => new Date(ms).toISOString()
const STEPS = ['probe', 'upload', 'verify', 'start', 'done'] as const
const STEP_MSG: Record<(typeof STEPS)[number], string> = { probe: '正在确认主机指纹', upload: '正在上传节点程序', verify: '正在校验文件', start: '正在启动节点', done: '已连接' }
const ANSI_OK = '\u001b[32m'
const ANSI_DIM = '\u001b[2m'
const ANSI_CYAN = '\u001b[36m'
const ANSI_YEL = '\u001b[33m'
const ANSI_BOLD = '\u001b[1m'
const ANSI_OFF = '\u001b[0m'
const ANSI_TC_DEL = '\u001b[38;2;248;113;113;48;2;56;24;28m'
const ANSI_TC_ADD = '\u001b[38:2::74:222:128m\u001b[48;2;20;48;32m'
const ANSI_TC_WORD = '\u001b[7m'
const ANSI_TC_WORD_OFF = '\u001b[27m'
const ANSI_KITTY_PROBE = '\u001b[?2026h\u001b[>1u'
const ANSI_MUTED_256 = '\u001b[38;5;245m'
const ANSI_ACCENT_256 = '\u001b[38;5;75m'

function fingerprintOf(target: string): string {
  let h = 2166136261
  for (const c of target) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0
  const r = seeded(h)
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  return `SHA256:${Array.from({ length: 43 }, () => chars[Math.floor(r() * chars.length)]).join('')}`
}

interface Screen {
  runtime: string
  title: string
  cwd: string
  transcript: string[]
  typed: string
  seq: number
}

export interface MockFleetOptions {
  /** 测试用：不起定时器，数字不会自己动；安装 / 重启这类由动作触发的进度仍会走 */
  deterministic?: boolean
  now?: () => number
  tickMs?: number
}

export class MockFleetTransport implements FleetTransport {
  private readonly now: () => number
  private readonly rnd = seeded(20261113)
  private machineMap = new Map<string, FleetMachine>()
  private threadsBy = new Map<string, FleetThread>()
  private series = new Map<string, FleetSample[]>()
  private throughput: FleetTelemetry['throughput'] = []
  private quota_: FleetQuota
  private cursor = 0
  private log: FleetEvent[] = []
  private subs = new Set<FleetSubscriber>()
  private probes = new Map<string, FleetProbe>()
  private screens = new Map<string, Screen>()
  private transcripts = new Map<string, FleetTranscriptSnapshot>()
  private termSubs = new Map<string, Set<(f: { seq: number; text: string }) => void>>()
  private timer: ReturnType<typeof setInterval> | undefined
  private tickN = 0
  private nextId = 100

  constructor(opts: MockFleetOptions = {}) {
    this.now = opts.now ?? (() => Date.now())
    const t0 = this.now()
    for (const s of SEEDS) {
      const offline = s.state === 'offline'
      const pts: FleetSample[] = Array.from({ length: 60 }, (_, i) => {
        const wave = Math.sin((i + s.ncpu) / 5) * 7 + (this.rnd() - 0.5) * 6
        const cpu = Math.max(2, Math.min(99, s.cpu + wave + (i - 59) * 0.05))
        return {
          at: iso(t0 - (59 - i) * 60_000),
          cpu_pct: Math.round(cpu * 10) / 10,
          mem_pct: Math.round(Math.max(5, Math.min(97, s.mem + wave / 3)) * 10) / 10,
          load1: Math.round((cpu / 100) * s.ncpu * 0.9 * 100) / 100,
          ncpu: s.ncpu,
          uptime_s: 86_400 * 9 + i * 60,
        }
      })
      this.series.set(s.ref, offline ? [] : pts)
      const last = offline ? undefined : pts[pts.length - 1]
      this.machineMap.set(s.ref, {
        machine_ref: s.ref,
        label: s.label,
        hostname: s.local ? undefined : s.label.toLowerCase().replace(/\s+/g, '-'),
        kind: s.kind,
        is_local: Boolean(s.local),
        is_hub: Boolean(s.local),
        os: s.os,
        arch: s.arch,
        node_version: '0.1.0',
        executor: s.os === 'windows' ? 'native' : 'herdr',
        herdr: { available: s.os !== 'windows', ...(s.os !== 'windows' ? { version: '0.6.2' } : {}) },
        runtimes: s.runtimes,
        state: s.state ?? 'connected',
        ...(offline ? { state_reason: '最近一次心跳在 2 小时前', last_seen_at: iso(t0 - 2 * 3_600_000) } : { connected_at: iso(t0 - 86_400_000 * 3), last_seen_at: iso(t0) }),
        heat: heatOfSample(last),
        ...(last ? { last_sample: last } : {}),
        counts: { running: 0, needs_you: 0, reported: 0, total: 0 },
      } as FleetMachine)
    }
    THREADS.forEach(([machine, runtime, title, project, status], i) => {
      const ref = `thr_${String(i + 1).padStart(3, '0')}`
      const updated = t0 - (i * 97 + 20) * 1000
      const raw = status === 'running' ? 'working' : status === 'needs_you' ? 'blocked' : status === 'reported' ? 'done' : 'idle'
      this.threadsBy.set(ref, {
        thread_ref: ref,
        machine_ref: machine,
        terminal_id: `term_${ref.slice(4)}`,
        title,
        runtime,
        project,
        cwd: projectCwd(project),
        branch: i % 3 === 0 ? 'main' : `agent/${ref.slice(4)}`,
        dirty: status === 'running' ? (i * 3) % 9 : 0,
        has_transcript: runtime === 'pi' || runtime === 'codex' || runtime === 'claude',
        pty_passthrough: runtime === 'pi' || runtime === 'codex' || runtime === 'claude',
        status,
        raw_status: raw,
        priority: FLEET_PRIORITY[status],
        observability: 'connected',
        dispatched_by: i % 5 === 0 ? 'bot' : 'user',
        ...(i % 10 === 5
          ? { bot_ref: 'bot_hermes_steward', binding_source: 'dispatched' as const, bound_at: iso(t0 - (i + 3) * 600_000) }
          : i > 0 && i % 10 === 0
            ? { bot_ref: 'bot_research_lead', binding_source: 'dispatched' as const, bound_at: iso(t0 - (i + 3) * 600_000) }
            : {}),
        created_at: iso(t0 - (i + 3) * 600_000),
        updated_at: iso(updated),
      })
      this.screens.set(`term_${ref.slice(4)}`, this.freshScreen(runtime, title, projectCwd(project)))
      if (runtime === 'pi' || runtime === 'codex' || runtime === 'claude') {
        this.transcripts.set(ref, this.freshTranscript(ref, runtime, title, project, t0 - (i + 2) * 60_000))
      }
    })
    this.recount()
    const started = [1, 2, 0, 1, 3, 1, 2, 0, 2, 1, 1, 1]
    const done = [0, 1, 1, 1, 2, 2, 1, 1, 1, 2, 1, 1]
    this.throughput = started.map((s, i) => ({ bucket_start: iso(t0 - (12 - i) * 300_000), started: s, done: done[i]! }))
    this.quota_ = this.buildQuota()
    if (!opts.deterministic) this.timer = setInterval(() => this.tick(), opts.tickMs ?? 3000)
  }

  /** 释放定时器（测试与热更新用） */
  dispose() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.subs.clear()
  }

  private buildQuota(): FleetQuota {
    const w = (kind: 'burst_5h' | 'weekly' | 'daily' | 'monthly', used: number, hours: number) => ({ kind, used_pct: used, resets_at: iso(this.now() + hours * 3_600_000), source: 'measured' as const })
    const accounts: FleetQuota['accounts'] = [
      { provider: 'openai' as const, account_label: 'OpenAI 个人档', machine_ref: 'mach_local', windows: [w('weekly', 83, 60), w('burst_5h', 43, 3)] },
      { provider: 'anthropic' as const, account_label: 'Anthropic 主账号', machine_ref: 'mach_local', windows: [w('weekly', 61, 90), w('burst_5h', 22, 2)] },
      { provider: 'anthropic' as const, account_label: 'Anthropic 备用', machine_ref: 'mach_cc02', windows: [w('weekly', 91, 30), w('burst_5h', 70, 1)] },
      { provider: 'google' as const, account_label: 'Gemini', machine_ref: 'mach_cc05', windows: [w('daily', 12, 8)] },
      { provider: 'openai' as const, account_label: 'OpenAI 团队档', machine_ref: 'mach_studio', windows: [w('weekly', 35, 100), w('burst_5h', 8, 4)] },
      { provider: 'xai' as const, account_label: 'xAI', machine_ref: 'mach_win', windows: [{ kind: 'credits' as const, source: 'estimated' as const }] },
    ]
    return { accounts, attention: accounts.filter((a) => a.windows.some((x) => (x.used_pct ?? 0) >= 80)).length, items: quotaAttentionItems(accounts, this.now()) }
  }

  private freshScreen(runtime: string, title: string, cwd: string): Screen {
    return {
      runtime,
      title,
      cwd,
      transcript: [
        `${ANSI_DIM}已读取项目说明，开始处理。${ANSI_OFF}`,
        `${ANSI_OK}✔${ANSI_OFF} 定位到相关文件 · ${ANSI_ACCENT_256}apps/web/src/pages/fleet/ansi.ts${ANSI_OFF}`,
        `${ANSI_MUTED_256}┌─ diff apps/web/src/pages/fleet/ansi.ts ─────────────────────────────────────┐${ANSI_OFF}`,
        `${ANSI_TC_DEL}-10  fast: ${ANSI_TC_WORD}140${ANSI_TC_WORD_OFF},  // 慢 320=大块进场                                     ${ANSI_OFF}`,
        `${ANSI_TC_ADD}+10  fast: ${ANSI_TC_WORD}120${ANSI_TC_WORD_OFF},  // 快 120=按键反馈 · TrueColor 红绿着色保真             ${ANSI_OFF}`,
        `${ANSI_MUTED_256}└──────────────────────────────────────────────────────────────────────────────┘${ANSI_OFF}`,
        `${ANSI_YEL}●${ANSI_OFF} 正在修改并跑测试…`,
      ],
      typed: '',
      seq: 1,
    }
  }

  private freshTranscript(ref: string, runtime: string, title: string, project: string, baseMs: number): FleetTranscriptSnapshot {
    const model = runtime === 'pi' ? 'auto → coding' : runtime === 'codex' ? 'gpt-6.2-coding' : 'claude-sonnet-4'
    const items: FleetTranscriptItem[] = [
      {
        id: `${ref}_u1`,
        seq: 1,
        timestamp: iso(baseMs),
        kind: 'user',
        role: 'user',
        text: `帮我处理「${title}」，改完后给一份关键 Diff 与验证结论。`,
      },
      {
        id: `${ref}_th1`,
        seq: 2,
        timestamp: iso(baseMs + 3_000),
        kind: 'thinking',
        role: 'assistant',
        model,
        text: `先检查 ${project} 仓库里的现有实现与门禁脚本，确认不引入禁用依赖且保持零硬编码 hex，再补齐回归测试。`,
      },
      {
        id: `${ref}_tc1`,
        seq: 3,
        timestamp: iso(baseMs + 5_000),
        kind: 'tool_call',
        role: 'assistant',
        model,
        tool_name: 'bash',
        tool_call_id: `${ref}_call_bash`,
        arguments: JSON.stringify({ command: 'git status --short && bun run test:unit' }),
      },
      {
        id: `${ref}_tr1`,
        seq: 4,
        timestamp: iso(baseMs + 8_000),
        kind: 'tool_result',
        role: 'tool',
        tool_name: 'bash',
        tool_call_id: `${ref}_call_bash`,
        duration_ms: 1420,
        text: 'M apps/web/src/pages/fleet/ansi.ts\n✓ 57 tests passed (0 failed)',
      },
      {
        id: `${ref}_tc2`,
        seq: 5,
        timestamp: iso(baseMs + 10_000),
        kind: 'tool_call',
        role: 'assistant',
        model,
        tool_name: 'edit',
        tool_call_id: `${ref}_call_edit`,
        diff_path: 'apps/web/src/pages/fleet/ansi.ts',
        arguments: JSON.stringify({ path: 'apps/web/src/pages/fleet/ansi.ts', summary: 'support 256-color & TrueColor RGB + colon sub-params' }),
      },
      {
        id: `${ref}_tr2`,
        seq: 6,
        timestamp: iso(baseMs + 12_000),
        kind: 'tool_result',
        role: 'tool',
        tool_name: 'edit',
        tool_call_id: `${ref}_call_edit`,
        duration_ms: 84,
        diff_path: 'apps/web/src/pages/fleet/ansi.ts',
        text: 'Successfully updated apps/web/src/pages/fleet/ansi.ts',
        diff_text: [
          '@@ -10,4 +10,6 @@ export function applySgr(style, params) {',
          '-  // 256 色 / 真彩：吃掉参数，不映射',
          '-  fast: 140',
          '+  // 256 色与 24-bit TrueColor 按纯数值 RGB 还原（零硬编码 hex）',
          '+  fast: 120',
        ].join('\n'),
      },
      {
        id: `${ref}_a1`,
        seq: 7,
        timestamp: iso(baseMs + 16_000),
        kind: 'assistant',
        role: 'assistant',
        model,
        duration_ms: 2180,
        usage: { input_tokens: 18420, output_tokens: 462, total_tokens: 18882 },
        text: [
          `已完成 **${title}** 的核心改造：`,
          '',
          '- 补齐 **256 色 / 24-bit TrueColor** 前景与背景渲染，兼容 `38:2::r:g:b` 冒号子参数与 Kitty 私有前缀',
          '- 修复 SGR 7 反显白块，词级 Diff 保留柔和语义高亮',
          '- 终端画布默认按原始列宽不硬折断，点击画布即可直连键盘输入',
          '',
          '```ts',
          'const spans = parseAnsi("\\x1b[38:2::74:222:128m+10 fast: 120\\x1b[0m")',
          '```',
        ].join('\n'),
      },
    ]
    return { runtime, session_id: `sess_${ref}`, model, items, cursor: 4096 }
  }

  private frameOf(sc: Screen): string {
    const head = `${ANSI_KITTY_PROBE}${ANSI_BOLD}${ANSI_CYAN}${sc.runtime}${ANSI_OFF} ${ANSI_DIM}· ${sc.cwd}${ANSI_OFF}`
    const statusBar = `${ANSI_MUTED_256}\uf07b ${sc.cwd.split('/').pop() ?? 'lares'} │ \ue725 develop *9 │ \uf0e7 ${sc.runtime} · direct keyboard ready${ANSI_OFF}`
    return [
      '\u001b[2J\u001b[H' + head,
      `${ANSI_BOLD}${sc.title}${ANSI_OFF}`,
      '',
      ...sc.transcript.slice(-14),
      '',
      `${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`,
      `${ANSI_MUTED_256}──────────────────────────────────────────────────────────────────────────────${ANSI_OFF}`,
      statusBar,
    ].join('\r\n')
  }

  private recount() {
    const by = new Map<string, FleetThread[]>()
    for (const t of this.threadsBy.values()) by.set(t.machine_ref, [...(by.get(t.machine_ref) ?? []), t])
    for (const m of this.machineMap.values()) m.counts = countThreads(by.get(m.machine_ref) ?? [])
  }

  private emit(e: Omit<FleetEvent, 'cursor' | 'at'>) {
    const ev = normalizeFleetEvent({ ...e, cursor: ++this.cursor, at: iso(this.now()) })
    if (!ev) return
    this.log.push(ev)
    if (this.log.length > 300) this.log.shift()
    for (const s of this.subs) s.onEvent(ev)
  }

  private publishMachine(m: FleetMachine) {
    this.recount()
    this.emit({ type: 'machine.updated', machine: structuredClone(m) })
  }
  private publishThread(t: FleetThread) {
    this.recount()
    this.emit({ type: 'thread.updated', thread: structuredClone(t) })
    const m = this.machineMap.get(t.machine_ref)
    if (m) this.emit({ type: 'machine.updated', machine: structuredClone(m) })
  }

  /** 每 tickMs：连着的机器随机游走一步并推 sample；偶尔推进一个线程的状态 */
  tick() {
    this.tickN++
    const t = this.now()
    for (const m of this.machineMap.values()) {
      if (m.state !== 'connected' || !m.last_sample) continue
      const prev = m.last_sample
      const cpu = Math.max(2, Math.min(99, prev.cpu_pct + (this.rnd() - 0.5) * 8))
      const sample: FleetSample = {
        ...prev,
        at: iso(t),
        cpu_pct: Math.round(cpu * 10) / 10,
        mem_pct: Math.round(Math.max(5, Math.min(97, prev.mem_pct + (this.rnd() - 0.5) * 2)) * 10) / 10,
        load1: Math.round((cpu / 100) * prev.ncpu * 0.9 * 100) / 100,
        uptime_s: prev.uptime_s + 3,
      }
      m.last_sample = sample
      const pts = this.series.get(m.machine_ref) ?? []
      pts.push(sample)
      if (pts.length > 60) pts.shift()
      this.series.set(m.machine_ref, pts)
      const heat = heatOfSample(sample)
      this.emit({ type: 'sample', machine_ref: m.machine_ref, sample })
      if (heat !== m.heat) {
        m.heat = heat
        this.publishMachine(m)
      }
    }
    if (this.tickN % 4 === 0) {
      const running = [...this.threadsBy.values()].filter((x) => x.status === 'running')
      const pick = running[Math.floor(this.rnd() * running.length)]
      if (pick) {
        pick.status = this.rnd() < 0.3 ? 'needs_you' : 'reported'
        pick.raw_status = pick.status === 'needs_you' ? 'blocked' : 'done'
        pick.priority = FLEET_PRIORITY[pick.status]
        pick.updated_at = iso(t)
        this.publishThread(pick)
        const last = this.throughput[this.throughput.length - 1]
        if (last) last.done += 1
      }
    }
  }

  private snapshot(): FleetOverview {
    this.recount()
    const machines = [...this.machineMap.values()]
    const threads = [...this.threadsBy.values()]
    const mine = countThreads(threads)
    return normalizeOverview({
      hub: { machine_ref: 'mach_local', label: '这台机器', version: '0.1.0' },
      counts: { running: mine.running, needs_you: mine.needs_you, reported: mine.reported, machines: machines.length, machines_connected: machines.filter((m) => m.state === 'connected').length },
      machines,
      threads,
      quota_attention: this.quota_.attention,
      sampled_at: iso(this.now()),
      cursor: this.cursor,
    })
  }

  private machine(ref: string): FleetMachine {
    const m = this.machineMap.get(ref)
    if (!m) throw new FleetApiError(404, 'not_found', '没有这台机器。')
    return m
  }
  private thread(ref: string): FleetThread {
    const t = this.threadsBy.get(ref)
    if (!t) throw new FleetApiError(404, 'not_found', '没有这个线程。')
    return t
  }

  async overview() {
    return this.snapshot()
  }
  async machines() {
    return this.snapshot().machines
  }

  async probe(input: { ssh_target: string; label?: string }): Promise<FleetProbe> {
    const target = input.ssh_target.trim()
    if (!target) throw new FleetApiError(400, 'invalid_argument', '请填写 SSH 地址。')
    if (/unreachable|offline/i.test(target)) throw new FleetApiError(502, 'ssh_unreachable', '连不上这台机器的 SSH 端口。')
    const p: FleetProbe = { probe_ref: `probe_${++this.nextId}`, ssh_target: target, host_key_fingerprint: fingerprintOf(target), host_key_type: 'ssh-ed25519' }
    this.probes.set(p.probe_ref, p)
    return p
  }

  async addMachine(input: { probe_ref: string; confirm_fingerprint: string; label?: string }): Promise<FleetMachine> {
    const p = this.probes.get(input.probe_ref)
    if (!p) throw new FleetApiError(404, 'not_found', '指纹确认已过期，请重新探测。')
    if (p.host_key_fingerprint !== input.confirm_fingerprint) throw new FleetApiError(409, 'fingerprint_mismatch', '指纹和探测到的不一致。')
    const ref = `mach_new${++this.nextId}`
    const label = input.label?.trim() || p.ssh_target.split('@').pop()!.split(':')[0]!
    const m: FleetMachine = {
      machine_ref: ref,
      label,
      kind: 'server',
      is_local: false,
      is_hub: false,
      ssh_target: p.ssh_target,
      host_key_fingerprint: p.host_key_fingerprint,
      executor: 'native',
      runtimes: [],
      state: 'installing',
      install: { step: 'probe', message: STEP_MSG.probe },
      heat: 'cool',
      counts: { running: 0, needs_you: 0, reported: 0, total: 0 },
    }
    this.machineMap.set(ref, m)
    this.publishMachine(m)
    let i = 0
    const advance = () => {
      i++
      const cur = this.machineMap.get(ref)
      if (!cur) return
      const step = STEPS[Math.min(i, STEPS.length - 1)]!
      if (step === 'done') {
        const sample: FleetSample = { at: iso(this.now()), cpu_pct: 12, mem_pct: 30, load1: 0.4, ncpu: 4, uptime_s: 3600 }
        Object.assign(cur, { state: 'connected', install: { step: 'done', message: STEP_MSG.done }, os: 'linux', arch: 'amd64', node_version: '0.1.0', runtimes: ['claude', 'codex'], last_sample: sample, connected_at: iso(this.now()), last_seen_at: iso(this.now()) })
        this.series.set(ref, [sample])
        this.publishMachine(cur)
        return
      }
      cur.install = { step, message: STEP_MSG[step] }
      this.publishMachine(cur)
      setTimeout(advance, 220)
    }
    setTimeout(advance, 220)
    return structuredClone(m)
  }

  async updateMachine(ref: string, opts: { force?: boolean } = {}): Promise<FleetMachine> {
    const m = this.machine(ref)
    if (m.state === 'offline') throw new FleetApiError(409, 'machine_offline', '这台机器不在线，没法更新。')
    if (m.state === 'drain_timeout' && !opts.force) throw new FleetApiError(409, 'drain_timeout', '还有线程在跑，需要确认强制更新。')
    m.state = 'updating'
    this.publishMachine(m)
    setTimeout(() => {
      const cur = this.machineMap.get(ref)
      if (!cur) return
      cur.state = 'connected'
      cur.node_version = '0.1.1'
      this.publishMachine(cur)
    }, 600)
    return structuredClone(m)
  }

  async restartMachine(ref: string): Promise<FleetMachine> {
    const m = this.machine(ref)
    m.state = 'connecting'
    this.publishMachine(m)
    setTimeout(() => {
      const cur = this.machineMap.get(ref)
      if (!cur) return
      cur.state = 'connected'
      this.publishMachine(cur)
    }, 500)
    return structuredClone(m)
  }

  async removeMachine(ref: string) {
    const m = this.machine(ref)
    if (m.is_local) throw new FleetApiError(409, 'cannot_remove_local', '不能移除本机。')
    this.machineMap.delete(ref)
    for (const t of [...this.threadsBy.values()]) if (t.machine_ref === ref) this.threadsBy.delete(t.thread_ref)
    this.recount()
    this.emit({ type: 'machine.removed', machine_ref: ref })
  }

  async telemetry(_window?: string): Promise<FleetTelemetry> {
    return {
      series: [...this.series.entries()].map(([machine_ref, points]) => ({ machine_ref, points: points.map((p) => ({ ...p })) })),
      throughput: this.throughput.map((b) => ({ ...b })),
    }
  }

  async threads(filter: { machine?: string; bot?: string; bot_ref?: string; unassigned?: boolean } = {}) {
    const botRef = filter.bot_ref ?? filter.bot
    return [...this.threadsBy.values()]
      .filter((t) => {
        if (filter.machine && t.machine_ref !== filter.machine) return false
        if (filter.unassigned && t.bot_ref) return false
        if (botRef && t.bot_ref !== botRef) return false
        return true
      })
      .map((t) => ({ ...t }))
  }

  async bindThread(threadRef: string, botRef: string | null): Promise<FleetThread> {
    const t = this.thread(threadRef)
    const nowIso = iso(this.now())
    if (botRef === null) {
      delete t.bot_ref
      delete t.bound_at
      t.binding_source = 'unassigned'
      t.updated_at = nowIso
    } else {
      const trimmed = botRef.trim()
      if (!trimmed) throw new FleetApiError(400, 'invalid_argument', 'bot_ref 不能为空。')
      t.bot_ref = trimmed
      t.binding_source = 'manual'
      t.bound_at = nowIso
      t.updated_at = nowIso
    }
    this.publishThread(t)
    return { ...t }
  }

  private score(m: FleetMachine, runtime?: string): FleetPlacement {
    if (m.state !== 'connected') return { machine_ref: m.machine_ref, score: 0, reasons: [], blocked: m.state === 'offline' ? '机器不在线' : '机器还没就绪' }
    if (runtime && !m.runtimes.includes(runtime)) return { machine_ref: m.machine_ref, score: 0, reasons: [], blocked: `没有安装 ${runtime}` }
    const s = m.last_sample
    const cpuFree = s ? 100 - s.cpu_pct : 50
    const memFree = s ? 100 - s.mem_pct : 50
    const score = Math.round(cpuFree * 0.5 + memFree * 0.3 + Math.max(0, 20 - m.counts.running * 5) + (m.is_local ? 3 : 0))
    const reasons = [`CPU 空闲 ${Math.round(cpuFree)}%`, `内存空闲 ${Math.round(memFree)}%`, m.counts.running ? `已有 ${m.counts.running} 个线程在跑` : '当前没有线程在跑']
    if (runtime) reasons.push(`已装 ${runtime}`)
    if (m.heat !== 'cool') reasons.push(m.heat === 'burning' ? '机器很烫，不优先' : '机器偏热')
    return { machine_ref: m.machine_ref, score: m.heat === 'burning' ? Math.round(score * 0.5) : score, reasons }
  }

  async placement(q: { runtime?: string; cwd?: string }) {
    return [...this.machineMap.values()].map((m) => this.score(m, q.runtime)).sort((a, b) => Number(Boolean(a.blocked)) - Number(Boolean(b.blocked)) || b.score - a.score)
  }

  async dispatch(input: DispatchInput) {
    const cands = await this.placement({ runtime: input.runtime, cwd: input.cwd })
    const chosen = !input.machine_ref || input.machine_ref === 'auto' ? cands.find((c) => !c.blocked) : cands.find((c) => c.machine_ref === input.machine_ref)
    if (!chosen) throw new FleetApiError(409, 'no_placement', '没有可用的机器。')
    if (chosen.blocked) throw new FleetApiError(409, 'placement_blocked', chosen.blocked)
    if (!input.prompt.trim()) throw new FleetApiError(400, 'invalid_argument', '请写下要它做什么。')
    const id = ++this.nextId
    const project = input.cwd.replace(/\/+$/, '').split('/').pop() || 'project'
    const t: FleetThread = {
      thread_ref: `thr_${id}`,
      machine_ref: chosen.machine_ref,
      terminal_id: `term_${id}`,
      title: input.title?.trim() || input.prompt.trim().slice(0, 40),
      runtime: input.runtime,
      project,
      cwd: input.cwd,
      has_transcript: true,
      pty_passthrough: input.pty_mode === 'raw' || input.runtime === 'pi' || input.runtime === 'codex' || input.runtime === 'claude',
      status: 'running',
      raw_status: 'working',
      priority: FLEET_PRIORITY.running,
      observability: 'connected',
      dispatched_by: input.bot_ref ? 'bot' : 'user',
      ...(input.bot_ref ? { bot_ref: input.bot_ref, binding_source: 'dispatched' as const, bound_at: iso(this.now()) } : {}),
      created_at: iso(this.now()),
      updated_at: iso(this.now()),
    }
    this.threadsBy.set(t.thread_ref, t)
    const sc = this.freshScreen(t.runtime, t.title, input.cwd)
    sc.transcript.unshift(`${ANSI_CYAN}›${ANSI_OFF} ${input.prompt.trim()}`)
    this.screens.set(t.terminal_id, sc)
    const last = this.throughput[this.throughput.length - 1]
    if (last) last.started += 1
    this.publishThread(t)
    return { thread: { ...t }, placement: chosen }
  }

  async prompt(ref: string, text: string) {
    const t = this.thread(ref)
    const sc = this.screens.get(t.terminal_id)
    if (sc) {
      sc.transcript.push(`${ANSI_CYAN}›${ANSI_OFF} ${text}`, `${ANSI_YEL}●${ANSI_OFF} 收到，继续处理…`)
      this.pushFrame(t.terminal_id)
    }
    const tr = this.transcripts.get(t.thread_ref)
    if (tr) {
      const nextSeq = (tr.items.at(-1)?.seq ?? 0) + 1
      const nowIso = iso(this.now())
      tr.items = [
        ...tr.items,
        { id: `${t.thread_ref}_u_${nextSeq}`, seq: nextSeq, timestamp: nowIso, kind: 'user', role: 'user', text },
        {
          id: `${t.thread_ref}_a_${nextSeq + 1}`,
          seq: nextSeq + 1,
          timestamp: nowIso,
          kind: 'assistant',
          role: 'assistant',
          model: tr.model,
          text: `已收到指令：**${text}**，正在终端内继续执行。`,
        },
      ]
      tr.cursor += text.length + 128
    }
    if (t.status === 'needs_you' || t.status === 'reported' || t.status === 'idle') {
      Object.assign(t, { status: 'running', raw_status: 'working', priority: FLEET_PRIORITY.running, updated_at: iso(this.now()) })
      this.publishThread(t)
    }
    return { ...t }
  }

  private end(ref: string, status: ThreadStatus, allowed: ThreadStatus[]) {
    const t = this.thread(ref)
    if (!allowed.includes(t.status)) throw new FleetApiError(409, 'invalid_state', '这个线程现在不能这样处理。')
    Object.assign(t, { status, raw_status: 'idle', priority: FLEET_PRIORITY[status], updated_at: iso(this.now()) })
    this.publishThread(t)
    return { ...t }
  }
  async stop(ref: string) {
    return this.end(ref, 'stopped', ['running', 'needs_you', 'idle'])
  }
  async settle(ref: string) {
    return this.end(ref, 'settled', ['reported', 'needs_you'])
  }

  async move(ref: string, target: string) {
    const t = this.thread(ref)
    const dest = this.machine(target)
    if (dest.state !== 'connected') throw new FleetApiError(409, 'machine_offline', '目标机器不在线。')
    if (!dest.runtimes.includes(t.runtime)) throw new FleetApiError(409, 'unsupported', `目标机器没有安装 ${t.runtime}。`)
    const from = t.machine_ref
    Object.assign(t, { status: 'moved', priority: 0, moved_to: target, updated_at: iso(this.now()) })
    this.publishThread(t)
    const id = ++this.nextId
    const moved: FleetThread = { ...t, thread_ref: `thr_${id}`, terminal_id: `term_${id}`, machine_ref: target, status: 'running', raw_status: 'working', priority: FLEET_PRIORITY.running, updated_at: iso(this.now()) }
    delete moved.moved_to
    this.threadsBy.set(moved.thread_ref, moved)
    this.screens.set(moved.terminal_id, this.freshScreen(moved.runtime, moved.title, moved.cwd ?? ''))
    this.publishThread(moved)
    return { thread: { ...moved }, moved_from: from }
  }

  async read(ref: string) {
    const t = this.thread(ref)
    const sc = this.screens.get(t.terminal_id)
    return sc ? sc.transcript.join('\n').replace(/\u001b\[[0-9:;]*m/g, '') : ''
  }

  async readTranscript(ref: string, limit = 120): Promise<FleetTranscriptSnapshot> {
    const t = this.thread(ref)
    const tr = this.transcripts.get(t.thread_ref)
    if (!tr) throw new FleetApiError(404, 'transcript_unavailable', '该线程暂无结构化会话记录。')
    const items = tr.items.slice(-Math.max(1, limit))
    return structuredClone({ ...tr, items, truncated: tr.items.length > items.length })
  }

  async toTodo(ref: string, input: { title?: string; priority?: string; project_ref?: string } = {}): Promise<TodoItem> {
    const t = this.thread(ref)
    const nowIso = iso(this.now())
    return normalizeTodo({
      schema: 'assistant.todo.v1',
      todo_ref: `todo_${t.thread_ref}`,
      kind: 'task',
      title: input.title ?? `跟进线程：${t.title}`,
      body: `运行时：${t.runtime}${t.cwd ? `\n目录：${t.cwd}` : ''}`,
      status: t.status === 'needs_you' ? 'blocked' : 'doing',
      priority: input.priority ?? (t.status === 'needs_you' ? 'p0' : 'p1'),
      tags: ['Herdr', t.runtime],
      ...(input.project_ref ? { project_ref: input.project_ref } : {}),
      props: { thread_ref: t.thread_ref, ...(t.branch ? { branch: t.branch } : {}) },
      source: 'bot',
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
    })
  }

  async captureArtifact(ref: string, input: { title?: string; lines?: number; todo_ref?: string; snapshot_text?: string } = {}): Promise<ArtifactItem> {
    const t = this.thread(ref)
    const text = input.snapshot_text ?? (await this.read(ref))
    const artRef = `art_${t.thread_ref}_${Date.now().toString(36)}`
    return normalizeArtifact({
      schema: 'assistant.artifact.v1',
      artifact_ref: artRef,
      kind: 'markdown',
      title: input.title ?? `终端快照：${t.title}`,
      mime: 'text/markdown',
      size_bytes: text.length,
      created_at: iso(this.now()),
      thread_ref: t.thread_ref,
      ...(input.todo_ref ? { todo_ref: input.todo_ref } : {}),
      tags: ['终端快照', t.runtime],
      collection: '终端日志',
      sensitivity: 'private',
      preview: { excerpt: text.slice(-240) },
      content_path: `/v1/artifacts/${artRef}/content`,
    })
  }

  async quota() {
    return structuredClone(this.quota_)
  }

  subscribe(h: FleetSubscriber, cursor?: number) {
    if (cursor !== undefined && this.cursor - cursor > 300) queueMicrotask(() => h.onReset())
    else if (cursor !== undefined) for (const e of this.log) if (e.cursor > cursor) h.onEvent(e)
    this.subs.add(h)
    h.onState?.('live')
    return () => {
      this.subs.delete(h)
    }
  }

  terminalUrl(terminalRef: string) {
    return `mock://fleet/terminals/${encodeURIComponent(terminalRef)}/stream`
  }

  private pushFrame(terminalId: string) {
    const sc = this.screens.get(terminalId)
    if (!sc) return
    sc.seq++
    const f = { seq: sc.seq, text: this.frameOf(sc) }
    for (const fn of this.termSubs.get(terminalId) ?? []) fn(f)
  }

  openTerminal(terminalRef: string, h: TerminalHandlers, opts?: TerminalOpenOptions): TerminalSession {
    // 和 Hub 一致按 thread_ref 打开终端；裸 terminal_id 也认，便于旧调用。
    const thr = this.threadsBy.get(terminalRef)
    const terminalId = thr?.terminal_id ?? terminalRef
    const sc = this.screens.get(terminalId)
    if (!sc) {
      queueMicrotask(() => h.onState?.('error', { code: 'not_found', fatal: true }))
      return { sendText() {}, sendKeys() {}, close() {} }
    }

    // Raw PTY 透传模拟模式：支持真 cols×rows SIGWINCH 重绘、alt-screen（输入 tui / F2 进、q / Esc 退）、SGR 1006 鼠标点击追踪与 24-bit TrueColor
    if ((opts?.mode === 'raw' || opts?.mode === 'auto') && h.onData && thr?.pty_passthrough !== false) {
      let cols = opts?.cols && opts.cols >= 20 ? opts.cols : 90
      let rows = opts?.rows && opts.rows >= 8 ? opts.rows : 26
      let altScreen = false
      let rawSeq = 0
      let closed = false
      let lastMouse = ''
      let lastWinch = `${cols}×${rows}`

      const emitRaw = (payload: string, initial = false) => {
        if (closed || !payload) return
        h.onData?.({ seq: initial ? 0 : ++rawSeq, data_b64: utf8ToBase64(payload), ...(initial ? { initial: true } : {}) })
      }

      const drawAltScreen = () => {
        const inner = Math.max(24, cols - 2)
        const fitText = (txt: string, maxLen: number) => (txt.length > maxLen ? `${txt.slice(0, Math.max(1, maxLen - 1))}…` : txt)
        const title = fitText(` TUI Alt-Screen · ${sc.runtime} · ${cols}×${rows} `, inner)
        const top = `┌${title}${'─'.repeat(Math.max(0, inner - title.length))}┐`
        const bot = `└${'─'.repeat(inner)}┘`
        const padRow = (content: string, visibleLen = content.length) => {
          const text = visibleLen === content.length ? fitText(content, inner - 2) : content
          const len = visibleLen === content.length ? text.length : visibleLen
          return `│ ${text}${' '.repeat(Math.max(0, inner - len - 1))}│`
        }
        const diffVisible = '-10 fast: 140  +10 fast: 120'
        const diffRow =
          inner - 2 >= diffVisible.length
            ? padRow(`\u001b[38;2;248;113;113;48;2;56;24;28m-10 fast: 140\u001b[0m  \u001b[38;2;74;222;128;48;2;20;48;32m+10 fast: 120\u001b[0m`, diffVisible.length)
            : padRow('-10 fast:140 +10 fast:120')
        const footer = fitText(`ALT-SCREEN ACTIVE (${cols}×${rows}) · press Esc or q`, Math.max(12, cols - 4))
        const lines = [
          `\u001b[?1049h\u001b[?1000h\u001b[?1006h\u001b[2J\u001b[H`,
          `\u001b[38;2;96;165;250m${top}\u001b[0m\r\n`,
          `${padRow(`Full-Screen TUI (alt-screen · SIGWINCH=${lastWinch})`)}\r\n`,
          `${padRow(`Mouse (SGR 1006): ${lastMouse || 'click inside terminal'}`)}\r\n`,
          `${diffRow}\r\n`,
          `${padRow(`Keys: [q]/[Esc] exit alt-screen · resize for SIGWINCH`)}\r\n`,
          `\u001b[38;2;96;165;250m${bot}\u001b[0m`,
          `\u001b[${Math.min(rows, 8)};3H\u001b[38;5;245m${footer}\u001b[0m`,
        ]
        emitRaw(lines.join(''))
      }

      const drawMain = (initial = false) => {
        const ruleLen = Math.max(24, Math.min(cols - 2, 120))
        const rule = '─'.repeat(ruleLen)
        const header = `${ANSI_BOLD}${ANSI_CYAN}${sc.runtime}${ANSI_OFF} ${ANSI_DIM}· ${sc.cwd} · PTY ${cols}×${rows}${ANSI_OFF}`
        const statusBar = `${ANSI_MUTED_256}\uf07b ${sc.cwd.split('/').pop() ?? 'lares'} │ \ue725 develop *9 │ \uf0e7 ${sc.runtime} · SIGWINCH ${lastWinch}${lastMouse ? ` │ ${lastMouse}` : ''}${ANSI_OFF}`
        const historyBlock = initial
          ? Array.from({ length: 90 }, (_, idx) => {
              const step = idx + 1
              if (step === 12) return `${ANSI_DIM}[hist:${String(step).padStart(3, '0')}]${ANSI_OFF} inspect src/server.ts:2 · docs https://lares.local/docs/terminal`
              if (step === 45) return `${ANSI_OK}✓${ANSI_OFF} [hist:${String(step).padStart(3, '0')}] PASS src/main.ts:3 (scrollback checkpoint ALPHA_MARKER)`
              if (step === 78) return `${ANSI_YEL}▲${ANSI_OFF} [hist:${String(step).padStart(3, '0')}] diff check README.md:1 · latency=18ms`
              return `${ANSI_DIM}[hist:${String(step).padStart(3, '0')}]${ANSI_OFF} worker tick #${step} · checks ok · mem=142MB`
            })
          : []
        const prefix = initial
          ? '\u001b[?1000l\u001b[?1006l\u001b[?2004h'
          : '\u001b[?1000l\u001b[?1006l\u001b[?2004h\u001b[2J\u001b[H'
        const payload = [
          ...historyBlock,
          header,
          `${ANSI_BOLD}${sc.title}${ANSI_OFF}`,
          `${ANSI_MUTED_256}${rule}${ANSI_OFF}`,
          ...sc.transcript.slice(-12),
          `${ANSI_DIM}refs: src/main.ts:3 · src/server.ts:2 · https://lares.local/docs/terminal${ANSI_OFF}`,
          `${ANSI_DIM}Tip: 输入 tui 进入 alt-screen（SGR 鼠标追踪）；支持滚动回看历史、Cmd/Ctrl+F 搜索与 Readline 快捷键${ANSI_OFF}`,
          `${ANSI_MUTED_256}${rule}${ANSI_OFF}`,
          statusBar,
          `${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`,
        ].join('\r\n')
        emitRaw(`${prefix}${payload}`, initial)
      }

      const commit = () => {
        const line = sc.typed.trim()
        sc.typed = ''
        if (!line) {
          emitRaw(`\r\n${ANSI_CYAN}›${ANSI_OFF} `)
          return
        }
        if (line === 'tui' || line === 'vim' || line === 'htop') {
          altScreen = true
          drawAltScreen()
          return
        }
        if (line === 'drop') {
          closed = true
          h.onState?.('closed', { reason: 'mock_network_drop' })
          return
        }
        sc.transcript.push(`${ANSI_CYAN}›${ANSI_OFF} ${line}`, `${ANSI_OK}✔${ANSI_OFF} 已收到：${line}`)
        emitRaw(`\r\n${ANSI_OK}✔${ANSI_OFF} 已收到：${line}\r\n${ANSI_CYAN}›${ANSI_OFF} `)
      }

      const handleRawData = (data: string) => {
        if (!data || closed) return
        // Parse SGR 1006 mouse tracking reports: ESC [ < btn ; col ; row M/m
        const sgrRe = /\u001b\[<(\d+);(\d+);(\d+)([Mm])/g
        let hadMouse = false
        let rest = data.replace(sgrRe, (_m, btn: string, col: string, row: string, kind: string) => {
          hadMouse = true
          if (kind === 'M') {
            lastMouse = `mouse(${col},${row},b${btn})`
            if (altScreen) {
              drawAltScreen()
            } else {
              emitRaw(`\r\n${ANSI_ACCENT_256}🖱 SGR mouse report: col=${col} row=${row} btn=${btn}${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
            }
          }
          return ''
        })
        if (!rest && hadMouse) return

        // Handle Bracketed Paste (ESC [ 200 ~ ... ESC [ 201 ~) safely for multi-line pastes
        if (rest.includes('\u001b[200~')) {
          rest = rest.replace(/\u001b\[200~([\s\S]*?)\u001b\[201~/g, (_m, body: string) => {
            const lines = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
            const summary = lines.length > 1 ? `[pasted ${lines.length} lines: ${lines[0] ?? ''}]` : body
            sc.typed += summary
            emitRaw(`${ANSI_CYAN}${summary}${ANSI_OFF}`)
            return ''
          })
          if (!rest) return
        }

        // F2 enters alt-screen; Esc or q exits alt-screen
        if (rest === '\u001bOQ') {
          altScreen = true
          drawAltScreen()
          return
        }
        if (altScreen) {
          if (rest === '\u001b' || rest === 'q' || rest === 'Q' || rest === '\u0003') {
            altScreen = false
            emitRaw('\u001b[?1000l\u001b[?1006l\u001b[?1049l')
            drawMain()
          }
          return
        }

        for (let i = 0; i < rest.length; i++) {
          const ch = rest[i]!
          if (ch === '\r' || ch === '\n') {
            commit()
          } else if (ch === '\u007f' || ch === '\b') {
            if (sc.typed.length > 0) {
              sc.typed = sc.typed.slice(0, -1)
              emitRaw('\b \b')
            }
          } else if (ch === '\u0001') {
            emitRaw(`\r\n${ANSI_DIM}[readline:C-a BOL]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
          } else if (ch === '\u0005') {
            emitRaw(`\r\n${ANSI_DIM}[readline:C-e EOL]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
          } else if (ch === '\u000b') {
            emitRaw(`\r\n${ANSI_DIM}[readline:C-k KILL-EOL]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
          } else if (ch === '\u0015') {
            sc.typed = ''
            emitRaw(`\r\n${ANSI_DIM}[readline:C-u KILL-LINE]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} `)
          } else if (ch === '\u0017') {
            sc.typed = sc.typed.replace(/\S+\s*$/, '')
            emitRaw(`\r\n${ANSI_DIM}[readline:C-w KILL-WORD]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
          } else if (ch === '\u0004') {
            emitRaw(`\r\n${ANSI_DIM}^D (EOF)${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
          } else if (ch === '\u001a') {
            emitRaw(`\r\n${ANSI_YEL}^Z (SUSPEND)${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
          } else if (ch === '\u0003') {
            sc.typed = ''
            sc.transcript.push(`${ANSI_YEL}^C${ANSI_OFF} 已中断当前步骤`)
            emitRaw(`^C\r\n${ANSI_YEL}^C${ANSI_OFF} 已中断当前步骤\r\n${ANSI_CYAN}›${ANSI_OFF} `)
          } else if (ch === '\u000c') {
            drawMain()
          } else if (ch === '\u001b') {
            // Consume CSI escape sequence (arrows / Home / End / PgUp / PgDn / modifiers) as a unit
            const tail = rest.slice(i)
            const csi = /^\u001b\[[0-9;]*[@-~]/.exec(tail)
            if (csi) {
              i += csi[0].length - 1
              const seq = csi[0]
              const label =
                seq === '\u001b[A'
                  ? '↑'
                  : seq === '\u001b[B'
                    ? '↓'
                    : seq === '\u001b[C'
                      ? '→'
                      : seq === '\u001b[D'
                        ? '←'
                        : seq === '\u001b[H' || seq === '\u001b[1~'
                          ? 'Home'
                          : seq === '\u001b[F' || seq === '\u001b[4~'
                            ? 'End'
                            : seq === '\u001b[5~'
                              ? 'PgUp'
                              : seq === '\u001b[6~'
                                ? 'PgDn'
                                : seq.slice(1)
              emitRaw(`\r\n${ANSI_DIM}[key:${label}]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
            } else {
              emitRaw(`\r\n${ANSI_DIM}[ESC]${ANSI_OFF}\r\n${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`)
            }
          } else if (ch >= ' ' || ch === '\t') {
            sc.typed += ch
            emitRaw(ch)
          }
        }
      }

      queueMicrotask(() => {
        if (closed) return
        h.onState?.('open', { status: thr?.status, observability: 'connected', stream_mode: 'raw', resize_supported: true })
        drawMain(true)
      })

      return {
        sendText: (text) => handleRawData(text),
        sendRaw: (data) => handleRawData(data),
        sendKeys: (keys) => {
          const map: Record<string, string> = {
            Enter: '\r',
            Escape: '\u001b',
            Tab: '\t',
            'Shift-Tab': '\u001b[Z',
            'C-c': '\u0003',
            'C-d': '\u0004',
            'C-l': '\u000c',
            Up: '\u001b[A',
            Down: '\u001b[B',
            Right: '\u001b[C',
            Left: '\u001b[D',
          }
          for (const k of keys) handleRawData(map[k] ?? '')
        },
        resize: (nextCols, nextRows) => {
          if (nextCols === cols && nextRows === rows) return
          cols = nextCols
          rows = nextRows
          lastWinch = `${cols}×${rows}`
          if (altScreen) drawAltScreen()
          else drawMain()
        },
        close: () => {
          closed = true
          h.onState?.('closed')
        },
      }
    }

    const fn = (f: { seq: number; text: string }) => h.onFrame(f)
    const set = this.termSubs.get(terminalId) ?? new Set()
    set.add(fn)
    this.termSubs.set(terminalId, set)
    queueMicrotask(() => {
      h.onState?.('open', { status: thr?.status, observability: 'connected', stream_mode: 'raster', resize_supported: false })
      h.onHistory?.(sc.transcript.slice(0, -2).join('\n'))
      h.onFrame({ seq: sc.seq, text: this.frameOf(sc) })
    })
    const commit = () => {
      if (!sc.typed.trim()) return
      sc.transcript.push(`${ANSI_CYAN}›${ANSI_OFF} ${sc.typed}`, `${ANSI_OK}✔${ANSI_OFF} 已收到：${sc.typed}`)
      sc.typed = ''
    }
    return {
      sendText: (text) => {
        sc.typed += text
        this.pushFrame(terminalId)
      },
      sendRaw: (data) => {
        for (const ch of data) {
          if (ch === '\r' || ch === '\n') commit()
          else if (ch === '\u0003') {
            sc.typed = ''
            sc.transcript.push(`${ANSI_YEL}^C${ANSI_OFF} 已中断当前步骤`)
          } else if (ch >= ' ') {
            sc.typed += ch
          }
        }
        this.pushFrame(terminalId)
      },
      sendKeys: (keys) => {
        for (const k of keys) {
          if (k === 'Enter') commit()
          else if (k === 'Escape') sc.typed = ''
          else if (k === 'Tab') sc.typed += '  '
          else if (k === 'C-c') {
            sc.typed = ''
            sc.transcript.push(`${ANSI_YEL}^C${ANSI_OFF} 已中断当前步骤`)
          } else if (k === 'C-l') {
            sc.transcript.splice(0, Math.max(0, sc.transcript.length - 2))
          } else if (k === 'C-d') {
            sc.transcript.push(`${ANSI_DIM}^D (EOF)${ANSI_OFF}`)
          } else if (k === 'Up' || k === 'Down' || k === 'Left' || k === 'Right') {
            const sym = k === 'Up' ? '↑' : k === 'Down' ? '↓' : k === 'Left' ? '←' : '→'
            sc.transcript.push(`${ANSI_DIM}[${sym}]${ANSI_OFF}`)
          }
        }
        this.pushFrame(terminalId)
      },
      resize: () => {
        /* mock 栅格终端无真实 PTY */
      },
      close: () => {
        set.delete(fn)
        h.onState?.('closed')
      },
    }
  }

  private mockForwards: FleetForward[] = [
    {
      forward_ref: 'fwd_mock_web',
      machine_ref: 'mach_local',
      thread_ref: 'thr_01',
      label: 'Web 工作台预览',
      remote_host: '127.0.0.1',
      remote_port: 4238,
      protocol: 'http',
      exposure: 'preview_origin',
      preview_port: 14238,
      state: 'active',
      preview_url: 'http://127.0.0.1:14238',
      path_proxy_url: '/v1/fleet/forwards/fwd_mock_web/proxy/',
      tcp_ws_path: '/v1/fleet/forwards/fwd_mock_web/tcp',
      active_conns: 1,
      bytes_tx: 2048,
      bytes_rx: 48120,
      created_at: new Date(Date.now() - 600_000).toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]

  private mockFiles: Record<string, string> = {
    'README.md': '# Lares Workspace\n\n- Bot-first multi-pane workspace\n- Zero-listen lares-node tunnel\n',
    'src/main.ts': 'import { startServer } from "./server";\n\nstartServer({ port: 4238 });\n',
    'src/server.ts': 'export function startServer(opts: { port: number }) {\n  return { listening: true, port: opts.port };\n}\n',
    '.env.example': 'LARES_PREVIEW_DOMAIN=preview.local\n',
  }

  async ports(machineRef: string): Promise<FleetListeningPort[]> {
    const fwds = this.mockForwards.filter((f) => f.machine_ref === machineRef && f.state === 'active')
    const base: FleetListeningPort[] = [
      { port: 4238, bind_addr: '127.0.0.1', pid: 4102, process_name: 'vite', cwd: '~/work/personal-assistant', protocol_hint: 'http' },
      { port: 28878, bind_addr: '127.0.0.1', pid: 4100, process_name: 'bun', cwd: '~/work/personal-assistant', protocol_hint: 'http' },
      { port: 5432, bind_addr: '127.0.0.1', pid: 1820, process_name: 'postgres', protocol_hint: 'postgres' },
    ]
    return base.map((p) => {
      const f = fwds.find((x) => x.remote_port === p.port)
      return f ? { ...p, forward_ref: f.forward_ref } : p
    })
  }

  async forwards(filter: { machine?: string; thread?: string } = {}): Promise<FleetForward[]> {
    return structuredClone(
      this.mockForwards.filter((f) => (!filter.machine || f.machine_ref === filter.machine) && (!filter.thread || f.thread_ref === filter.thread)),
    )
  }

  async createForward(input: {
    machine_ref: string
    remote_port: number
    remote_host?: string
    label?: string
    protocol?: ForwardProtocol
    exposure?: ForwardExposure
    thread_ref?: string
    local_port_hint?: number
  }): Promise<FleetForward> {
    const ref = `fwd_mock_${this.mockForwards.length + 1}`
    const now = new Date().toISOString()
    const fwd: FleetForward = {
      forward_ref: ref,
      machine_ref: input.machine_ref,
      ...(input.thread_ref ? { thread_ref: input.thread_ref } : {}),
      label: input.label ?? `${input.machine_ref}:${input.remote_port}`,
      remote_host: input.remote_host ?? '127.0.0.1',
      remote_port: input.remote_port,
      protocol: input.protocol ?? 'http',
      exposure: input.exposure ?? 'preview_origin',
      preview_port: 10000 + input.remote_port,
      ...(input.local_port_hint ? { local_port_hint: input.local_port_hint } : {}),
      state: 'active',
      preview_url: `http://127.0.0.1:${10000 + input.remote_port}`,
      path_proxy_url: `/v1/fleet/forwards/${ref}/proxy/`,
      tcp_ws_path: `/v1/fleet/forwards/${ref}/tcp`,
      active_conns: 0,
      bytes_tx: 0,
      bytes_rx: 0,
      created_at: now,
      updated_at: now,
    }
    this.mockForwards.unshift(fwd)
    return structuredClone(fwd)
  }

  async startForward(ref: string): Promise<FleetForward> {
    const fwd = this.mockForwards.find((f) => f.forward_ref === ref)
    if (!fwd) throw new FleetApiError(404, 'not_found', 'Port forward not found.')
    fwd.state = 'active'
    fwd.updated_at = new Date().toISOString()
    return structuredClone(fwd)
  }

  async stopForward(ref: string): Promise<FleetForward> {
    const fwd = this.mockForwards.find((f) => f.forward_ref === ref)
    if (!fwd) throw new FleetApiError(404, 'not_found', 'Port forward not found.')
    fwd.state = 'stopped'
    fwd.updated_at = new Date().toISOString()
    return structuredClone(fwd)
  }

  async removeForward(ref: string): Promise<void> {
    this.mockForwards = this.mockForwards.filter((f) => f.forward_ref !== ref)
  }

  async forwardTicket(ref: string): Promise<ForwardTicket> {
    const fwd = this.mockForwards.find((f) => f.forward_ref === ref)
    if (!fwd) throw new FleetApiError(404, 'not_found', 'Port forward not found.')
    const html = `<!doctype html><html><body style="font-family:system-ui;padding:24px"><h2>Mock Forward Preview: ${fwd.label}</h2><p>Target: ${fwd.remote_host}:${fwd.remote_port} (${fwd.protocol})</p></body></html>`
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
    return {
      schema: 'lares.fleet.forward_ticket.v1',
      ticket: 'fftk_mock',
      expires_at: new Date(Date.now() + 30_000).toISOString(),
      preview_origin_url: dataUrl,
      path_proxy_url: dataUrl,
      tcp_ws_url: `mock://fleet/forwards/${ref}/tcp`,
    }
  }

  async fsRoots(_machineRef: string, threadCwd?: string): Promise<RemoteFsRoot[]> {
    return [{ root: threadCwd || '/work/lares', label: 'lares (git)', kind: 'repo', read_only: true }]
  }

  async fsList(_machineRef: string, opts: { root: string; path?: string; showHidden?: boolean }) {
    const dir = (opts.path ?? '').replace(/^\/+|\/+$/g, '')
    const entries: RemoteFsEntry[] =
      dir === 'src'
        ? [
            { name: 'main.ts', rel_path: 'src/main.ts', kind: 'file', size_bytes: 72, git_status: 'M' },
            { name: 'server.ts', rel_path: 'src/server.ts', kind: 'file', size_bytes: 98 },
          ]
        : [
            { name: 'src', rel_path: 'src', kind: 'dir' },
            { name: 'README.md', rel_path: 'README.md', kind: 'file', size_bytes: 86 },
            ...(opts.showHidden ? [{ name: '.env.example', rel_path: '.env.example', kind: 'file' as const, size_bytes: 36 }] : []),
          ]
    return { root: opts.root, path: dir, entries, truncated: false }
  }

  async fsSearch(_machineRef: string, opts: { root: string; query: string }) {
    const q = opts.query.trim().toLowerCase()
    const entries: RemoteFsEntry[] = Object.keys(this.mockFiles)
      .filter((k) => !q || k.toLowerCase().includes(q))
      .map((k) => ({ name: k.split('/').pop()!, rel_path: k, kind: 'file', size_bytes: this.mockFiles[k]!.length }))
    return { root: opts.root, entries, truncated: false }
  }

  async fsRead(_machineRef: string, opts: { root: string; path: string }): Promise<RemoteFsFile> {
    if (opts.path === '.env') throw new FleetApiError(403, 'node_sensitive_blocked', '敏感文件已被节点拦截，禁止读取。')
    const content = this.mockFiles[opts.path]
    if (content === undefined) throw new FleetApiError(404, 'node_not_found', '文件不存在。')
    return {
      root: opts.root,
      rel_path: opts.path,
      abs_path: `${opts.root}/${opts.path}`,
      encoding: 'utf8',
      binary: false,
      mime: 'text/plain',
      content,
      size_bytes: content.length,
      line_count: content.split('\n').length,
      truncated: false,
      sha256: 'mock_sha256',
    }
  }

  async gitDiff(_machineRef: string, opts: { cwd: string; path?: string; staged?: boolean }): Promise<RemoteGitDiff> {
    return {
      cwd: opts.cwd,
      branch: 'main',
      staged: Boolean(opts.staged),
      files: [{ path: 'src/main.ts', status: 'M', additions: 2, deletions: 1 }],
      patch: 'diff --git a/src/main.ts b/src/main.ts\n--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1,3 +1,4 @@\n import { startServer } from "./server";\n \n-startServer({ port: 3000 });\n+startServer({ port: 4238 });\n',
      truncated: false,
    }
  }
}
