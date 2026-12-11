import { useEffect, useMemo, useState } from 'react'
import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'
import { CalendarClock, Check, Pause, Play, Plus, Trash } from 'lucide-react'
import { ConfirmDialog, StatusPill, type SemanticStatus } from '../../primitives'
import {
  BOT_ROLES,
  BOT_STATUS_LABEL,
  MEMORY_SOURCE_LABEL,
  MOCK_BOTS,
  MOCK_MEMORIES,
  MOCK_ROUTINES,
  RUNTIME_DISPLAY_NAME,
  WORKSPACE_MODES,
  botRoleLabel,
  type BotCardModel,
  type BotRole,
  type BotStatus,
  type MemoryModel,
  type RoutineModel,
  type WorkspaceMode,
} from './mock-data'
import {
  Card,
  Chip,
  FailClosedNotice,
  Field,
  SearchInput,
  btnGhostClass,
  btnOutlineClass,
  btnPrimaryClass,
  contentVisibilityAuto,
  formatCountdown,
  formatStamp,
  inputClass,
  matchesQuery,
  panelClass,
  selectClass,
  useMockMode,
  useNowMs,
} from './nav-pages-shared'

export interface BotsWorkspaceProps {
  className?: string
  /** Test-only override; defaults to `isExplicitMockMode()`. */
  mockMode?: boolean
  /** Test-only deterministic clock. */
  nowMs?: number
}

const STATUS_SPEC: Record<Exclude<BotStatus, 'idle'>, { status: SemanticStatus }> = {
  working: { status: 'working' },
  blocked: { status: 'needs_you' },
  offline: { status: 'failed' },
}

function BotStatusBadge({ status }: { status: BotStatus }) {
  if (status === 'idle') {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-hairline bg-control px-2 py-0.5 text-xs font-medium leading-4 text-muted-foreground">
        <span aria-hidden="true" className="font-mono text-xs">·</span>
        <span>{BOT_STATUS_LABEL.idle}</span>
      </span>
    )
  }
  return <StatusPill status={STATUS_SPEC[status].status} label={BOT_STATUS_LABEL[status]} />
}

interface RecruitDraft {
  name: string
  role: BotRole
  runtime: AgentRuntimeId
  workspace_mode: WorkspaceMode
}

const EMPTY_DRAFT: RecruitDraft = { name: '', role: 'coder', runtime: 'codex', workspace_mode: 'worktree' }

interface RecruitDialogProps {
  open: boolean
  onClose: () => void
  onRecruit: (draft: RecruitDraft, launch: boolean) => void
}

function RecruitDialog({ open, onClose, onRecruit }: RecruitDialogProps) {
  const [draft, setDraft] = useState<RecruitDraft>(EMPTY_DRAFT)
  const [showNameError, setShowNameError] = useState(false)
  const nameValid = draft.name.trim().length > 0

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  useEffect(() => {
    if (open) {
      setDraft(EMPTY_DRAFT)
      setShowNameError(false)
    }
  }, [open])

  if (!open) return null

  const submit = (launch: boolean) => {
    if (!nameValid) {
      setShowNameError(true)
      return
    }
    onRecruit({ ...draft, name: draft.name.trim() }, launch)
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="recruit-dialog-title"
      data-testid="recruit-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit(false)
        }}
        className="flex w-full max-w-lg flex-col gap-4 rounded-lg border border-hairline bg-card p-5 shadow-hud-lift"
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <h3 id="recruit-dialog-title" className="text-base font-semibold text-foreground">
              招募 Bot / 快速启动
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">创建一个新的 Bot 能力卡；可立即启动首个任务。</p>
          </div>
          <button
            type="button"
            data-testid="recruit-cancel"
            onClick={onClose}
            aria-label="关闭"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <Field label="名称" htmlFor="recruit-name" hint={showNameError ? '名称不能为空' : undefined}>
          <input
            id="recruit-name"
            data-testid="recruit-name"
            type="text"
            autoFocus
            value={draft.name}
            onChange={(e) => {
              setDraft((d) => ({ ...d, name: e.target.value }))
              if (showNameError && e.target.value.trim()) setShowNameError(false)
            }}
            placeholder="例如：Polaris · 代码实现"
            aria-invalid={showNameError || undefined}
            className={`${inputClass} ${showNameError ? 'border-destructive' : ''}`}
          />
        </Field>
        {showNameError ? (
          <p data-testid="recruit-name-error" role="alert" className="-mt-2 text-[11px] text-destructive">
            请填写 Bot 名称
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="角色" htmlFor="recruit-role">
            <select
              id="recruit-role"
              data-testid="recruit-role"
              value={draft.role}
              onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value as BotRole }))}
              className={selectClass}
            >
              {BOT_ROLES.map((r) => (
                <option key={r.id} value={r.id}>{r.label}</option>
              ))}
            </select>
          </Field>
          <Field label="运行时" htmlFor="recruit-runtime">
            <select
              id="recruit-runtime"
              data-testid="recruit-runtime"
              value={draft.runtime}
              onChange={(e) => setDraft((d) => ({ ...d, runtime: e.target.value as AgentRuntimeId }))}
              className={selectClass}
            >
              {AGENT_RUNTIME_IDS.map((rt) => (
                <option key={rt} value={rt}>{RUNTIME_DISPLAY_NAME[rt]} · {rt}</option>
              ))}
            </select>
          </Field>
        </div>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-xs font-medium text-muted-foreground">工作区模式</legend>
          <div className="flex flex-col gap-1.5">
            {WORKSPACE_MODES.map((m) => {
              const active = draft.workspace_mode === m.id
              return (
                <label
                  key={m.id}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition-colors ${
                    active ? 'border-brand/40 bg-selected' : 'border-hairline bg-surface-raised hover:bg-control-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="recruit-mode"
                    data-testid={`recruit-mode-${m.id}`}
                    value={m.id}
                    checked={active}
                    onChange={() => setDraft((d) => ({ ...d, workspace_mode: m.id }))}
                    className="mt-0.5 accent-brand"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-xs font-medium text-foreground">{m.label}</span>
                    <span className="text-[11px] text-muted-foreground">{m.hint}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline pt-3">
          <button type="button" data-testid="recruit-dismiss" onClick={onClose} className={btnGhostClass}>
            取消
          </button>
          <button type="submit" data-testid="recruit-submit" className={btnOutlineClass}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>招募</span>
          </button>
          <button type="button" data-testid="recruit-submit-launch" onClick={() => submit(true)} className={btnPrimaryClass}>
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>招募并启动</span>
          </button>
        </footer>
      </form>
    </div>
  )
}

export function BotsWorkspace({ className = '', mockMode, nowMs }: BotsWorkspaceProps) {
  const mock = useMockMode(mockMode)
  const now = useNowMs(nowMs)
  const [bots, setBots] = useState<BotCardModel[]>(MOCK_BOTS)
  const [routines, setRoutines] = useState<RoutineModel[]>(MOCK_ROUTINES)
  const [memories, setMemories] = useState<MemoryModel[]>(MOCK_MEMORIES)
  const [query, setQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState<'all' | BotRole>('all')
  const [recruitOpen, setRecruitOpen] = useState(false)
  const [memoryBotId, setMemoryBotId] = useState<string>(MOCK_MEMORIES[0]?.bot_id ?? '')
  const [pendingDelete, setPendingDelete] = useState<MemoryModel | null>(null)
  const [lastAction, setLastAction] = useState<string | null>(null)

  const filteredBots = useMemo(
    () =>
      bots.filter(
        (bot) =>
          (roleFilter === 'all' || bot.role === roleFilter) &&
          matchesQuery(query, bot.name, botRoleLabel(bot.role), bot.runtime, bot.summary, bot.id),
      ),
    [bots, query, roleFilter],
  )

  const botNameById = useMemo(() => new Map(bots.map((b) => [b.id, b.name])), [bots])
  const memoryBots = useMemo(() => {
    const ids = Array.from(new Set(memories.map((m) => m.bot_id)))
    return ids
      .map((id) => ({ id, name: botNameById.get(id) ?? id, count: memories.filter((m) => m.bot_id === id).length }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [memories, botNameById])
  const activeMemoryBot = memoryBots.some((b) => b.id === memoryBotId) ? memoryBotId : (memoryBots[0]?.id ?? '')
  const activeMemories = memories.filter((m) => m.bot_id === activeMemoryBot)

  const roleCounts = useMemo(() => {
    const acc: Record<string, number> = { all: bots.length }
    for (const bot of bots) acc[bot.role] = (acc[bot.role] ?? 0) + 1
    return acc
  }, [bots])

  const handleRecruit = (draft: RecruitDraft, launch: boolean) => {
    const next: BotCardModel = {
      id: `bot-${String(bots.length + 1).padStart(2, '0')}`,
      name: draft.name,
      role: draft.role,
      runtime: draft.runtime,
      workspace_mode: draft.workspace_mode,
      status: launch ? 'working' : 'idle',
      summary: launch ? '正在启动首个任务…' : '刚招募，等待首个任务',
      tasks_done: 0,
    }
    setBots((prev) => [next, ...prev])
    setRoleFilter('all')
    setQuery('')
    setRecruitOpen(false)
    setLastAction(`${launch ? '已招募并启动' : '已招募'} Bot「${draft.name}」 · ${botRoleLabel(draft.role)} · ${draft.runtime}`)
  }

  const toggleRoutine = (routine: RoutineModel) => {
    setRoutines((prev) =>
      prev.map((r) => (r.id === routine.id ? { ...r, enabled: !r.enabled } : r)),
    )
    setLastAction(`${routine.enabled ? '已暂停' : '已启用'}例程「${routine.name}」`)
  }

  const confirmDeleteMemory = () => {
    if (!pendingDelete) return
    setMemories((prev) => prev.filter((m) => m.id !== pendingDelete.id))
    setLastAction(`已删除记忆「${pendingDelete.content.slice(0, 24)}…」`)
    setPendingDelete(null)
  }

  if (!mock) {
    return (
      <FailClosedNotice
        testId="bots-workspace"
        title="Bots 工作台等待控制面数据"
        description="严格 Fail-Closed 实时模式：未展示任何模拟 Bot、例程或项目记忆。"
      />
    )
  }

  return (
    <section
      data-testid="bots-workspace"
      aria-label="Bots 能力甲板、例程与项目记忆"
      className={`flex flex-col gap-4 ${className}`}
    >
      {lastAction ? (
        <p role="status" data-testid="bots-action-log" className="rounded-md border border-hairline bg-surface-raised px-3 py-2 text-xs text-foreground">
          <Check className="mr-1.5 inline h-3.5 w-3.5 text-success" aria-hidden="true" />
          {lastAction}
        </p>
      ) : null}

      <Card
        title="Bot 能力甲板"
        subtitle={`${filteredBots.length} / ${bots.length} 个 Bot · 长列表启用 content-visibility: auto`}
        right={
          <button type="button" data-testid="recruit-open-btn" onClick={() => setRecruitOpen(true)} className={btnPrimaryClass}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>招募 Bot</span>
          </button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="搜索名称、角色、运行时…"
              ariaLabel="搜索 Bot"
              testId="bot-search"
            />
            <div role="group" aria-label="按角色筛选" className="flex flex-wrap items-center gap-1.5">
              <Chip active={roleFilter === 'all'} onClick={() => setRoleFilter('all')} count={roleCounts.all} testId="bot-role-all">
                全部角色
              </Chip>
              {BOT_ROLES.map((r) => (
                <Chip
                  key={r.id}
                  active={roleFilter === r.id}
                  onClick={() => setRoleFilter(r.id)}
                  count={roleCounts[r.id] ?? 0}
                  testId={`bot-role-${r.id}`}
                >
                  {r.label}
                </Chip>
              ))}
            </div>
          </div>

          {filteredBots.length === 0 ? (
            <div data-testid="bot-deck-empty" className="rounded-md border border-dashed border-hairline bg-surface-sunken px-4 py-8 text-center text-xs text-muted-foreground">
              没有匹配的 Bot；试试清空搜索或切换角色。
            </div>
          ) : null}

          <ul aria-label="Bot 列表" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filteredBots.map((bot) => (
              <li
                key={bot.id}
                data-testid="bot-card"
                data-bot-id={bot.id}
                data-bot-role={bot.role}
                data-content-visibility="auto"
                style={contentVisibilityAuto}
                className={`flex flex-col gap-2 p-3 ${panelClass}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm font-semibold text-foreground">{bot.name}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {botRoleLabel(bot.role)} · <span className="font-mono">{bot.runtime}</span>
                    </span>
                  </div>
                  <BotStatusBadge status={bot.status} />
                </div>
                <p className="line-clamp-2 text-xs text-muted-foreground">{bot.summary}</p>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="rounded-sm border border-hairline bg-control px-1.5 py-0.5">
                    {WORKSPACE_MODES.find((m) => m.id === bot.workspace_mode)?.label ?? bot.workspace_mode}
                  </span>
                  <span className="font-mono">已完成 {bot.tasks_done}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card
          title={
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="h-4 w-4 text-brand" aria-hidden="true" />
              例程 / Cron 计划
            </span>
          }
          subtitle={`${routines.filter((r) => r.enabled).length} / ${routines.length} 启用中`}
          className="lg:col-span-7"
          bodyClassName="flex flex-col gap-2"
        >
          {routines.map((routine) => (
            <div
              key={routine.id}
              data-testid={`routine-card-${routine.id}`}
              data-enabled={routine.enabled ? 'true' : 'false'}
              className={`flex flex-col gap-2 rounded-md border px-3 py-2.5 ${routine.enabled ? 'border-hairline bg-surface-raised' : 'border-hairline bg-surface-sunken opacity-80'}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">{routine.name}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {routine.cron} · {botNameById.get(routine.bot_id) ?? routine.bot_id}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={routine.enabled}
                  aria-label={`${routine.enabled ? '暂停' : '启用'}例程 ${routine.name}`}
                  data-testid={`routine-toggle-${routine.id}`}
                  onClick={() => toggleRoutine(routine)}
                  className={`inline-flex h-7 min-w-14 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    routine.enabled
                      ? 'border-brand/40 bg-selected text-brand'
                      : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
                  }`}
                >
                  {routine.enabled ? <Pause className="h-3 w-3" aria-hidden="true" /> : <Play className="h-3 w-3" aria-hidden="true" />}
                  <span>{routine.enabled ? '运行中' : '已暂停'}</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  下次运行：
                  <span data-testid={`routine-countdown-${routine.id}`} className="ml-1 font-mono text-foreground">
                    {routine.enabled ? formatCountdown(routine.next_run_at, now) : '已暂停'}
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  上次：
                  <RoutineResultBadge result={routine.last_result} />
                  {routine.last_run_at ? <span>{formatStamp(routine.last_run_at)}</span> : null}
                </span>
              </div>
            </div>
          ))}
        </Card>

        <Card
          title="项目记忆检查器"
          subtitle={`${memories.length} 条记忆 · 来源可追溯`}
          className="lg:col-span-5"
          right={
            memoryBots.length > 0 ? (
              <select
                aria-label="选择 Bot 查看记忆"
                data-testid="memory-bot-select"
                value={activeMemoryBot}
                onChange={(e) => setMemoryBotId(e.target.value)}
                className={`${selectClass} h-7 max-w-[11rem]`}
              >
                {memoryBots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}（{b.count}）
                  </option>
                ))}
              </select>
            ) : undefined
          }
          bodyClassName="flex flex-col gap-2"
        >
          {activeMemories.length === 0 ? (
            <div data-testid="memory-empty" className="rounded-md border border-dashed border-hairline bg-surface-sunken px-4 py-6 text-center text-xs text-muted-foreground">
              该 Bot 暂无项目记忆
            </div>
          ) : null}
          <ul aria-label="记忆条目" className="flex flex-col gap-2">
            {activeMemories.map((memory) => (
              <li
                key={memory.id}
                data-testid={`memory-entry-${memory.id}`}
                className={`flex flex-col gap-1.5 rounded-md border px-3 py-2 ${memory.pinned ? 'border-brand/30 bg-brand-soft' : 'border-hairline bg-surface-raised'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs text-foreground">{memory.content}</p>
                  <button
                    type="button"
                    data-testid={`memory-delete-${memory.id}`}
                    aria-label={`删除记忆 ${memory.id}`}
                    onClick={() => setPendingDelete(memory)}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Trash className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  {memory.pinned ? (
                    <span className="rounded-sm bg-brand px-1.5 py-0.5 font-mono text-[10px] text-brand-foreground">PIN</span>
                  ) : null}
                  <span data-testid={`memory-source-${memory.id}`}>
                    来源：{MEMORY_SOURCE_LABEL[memory.source.kind]} · <span className="font-mono">{memory.source.ref}</span> · {formatStamp(memory.source.captured_at)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <RecruitDialog open={recruitOpen} onClose={() => setRecruitOpen(false)} onRecruit={handleRecruit} />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除项目记忆？"
        description={
          pendingDelete
            ? `将永久删除来自「${pendingDelete.source.ref}」的记忆，此操作不可撤销。`
            : ''
        }
        confirmLabel="删除"
        destructive
        onConfirm={confirmDeleteMemory}
        onCancel={() => setPendingDelete(null)}
      />
    </section>
  )
}

function RoutineResultBadge({ result }: { result: RoutineModel['last_result'] }) {
  const spec: Record<RoutineModel['last_result'], { status: SemanticStatus; label: string }> = {
    ok: { status: 'done', label: '成功' },
    failed: { status: 'failed', label: '失败' },
    unknown: { status: 'unknown', label: '未知' },
  }
  return <StatusPill status={spec[result].status} label={spec[result].label} />
}
