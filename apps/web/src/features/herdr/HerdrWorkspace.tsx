import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useAppState } from '../../app/app-store'
import { StatusPill } from '../../primitives'
import {
  herdrStore,
  useHerdrState,
  type HerdrMachineOption,
  type MiraReplyChoice,
} from './herdr-store'
import { HerdrSessionList } from './HerdrSessionList'
import {
  HerdrTranscript,
  buildTranscriptSummaryMarkdown,
  copyTextToClipboard,
} from './HerdrTranscript'
import { SteerSlashBar } from './SteerSlashBar'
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

const EMPTY_SSH_HOSTS: readonly { alias: string; hostname?: string; user?: string }[] = []

export function HerdrWorkspace({
  extraMachines = [],
  autoLoad = true,
  fetchImpl,
  search,
  onTerminalTeardown,
  loadXterm,
}: HerdrWorkspaceProps) {
  const bootstrapSshHosts = useAppState((s) => s.bootstrap?.ssh_hosts ?? EMPTY_SSH_HOSTS)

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
  const searchQuery = useHerdrState((s) => s.searchQuery)
  const runtimeFilter = useHerdrState((s) => s.runtimeFilter)
  const pinnedSessionIds = useHerdrState((s) => s.pinnedSessionIds)

  // The steer bar owns the draft; slash chips insert/autocomplete the raw command text.
  const [steerDraft, setSteerDraft] = useState('')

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

  const handleSteerSubmit = useCallback(
    (text: string) => {
      if (!selectedSessionId) return
      const trimmed = text.trim()
      if (!trimmed) return
      void herdrStore.sendReply(selectedSessionId, { text: trimmed }, { fetchImpl, search }).then((res) => {
        if (res.ok) setSteerDraft('')
      })
    },
    [selectedSessionId, fetchImpl, search],
  )

  const isReplyBlocked =
    selectedSession?.status === 'blocked' || activeTranscript?.awaiting_input === true

  // HerdrTranscript owns the transient "copied" indicator from the returned boolean.
  const handleCopyTranscriptSummary = useCallback(async () => {
    if (!activeTranscript || !selectedSession) return false
    return copyTextToClipboard(buildTranscriptSummaryMarkdown(selectedSession, activeTranscript))
  }, [activeTranscript, selectedSession])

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
          searchQuery={searchQuery}
          onSearchQueryChange={(q) => herdrStore.setSearchQuery(q)}
          runtimeFilter={runtimeFilter}
          onRuntimeFilterChange={(f) => herdrStore.setRuntimeFilter(f)}
          pinnedSessionIds={pinnedSessionIds}
          onTogglePinned={(id) => herdrStore.togglePinnedSession(id)}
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
              session={selectedSession}
              onCopySummary={handleCopyTranscriptSummary}
            />

            {selectedSession ? (
              <SteerSlashBar
                value={steerDraft}
                onChange={setSteerDraft}
                onSubmit={handleSteerSubmit}
                pending={replyPending}
                blocked={isReplyBlocked}
              />
            ) : null}
          </div>
        )}
      </main>
    </div>
  )
}
