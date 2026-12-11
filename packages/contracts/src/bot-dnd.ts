/**
 * Wave 5 Phase 0 Contract: Omnidirectional Bot Drag-and-Drop Protocol
 *
 * Shared declarative payloads and drop actions for dragging Bots and domain
 * entities across workspace surfaces using native HTML5 drag-and-drop.
 */

export const BOT_DND_MIME_TYPE = 'application/x-lares-dnd+json' as const

export const ENTITY_DRAG_KINDS = ['task', 'asset', 'inbox_item', 'diff', 'host'] as const
export type EntityDragKind = (typeof ENTITY_DRAG_KINDS)[number]

export const BOT_DROP_ACTIONS = [
  'open_pane',
  'swarm_room',
  'handoff',
  'analyze_asset',
  'draft_reply',
  'bind_host',
  'attach_context',
] as const
export type BotDropAction = (typeof BOT_DROP_ACTIONS)[number]

export interface BotDragPayload {
  kind: 'bot'
  bot_ref: string
  name: string
  avatar?: string
  status?: string
}

export interface EntityDragPayload {
  kind: EntityDragKind
  ref: string
  title: string
  subtitle?: string
  meta?: Record<string, unknown>
}

export type LaresDragPayload = BotDragPayload | EntityDragPayload
