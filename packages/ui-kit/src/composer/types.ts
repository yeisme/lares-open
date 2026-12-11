import type * as React from 'react'
import type { SlashCommandItem } from '@pa/contracts'

/** 提及项（与 client-core 的 MentionOption 同形，ui-kit 不依赖 client-core） */
export interface ComposerMention {
  kind: string
  ref: string
  label: string
  detail?: string
  /** 插进输入框的文字（不含触发符），例如 `bots:小助手`；不给用 label。kind 为 scope 时是范围前缀 */
  token?: string
  /** 选中后落在哪：inline = 正文 token（Bot / 编队 / 待办）；tray = 输入框上方芯片（资产）。不给按 inline */
  placement?: 'inline' | 'tray'
  /** Bot 头像色相 */
  hue?: number
}

export interface PickerGroup<T> {
  id: string
  label: string
  items: T[]
}

export interface PickerMenu<T> {
  groups: PickerGroup<T>[]
}

export type CommandSource = (query: string) => PickerMenu<SlashCommandItem>
/** 命令的参数候选（例如 /mode 的 ask、code、plan）；空数组表示自由输入 */
export type CommandOptionSource = (cmd: SlashCommandItem) => { value: string; label: string; detail?: string }[]
export type MentionSource = (trigger: '@' | '#', query: string) => PickerMenu<ComposerMention>

/** 菜单里统一的一行 */
export interface PickerRow {
  key: string
  label: string
  detail?: string
  hint?: string
  danger?: boolean
  tag?: string
  command?: SlashCommandItem
  mention?: ComposerMention
  /** 命令参数候选：选中即带这个值执行待执行的命令 */
  arg?: string
  /** 自定义左侧图标（标签、优先级这类不是提及对象的行） */
  glyph?: React.ReactNode
}
