import { type BotJob, type ChatMessageItem } from '@pa/contracts'

export type ChatThreadKind = 'bot' | 'team'
export interface ChatThreadRef {
  kind: ChatThreadKind
  ref: string
}

export interface ChatPage {
  messages: ChatMessageItem[]
  nextAfterSeq: number
  hasMore: boolean
}

export const JOB_LABEL_ZH: Record<BotJob, string> = {
  chief_of_staff: '总管',
  inbox: '收件箱',
  research: '研究',
  archivist: '归档',
  expenses: '报销',
  scheduler: '日程',
  custom: '自定义',
}
