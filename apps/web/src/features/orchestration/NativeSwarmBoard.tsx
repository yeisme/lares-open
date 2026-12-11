import { useMemo, useState, type FormEvent } from 'react'
import {
  AGENT_RUNTIME_IDS,
  supportsNativeSwarm,
  type AgentRuntimeId,
} from '@pa/contracts'
import { AtSign, Check, GitFork, Lock, Network, Play, Send, X } from 'lucide-react'
import { InlineError, StatusPill } from '../../primitives'
import {
  RUNTIME_DISPLAY_NAMES,
  SWARM_MESSAGE_FILTERS,
  SWARM_UNSUPPORTED_COPY,
  matchesSwarmMessageFilter,
  subagentStore,
  useOrchestrationState,
  type SwarmMessageFilterKind,
} from './subagent-store'

const MESSAGE_FILTER_LABELS: Record<SwarmMessageFilterKind, string> = {
  all: 'All',
  mention: '@mention',
  worker: 'worker',
}

export interface NativeSwarmBoardProps {
  onFocusSubagentTree?: () => void
  className?: string
}

export function NativeSwarmBoard({
  onFocusSubagentTree,
  className = '',
}: NativeSwarmBoardProps) {
  const activeRuntime = useOrchestrationState((s) => s.activeRuntime)
  const swarmBoard = useOrchestrationState((s) => s.swarmBoard)
  const swarmLoading = useOrchestrationState((s) => s.swarmLoading)
  const swarmError = useOrchestrationState((s) => s.swarmError)
  const swarmMessageFilter = useOrchestrationState((s) => s.swarmMessageFilter)
  const [title, setTitle] = useState('M4 协作群集')
  const [draft, setDraft] = useState('')
  const [draftTo, setDraftTo] = useState('all')
  const [posting, setPosting] = useState(false)
  const [postFeedback, setPostFeedback] = useState<string | null>(null)

  const isSwarmCapable = supportsNativeSwarm(activeRuntime)

  const filteredMessages = useMemo(
    () =>
      (swarmBoard?.messages ?? []).filter((msg) =>
        matchesSwarmMessageFilter(msg, swarmMessageFilter),
      ),
    [swarmBoard, swarmMessageFilter],
  )

  const handleSelectRuntime = (runtime: AgentRuntimeId) => {
    subagentStore.setActiveRuntime(runtime)
  }

  const handleLaunch = () => {
    if (!isSwarmCapable) return
    void subagentStore.launchSwarm(activeRuntime, title)
  }

  const handlePostMessage = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isSwarmCapable) return
    setPosting(true)
    setPostFeedback(null)
    const res = await subagentStore.postSwarmMessage(draft, draftTo)
    setPosting(false)
    if (res.ok) {
      setDraft('')
      setPostFeedback(`已发布 #${res.seq}（不污染主转录）。`)
    } else if (res.reason === 'unsupported_runtime') {
      setPostFeedback(SWARM_UNSUPPORTED_COPY)
    } else if (res.reason === 'no_active_board') {
      setPostFeedback('没有活跃的群集面板，请先启动 Native Swarm。')
    }
  }

  return (
    <section
      data-testid="native-swarm-board"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-3">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Native Swarm 能力矩阵（能力诚实门禁）
            </h2>
            <p className="text-xs text-muted-foreground">
              仅 agy 与 kimi 原生支持群集消息板；其余运行时默认使用 Subagent Tree（depth 1..2）。
            </p>
          </div>
        </div>
        <StatusPill
          status={isSwarmCapable ? 'done' : 'unknown'}
          label={
            isSwarmCapable
              ? `${activeRuntime} 支持 Native Swarm`
              : `${activeRuntime} 仅支持子代理树`
          }
        />
      </header>

      <div className="overflow-x-auto">
        <table
          data-testid="swarm-capability-matrix"
          className="w-full border-collapse text-left text-xs"
        >
          <thead>
            <tr className="border-b border-hairline text-muted-foreground">
              <th className="py-2 pr-3 font-medium">运行时</th>
              <th className="px-3 py-2 font-medium">Native Swarm</th>
              <th className="px-3 py-2 font-medium">Subagent Tree (1..2)</th>
              <th className="px-3 py-2 font-medium">/btw 零污染</th>
              <th className="pl-3 py-2 text-right font-medium">选择</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {AGENT_RUNTIME_IDS.map((runtime) => {
              const capable = supportsNativeSwarm(runtime)
              const selected = runtime === activeRuntime
              return (
                <tr
                  key={runtime}
                  data-testid={`capability-row-${runtime}`}
                  data-swarm-capable={capable ? 'true' : 'false'}
                  className={selected ? 'bg-selected' : 'hover:bg-control'}
                >
                  <td className="py-2 pr-3">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-medium text-foreground">
                        {runtime}
                      </span>
                      <span className="text-muted-foreground">
                        {RUNTIME_DISPLAY_NAMES[runtime]}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    {capable ? (
                      <span className="inline-flex items-center gap-1 font-medium text-success">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        原生支持
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        不支持
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-foreground">支持</td>
                  <td className="px-3 py-2 text-foreground">支持</td>
                  <td className="pl-3 py-2 text-right">
                    <button
                      type="button"
                      data-testid={`select-runtime-${runtime}`}
                      aria-pressed={selected}
                      onClick={() => handleSelectRuntime(runtime)}
                      className={`h-6 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        selected
                          ? 'bg-brand text-brand-foreground'
                          : 'border border-hairline bg-control text-foreground hover:bg-control-hover'
                      }`}
                    >
                      {selected ? '当前选中' : '切换'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {swarmError ? <InlineError error={swarmError} /> : null}

      <div className="rounded-md border border-hairline bg-surface-raised p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isSwarmCapable ? (
              <Play className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            ) : (
              <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="text-xs font-medium text-foreground">
              当前运行时：<span className="font-mono">{activeRuntime}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSwarmCapable ? (
              <input
                type="text"
                aria-label="群集标题"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="h-7 w-44 rounded-md border border-hairline bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            ) : null}

            <button
              type="button"
              data-testid="swarm-launch-button"
              disabled={!isSwarmCapable || swarmLoading}
              onClick={handleLaunch}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-control disabled:text-muted-foreground disabled:opacity-60"
            >
              <span>{swarmLoading ? '启动中...' : '启动 Native Swarm'}</span>
            </button>
          </div>
        </div>

        {!isSwarmCapable ? (
          <div
            data-testid="swarm-unsupported-banner"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-surface-sunken px-3 py-2.5 text-xs"
          >
            <div className="flex flex-col gap-0.5">
              <span className="font-medium text-foreground">
                {SWARM_UNSUPPORTED_COPY}
              </span>
              <span className="text-muted-foreground">
                请使用上方的 Subagent Tree（角色泳道，depth 1..2）编排 {activeRuntime} 子代理，或切换至 agy / kimi 启用原生群集。
              </span>
            </div>
            {onFocusSubagentTree ? (
              <button
                type="button"
                data-testid="swarm-fallback-subagent-btn"
                onClick={onFocusSubagentTree}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
                <span>改用子代理树</span>
              </button>
            ) : null}
          </div>
        ) : swarmBoard && swarmBoard.runtime === activeRuntime ? (
          <div
            data-testid="swarm-active-board"
            className="mt-3 flex flex-col gap-3 rounded-md border border-hairline bg-background p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                {swarmBoard.title}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {swarmBoard.members.length} members · {swarmBoard.messages.length} msgs
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {swarmBoard.members.map((member) => (
                <div
                  key={member.name}
                  className="rounded-md border border-hairline bg-surface-raised p-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium text-foreground">
                      @{member.name}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {member.state}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                    {member.model} · {member.workspace_mode}
                  </div>
                  {member.last_summary ? (
                    <p className="mt-1 text-muted-foreground">{member.last_summary}</p>
                  ) : null}
                </div>
              ))}
            </div>
            {swarmBoard.messages.length > 0 ? (
              <div
                data-testid="swarm-message-board"
                className="flex flex-col gap-2 border-t border-hairline pt-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    data-testid="swarm-message-filter"
                    role="tablist"
                    aria-label="群集消息筛选"
                    className="flex flex-wrap items-center gap-1"
                  >
                    {SWARM_MESSAGE_FILTERS.map((filter) => {
                      const active = swarmMessageFilter === filter
                      const count =
                        filter === 'all'
                          ? swarmBoard.messages.length
                          : swarmBoard.messages.filter((m) => matchesSwarmMessageFilter(m, filter)).length
                      return (
                        <button
                          key={filter}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          data-testid={`swarm-message-filter-${filter}`}
                          onClick={() => subagentStore.setSwarmMessageFilter(filter)}
                          className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            active
                              ? 'border-brand/50 bg-brand-soft font-medium text-brand'
                              : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
                          }`}
                        >
                          {filter === 'mention' ? (
                            <AtSign className="h-3 w-3" aria-hidden="true" />
                          ) : null}
                          <span>{MESSAGE_FILTER_LABELS[filter]}</span>
                          <span
                            data-testid={`swarm-message-filter-count-${filter}`}
                            className="text-[10px] tabular-nums opacity-80"
                          >
                            {count}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    显示 {filteredMessages.length} / {swarmBoard.messages.length}
                  </span>
                </div>

                <ul data-testid="swarm-message-list" className="flex flex-col gap-1 font-mono text-[11px]" role="list">
                  {filteredMessages.length === 0 ? (
                    <li className="rounded-md bg-surface-sunken px-2 py-1.5 text-muted-foreground">
                      当前筛选下没有消息。
                    </li>
                  ) : (
                    filteredMessages.map((msg) => (
                      <li
                        key={msg.seq}
                        data-testid="swarm-message"
                        data-seq={msg.seq}
                        data-from={msg.from}
                        data-to={msg.to}
                        className="flex flex-wrap items-baseline gap-1 rounded-md bg-surface-sunken px-2 py-1 text-muted-foreground"
                      >
                        <span>#{msg.seq}</span>
                        <span className="font-medium text-foreground">{msg.from}</span>
                        <span>→</span>
                        <span className="text-foreground">{msg.to}</span>
                        <span className="min-w-0 flex-1 break-words">{msg.text}</span>
                      </li>
                    ))
                  )}
                </ul>

                {/* Interactive post: only reachable on an AGY/Kimi active board. */}
                <form
                  data-testid="swarm-message-compose"
                  onSubmit={handlePostMessage}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <input
                    type="text"
                    aria-label="群集消息"
                    data-testid="swarm-message-input"
                    value={draft}
                    disabled={posting}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="发布到群集（可用 @成员名 提及）..."
                    className="h-7 min-w-32 flex-1 rounded-md border border-hairline bg-surface-sunken px-2 text-[11px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  />
                  <select
                    aria-label="目标成员"
                    data-testid="swarm-message-to"
                    value={draftTo}
                    disabled={posting}
                    onChange={(e) => setDraftTo(e.target.value)}
                    className="h-7 rounded-md border border-hairline bg-surface-sunken px-1.5 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="all">all</option>
                    {swarmBoard.members.map((m) => (
                      <option key={m.name} value={m.name}>
                        @{m.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    data-testid="swarm-message-submit"
                    disabled={posting || draft.trim().length === 0}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-brand px-2.5 text-[11px] font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3 w-3" aria-hidden="true" />
                    <span>{posting ? '发送中...' : '发送'}</span>
                  </button>
                  {postFeedback ? (
                    <span
                      data-testid="swarm-message-feedback"
                      className="w-full text-[11px] text-success"
                    >
                      {postFeedback}
                    </span>
                  ) : null}
                </form>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="mt-2.5 text-xs text-muted-foreground">
            {activeRuntime} 支持 Exclusive Native Swarm。点击「启动 Native Swarm」调用{' '}
            <span className="font-mono">POST /api/v1/mira/swarm/validate</span> 校验并创建协作面板。
          </p>
        )}
      </div>
    </section>
  )
}
