import { useMemo, useState } from 'react'
import { BookOpen, Search, ShieldCheck, X } from 'lucide-react'

export interface ChangelogAdrEntry {
  id: string
  kind: 'adr' | 'changelog'
  code: string
  title: string
  status: string
  summary: string
  invariants: string[]
}

export const BUILTIN_CHANGELOG_ADR_ENTRIES: ChangelogAdrEntry[] = [
  {
    id: 'adr-0005',
    kind: 'adr',
    code: 'ADR-0005',
    title: 'lares-node 零监听端口与 stdio NDJSON 契约',
    status: 'Accepted',
    summary: '多机执行节点不开放任何 TCP/HTTP 监听端口，仅通过标准输入输出与控制面通信。',
    invariants: ['零监听端口', '隧道目标默认仅限回环地址', 'CGO_ENABLED=0 静态二进制'],
  },
  {
    id: 'adr-0009',
    kind: 'adr',
    code: 'ADR-0009',
    title: '禁止重型编辑器/IDE 壳，保持只读审阅与轻量 Diff',
    status: 'Accepted',
    summary: '禁止引入 Monaco、CodeMirror、TipTap、TanStack、Redux、dnd-kit；代码与 Diff 保持轻量只读。',
    invariants: ['纯 React 19 + Tailwind v4 Diff', '一键拉起本地 VS Code/Cursor'],
  },
  {
    id: 'adr-0010',
    kind: 'adr',
    code: 'ADR-0010',
    title: '预览 Origin 隔离与外部导出 DLP 脱敏',
    status: 'Accepted',
    summary: 'Web 预览转发不得暴露 Hub 主站 pa_session Cookie 或 localStorage；外部导出强制脱敏。',
    invariants: ['录屏遮罩', '内核系统路径拦截 (/etc/shadow, /proc)', '剪贴板历史环仅存内存'],
  },
  {
    id: 'adr-0011',
    kind: 'adr',
    code: 'ADR-0011',
    title: 'Fail-Closed 与未知不归零原则',
    status: 'Accepted',
    summary: '未带 ?mode=mock 不得静默回退假数据；状态未知时只能对账展示 unknown，不得归零或盲目重试。',
    invariants: ['Goal 完成必须有 CompletionEvidence', 'ContextBudget 支持 unknown 状态'],
  },
  {
    id: 'adr-0012',
    kind: 'adr',
    code: 'ADR-0012',
    title: 'UI 样式与语义令牌门禁',
    status: 'Accepted',
    summary: 'Web 禁止裸 CSS 选择器与硬编码十六进制颜色，统一通过 check-ui-selectors.mjs 检查。',
    invariants: ['零裸 CSS 选择器', '零硬编码十六进制颜色', '仅使用 Graphite 语义令牌'],
  },
  {
    id: 'changelog-v2',
    kind: 'changelog',
    code: 'v2.0-ux',
    title: 'Studio UX Polish v2（13 项工作台增强）',
    status: 'Released',
    summary: '新增工作区预设、并排 Diff、Markdown 导出、快捷键 HUD、专注模式、随手记与增强底栏。',
    invariants: ['不碰撞 32px 拖拽栏与 40px 顶部胶囊', '完整键盘可访问性与 prefers-reduced-motion 支持'],
  },
]

export interface ReleaseNotesChangelogProps {
  entries?: ChangelogAdrEntry[]
  className?: string
}

export function ReleaseNotesChangelog({
  entries = BUILTIN_CHANGELOG_ADR_ENTRIES,
  className = '',
}: ReleaseNotesChangelogProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filterKind, setFilterKind] = useState<'all' | 'adr' | 'changelog'>('all')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter((entry) => {
      if (filterKind !== 'all' && entry.kind !== filterKind) return false
      if (!q) return true
      return (
        entry.code.toLowerCase().includes(q) ||
        entry.title.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        entry.invariants.some((inv) => inv.toLowerCase().includes(q))
      )
    })
  }, [entries, filterKind, query])

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="变更日志与架构决策 ADR"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
        <span>ADR / 日志</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Changelog 与 ADR 浏览器"
          className="fixed right-3 bottom-12 z-50 flex max-h-[28rem] w-[26rem] max-w-[calc(100vw-1.5rem)] flex-col rounded-lg border border-hairline bg-card text-card-foreground shadow-hud-lift"
        >
          <div className="flex items-center justify-between border-b border-hairline px-3 py-2">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-brand" />
              <span className="text-xs font-semibold text-foreground">架构决策 (ADR) 与更新日志</span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭 ADR 浏览器"
              className="rounded p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-2 border-b border-hairline p-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索 ADR 编号、标题或不变量..."
                aria-label="搜索 ADR 与更新日志"
                className="h-7 w-full rounded-md border border-hairline bg-surface-sunken pl-8 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'adr', label: 'ADR 决策' },
                  { id: 'changelog', label: '更新日志' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterKind(tab.id)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    filterKind === tab.id
                      ? 'bg-selected text-foreground'
                      : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
            {filtered.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">未找到匹配的 ADR 或日志</div>
            ) : (
              filtered.map((entry) => (
                <article
                  key={entry.id}
                  className="rounded-md border border-hairline bg-surface-raised p-2.5"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold text-foreground">
                      {entry.code}
                    </span>
                    <span className="text-[10px] font-medium text-success">{entry.status}</span>
                  </div>
                  <h4 className="text-xs font-semibold text-foreground">{entry.title}</h4>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{entry.summary}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {entry.invariants.map((inv) => (
                      <span
                        key={inv}
                        className="rounded border border-hairline bg-surface-sunken px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {inv}
                      </span>
                    ))}
                  </div>
                </article>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
