import * as React from 'react'
import type { FleetMachine, FleetOverview, FleetQuotaAttentionItem, FleetThread, MachineState, RiskTier } from '@pa/contracts'
import {
  BellRingIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudUploadIcon,
  CpuIcon,
  LaptopIcon,
  LockIcon,
  MicIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SendIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  WifiIcon,
  WifiOffIcon,
  XIcon,
} from 'lucide-react'
import { Badge, Button, cn, FOCUS_RING, RiskTierBadge, TRANSITION_FAST } from './primitives'
import { BottomSheet } from './bottom-sheet'

export type MobileHostConnectionMode = 'lan' | 'e2ee_relay' | 'reconnecting' | 'offline'

export interface MobileHostNode {
  id: string
  name: string
  mode: MobileHostConnectionMode
  activeAgents: number
  latencyMs?: number
  os?: string
}

export interface MobileApprovalItem {
  resource_id: string
  title: string
  summary: string
  risk_tier: RiskTier
  target_owner: string
  payload_digest: string
  revision: number
}

export interface MobileApprovalSheetProps {
  open: boolean
  onClose: () => void
  intent: MobileApprovalItem | null
  isLocked?: boolean
  isSubmitting?: boolean
  onApprove: (intentId: string) => void | Promise<void>
  onRejectWithFeedback: (intentId: string, feedback: string) => void | Promise<void>
  onVoiceFollowUp?: (intentId: string, transcript: string) => void | Promise<void>
}

const QUICK_FEEDBACK_PRESETS = ['范围过大，请缩小改动', '先补充测试证据', '暂缓执行，等我回到电脑前'] as const

/**
 * 中断优先的移动端 Tier 2 审批底部抽屉（纯令牌原语，全部交互热区 >= 44px）。
 */
export function MobileApprovalSheet({
  open,
  onClose,
  intent,
  isLocked = false,
  isSubmitting = false,
  onApprove,
  onRejectWithFeedback,
  onVoiceFollowUp,
}: MobileApprovalSheetProps) {
  const [mode, setMode] = React.useState<'actions' | 'reject' | 'voice'>('actions')
  const [feedback, setFeedback] = React.useState('')
  const [voiceText, setVoiceText] = React.useState('')

  React.useEffect(() => {
    if (open) {
      setMode('actions')
      setFeedback('')
      setVoiceText('')
    }
  }, [open, intent?.resource_id])

  if (!intent) return null

  const handleApprove = async () => {
    if (isLocked || isSubmitting) return
    await onApprove(intent.resource_id)
  }

  const handleConfirmReject = async () => {
    if (isSubmitting) return
    const trimmed = feedback.trim() || '移动端已打回，请调整方案后重新提交'
    await onRejectWithFeedback(intent.resource_id, trimmed)
    setFeedback('')
    setMode('actions')
  }

  const handleSendVoice = async () => {
    if (isSubmitting || !onVoiceFollowUp) return
    const trimmed = voiceText.trim()
    if (!trimmed) return
    await onVoiceFollowUp(intent.resource_id, trimmed)
    setVoiceText('')
    setMode('actions')
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      label="移动端审批确认"
      initialSnap="half"
      testId="mobile-approval-sheet"
    >
      <div className="flex min-h-0 flex-1 flex-col justify-between gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="scroll-region min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <RiskTierBadge tier={intent.risk_tier} />
                <Badge tone="neutral">{intent.target_owner}</Badge>
                <Badge tone="neutral" data-testid="mobile-approval-revision">
                  v{intent.revision}
                </Badge>
              </div>
              <h2 className="text-sm font-semibold text-foreground" data-testid="mobile-approval-title">
                {intent.title}
              </h2>
            </div>
            <button
              type="button"
              data-testid="mobile-approval-close"
              aria-label="关闭审批抽屉"
              onClick={onClose}
              className={cn(
                'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-selected hover:text-foreground',
                TRANSITION_FAST,
                FOCUS_RING,
              )}
            >
              <XIcon className="size-4" aria-hidden="true" />
            </button>
          </div>

          <div className="rounded-lg border border-hairline bg-surface-sunken p-3 text-xs leading-relaxed text-muted-foreground">
            {isLocked ? (
              <div className="flex items-center gap-2 text-warning" data-testid="mobile-approval-locked">
                <LockIcon className="size-4 shrink-0" aria-hidden="true" />
                <span>锁屏保护已开启，敏感摘要已隐藏，请解除锁屏后再批准。</span>
              </div>
            ) : (
              <>
                <p className="text-foreground" data-testid="mobile-approval-summary">
                  {intent.summary}
                </p>
                <p className="mt-1.5 flex items-center gap-1 font-mono text-xs text-muted-foreground">
                  <ShieldAlertIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">摘要 {intent.payload_digest.slice(0, 14)}</span>
                </p>
              </>
            )}
          </div>

          {mode === 'reject' ? (
            <div className="space-y-2 rounded-lg border border-hairline bg-card p-3" data-testid="mobile-approval-reject-panel">
              <p className="text-xs font-medium text-foreground">填写打回反馈（将附带发给 Agent）</p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_FEEDBACK_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setFeedback(preset)}
                    className={cn(
                      'min-h-11 cursor-pointer rounded-md border border-hairline bg-surface-sunken px-3 text-xs text-foreground hover:bg-selected',
                      TRANSITION_FAST,
                      FOCUS_RING,
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <textarea
                rows={2}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="补充修改建议…"
                aria-label="打回反馈内容"
                data-testid="mobile-approval-feedback-input"
                className={cn(
                  'w-full rounded-md border border-hairline bg-surface-sunken px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground',
                  FOCUS_RING,
                )}
              />
            </div>
          ) : null}

          {mode === 'voice' ? (
            <div className="space-y-2 rounded-lg border border-hairline bg-card p-3" data-testid="mobile-approval-voice-panel">
              <p className="text-xs font-medium text-foreground">语音 / 快捷追问</p>
              <textarea
                rows={2}
                value={voiceText}
                onChange={(e) => setVoiceText(e.target.value)}
                placeholder="说出或输入你想追问的细节…"
                aria-label="追问内容"
                data-testid="mobile-approval-voice-input"
                className={cn(
                  'w-full rounded-md border border-hairline bg-surface-sunken px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground',
                  FOCUS_RING,
                )}
              />
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-col gap-2 pt-1" data-testid="mobile-approval-actions">
          {mode === 'actions' ? (
            <>
              <Button
                type="button"
                variant="primary"
                disabled={isLocked || isSubmitting}
                onClick={() => void handleApprove()}
                data-testid="mobile-approval-approve"
                className="h-12 w-full justify-center rounded-lg text-sm font-semibold"
              >
                <CheckIcon className="size-4" aria-hidden="true" />
                {isSubmitting ? '提交中…' : '批准并执行'}
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={isSubmitting}
                  onClick={() => setMode('reject')}
                  data-testid="mobile-approval-reject-toggle"
                  className="min-h-11 w-full justify-center rounded-lg text-xs font-medium"
                >
                  <RotateCcwIcon className="size-4" aria-hidden="true" />
                  带反馈打回
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={isSubmitting || !onVoiceFollowUp}
                  onClick={() => setMode('voice')}
                  data-testid="mobile-approval-voice-toggle"
                  className="min-h-11 w-full justify-center rounded-lg border border-hairline text-xs font-medium"
                >
                  <MicIcon className="size-4" aria-hidden="true" />
                  语音追问
                </Button>
              </div>
            </>
          ) : mode === 'reject' ? (
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={isSubmitting}
                onClick={() => setMode('actions')}
                className="min-h-11 w-full justify-center rounded-lg border border-hairline text-xs"
              >
                返回
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={isSubmitting}
                onClick={() => void handleConfirmReject()}
                data-testid="mobile-approval-reject-confirm"
                className="min-h-11 w-full justify-center rounded-lg text-xs font-semibold"
              >
                <RotateCcwIcon className="size-4" aria-hidden="true" />
                确认打回
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={isSubmitting}
                onClick={() => setMode('actions')}
                className="min-h-11 w-full justify-center rounded-lg border border-hairline text-xs"
              >
                返回
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={isSubmitting || !voiceText.trim()}
                onClick={() => void handleSendVoice()}
                data-testid="mobile-approval-voice-send"
                className="min-h-11 w-full justify-center rounded-lg text-xs font-semibold"
              >
                <SendIcon className="size-4" aria-hidden="true" />
                发送追问
              </Button>
            </div>
          )}
        </div>
      </div>
    </BottomSheet>
  )
}

const MODE_META: Record<
  MobileHostConnectionMode,
  { label: string; tone: 'success' | 'info' | 'warning' | 'destructive'; Icon: typeof WifiIcon }
> = {
  lan: { label: '局域网直连', tone: 'success', Icon: WifiIcon },
  e2ee_relay: { label: 'E2EE 中继', tone: 'info', Icon: ShieldCheckIcon },
  reconnecting: { label: '重连中', tone: 'warning', Icon: RefreshCwIcon },
  offline: { label: '离线队列', tone: 'destructive', Icon: WifiOffIcon },
}

export interface MobileHostBannerProps {
  hosts: readonly MobileHostNode[]
  activeHostId: string
  onSelectHost?: (hostId: string) => void
  activeAgentCount?: number
  pendingOutboxCount?: number
  pendingApprovalCount?: number
  onFlushOutbox?: () => void
  onOpenApprovals?: () => void
  className?: string
}

/**
 * 移动端（<768px）顶部紧凑主机状态条与多机切换抽屉（全触控热区 >= 44px）。
 */
export function MobileHostBanner({
  hosts,
  activeHostId,
  onSelectHost,
  activeAgentCount,
  pendingOutboxCount = 0,
  pendingApprovalCount = 0,
  onFlushOutbox,
  onOpenApprovals,
  className,
}: MobileHostBannerProps) {
  const [switcherOpen, setSwitcherOpen] = React.useState(false)
  const currentHost = React.useMemo(
    () =>
      hosts.find((h) => h.id === activeHostId) ??
      hosts[0] ?? {
        id: 'local-host',
        name: '本机控制面',
        mode: 'lan' as const,
        activeAgents: 0,
      },
    [hosts, activeHostId],
  )
  const modeInfo = MODE_META[currentHost.mode]
  const ModeIcon = modeInfo.Icon
  const liveAgents = activeAgentCount ?? currentHost.activeAgents

  const handleSelect = (hostId: string) => {
    onSelectHost?.(hostId)
    setSwitcherOpen(false)
  }

  return (
    <>
      <section
        aria-label="当前主机与连接状态"
        data-testid="mobile-host-banner"
        className={cn(
          'flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-lg border border-hairline bg-card px-2 py-1 shadow-control md:hidden',
          className,
        )}
      >
        <button
          type="button"
          data-testid="mobile-host-switcher-trigger"
          aria-haspopup="dialog"
          aria-expanded={switcherOpen}
          onClick={() => setSwitcherOpen(true)}
          className={cn(
            'flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left hover:bg-selected/60',
            TRANSITION_FAST,
            FOCUS_RING,
          )}
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
            <LaptopIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate text-xs font-semibold text-foreground" data-testid="mobile-host-name">
                {currentHost.name}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Badge tone={modeInfo.tone} className="h-4 gap-1 px-1.5 text-xs" data-testid="mobile-host-mode">
                <ModeIcon className="size-2.5 shrink-0" aria-hidden="true" />
                <span>{modeInfo.label}</span>
              </Badge>
              <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums" data-testid="mobile-host-agents">
                <CpuIcon className="size-3 shrink-0" aria-hidden="true" />
                {liveAgents} 活态
              </span>
            </span>
          </span>
        </button>

        {pendingOutboxCount > 0 ? (
          <button
            type="button"
            data-testid="mobile-host-outbox-btn"
            aria-label={`离线待发 ${pendingOutboxCount} 条，点击立即重发`}
            onClick={() => onFlushOutbox?.()}
            className={cn(
              'inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-warning/15 px-2.5 text-xs font-medium text-warning hover:bg-warning/20',
              TRANSITION_FAST,
              FOCUS_RING,
            )}
          >
            <CloudUploadIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">待发 {pendingOutboxCount}</span>
          </button>
        ) : null}

        {pendingApprovalCount > 0 && onOpenApprovals ? (
          <button
            type="button"
            data-testid="mobile-host-approval-btn"
            aria-label={`${pendingApprovalCount} 条待审批动作，点击处理`}
            onClick={onOpenApprovals}
            className={cn(
              'inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-attention/15 px-2.5 text-xs font-semibold text-attention hover:bg-attention/20',
              TRANSITION_FAST,
              FOCUS_RING,
            )}
          >
            <BellRingIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">{pendingApprovalCount}</span>
          </button>
        ) : null}
      </section>

      <BottomSheet
        open={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        label="切换控制主机"
        initialSnap="half"
        testId="mobile-host-switcher"
      >
        <div className="scroll-region min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between gap-2 pb-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">多机指挥切换</p>
              <p className="text-xs text-muted-foreground">选择要随身操控的宿主机节点</p>
            </div>
            <button
              type="button"
              data-testid="mobile-host-switcher-close"
              aria-label="关闭主机切换面板"
              onClick={() => setSwitcherOpen(false)}
              className={cn(
                'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-selected hover:text-foreground',
                TRANSITION_FAST,
                FOCUS_RING,
              )}
            >
              <XIcon className="size-4" aria-hidden="true" />
            </button>
          </div>

          <ul className="flex flex-col gap-1.5" data-testid="mobile-host-list">
            {hosts.map((host) => {
              const meta = MODE_META[host.mode]
              const Icon = meta.Icon
              const selected = host.id === currentHost.id
              return (
                <li key={host.id}>
                  <button
                    type="button"
                    data-testid={`mobile-host-option-${host.id}`}
                    aria-pressed={selected}
                    onClick={() => handleSelect(host.id)}
                    className={cn(
                      'flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-left',
                      TRANSITION_FAST,
                      FOCUS_RING,
                      selected
                        ? 'border-foreground/20 bg-selected text-foreground'
                        : 'border-hairline bg-card text-foreground hover:bg-selected/50',
                    )}
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                      <LaptopIcon className="size-4" aria-hidden="true" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{host.name}</span>
                        {host.os ? <span className="shrink-0 text-xs text-muted-foreground">{host.os}</span> : null}
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <Badge tone={meta.tone} className="h-4 gap-1 px-1.5 text-xs">
                          <Icon className="size-2.5 shrink-0" aria-hidden="true" />
                          <span>{meta.label}</span>
                        </Badge>
                        <span className="tabular-nums">{host.activeAgents} 活态 Agent</span>
                        {typeof host.latencyMs === 'number' ? <span className="tabular-nums">{host.latencyMs}ms</span> : null}
                      </span>
                    </span>
                    {selected ? <CheckIcon className="size-4 shrink-0 text-foreground" aria-hidden="true" /> : null}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      </BottomSheet>
    </>
  )
}

const FLEET_STATE_LABEL: Record<MachineState, string> = {
  connecting: '连接中',
  installing: '安装中',
  connected: '在线',
  degraded: '不稳定',
  offline: '离线',
  updating: '更新中',
  drain_timeout: '等待更新',
  error: '出错',
}
const FLEET_STATE_DOT: Record<MachineState, string> = {
  connecting: 'bg-muted-foreground',
  installing: 'bg-muted-foreground',
  connected: 'bg-success',
  degraded: 'bg-warning',
  offline: 'bg-muted-foreground',
  updating: 'bg-muted-foreground',
  drain_timeout: 'bg-warning',
  error: 'bg-destructive',
}
const FLEET_STATUS_LABEL: Record<FleetThread['status'], string> = {
  running: '在跑',
  needs_you: '等你',
  reported: '已汇报',
  settled: '已收下',
  idle: '空闲',
  stopped: '已停',
  moved: '已迁走',
  unknown: '未知',
}
const FLEET_WINDOW_LABEL: Record<FleetQuotaAttentionItem['kind'], string> = {
  burst_5h: '5 小时',
  daily: '每日',
  weekly: '每周',
  monthly: '每月',
  credits: '余额',
}

/**
 * 移动端只读机群总览卡（严格「只看，不操作」；锁屏隐藏线程标题与快照）。
 */
export function MobileFleetReadOnlyCard({
  overview,
  quotaItems = [],
  locked = false,
  onOpenThread,
  readonlySnapshot,
}: {
  overview: FleetOverview | null
  quotaItems?: readonly FleetQuotaAttentionItem[]
  locked?: boolean
  onOpenThread?: (threadRef: string) => void
  readonlySnapshot?: { threadRef: string; text: string } | null
}) {
  if (!overview) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 text-foreground" data-testid="mobile-fleet" aria-label="机群">
        <h2 className="text-base font-semibold">机群</h2>
        <p className="text-sm text-muted-foreground">连不上机群，稍后再看。</p>
      </section>
    )
  }
  const { counts } = overview
  const top = overview.threads.filter((t) => t.status === 'needs_you' || t.status === 'running').slice(0, 5)
  const machines = new Map<string, FleetMachine>(overview.machines.map((m) => [m.machine_ref, m]))
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 text-foreground" data-testid="mobile-fleet" aria-label="机群">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">机群</h2>
        <span className="text-xs text-muted-foreground">只看，不操作</span>
      </div>
      <p className="text-sm" data-testid="mobile-fleet-sentence">
        {counts.running} 个线程在跑，{counts.needs_you} 个等你，{counts.machines_connected}/{counts.machines} 台机器在线。
      </p>

      {quotaItems.length ? (
        <ul className="flex flex-col gap-1 rounded-md bg-surface-sunken p-3 text-xs" aria-label="快满的配额" data-testid="mobile-fleet-quota">
          {quotaItems.slice(0, 3).map((q) => (
            <li key={`${q.machine_ref ?? ''}:${q.account_label}:${q.kind}`} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">
                {q.account_label} · {FLEET_WINDOW_LABEL[q.kind]}
              </span>
              <span className={q.used_pct >= 95 ? 'shrink-0 font-semibold text-destructive' : 'shrink-0 font-semibold text-warning'}>
                {Math.round(q.used_pct)}%
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {top.length ? (
        <ul className="flex flex-col gap-2" aria-label="在跑和等你的线程" data-testid="mobile-fleet-threads">
          {top.map((t) => {
            const body = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{locked ? '线程（锁屏已隐藏）' : t.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {machines.get(t.machine_ref)?.label ?? t.machine_ref} · {t.runtime}
                    {!locked && t.project ? ` · ${t.project}` : ''}
                  </span>
                </span>
                <span className={t.status === 'needs_you' ? 'shrink-0 text-xs font-semibold text-warning' : 'shrink-0 text-xs text-muted-foreground'}>
                  {FLEET_STATUS_LABEL[t.status]}
                </span>
              </>
            )
            return (
              <li key={t.thread_ref} data-testid={`mobile-fleet-thread-${t.thread_ref}`}>
                {onOpenThread ? (
                  <button
                    type="button"
                    className={cn('flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md border border-hairline bg-card px-3 py-2 text-left text-sm', TRANSITION_FAST, FOCUS_RING)}
                    onClick={() => onOpenThread(t.thread_ref)}
                  >
                    {body}
                  </button>
                ) : (
                  <div className="flex min-h-11 w-full items-center gap-3 rounded-md border border-hairline bg-card px-3 py-2 text-left text-sm">
                    {body}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">现在没有在跑或等你的线程。</p>
      )}

      <ul className="flex flex-col gap-1" aria-label="机器" data-testid="mobile-fleet-machines">
        {overview.machines.map((m) => (
          <li key={m.machine_ref} className="flex min-h-11 items-center gap-2 text-sm">
            <span className={`size-2 shrink-0 rounded-full ${FLEET_STATE_DOT[m.state]}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{m.label}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {FLEET_STATE_LABEL[m.state]} · {m.counts.running} 在跑
            </span>
          </li>
        ))}
      </ul>

      {readonlySnapshot && !locked ? (
        <div className="rounded-md bg-surface-sunken p-3" data-testid="mobile-fleet-snapshot">
          <p className="mb-1 text-xs font-medium text-muted-foreground">只读终端快照 · {readonlySnapshot.threadRef}</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-5 text-foreground">
            {readonlySnapshot.text}
          </pre>
        </div>
      ) : null}
    </section>
  )
}
