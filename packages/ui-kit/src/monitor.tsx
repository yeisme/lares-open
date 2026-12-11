import * as React from 'react'
import {
  ActivityIcon,
  AlertOctagonIcon,
  CheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  ClockIcon,
  GitBranchIcon,
  LinkIcon,
  PowerOffIcon,
  TargetIcon,
  UnplugIcon,
  UsersIcon,
} from 'lucide-react'
import { FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'

/** 监控室原语：纯 SVG/HTML，无新依赖；状态始终同时用图标、文字、色调表达。 */

export type MonitorState = 'working' | 'waiting' | 'blocked' | 'lost' | 'unknown' | 'idle' | 'offline' | 'done'

const MONITOR_STATES: readonly MonitorState[] = ['working', 'waiting', 'blocked', 'lost', 'unknown', 'idle', 'offline', 'done']

/** 全站八态的唯一文案表；其它地方不再手写状态字 */
export const AGENT_STATE_COPY: Record<MonitorState, string> = {
  working: '工作中',
  waiting: '等待中',
  blocked: '受阻',
  lost: '事件丢失',
  unknown: '状态不明 · 等待对账',
  idle: '空闲',
  offline: '离线',
  done: '本次结束',
}

/** 认得的八态之一；其余（缺失、null、新加的服务端值）一律归为 unknown，不猜成工作中或空闲 */
export function toMonitorState(state: unknown): MonitorState {
  return typeof state === 'string' && (MONITOR_STATES as readonly string[]).includes(state) ? (state as MonitorState) : 'unknown'
}

/** 状态 → 中文文案；未知值为「状态不明 · 等待对账」 */
export function agentStateCopy(state: unknown): string {
  return AGENT_STATE_COPY[toMonitorState(state)]
}

const STATE_META: Record<MonitorState, { label: string; text: string; bg: string; border: string; Icon: typeof ActivityIcon }> = {
  working: { label: AGENT_STATE_COPY.working, text: 'text-agent-working', bg: 'bg-agent-working/12', border: 'border-agent-working/35', Icon: ActivityIcon },
  waiting: { label: AGENT_STATE_COPY.waiting, text: 'text-agent-waiting', bg: 'bg-agent-waiting/12', border: 'border-agent-waiting/35', Icon: ClockIcon },
  blocked: { label: AGENT_STATE_COPY.blocked, text: 'text-agent-blocked', bg: 'bg-agent-blocked/12', border: 'border-agent-blocked/35', Icon: AlertOctagonIcon },
  lost: { label: AGENT_STATE_COPY.lost, text: 'text-agent-lost', bg: 'bg-agent-lost/12', border: 'border-agent-lost/35', Icon: UnplugIcon },
  unknown: { label: AGENT_STATE_COPY.unknown, text: 'text-agent-unknown', bg: 'bg-agent-unknown/12', border: 'border-agent-unknown/35', Icon: CircleHelpIcon },
  idle: { label: AGENT_STATE_COPY.idle, text: 'text-agent-idle', bg: 'bg-agent-idle/10', border: 'border-agent-idle/30', Icon: CircleDashedIcon },
  offline: { label: AGENT_STATE_COPY.offline, text: 'text-agent-offline', bg: 'bg-agent-offline/10', border: 'border-agent-offline/30', Icon: PowerOffIcon },
  done: { label: AGENT_STATE_COPY.done, text: 'text-agent-done', bg: 'bg-agent-done/12', border: 'border-agent-done/30', Icon: CheckIcon },
}

export function monitorStateMeta(state: unknown) {
  return STATE_META[toMonitorState(state)]
}

/** 分类色必须写成完整类名，Tailwind 才能扫描到。 */
export const TEAM_TEXT = ['text-team-1', 'text-team-2', 'text-team-3', 'text-team-4', 'text-team-5'] as const
export const TEAM_BORDER = ['border-team-1/45', 'border-team-2/45', 'border-team-3/45', 'border-team-4/45', 'border-team-5/45'] as const
export const TEAM_BG = ['bg-team-1', 'bg-team-2', 'bg-team-3', 'bg-team-4', 'bg-team-5'] as const
export const TEAM_SOFT = ['bg-team-1/8', 'bg-team-2/8', 'bg-team-3/8', 'bg-team-4/8', 'bg-team-5/8'] as const

export function TeamSwatch({ index, className }: { index: number; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block h-2.5 w-2.5 shrink-0 rounded-sm', TEAM_BG[index % 5], className)} />
}

/** 八态徽标：不认得的值显示「状态不明 · 等待对账」 */
export function AgentStateBadge({ state, className }: { state: MonitorState | string | null | undefined; className?: string }) {
  const meta = monitorStateMeta(state)
  const Icon = meta.Icon
  return (
    <span
      data-agent-state={toMonitorState(state)}
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium',
        meta.text,
        meta.bg,
        meta.border,
        className,
      )}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {meta.label}
    </span>
  )
}

/* ------------------------------------------------------------ AgentStatusMark */

/** 在合同状态之外，只加一个展示态 queued（Bot 有待办但尚未开工）；它永远不动、不等于工作中。 */
export type AgentMarkState = MonitorState | 'queued'
export type AgentMarkSize = 'xs' | 'sm' | 'md'

/**
 * 全站唯一的「状态 → 形状 + 颜色 + 动效 + 文字」表。
 * 动效只给「确实在推进」的 working 与「在等你」的 waiting；lost / unknown / queued / blocked 一律静止，
 * 不确定不能看起来像进展。done 只播一次 pop，文字是「本次结束」，不暗示目标完成。
 */
export const AGENT_MARK: Record<
  AgentMarkState,
  { label: string; text: string; fill: string; Icon: typeof ActivityIcon; shape: 'ring-arc' | 'halo' | 'clock' | 'square' | 'dashed' | 'check' | 'hollow' | 'dim'; motion: 'orbit' | 'breathe' | 'pop' | 'none' }
> = {
  working: { label: AGENT_STATE_COPY.working, text: 'text-agent-working', fill: 'bg-agent-working', Icon: ActivityIcon, shape: 'ring-arc', motion: 'orbit' },
  waiting: { label: AGENT_STATE_COPY.waiting, text: 'text-attention-text', fill: 'bg-attention', Icon: ClockIcon, shape: 'halo', motion: 'breathe' },
  queued: { label: '排队中', text: 'text-muted-foreground', fill: 'bg-muted-foreground', Icon: ClockIcon, shape: 'clock', motion: 'none' },
  blocked: { label: AGENT_STATE_COPY.blocked, text: 'text-destructive', fill: 'bg-destructive', Icon: AlertOctagonIcon, shape: 'square', motion: 'none' },
  lost: { label: AGENT_STATE_COPY.lost, text: 'text-agent-lost', fill: 'bg-agent-lost', Icon: UnplugIcon, shape: 'dashed', motion: 'none' },
  unknown: { label: AGENT_STATE_COPY.unknown, text: 'text-agent-unknown', fill: 'bg-agent-unknown', Icon: CircleHelpIcon, shape: 'dashed', motion: 'none' },
  idle: { label: AGENT_STATE_COPY.idle, text: 'text-agent-idle', fill: 'bg-agent-idle', Icon: CircleDashedIcon, shape: 'hollow', motion: 'none' },
  offline: { label: AGENT_STATE_COPY.offline, text: 'text-agent-offline', fill: 'bg-agent-offline', Icon: PowerOffIcon, shape: 'dim', motion: 'none' },
  done: { label: AGENT_STATE_COPY.done, text: 'text-agent-done', fill: 'bg-agent-done', Icon: CheckIcon, shape: 'check', motion: 'pop' },
}

export function agentMarkMeta(state: AgentMarkState) {
  return state === 'queued' ? AGENT_MARK.queued : AGENT_MARK[toMonitorState(state)]
}

const DOT_PX: Record<AgentMarkSize, string> = { xs: 'size-2', sm: 'size-2.5', md: 'size-3.5' }
const DOT_ICON: Record<AgentMarkSize, string | null> = { xs: null, sm: null, md: 'size-2.5' }
const ARC_INSET: Record<AgentMarkSize, string> = { xs: '-inset-[2px]', sm: '-inset-[3px]', md: '-inset-[3px]' }

/** 头像外圈：仅 working 有转动弧（淡环 + 一段旋转弧）；其余状态没有外圈。 */
export function AgentStatusRing({ state, inset = '-inset-[3px]', still, className }: { state: AgentMarkState; inset?: string; still?: boolean; className?: string }) {
  if (state !== 'working') return null
  return (
    <span aria-hidden="true" data-mark="ring" className={cn('pointer-events-none absolute rounded-full border-2 border-agent-working/25', inset, className)}>
      {still ? null : <span data-motion="halo" data-mark="halo" className="absolute inset-0 rounded-full border border-agent-working animate-halo" />}
      <span className={cn('absolute -inset-[2px] rounded-full border-2 border-transparent border-t-agent-working', !still && 'animate-orbit')} />
    </span>
  )
}

/** 状态点：形状与动效来自 AGENT_MARK；不含文字（文字由调用方的 label / aria 提供）。 */
export function AgentStatusDot({ state, size = 'sm', arc = true, still, className }: { state: AgentMarkState; size?: AgentMarkSize; arc?: boolean; still?: boolean; className?: string }) {
  const m = agentMarkMeta(state)
  const px = DOT_PX[size]
  const icon = DOT_ICON[size]
  let body: React.ReactNode
  switch (m.shape) {
    case 'ring-arc':
      body = (
        <>
          <span className={cn('absolute inset-0 rounded-full', m.fill)} />
          {arc ? <AgentStatusRing state={state} inset={ARC_INSET[size]} still={still} /> : null}
        </>
      )
      break
    case 'halo':
      body = (
        <>
          <span aria-hidden="true" className={cn('absolute inset-0 rounded-full opacity-40', !still && 'animate-breathe', m.fill)} />
          <span className={cn('absolute inset-0 rounded-full', m.fill)} />
        </>
      )
      break
    case 'clock':
      body = <ClockIcon className={cn('absolute inset-0 size-full', m.text)} strokeWidth={3} />
      break
    case 'square':
      body = (
        <span className={cn('absolute inset-0 grid place-items-center rounded-[3px] text-background', m.fill)}>
          {icon ? <AlertOctagonIcon className={icon} strokeWidth={3} /> : null}
        </span>
      )
      break
    case 'dashed':
      body = <span className={cn('absolute inset-0 rounded-full border border-dashed', state === 'lost' ? 'border-agent-lost' : 'border-agent-unknown')} />
      break
    case 'check':
      body = (
        <span className={cn('absolute inset-0 grid animate-pop place-items-center rounded-full text-background', m.fill)}>
          {icon ? <CheckIcon className={icon} strokeWidth={3.5} /> : null}
        </span>
      )
      break
    case 'hollow':
      body = <span className="absolute inset-0 rounded-full border border-agent-idle" />
      break
    default:
      body = <span className={cn('absolute inset-0 rounded-full opacity-50', m.fill)} />
  }
  return (
    <span aria-hidden="true" data-mark="dot" className={cn('relative inline-block shrink-0', px, className)}>
      {body}
    </span>
  )
}

/**
 * 统一状态标记：包住头像（children）或单独作为状态点。
 * 根节点带 data-state；文字（来自同一张表）默认 sr-only，label 为 true 时可见。
 */
export function AgentStatusMark({
  state,
  size = 'sm',
  label = false,
  still = false,
  children,
  className,
  testId,
}: {
  state: AgentMarkState
  size?: AgentMarkSize
  label?: boolean
  /** 状态可能已过期（如久无动静的运行）：保留形状与文字，但不播放任何循环动效 */
  still?: boolean
  children?: React.ReactNode
  className?: string
  testId?: string
}) {
  const m = agentMarkMeta(state)
  const Icon = m.Icon
  const text = label ? (
    <span className={cn('inline-flex items-center gap-1 text-xs font-medium', m.text)}>
      <Icon className="size-3" aria-hidden="true" />
      {m.label}
    </span>
  ) : (
    <span className="sr-only">{m.label}</span>
  )
  return (
    <span
      data-state={state}
      data-still={still || undefined}
      data-testid={testId ?? `agent-status-${state}`}
      className={cn('inline-flex shrink-0 items-center gap-1.5', className)}
    >
      {children ? (
        <span className="relative inline-flex">
          <span data-mark="avatar" className={cn('inline-flex', state === 'offline' && 'opacity-50')}>
            {children}
          </span>
          <AgentStatusRing state={state} still={still} />
          <AgentStatusDot state={state} size={size} arc={false} still={still} className="absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-card" />
        </span>
      ) : (
        <AgentStatusDot state={state} size={size} still={still} />
      )}
      {text}
    </span>
  )
}

export function ProvenanceBadge({ source }: { source: 'contract' | 'inferred' }) {
  return source === 'contract' ? (
    <span className="inline-flex items-center gap-1 rounded-sm border border-hairline bg-card shadow-float px-1.5 py-0.5 text-xs text-muted-foreground">
      <LinkIcon className="h-3 w-3" aria-hidden="true" />
      合同关系
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-sm border border-dashed border-warning/50 bg-warning/5 px-1.5 py-0.5 text-xs text-warning">
      <GitBranchIcon className="h-3 w-3" aria-hidden="true" />
      客户端推断
    </span>
  )
}

export interface TopologyNode {
  id: string
  label: string
  sublabel?: string
  state?: MonitorState
  teamIndex?: number
  shape?: 'goal' | 'team' | 'agent'
}

export interface TopologyLayer {
  id: string
  label: string
  nodes: TopologyNode[]
}

export interface TopologyEdge {
  id: string
  from: string
  to: string
  source: 'contract' | 'inferred'
}

/**
 * 每层按「上层邻居的平均位置」排序（重心法，一趟即可），显著减少连线交叉。
 * 第一层保持调用方给的顺序。
 */
function orderByBarycenter(layers: TopologyLayer[], edges: TopologyEdge[]): TopologyLayer[] {
  const out: TopologyLayer[] = []
  const placed = new Map<string, number>()
  layers.forEach((layer, row) => {
    let nodes = layer.nodes
    if (row > 0) {
      const score = (id: string, fallback: number) => {
        const xs = edges
          .flatMap((e) => (e.to === id ? [e.from] : e.from === id ? [e.to] : []))
          .map((other) => placed.get(other))
          .filter((x): x is number => x !== undefined)
        return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : fallback
      }
      nodes = nodes
        .map((node, i) => ({ node, s: score(node.id, (i + 0.5) / nodes.length) }))
        .sort((a, b) => a.s - b.s)
        .map((x) => x.node)
    }
    nodes.forEach((node, col) => placed.set(node.id, (col + 0.5) / nodes.length))
    out.push({ ...layer, nodes })
  })
  return out
}

const TOPO_W = 1000
const ROW_H = 104
const NODE_W = 156

/**
 * 分层拓扑：每层一行，节点按顺序均分；连线在 SVG 层，节点是可聚焦按钮。
 * 方向键：左右同层移动，上下跨层移动到最近节点。
 */
export function LayeredTopology({
  layers,
  edges,
  selectedId,
  highlightIds,
  onSelect,
  className,
}: {
  layers: TopologyLayer[]
  edges: TopologyEdge[]
  selectedId?: string | null
  highlightIds?: Set<string>
  onSelect: (id: string) => void
  className?: string
}) {
  const visible = orderByBarycenter(
    layers.filter((l) => l.nodes.length > 0),
    edges,
  )
  const pos = new Map<string, { x: number; y: number; row: number; col: number }>()
  visible.forEach((layer, row) => {
    const n = layer.nodes.length
    layer.nodes.forEach((node, col) => {
      pos.set(node.id, { x: ((col + 0.5) / n) * TOPO_W, y: row * ROW_H + 52, row, col })
    })
  })
  const height = Math.max(ROW_H, visible.length * ROW_H)
  // 最宽的一层也要放得下：节点宽 + 间距，否则在画布内横向滚动而不是重叠
  const minCanvasWidth = Math.max(760, Math.max(0, ...visible.map((l) => l.nodes.length)) * (NODE_W + 16) + 16)
  const buttons = React.useRef(new Map<string, HTMLButtonElement>())

  const moveFocus = (fromId: string, key: string) => {
    const p = pos.get(fromId)
    if (!p) return
    let target: string | undefined
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const nodes = visible[p.row].nodes
      const next = p.col + (key === 'ArrowRight' ? 1 : -1)
      target = nodes[next]?.id
    } else {
      const row = visible[p.row + (key === 'ArrowDown' ? 1 : -1)]
      if (row) {
        target = row.nodes
          .map((n) => ({ id: n.id, d: Math.abs((pos.get(n.id)?.x ?? 0) - p.x) }))
          .sort((a, b) => a.d - b.d)[0]?.id
      }
    }
    if (target) buttons.current.get(target)?.focus()
  }

  return (
    <div className={cn('overflow-x-auto rounded-lg border border-border bg-surface-sunken', className)} data-testid="monitor-topology">
      <div className="relative" style={{ height, minWidth: minCanvasWidth }}>
        {visible.map((layer, row) => (
          <div
            key={layer.id}
            className="absolute left-0 right-0 border-b border-dashed border-grid-line"
            style={{ top: row * ROW_H, height: ROW_H }}
          >
            <span className="absolute left-2 top-1.5 text-xs font-medium text-muted-foreground">{layer.label}</span>
          </div>
        ))}
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${TOPO_W} ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {edges.map((edge) => {
            const a = pos.get(edge.from)
            const b = pos.get(edge.to)
            if (!a || !b) return null
            const hot = highlightIds && (highlightIds.has(edge.from) || highlightIds.has(edge.to))
            // 同层连线从节点底部绕一段弧，避免横穿中间的节点
            const d =
              a.row === b.row
                ? `M ${a.x} ${a.y + 22} C ${a.x} ${a.y + 44}, ${b.x} ${b.y + 44}, ${b.x} ${b.y + 22}`
                : (() => {
                    const down = a.row < b.row
                    const y1 = a.y + (down ? 22 : -22)
                    const y2 = b.y + (down ? -22 : 22)
                    const mid = (y1 + y2) / 2
                    return `M ${a.x} ${y1} C ${a.x} ${mid}, ${b.x} ${mid}, ${b.x} ${y2}`
                  })()
            return (
              <path
                key={edge.id}
                d={d}
                fill="none"
                stroke="currentColor"
                strokeWidth={hot ? 2 : 1.25}
                strokeDasharray={edge.source === 'inferred' ? '5 4' : undefined}
                vectorEffect="non-scaling-stroke"
                className={edge.source === 'inferred' ? 'text-warning' : hot ? 'text-primary' : 'text-muted-foreground/60'}
              />
            )
          })}
        </svg>
        {visible.flatMap((layer) =>
          layer.nodes.map((node) => {
            const p = pos.get(node.id)!
            const meta = node.state ? monitorStateMeta(node.state) : null
            const Icon = node.shape === 'team' ? UsersIcon : node.shape === 'goal' ? TargetIcon : meta?.Icon
            const selected = selectedId === node.id
            return (
              <button
                key={node.id}
                ref={(el) => {
                  if (el) buttons.current.set(node.id, el)
                  else buttons.current.delete(node.id)
                }}
                type="button"
                onClick={() => onSelect(node.id)}
                onKeyDown={(e) => {
                  if (e.key.startsWith('Arrow')) {
                    e.preventDefault()
                    moveFocus(node.id, e.key)
                  }
                }}
                aria-pressed={selected}
                title={node.sublabel ? `${node.label}\n${node.sublabel}` : node.label}
                data-node-id={node.id}
                className={cn(
                  'absolute flex h-11 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-left',
                  TRANSITION_FAST,
                  FOCUS_RING,
                  node.shape === 'goal' ? 'rounded-lg' : '',
                  selected
                    ? 'border-primary bg-primary/10'
                    : node.teamIndex !== undefined
                      ? cn('bg-card', TEAM_BORDER[node.teamIndex % 5], HOVER_SURFACE)
                      : cn('border-border bg-card', HOVER_SURFACE),
                )}
                style={{ left: `calc(${(p.x / TOPO_W) * 100}% - ${NODE_W / 2}px)`, top: p.y - 22, width: NODE_W }}
              >
                {node.teamIndex !== undefined ? <TeamSwatch index={node.teamIndex} /> : null}
                {Icon ? <Icon className={cn('h-3.5 w-3.5 shrink-0', meta?.text ?? 'text-muted-foreground')} aria-hidden="true" /> : null}
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium text-foreground">{node.label}</span>
                  {node.sublabel ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      <span className="sr-only">，</span>
                      {node.sublabel}
                    </span>
                  ) : null}
                  {meta ? <span className="sr-only">，{meta.label}</span> : null}
                </span>
              </button>
            )
          }),
        )}
      </div>
    </div>
  )
}
