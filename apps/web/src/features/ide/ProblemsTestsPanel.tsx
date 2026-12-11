import { useMemo, useState } from 'react'
import { Bot, CheckCircle2, CircleDashed, Loader2, Play, XCircle } from 'lucide-react'
import type { DiagnosticItem, TestRunCase } from '@pa/contracts'

export interface ProblemsTestsPanelProps {
  /** All problems for the workspace; the active file's are surfaced first. */
  diagnostics: DiagnosticItem[]
  tests: TestRunCase[]
  activePath: string | null
  /** Jump the editor to a file/line. */
  onJump: (path: string, line: number) => void
  /** Hand a problem or failing test to the Agent (composes a fix brief). */
  onHandToAgent?: (payload: HandToAgentPayload) => void
  /** Re-run the test suite (host decides what that means; mock mode just refreshes fixtures). */
  onRunTests?: () => void
  running?: boolean
}

export interface HandToAgentPayload {
  kind: 'diagnostic' | 'test'
  path: string
  line?: number
  title: string
  detail: string
  source: string
}

export type PanelTab = 'problems' | 'tests'
export type ProblemsFilter = 'all' | 'file' | 'error' | 'warning' | 'info'

const SEVERITY_META: Record<DiagnosticItem['severity'], { label: string; tone: string; icon: typeof XCircle }> = {
  error: { label: '错误', tone: 'text-destructive', icon: XCircle },
  warning: { label: '警告', tone: 'text-warning', icon: XCircle },
  info: { label: '信息', tone: 'text-info', icon: XCircle },
}

const STATUS_META: Record<TestRunCase['status'], { label: string; tone: string; icon: typeof CheckCircle2 }> = {
  passed: { label: '通过', tone: 'text-success', icon: CheckCircle2 },
  failed: { label: '失败', tone: 'text-destructive', icon: XCircle },
  running: { label: '运行中', tone: 'text-info', icon: Loader2 },
  skipped: { label: '跳过', tone: 'text-muted-foreground', icon: CircleDashed },
}

/** Builds the brief handed to the Agent for a diagnostic. Pure; exported for tests. */
export function diagnosticHandoff(d: DiagnosticItem): HandToAgentPayload {
  return {
    kind: 'diagnostic',
    path: d.path,
    line: d.line,
    title: `${d.severity} ${d.source}: ${d.message}`,
    detail: `请修复 ${d.path}:${d.line} 的 ${d.source} 问题：${d.message}`,
    source: d.source,
  }
}

/** Builds the brief handed to the Agent for a failing test. Pure; exported for tests. */
export function testHandoff(t: TestRunCase): HandToAgentPayload {
  return {
    kind: 'test',
    path: t.file,
    title: `test ${t.name} ${t.status}`,
    detail: `请修复测试 ${t.file} › ${t.name}（${t.status}${t.error_excerpt ? `：${t.error_excerpt}` : ''}）。`,
    source: 'test-runner',
  }
}

/**
 * Inline Problems & Test Runner (item 2). Read-only by itself: every row can be handed to the Agent
 * with one click (`交给 Agent 修复`) — the IDE never edits files autonomously.
 */
export function ProblemsTestsPanel({
  diagnostics,
  tests,
  activePath,
  onJump,
  onHandToAgent,
  onRunTests,
  running = false,
}: ProblemsTestsPanelProps) {
  const [tab, setTab] = useState<PanelTab>('problems')
  const [filter, setFilter] = useState<ProblemsFilter>(activePath ? 'file' : 'all')
  const [handed, setHanded] = useState<Set<string>>(new Set())

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length
  const failedCount = tests.filter((t) => t.status === 'failed').length

  const fileDiags = useMemo(() => diagnostics.filter((d) => d.path === activePath), [diagnostics, activePath])
  const fileTests = useMemo(() => tests.filter((t) => t.file === activePath), [tests, activePath])

  const visibleDiags = useMemo(() => {
    let list = filter === 'file' ? fileDiags : diagnostics
    if (filter === 'error') list = list.filter((d) => d.severity === 'error')
    if (filter === 'warning') list = list.filter((d) => d.severity === 'warning')
    if (filter === 'info') list = list.filter((d) => d.severity === 'info')
    return [...list].sort((a, b) => (a.path === b.path ? a.line - b.line : a.path.localeCompare(b.path)))
  }, [diagnostics, fileDiags, filter])

  const visibleTests = useMemo(() => (filter === 'file' ? fileTests : tests), [tests, fileTests, filter])

  const hand = (key: string, payload: HandToAgentPayload) => {
    onHandToAgent?.(payload)
    setHanded((prev) => new Set(prev).add(key))
  }

  const badge = (n: number, tone: string) =>
    n > 0 ? <span className={`ml-1 rounded-sm bg-control px-1 font-mono text-[10px] tabular-nums ${tone}`}>{n}</span> : null

  return (
    <div data-testid="ide-problems-panel" className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="flex items-center justify-between border-b border-hairline px-2 py-1.5">
        <div role="tablist" aria-label="问题与测试" className="flex items-center gap-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'problems'}
            data-testid="ide-panel-tab-problems"
            onClick={() => setTab('problems')}
            className={`inline-flex h-6 items-center rounded-md px-2 text-[11px] font-medium ${
              tab === 'problems' ? 'bg-selected text-brand' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
            }`}
          >
            问题{badge(errorCount + warningCount, 'text-foreground')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'tests'}
            data-testid="ide-panel-tab-tests"
            onClick={() => setTab('tests')}
            className={`inline-flex h-6 items-center rounded-md px-2 text-[11px] font-medium ${
              tab === 'tests' ? 'bg-selected text-brand' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
            }`}
          >
            测试{badge(failedCount, 'text-destructive')}
          </button>
        </div>
        {tab === 'tests' && onRunTests ? (
          <button
            type="button"
            data-testid="ide-tests-run"
            onClick={onRunTests}
            disabled={running}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] text-foreground hover:bg-control-hover disabled:opacity-50"
          >
            <Play className={`h-3 w-3 ${running ? 'animate-spin' : ''}`} aria-hidden="true" />
            运行
          </button>
        ) : null}
      </div>

      {/* Filter chips */}
      <div className="flex items-center gap-0.5 overflow-x-auto border-b border-hairline px-1.5 py-1" role="group" aria-label="筛选">
        {(['all', 'file', 'error', 'warning', 'info'] as const).map((f) => {
          const active = filter === f
          const label = f === 'all' ? '全部' : f === 'file' ? '当前文件' : SEVERITY_META[f].label
          return (
            <button
              key={f}
              type="button"
              data-testid={`ide-panel-filter-${f}`}
              aria-pressed={active}
              disabled={f === 'file' && !activePath}
              onClick={() => setFilter(f)}
              className={`h-5 shrink-0 rounded-sm px-1.5 text-[10px] ${
                active ? 'bg-selected text-brand' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
              } disabled:opacity-40`}
            >
              {label}
            </button>
          )
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {tab === 'problems' ? (
          visibleDiags.length === 0 ? (
            <p data-testid="ide-problems-empty" className="px-2 py-4 text-center text-[11px] text-muted-foreground">
              {diagnostics.length === 0 ? '工作区无问题' : '当前筛选无问题'}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {visibleDiags.map((d) => {
                const meta = SEVERITY_META[d.severity]
                const Icon = meta.icon
                const key = `diag:${d.id}`
                const isActiveFile = d.path === activePath
                return (
                  <li key={d.id} data-testid={`ide-diag-${d.id}`} data-severity={d.severity} className="group rounded-md px-1.5 py-1 hover:bg-control-hover">
                    <button
                      type="button"
                      onClick={() => onJump(d.path, d.line)}
                      className="flex w-full items-start gap-1.5 text-left focus-visible:outline-none"
                      title={`${d.path}:${d.line}`}
                    >
                      <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${meta.tone}`} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[11.5px] leading-4 text-foreground">{d.message}</span>
                        <span className="block truncate font-mono text-[10px] text-muted-foreground">
                          <span className={isActiveFile ? 'text-brand' : ''}>{d.path}</span>
                          <span className="tabular-nums"> :{d.line}</span>
                          <span className="ml-1 rounded-sm bg-control px-1">{d.source}</span>
                        </span>
                      </span>
                    </button>
                    <div className="mt-0.5 flex items-center gap-1 pl-5">
                      <button
                        type="button"
                        data-testid={`ide-diag-hand-${d.id}`}
                        disabled={handed.has(key) || !onHandToAgent}
                        onClick={() => hand(key, diagnosticHandoff(d))}
                        className="inline-flex h-5 items-center gap-1 rounded-sm px-1.5 text-[10px] font-medium text-brand hover:bg-brand-soft disabled:opacity-50"
                      >
                        {handed.has(key) ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : <Bot className="h-3 w-3" aria-hidden="true" />}
                        {handed.has(key) ? '已交给 Agent' : '交给 Agent 修复'}
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )
        ) : visibleTests.length === 0 ? (
          <p data-testid="ide-tests-empty" className="px-2 py-4 text-center text-[11px] text-muted-foreground">
            {tests.length === 0 ? '尚未运行测试' : '当前文件无测试'}
          </p>
        ) : (
          <ul className="space-y-0.5" data-testid="ide-test-list">
            {visibleTests.map((t) => {
              const meta = STATUS_META[t.status]
              const Icon = meta.icon
              const key = `test:${t.id}`
              const canHand = t.status === 'failed' && onHandToAgent
              return (
                <li key={t.id} data-testid={`ide-test-${t.id}`} data-status={t.status} className="group rounded-md px-1.5 py-1 hover:bg-control-hover">
                  <button
                    type="button"
                    onClick={() => onJump(t.file, 1)}
                    className="flex w-full items-start gap-1.5 text-left focus-visible:outline-none"
                    title={t.file}
                  >
                    <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${meta.tone} ${t.status === 'running' ? 'animate-spin' : ''}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11.5px] leading-4 text-foreground">{t.name}</span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {t.file}
                        <span className="ml-1 tabular-nums">{t.duration_ms} ms</span>
                        <span className={`ml-1 rounded-sm bg-control px-1 ${meta.tone}`}>{meta.label}</span>
                      </span>
                      {t.error_excerpt ? (
                        <span data-testid={`ide-test-error-${t.id}`} className="mt-0.5 block rounded-sm bg-destructive/10 px-1.5 py-0.5 font-mono text-[10px] text-destructive">
                          {t.error_excerpt}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {t.status === 'failed' ? (
                    <div className="mt-0.5 flex items-center gap-1 pl-5">
                      <button
                        type="button"
                        data-testid={`ide-test-hand-${t.id}`}
                        disabled={handed.has(key) || !canHand}
                        onClick={() => hand(key, testHandoff(t))}
                        className="inline-flex h-5 items-center gap-1 rounded-sm px-1.5 text-[10px] font-medium text-brand hover:bg-brand-soft disabled:opacity-50"
                      >
                        {handed.has(key) ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : <Bot className="h-3 w-3" aria-hidden="true" />}
                        {handed.has(key) ? '已交给 Agent' : '交给 Agent 修复'}
                      </button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

export default ProblemsTestsPanel
