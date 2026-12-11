import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { RefreshCw, Send } from 'lucide-react'
import { useAppState } from '../../app/app-store'
import { StatusPill } from '../../primitives'
import {
  herdrStore,
  useHerdrState,
  type HerdrMachineOption,
  type MiraReplyChoice,
} from './herdr-store'
import { HerdrSessionList } from './HerdrSessionList'
import { HerdrTranscript } from './HerdrTranscript'
import { TerminalFlip, TerminalFlipButton } from './TerminalFlip'
import type { XtermModuleLike } from './TerminalSurface'

export interface HerdrWorkspaceProps {
  /** Optional extra machines (e.g. sleeping devices or SSH hosts) merged with bootstrap ssh_hosts. */
  extraMachines?: readonly HerdrMachineOption[]
  /** Automatically fetch sessions on mount (defaults to true; set false for manual test hydration). */
  autoLoad?: boolean
  /** Optional fetch implementation override for deterministic testing. */
  fetchImpl?: typeof fetch
  /** Optional query string override (e.g. `?mode=mock`) for deterministic testing. */
  search?: string
  /** Optional teardown callback forwarded to TerminalSurface when flipped terminal unmounts. */
  onTerminalTeardown?: () => void
  /** Optional lazy xterm loader override forwarded to TerminalSurface. */
  loadXterm?: () => Promise<XtermModuleLike | null>
}

export function HerdrWorkspace({
  extraMachines = [],
  autoLoad = true,
  fetchImpl,
  search,
  onTerminalTeardown,
  loadXterm,
}: HerdrWorkspaceProps) {
  const bootstrapSshHosts = useAppState((s) => s.bootstrap?.ssh_hosts ?? [])

  const selectedMachineId = useHerdrState((s) => s.selectedMachineId)
  const workspaceFilter = useHerdrState((s) => s.workspaceFilter)
  const available = useHerdrState((s) => s.available)
  const unavailableReason = useHerdrState((s) => s.unavailableReason)
  const sessions = useHerdrState((s) => s.sessions)
  const sessionsLoading = useHerdrState((s) => s.sessionsLoading)
  const sessionsError = useHerdrState((s) => s.sessionsError)
  const selectedSessionId = useHerdrState((s) => s.selectedSessionId)
  const transcriptBySession = useHerdrState((s) => s.transcriptBySession)
  const transcriptLoading = useHerdrState((s) => s.transcriptLoading)
  const transcriptError = useHerdrState((s) => s.transcriptError)
  const replyPending = useHerdrState((s) => s.replyPending)
  const replyGuardNotice = useHerdrState((s) => s.replyGuardNotice)
  const terminalFlipped = useHerdrState((s) => s.terminalFlipped)

  const [replyText, setReplyText] = useState('')

  const machines = useMemo<HerdrMachineOption[]>(() => {
    const list: HerdrMachineOption[] = [
      { id: 'local', label: 'This computer', kind: 'local' },
    ]
    const seen = new Set<string>(['local'])
    for (const host of bootstrapSshHosts) {
      if (seen.has(host.alias)) continue
      seen.add(host.alias)
      list.push({
        id: host.alias,
        label: host.alias,
        kind: 'ssh',
        subtitle: host.hostname ? `${host.user ? `${host.user}@` : ''}${host.hostname}` : undefined,
      })
    }
    for (const extra of extraMachines) {
      if (seen.has(extra.id)) continue
      seen.add(extra.id)
      list.push(extra)
    }
    return list
  }, [bootstrapSshHosts, extraMachines])

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  )

  const activeTranscript = selectedSessionId ? (transcriptBySession[selectedSessionId] ?? null) : null

  const refreshSessions = useCallback(() => {
    void herdrStore.loadSessions({ fetchImpl, search })
  }, [fetchImpl, search])

  const refreshTranscript = useCallback(() => {
    if (!selectedSessionId) return
    void herdrStore.loadTranscript(selectedSessionId, { fetchImpl, search })
  }, [selectedSessionId, fetchImpl, search])

  useEffect(() => {
    if (!autoLoad) return
    void herdrStore.loadSessions({ fetchImpl, search })
  }, [autoLoad, fetchImpl, search])

  useEffect(() => {
    if (!autoLoad || !selectedSessionId) return
    if (selectedMachineId !== 'local') return
    void herdrStore.loadTranscript(selectedSessionId, { fetchImpl, search })
  }, [autoLoad, selectedSessionId, selectedMachineId, fetchImpl, search])

  const handleChoice = useCallback(
    (choice: MiraReplyChoice) => {
      if (!selectedSessionId) return
      void herdrStore.sendReply(selectedSessionId, { choice }, { fetchImpl, search })
    },
    [selectedSessionId, fetchImpl, search],
  )

  const handleTextSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!selectedSessionId) return
      const inputEl = event.currentTarget.elements.namedItem(
        'herdrReplyText',
      ) as HTMLInputElement | null
      const trimmed = (replyText || inputEl?.value || '').trim()
      if (!trimmed) return
      void herdrStore.sendReply(selectedSessionId, { text: trimmed }, { fetchImpl, search }).then((res) => {
        if (res.ok) setReplyText('')
      })
    },
    [selectedSessionId, replyText, fetchImpl, search],
  )

  return (
    <div
      data-testid="herdr-workspace"
      className="grid grid-cols-1 gap-4 lg:grid-cols-12"
    >
      <div className="lg:col-span-4">
        <HerdrSessionList
          machines={machines}
          selectedMachineId={selectedMachineId}
          onSelectMachine={(id) => herdrStore.setSelectedMachine(id)}
          workspaceFilter={workspaceFilter}
          onSelectWorkspace={(ws) => herdrStore.setWorkspaceFilter(ws)}
          sessions={sessions}
          selectedSessionId={selectedSessionId}
          onSelectSession={(id) => herdrStore.selectSession(id)}
          available={available}
          unavailableReason={unavailableReason}
          loading={sessionsLoading}
          error={sessionsError}
          onRefresh={refreshSessions}
        />
      </div>

      <main className="flex min-w-0 flex-col gap-3 lg:col-span-8">
        {/* Session detail header bar */}
        <header className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-hairline bg-card px-4 py-3 shadow-hud-float">
          {selectedSession ? (
            <>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-sm font-semibold text-foreground">
                    {selectedSession.title}
                  </h2>
                  <StatusPill
                    status={
                      selectedSession.attention === 'needs_you'
                        ? 'needs_you'
                        : selectedSession.attention === 'working'
                          ? 'working'
                          : 'done'
                    }
                    label={
                      selectedSession.attention === 'needs_you'
                        ? 'Needs you'
                        : selectedSession.attention === 'working'
                          ? 'Working'
                          : 'Settled'
                    }
                  />
                </div>
                <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                  {selectedSession.display_agent} · {selectedSession.id}
                  {selectedSession.cwd_label ? ` · ${selectedSession.cwd_label}` : ''}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="herdr-refresh-transcript"
                  onClick={refreshTranscript}
                  disabled={transcriptLoading}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-muted-foreground ${transcriptLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>刷新转录</span>
                </button>
                <TerminalFlipButton
                  flipped={terminalFlipped}
                  onToggle={() => herdrStore.toggleTerminalFlipped()}
                />
              </div>
            </>
          ) : (
            <div className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>未选择活跃 Herdr 会话</span>
              <TerminalFlipButton flipped={false} disabled onToggle={() => {}} />
            </div>
          )}
        </header>

        {/* Body: Flipped TerminalSurface (lazy) OR Structured Transcript */}
        {selectedSession && terminalFlipped ? (
          <TerminalFlip
            flipped={terminalFlipped}
            sessionId={selectedSession.id}
            sessionTitle={selectedSession.title}
            ptyAvailable={activeTranscript?.pty_available === true}
            rawBuffer={activeTranscript?.raw}
            onClose={() => herdrStore.setTerminalFlipped(false)}
            onTeardown={onTerminalTeardown}
            loadXterm={loadXterm}
          />
        ) : (
          <div className="flex flex-col gap-3">
            <HerdrTranscript
              transcript={activeTranscript}
              loading={transcriptLoading}
              error={transcriptError}
              replyPending={replyPending}
              guardNotice={replyGuardNotice}
              onChoice={handleChoice}
              onRefresh={refreshTranscript}
            />

            {selectedSession ? (
              <form
                data-testid="herdr-text-reply-form"
                onSubmit={handleTextSubmit}
                className="flex items-center gap-2 rounded-lg border border-hairline bg-card p-2.5 shadow-hud-composer"
              >
                <input
                  type="text"
                  name="herdrReplyText"
                  data-testid="herdr-text-reply-input"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={
                    selectedSession.status === 'blocked' || activeTranscript?.awaiting_input
                      ? '当前会话阻塞在交互选项，请使用上方 1 / 2 / 3 / Esc 回复...'
                      : '向该 Herdr 会话发送指令...'
                  }
                  disabled={replyPending}
                  className="h-8 flex-1 rounded-md border border-hairline bg-surface-sunken px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
                <button
                  type="submit"
                  data-testid="herdr-text-reply-submit"
                  disabled={replyPending || replyText.trim().length === 0}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>发送</span>
                </button>
              </form>
            ) : null}
          </div>
        )}
      </main>
    </div>
  )
}
