import { useMemo, useState } from 'react'
import { Braces, Check, ClipboardCheck, Copy, Database, Download, Radio, ShieldCheck, TriangleExclamationPoint } from 'lucide-react'
import { useAppState, type MiraBootstrapSnapshot } from '../../app/app-store'
import { CANONICAL_SSE_ENDPOINT, getControlPlaneStream, type ConnectionState } from '../../app/control-plane-stream'
import { ScreenShareMask, StatusPill, UnknownState, type SemanticStatus } from '../../primitives'
import { DLP_SAMPLE_TEXT, MOCK_DB, SECURITY_CHECKLIST } from './mock-data'
import {
  Card,
  FailClosedNotice,
  btnGhostClass,
  btnOutlineClass,
  countRedactions,
  redactOutbound,
  useMockMode,
  useNowMs,
} from './nav-pages-shared'

export interface SystemWorkspaceProps {
  className?: string
  /** Test-only override; defaults to `isExplicitMockMode()`. */
  mockMode?: boolean
  /** Test-only deterministic clock. */
  nowMs?: number
  /** Test-only override for the stream connect counter (default: live `getConnectCount()`). */
  connectCount?: number
  /** Receives the redacted download instead of the browser anchor download (tests / custom sinks). */
  onDownload?: (filename: string, contents: string) => void
}

const CONNECTION_SPEC: Record<ConnectionState, { status: SemanticStatus; label: string }> = {
  synced: { status: 'done', label: '已同步' },
  connected_awaiting_snapshot: { status: 'working', label: '等待快照' },
  connecting: { status: 'working', label: '连接中' },
  recovering: { status: 'working', label: '恢复中' },
  reconcile_required: { status: 'needs_you', label: '需要对账' },
  unavailable: { status: 'failed', label: '不可用' },
}

export const SYSTEM_DIAG_SCHEMA = 'lares.system_diag.v1'

export interface SystemDiagnostic {
  schema: typeof SYSTEM_DIAG_SCHEMA
  generated_at: string
  mode: 'mock' | 'live'
  database: { engine: string | null; status: string; tables: number | null; path?: string; note?: string }
  sse: { endpoint: string; last_seq: number; connection_state: ConnectionState; reconnects: number }
  security_checklist: Array<{ id: string; label: string; verified: boolean | null; evidence: string | null; basis: 'mock' | 'policy_baseline' }>
  workspace_root: string | null
}

export function buildSystemDiagnostic(input: {
  mock: boolean
  nowMs: number
  lastSeq: number
  connectionState: ConnectionState
  connectCount: number
  bootstrap: MiraBootstrapSnapshot | null
}): SystemDiagnostic {
  const { mock, nowMs, lastSeq, connectionState, connectCount, bootstrap } = input
  return {
    schema: SYSTEM_DIAG_SCHEMA,
    generated_at: new Date(nowMs).toISOString(),
    mode: mock ? 'mock' : 'live',
    database: mock
      ? { engine: MOCK_DB.engine, status: MOCK_DB.status, tables: MOCK_DB.tables, path: MOCK_DB.path }
      : { engine: null, status: 'unknown', tables: null, note: '控制面未上报数据库后端' },
    sse: {
      endpoint: CANONICAL_SSE_ENDPOINT,
      last_seq: lastSeq,
      connection_state: connectionState,
      reconnects: Math.max(0, connectCount - 1),
    },
    security_checklist: SECURITY_CHECKLIST.map((item) => ({
      id: item.id,
      label: item.label,
      verified: mock ? true : null,
      evidence: mock ? item.evidence : null,
      basis: mock ? 'mock' : 'policy_baseline',
    })),
    workspace_root: bootstrap?.workspace_root ?? null,
  }
}

/** Diagnostic JSON is ALWAYS passed through the outbound DLP sanitizer before it leaves the page. */
export function exportDiagnosticJson(diag: SystemDiagnostic): string {
  return redactOutbound(JSON.stringify(diag, null, 2))
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Clipboard unavailable (permissions / jsdom) — fall through to selection copy.
  }
  return false
}

/** Progressive-enhancement download; never throws and never runs in non-DOM environments. */
function downloadText(filename: string, text: string, onDownload?: (filename: string, contents: string) => void): boolean {
  if (onDownload) {
    onDownload(filename, text)
    return true
  }
  try {
    if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    return true
  } catch {
    return false
  }
}

export function SystemWorkspace({ className = '', mockMode, nowMs, connectCount, onDownload }: SystemWorkspaceProps) {
  const mock = useMockMode(mockMode)
  const now = useNowMs(nowMs)
  const lastSeq = useAppState((s) => s.lastSeq)
  const connectionState = useAppState((s) => s.connectionState)
  const bootstrap = useAppState((s) => s.bootstrap)

  const liveConnectCount = connectCount ?? getControlPlaneStream().getConnectCount()
  const reconnects = Math.max(0, liveConnectCount - 1)
  const connSpec = CONNECTION_SPEC[connectionState]

  const diagnostic = useMemo(
    () => buildSystemDiagnostic({ mock, nowMs: now, lastSeq, connectionState, connectCount: liveConnectCount, bootstrap }),
    [mock, now, lastSeq, connectionState, liveConnectCount, bootstrap],
  )
  const exportedJson = useMemo(() => exportDiagnosticJson(diagnostic), [diagnostic])
  const [exportedVisible, setExportedVisible] = useState(false)
  const [copied, setCopied] = useState<'export' | 'dlp' | null>(null)

  const [dlpInput, setDlpInput] = useState('')
  const dlpOutput = useMemo(() => redactOutbound(dlpInput), [dlpInput])
  const dlpHits = useMemo(() => countRedactions(dlpInput, dlpOutput), [dlpInput, dlpOutput])

  const handleExport = () => {
    setExportedVisible(true)
    downloadText(`lares-system-diag-${new Date(now).toISOString().slice(0, 19)}.json`, exportedJson, onDownload)
  }

  const handleCopy = async (which: 'export' | 'dlp') => {
    const ok = await copyText(which === 'export' ? exportedJson : dlpOutput)
    setCopied(ok ? which : null)
  }

  const dbPanel = mock ? (
    <dl data-testid="db-diag" className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
      <Stat label="引擎" value={MOCK_DB.engine} />
      <Stat label="状态" value="就绪" tone="success" />
      <Stat label="表数量" value={String(MOCK_DB.tables)} mono />
      <div className="col-span-2 rounded-md border border-hairline bg-surface-raised px-2.5 py-2 sm:col-span-1">
        <dt className="text-[11px] text-muted-foreground">数据文件</dt>
        <dd className="mt-0.5 truncate font-mono text-foreground">
          <ScreenShareMask>{MOCK_DB.path}</ScreenShareMask>
        </dd>
      </div>
    </dl>
  ) : (
    <UnknownState label="未知" detail="控制面未上报数据库后端（PGlite / PostgreSQL）；不猜测、不归零。" />
  )

  return (
    <section
      data-testid="system-workspace"
      aria-label="系统与控制面诊断"
      className={`flex flex-col gap-4 ${className}`}
    >
      {!mock ? (
        <FailClosedNotice
          testId="system-fail-closed"
          title="实时诊断仅展示控制面真实上报的数据"
          description="严格 Fail-Closed：数据库后端与安全检查项在实时模式下标记为未知 / 策略基线，不以 mock 结果冒充实测。"
        />
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card
          testId="db-card"
          title={
            <span className="inline-flex items-center gap-1.5">
              <Database className="h-4 w-4 text-brand" aria-hidden="true" />
              控制面数据库
            </span>
          }
          subtitle="本地 PGlite 守护进程 / PostgreSQL"
          className="lg:col-span-6"
        >
          {dbPanel}
        </Card>

        <Card
          testId="sse-card"
          title={
            <span className="inline-flex items-center gap-1.5">
              <Radio className="h-4 w-4 text-brand" aria-hidden="true" />
              SSE 事件流
            </span>
          }
          subtitle={<span className="font-mono">{CANONICAL_SSE_ENDPOINT}</span>}
          className="lg:col-span-6"
          right={<StatusPill status={connSpec.status} label={connSpec.label} />}
        >
          <dl data-testid="sse-diag" className="grid grid-cols-3 gap-2 text-xs">
            <Stat label="seq" value={String(lastSeq)} mono testId="sse-last-seq" />
            <Stat label="重连次数" value={String(reconnects)} mono testId="sse-reconnects" />
            <Stat label="连接状态" value={connSpec.label} tone={connSpec.status === 'failed' ? 'danger' : connSpec.status === 'needs_you' ? 'warning' : connSpec.status === 'done' ? 'success' : 'info'} />
          </dl>
        </Card>
      </div>

      <Card
        testId="security-card"
        title={
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
            lares-node 零端口安全态势
          </span>
        }
        subtitle={mock ? 'mock 模式：展示模拟实测证据' : '实时模式：仅展示策略基线（AGENTS.md 不变量），未实测'}
        right={
          <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${mock ? 'border-success/40 text-success' : 'border-hairline bg-control text-muted-foreground'}`}>
            {mock ? '已验证（mock）' : '策略基线 · 未实测'}
          </span>
        }
        bodyClassName="flex flex-col gap-2"
      >
        <ul aria-label="安全检查项" className="flex flex-col gap-2">
          {SECURITY_CHECKLIST.map((item) => (
            <li
              key={item.id}
              data-testid={`security-item-${item.id}`}
              data-verified={mock ? 'true' : 'unknown'}
              className="flex flex-col gap-1 rounded-md border border-hairline bg-surface-raised px-3 py-2"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-foreground">{item.label}</span>
                {mock ? (
                  <StatusPill status="done" label="通过" />
                ) : (
                  <StatusPill status="unknown" label="未实测" />
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">{item.detail}</p>
              <p className="break-all font-mono text-[11px] text-muted-foreground">
                {mock ? item.evidence : '依据：AGENTS.md 核心不变量 3 / 4 / 7 · 未在当前会话实测'}
              </p>
            </li>
          ))}
        </ul>
      </Card>

      <Card
        testId="export-card"
        title={
          <span className="inline-flex items-center gap-1.5">
            <Braces className="h-4 w-4 text-brand" aria-hidden="true" />
            诊断 JSON 导出
          </span>
        }
        subtitle="导出前强制经过 sanitizePackValue 脱敏：密钥、令牌与宿主机路径一律替换"
        right={
          <div className="flex items-center gap-2">
            <button type="button" data-testid="diag-export-btn" onClick={handleExport} className={btnGhostClass}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>导出诊断 JSON（已脱敏）</span>
            </button>
            {exportedVisible ? (
              <button type="button" data-testid="diag-copy-btn" onClick={() => void handleCopy('export')} className={btnOutlineClass}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copied === 'export' ? '已复制' : '复制'}</span>
              </button>
            ) : null}
          </div>
        }
        bodyClassName="flex flex-col gap-2"
      >
        {exportedVisible ? (
          <>
            <p data-testid="diag-export-summary" className="text-[11px] text-muted-foreground">
              {SYSTEM_DIAG_SCHEMA} · {diagnostic.mode} 模式 · 已脱敏 {countRedactions(JSON.stringify(diagnostic, null, 2), exportedJson)} 处
            </p>
            <pre data-testid="diagnostic-export-preview" className="max-h-64 overflow-auto rounded-md border border-hairline bg-surface-sunken p-3 font-mono text-[11px] leading-5 text-foreground">
              {exportedJson}
            </pre>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">点击「导出」生成脱敏后的诊断快照（预览 + 下载）。</p>
        )}
      </Card>

      <Card
        testId="dlp-tester-card"
        title={
          <span className="inline-flex items-center gap-1.5">
            <ClipboardCheck className="h-4 w-4 text-brand" aria-hidden="true" />
            出站 DLP 脱敏测试器
          </span>
        }
        subtitle="粘贴文本 → 实时查看出站脱敏结果（与证据导出使用同一套规则，实时模式下同样可用）"
        right={
          <div className="flex items-center gap-2">
            <button type="button" data-testid="dlp-sample-btn" onClick={() => setDlpInput(DLP_SAMPLE_TEXT)} className={btnOutlineClass}>
              载入示例
            </button>
            <button type="button" data-testid="dlp-clear-btn" onClick={() => setDlpInput('')} disabled={!dlpInput} className={btnOutlineClass}>
              清空
            </button>
            <button type="button" data-testid="dlp-copy-btn" onClick={() => void handleCopy('dlp')} disabled={!dlpOutput} className={btnOutlineClass}>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copied === 'dlp' ? '已复制' : '复制结果'}</span>
            </button>
          </div>
        }
        bodyClassName="grid grid-cols-1 gap-3 lg:grid-cols-2"
      >
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium">原始输入</span>
          <textarea
            data-testid="dlp-input"
            aria-label="待脱敏文本"
            value={dlpInput}
            onChange={(e) => setDlpInput(e.target.value)}
            placeholder={'例如：api_key=REPLACE_ME_EXAMPLE_KEY\n部署路径 /Users/example/lares'}
            rows={7}
            className="w-full resize-y rounded-md border border-hairline bg-surface-raised p-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="flex items-center justify-between">
            <span className="font-medium">脱敏输出</span>
            <span data-testid="dlp-hit-count" className={`font-mono ${dlpHits > 0 ? 'text-warning' : 'text-muted-foreground'}`}>
              {dlpHits} 处替换
            </span>
          </span>
          <pre data-testid="dlp-output" className="min-h-[11rem] flex-1 overflow-auto rounded-md border border-hairline bg-surface-sunken p-2.5 font-mono text-xs leading-5 text-foreground">
            {dlpOutput || '—'}
          </pre>
          <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
            {dlpHits > 0 ? (
              <TriangleExclamationPoint className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
            ) : (
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
            )}
            <span>{dlpHits > 0 ? `检测到 ${dlpHits} 处敏感内容并已替换；外发时将使用脱敏版本。` : dlpInput ? '未检测到密钥、令牌或宿主机路径。' : '等待输入…'}</span>
          </p>
        </div>
      </Card>

      <p className="text-[11px] text-muted-foreground">
        规则来源：<span className="font-mono">@pa/contracts · sanitizePackValue</span>（与 <span className="font-mono">appStore</span> 控制面证据导出共用）。
      </p>
    </section>
  )
}

type StatTone = 'default' | 'success' | 'warning' | 'danger' | 'info'

const TONE_CLASS: Record<StatTone, string> = {
  default: 'text-foreground',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
  info: 'text-info',
}

function Stat({
  label,
  value,
  tone = 'default',
  mono = false,
  testId,
}: {
  label: string
  value: string
  tone?: StatTone
  mono?: boolean
  testId?: string
}) {
  return (
    <div className="rounded-md border border-hairline bg-surface-raised px-2.5 py-2">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className={`mt-0.5 truncate font-medium ${mono ? 'font-mono' : ''} ${TONE_CLASS[tone]}`}>
        {value}
      </dd>
    </div>
  )
}
