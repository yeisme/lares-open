import type { BotAppearance, BotJob } from '@pa/contracts'

/**
 * ?mode=mock 下模板市场与 Bot 中心的联动：两个 mock transport 各自持有状态，
 * 市场装好 Bot 后经这里通知 Bot 中心，让快照重拉后能看到并直接对话（与控制面投影同口径）。
 * 只在同一页面内存里，不落盘。
 */
export interface MockInstalledBot {
  bot_ref: string
  display_name: string
  role_title: string
  job: BotJob
  avatar_hue: number
  appearance?: BotAppearance
  target_group_ref?: string
}

type Sink = (bots: MockInstalledBot[]) => void
const sinks = new Set<Sink>()

export function onMockMarketInstall(sink: Sink): () => void {
  sinks.add(sink)
  return () => sinks.delete(sink)
}

export function emitMockMarketInstall(bots: MockInstalledBot[]): void {
  if (bots.length) sinks.forEach((s) => s(bots))
}

/** 灵魂原型 → Bot 工作（与控制面 socialBotProjections 一致） */
export const SOUL_TO_JOB: Record<string, BotJob> = {
  steward: 'chief_of_staff',
  strategist: 'research',
  challenger: 'research',
  guardian: 'archivist',
  executor: 'inbox',
  creator: 'custom',
}
