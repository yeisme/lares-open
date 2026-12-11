import type { BotProfileItem, HerdrAgentProjectionItem } from '@pa/contracts'

/**
 * Run、Bot、Herdr 窗格统一的实时状态。
 * 这里是唯一派生入口；页面不各自推导状态，避免把单次终态说成 Goal 完成。
 */

/** done 只表示「这一次 Run 结束」，永远不代表 Goal 完成。 */
export const AGENT_LIVE_STATES = ['working', 'waiting', 'blocked', 'lost', 'unknown', 'idle', 'offline', 'done'] as const
export type AgentLiveState = (typeof AGENT_LIVE_STATES)[number]

export function runLiveState(status: string): AgentLiveState {
  switch (status) {
    case 'running':
      return 'working'
    case 'accepted':
    case 'waiting_approval':
      return 'waiting'
    case 'completed':
    case 'cancelled':
      return 'done'
    case 'failed':
    case 'permission_denied':
      return 'blocked'
    default:
      return 'unknown'
  }
}

export function botLiveState(bot: Pick<BotProfileItem, 'live_owner_state' | 'delivery_state'>): AgentLiveState {
  if (bot.delivery_state === 'permission_denied' || bot.live_owner_state === 'busy') return 'blocked'
  if (bot.live_owner_state === 'offline') return 'offline'
  if (bot.delivery_state === 'unknown') return 'unknown'
  if (bot.delivery_state === 'queued') return 'waiting'
  if (bot.live_owner_state === 'active_gateway') return 'working'
  return 'idle'
}

export function herdrLiveState(pane: Pick<HerdrAgentProjectionItem, 'state' | 'events_lost'>): AgentLiveState {
  if (pane.events_lost || pane.state === 'events_lost') return 'lost'
  switch (pane.state) {
    case 'working':
      return 'working'
    case 'idle':
      return 'idle'
    case 'blocked':
      return 'blocked'
    case 'disconnected':
      return 'offline'
    default:
      return 'unknown'
  }
}

export const AGENT_STATE_LABEL_ZH: Record<AgentLiveState, string> = {
  working: '工作中',
  waiting: '等待中',
  blocked: '受阻',
  lost: '事件丢失',
  unknown: '状态不明 · 等待对账',
  idle: '空闲',
  offline: '离线',
  done: '本次结束',
}
