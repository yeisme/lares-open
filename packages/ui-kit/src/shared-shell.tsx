import * as React from 'react'
import { AlertTriangleIcon, CheckCircle2Icon, CircleHelpIcon, Clock3Icon, Loader2Icon, LockIcon, RefreshCwIcon, ShieldCheckIcon } from 'lucide-react'
import { LOCKED_PREVIEW } from '@pa/contracts'
import { Button, DigestTag, EmptyState, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { Skeleton } from './workspace'

export type SharedStatus = 'healthy' | 'attention' | 'blocked' | 'unknown'

export function LoadingState({ label = '正在加载…', testId, className }: { label?: string; testId?: string; className?: string }) {
  return (
    <div
      role="status"
      data-testid={testId}
      data-component="loading-state"
      data-grid="8px"
      className={cn('flex min-h-16 items-center justify-center gap-2 rounded-lg border border-hairline bg-card p-4 text-xs text-muted-foreground', className)}
    >
      <Loader2Icon aria-hidden="true" className="size-4 shrink-0 animate-spin text-info motion-reduce:animate-none" />
      <span>{label}</span>
    </div>
  )
}

export function ErrorState({
  title = '暂时读不到数据',
  description,
  action,
  testId,
  className,
}: {
  title?: string
  description?: string
  action?: React.ReactNode
  testId?: string
  className?: string
}) {
  return (
    <section
      role="alert"
      data-testid={testId}
      data-component="error-state"
      data-grid="8px"
      className={cn('rounded-lg border border-destructive/30 bg-card p-4 shadow-float', className)}
    >
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      {description ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </section>
  )
}

const STATUS_COPY: Record<SharedStatus, { label: string; tone: string; icon: React.ComponentType<{ className?: string }>; className: string }> = {
  healthy: { label: '正常', tone: 'success', icon: CheckCircle2Icon, className: 'bg-success/10 text-success border-success/25' },
  attention: { label: '需要你', tone: 'warning', icon: Clock3Icon, className: 'bg-warning/10 text-warning border-warning/25' },
  blocked: { label: '受阻', tone: 'destructive', icon: AlertTriangleIcon, className: 'bg-destructive/10 text-destructive border-destructive/25' },
  unknown: { label: '未知，需对账', tone: 'neutral', icon: CircleHelpIcon, className: 'bg-muted text-muted-foreground border-border' },
}

export function StatusBadge({
  status,
  label,
  className,
  title,
  ...rest
}: { status: SharedStatus; label?: string; className?: string } & Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'>) {
  const copy = STATUS_COPY[status]
  const Icon = copy.icon
  return (
    <span
      data-component="status-badge"
      data-status={status}
      data-tone={copy.tone}
      data-grid="8px"
      title={title ?? (status === 'unknown' ? 'Unknown · reconcile required' : undefined)}
      className={cn('inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-sm border px-2 text-[11px] leading-4 font-medium tabular-nums', copy.className, className)}
      {...rest}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{label ?? copy.label}</span>
    </span>
  )
}

export function CostStrip({ tokens, estimatedUsd, durationSec, className }: { tokens?: number | null; estimatedUsd?: number | null; durationSec?: number | null; className?: string }) {
  const value = (v: number | null | undefined, fallback = '未知') => v === null || v === undefined ? fallback : v.toLocaleString()
  const duration = durationSec === null || durationSec === undefined ? '时长未知' : String(durationSec) + 's'
  const tokensKnown = tokens !== null && tokens !== undefined
  const usdKnown = estimatedUsd !== null && estimatedUsd !== undefined
  const durationKnown = durationSec !== null && durationSec !== undefined
  return (
    <div
      data-component="cost-strip"
      data-grid="8px"
      data-tokens-known={String(tokensKnown)}
      data-usd-known={String(usdKnown)}
      data-duration-known={String(durationKnown)}
      className={cn('flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-hairline bg-surface-sunken px-4 py-2 text-xs text-muted-foreground tabular-nums', className)}
    >
      <span>{value(tokens)} tokens</span>
      <span aria-hidden="true">·</span>
      <span>$ {usdKnown ? estimatedUsd.toFixed(2) : '未知'}</span>
      <span aria-hidden="true">·</span>
      <span>{duration}</span>
    </div>
  )
}

export function ApprovalCard({ title, description, status = 'attention', children, className }: { title: string; description?: string; status?: SharedStatus; children?: React.ReactNode; className?: string }) {
  return (
    <section
      data-component="approval-card"
      data-status={status}
      data-grid="8px"
      className={cn('rounded-lg border border-warning/35 bg-card p-4 shadow-float', className)}
    >
      <div className="flex items-start gap-2">
        <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">{title}</h2>
            <StatusBadge status={status} />
          </div>
          {description ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{description}</p> : null}
        </div>
      </div>
      {children ? <div className="mt-4">{children}</div> : null}
    </section>
  )
}

export function CheckpointCard({ title = '检查点已暂停', summary, status = 'blocked', children, className }: { title?: string; summary?: string; status?: SharedStatus; children?: React.ReactNode; className?: string }) {
  return (
    <section
      data-component="checkpoint-card"
      data-status={status}
      data-grid="8px"
      className={cn('rounded-lg border border-destructive/35 bg-card p-4 shadow-float', className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <AlertTriangleIcon className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          </div>
          {summary ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{summary}</p> : null}
        </div>
        <StatusBadge status={status} />
      </div>
      {children ? <div className="mt-4">{children}</div> : null}
    </section>
  )
}

export function ResultSummary({ title = '结果', status = 'healthy', summary, process, className }: { title?: string; status?: SharedStatus; summary: string; process?: React.ReactNode; className?: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <section
      data-component="result-summary"
      data-status={status}
      data-expanded={process ? String(open) : undefined}
      data-grid="8px"
      className={cn('rounded-lg border border-hairline bg-card p-4 shadow-float', className)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">{title}</h2>
            <StatusBadge status={status} />
          </div>
          <p className="mt-2 text-sm text-foreground">{summary}</p>
        </div>
      </div>
      {process ? (
        <>
          <button
            type="button"
            className={cn(
              'mt-4 inline-flex h-8 cursor-pointer items-center rounded-md border border-border px-4 text-xs font-medium text-muted-foreground hover:text-foreground',
              TRANSITION_FAST,
              HOVER_SURFACE,
              FOCUS_RING,
            )}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? '收起过程' : '查看过程'}
          </button>
          {open ? <div className="mt-4 border-t border-hairline pt-4 text-xs text-muted-foreground">{process}</div> : null}
        </>
      ) : null}
    </section>
  )
}

export type SurfaceStatus = 'locked' | 'error' | 'loading' | 'empty' | 'ready'

export type StaleNoticeReason = 'offline' | 'reconnecting' | 'refreshing' | 'cursor_expired'

const STALE_REASON_LABEL: Record<StaleNoticeReason, string> = {
  offline: '已断开，当前只读',
  reconnecting: '正在重连',
  refreshing: '正在刷新',
  cursor_expired: '游标已过期，正在重建基线',
}

function formatSnapshotTime(since?: string | null): string | null {
  if (!since) return null
  const ms = Date.parse(since)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function LockedState({
  title = LOCKED_PREVIEW,
  description = '当前处于锁屏保护状态，敏感内容已遮蔽且写入已禁用。',
  onUnlock,
  compact = false,
  testId,
  className,
}: {
  title?: string
  description?: string
  onUnlock?: () => void
  compact?: boolean
  testId?: string
  className?: string
}) {
  return (
    <div
      role="status"
      data-component="locked-state"
      data-testid={testId}
      data-compact={compact ? 'true' : 'false'}
      data-grid="8px"
      className={cn(
        'flex items-center gap-3 rounded-lg border border-hairline bg-card text-muted-foreground',
        compact ? 'px-3 py-2 text-xs' : 'flex-col justify-center p-6 text-center',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface-sunken text-muted-foreground',
          compact ? 'size-7' : 'size-10',
        )}
      >
        <LockIcon className={compact ? 'size-3.5' : 'size-4'} aria-hidden="true" />
      </span>
      <div className={cn('min-w-0 space-y-1', compact ? 'flex-1 text-left' : 'max-w-xs')}>
        <p className={cn('font-medium text-foreground', compact ? 'text-xs' : 'text-sm')}>{title}</p>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      {onUnlock ? (
        <Button variant="outline" size="sm" onClick={onUnlock}>
          解锁
        </Button>
      ) : null}
    </div>
  )
}

export function StaleNotice({
  since,
  reason,
  onRetry,
  testId,
  className,
}: {
  since?: string | null
  reason: StaleNoticeReason
  onRetry?: () => void
  testId?: string
  className?: string
}) {
  const timeText = formatSnapshotTime(since)
  const label = STALE_REASON_LABEL[reason]
  const text = timeText ? `显示的是 ${timeText} 的快照 · ${label}` : `显示的是历史快照 · ${label}`
  return (
    <div
      role="status"
      data-component="stale-notice"
      data-reason={reason}
      data-testid={testId}
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-warning',
        className,
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Clock3Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{text}</span>
      </span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className={cn(
            'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium text-warning underline-offset-2 hover:underline',
            TRANSITION_FAST,
            FOCUS_RING,
          )}
        >
          <RefreshCwIcon className="size-3" aria-hidden="true" />
          重试
        </button>
      ) : null}
    </div>
  )
}

export interface SurfaceError {
  title?: string
  description?: string
  onRetry?: () => void
  correlationId?: string
}

export function SurfaceState({
  testId,
  locked = false,
  lockedState,
  error = null,
  loading = false,
  empty = false,
  hasData = false,
  staleSince,
  staleReason,
  skeleton,
  emptyState,
  className,
  children,
}: {
  testId?: string
  locked?: boolean
  lockedState?: React.ReactNode
  error?: SurfaceError | null
  loading?: boolean
  empty?: boolean
  hasData?: boolean
  staleSince?: string | null
  staleReason?: StaleNoticeReason
  skeleton?: React.ReactNode
  emptyState?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  const status: SurfaceStatus = locked
    ? 'locked'
    : error && !hasData
      ? 'error'
      : loading && !hasData
        ? 'loading'
        : empty && !hasData
          ? 'empty'
          : 'ready'

  const showStale = !locked && hasData && (Boolean(error) || loading || Boolean(staleReason))
  const resolvedStaleReason: StaleNoticeReason = staleReason ?? (error ? 'offline' : 'refreshing')

  return (
    <div data-testid={testId} data-component="surface-state" data-surface-state={status} className={className}>
      {status === 'locked' ? (
        lockedState ?? <LockedState />
      ) : status === 'error' ? (
        <ErrorState
          title={error?.title}
          description={error?.description}
          action={
            error?.onRetry || error?.correlationId ? (
              <div className="flex flex-wrap items-center gap-2">
                {error.onRetry ? (
                  <Button variant="outline" size="sm" onClick={error.onRetry}>
                    重试
                  </Button>
                ) : null}
                {error.correlationId ? <DigestTag label="追踪号" value={error.correlationId} compact /> : null}
              </div>
            ) : undefined
          }
        />
      ) : status === 'loading' ? (
        skeleton ?? <Skeleton rows={3} />
      ) : status === 'empty' ? (
        emptyState ?? <EmptyState title="暂无内容" />
      ) : (
        <>
          {showStale ? (
            <StaleNotice since={staleSince} reason={resolvedStaleReason} onRetry={error?.onRetry} className="mb-2" />
          ) : null}
          {children}
        </>
      )}
    </div>
  )
}
