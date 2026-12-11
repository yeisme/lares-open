export type SemanticStatus = 'done' | 'needs_you' | 'failed' | 'working' | 'unknown'

export interface StatusPillProps {
  status: SemanticStatus
  label?: string
  className?: string
}

const STATUS_SPEC: Record<
  SemanticStatus,
  { shape: string; defaultLabel: string; toneClass: string }
> = {
  done: {
    shape: '✓',
    defaultLabel: '已完成',
    toneClass: 'text-success bg-control border-hairline',
  },
  needs_you: {
    shape: '△',
    defaultLabel: '等你处理',
    toneClass: 'text-warning bg-control border-hairline',
  },
  failed: {
    shape: '×',
    defaultLabel: '执行失败',
    toneClass: 'text-destructive bg-control border-hairline',
  },
  working: {
    shape: '○',
    defaultLabel: '工作中',
    toneClass: 'text-info bg-brand-soft border-brand/30',
  },
  unknown: {
    shape: '?',
    defaultLabel: '状态未知',
    toneClass: 'text-muted-foreground bg-control border-hairline',
  },
}

export function StatusPill({ status, label, className = '' }: StatusPillProps) {
  const spec = STATUS_SPEC[status]
  return (
    <span
      data-status={status}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium leading-4 ${spec.toneClass} ${className}`}
    >
      <span aria-hidden="true" className="font-mono text-xs">
        {spec.shape}
      </span>
      <span>{label ?? spec.defaultLabel}</span>
    </span>
  )
}
