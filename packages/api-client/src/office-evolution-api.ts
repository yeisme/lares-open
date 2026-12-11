import type { ChatThreadRef } from './bot-hub'
import {
  type AgentQuestionPrompt,
  type MemoryDurability,
  type MemoryItem,
  type MemoryPage,
  type MemoryScope,
  type MemoryState,
  type OfficeArtifactItem,
  type OfficeWritebackPreview,
  type PluginItem,
  type PromptAppField,
  type PromptAppImportResult,
  type PromptAppItem,
  type PromptAppRun,
  type PromptAppToolMode,
  type RealtimeVoiceSession,
  type VoiceModality,
  normalizeAgentQuestion,
  normalizeMemory,
  normalizeOfficeArtifact,
  normalizePlugin,
  normalizePromptApp,
  normalizePromptAppRun,
  normalizeRealtimeVoiceSession,
  normalizeWritebackPreview,
} from './office-evolution'

/**
 * Office 体验面的传输接口（assistant.office_evolution.v1）。
 *
 * 写入一律带幂等键或 If-Match(revision)，冲突抛 revision_conflict；
 * 调用方成功后就地重拉，不做乐观更新。能力位缺省时 mock 抛 unsupported_contract，
 * 界面在能力位为 false 时根本不发请求（只渲染 EmptyBlocker）。
 */
export interface MemoryDraft {
  content: string
  tags?: string[]
  durability?: MemoryDurability
  importance?: number
  scope?: MemoryScope
}

export interface MemoryPatch {
  content?: string
  tags?: string[]
  importance?: number
  durability?: MemoryDurability
  state?: MemoryState
}

export interface PromptAppDraft {
  title: string
  summary?: string
  tags?: string[]
  fields: PromptAppField[]
  model?: string
  tool_mode?: PromptAppToolMode
  incognito?: boolean
}

/** Herdr 终端投影：只读屏幕快照，正文由控制面投影提供（客户端不碰 socket） */
export interface HerdrTerminalProjection {
  schema: 'assistant.herdr_terminal_projection.v1'
  pane_ref: string
  workspace_ref: string
  state: string
  resume_capability: 'available' | 'unavailable' | 'blocked' | 'unknown'
  /** 已经按宽度折好的行；空数组表示控制面没给正文 */
  lines: string[]
  cursor_line: number
  note?: string
}

export const HERDR_KEYS = ['esc', 'ctrl_c', 'tab', 'up', 'down', 'left', 'right', 'enter'] as const
export type HerdrKey = (typeof HERDR_KEYS)[number]

export const HERDR_KEY_LABEL: Record<HerdrKey, string> = {
  esc: 'Esc',
  ctrl_c: 'Ctrl+C',
  tab: 'Tab',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  enter: 'Enter',
}

export interface HerdrKeyResult {
  pane_ref: string
  accepted: boolean
  /** 控制面把这次按键记到了哪一版投影上 */
  projection_revision: number
}

export interface OfficeEvolutionTransport {
  // Memory Vault
  listMemories(query?: string, tag?: string): Promise<MemoryPage>
  createMemory(input: MemoryDraft & { idempotencyKey: string }): Promise<MemoryItem>
  updateMemory(input: { memoryRef: string; expectedRevision: number; patch: MemoryPatch; idempotencyKey: string }): Promise<MemoryItem>
  forgetMemory(input: { memoryRef: string; expectedRevision: number; idempotencyKey: string }): Promise<MemoryItem>
  // Prompt Apps
  listPromptApps(): Promise<PromptAppItem[]>
  listPromptAppRuns(appRef?: string): Promise<PromptAppRun[]>
  createPromptApp(input: { draft: PromptAppDraft; idempotencyKey: string }): Promise<PromptAppItem>
  runPromptApp(input: { appRef: string; inputs: Record<string, string>; incognito?: boolean; idempotencyKey: string }): Promise<PromptAppRun>
  exportPromptAppJson(appRef: string): Promise<unknown>
  importPromptAppJson(input: { json: unknown; idempotencyKey: string }): Promise<PromptAppImportResult>
  // Plugins
  listPlugins(): Promise<PluginItem[]>
  togglePlugin(input: { pluginRef: string; enabled: boolean; expectedRevision: number; idempotencyKey: string }): Promise<PluginItem>
  // Office Canvas
  listOfficeArtifacts(): Promise<OfficeArtifactItem[]>
  getOfficeArtifactSource(artifactRef: string): Promise<string>
  submitOfficeWriteback(input: { artifactRef: string; expectedRevision: number; idempotencyKey: string }): Promise<OfficeWritebackPreview>
  // Realtime voice
  startRealtimeVoiceSession(input: { modality: VoiceModality; idempotencyKey: string }): Promise<RealtimeVoiceSession>
  interruptRealtimeVoiceSession(sessionId: string): Promise<RealtimeVoiceSession>
  // Agent questions
  listAgentQuestions(thread: ChatThreadRef): Promise<AgentQuestionPrompt[]>
  answerAgentQuestion(input: {
    thread: ChatThreadRef
    questionId: string
    optionId: string
    idempotencyKey: string
  }): Promise<AgentQuestionPrompt>
  // Herdr 终端投影（只读 + 按键）
  getHerdrTerminalProjection(paneRef: string): Promise<HerdrTerminalProjection>
  sendHerdrKey(input: { paneRef: string; key: HerdrKey; idempotencyKey: string }): Promise<HerdrKeyResult>
}

// ---------------------------------------------------------------------------
// 线上响应的规范化（不认识的东西一律当失败，不猜）
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function listOf(raw: unknown, key: string): unknown[] {
  if (Array.isArray(raw)) return raw
  const items = asRecord(raw)[key]
  return Array.isArray(items) ? items : []
}

export function normalizeMemoryPage(raw: unknown): MemoryPage {
  const items = listOf(raw, 'memories').map(normalizeMemory).filter((m): m is MemoryItem => m !== null)
  const obj = asRecord(raw)
  return {
    memories: items,
    total: typeof obj.total === 'number' ? obj.total : items.length,
    forgotten: typeof obj.forgotten === 'number' ? obj.forgotten : items.filter((m) => m.state === 'forgotten').length,
  }
}

export function normalizeMemoryList(raw: unknown): MemoryItem[] {
  return listOf(raw, 'memories').map(normalizeMemory).filter((m): m is MemoryItem => m !== null)
}

export function normalizePromptAppList(raw: unknown): PromptAppItem[] {
  return listOf(raw, 'apps').map(normalizePromptApp).filter((a): a is PromptAppItem => a !== null)
}

export function normalizePromptAppRunList(raw: unknown): PromptAppRun[] {
  return listOf(raw, 'runs').map(normalizePromptAppRun).filter((r): r is PromptAppRun => r !== null)
}

export function normalizePluginList(raw: unknown): PluginItem[] {
  return listOf(raw, 'plugins').map(normalizePlugin).filter((p): p is PluginItem => p !== null)
}

export function normalizeOfficeArtifactList(raw: unknown): OfficeArtifactItem[] {
  return listOf(raw, 'artifacts').map(normalizeOfficeArtifact).filter((a): a is OfficeArtifactItem => a !== null)
}

export function normalizeAgentQuestionList(raw: unknown): AgentQuestionPrompt[] {
  return listOf(raw, 'questions').map(normalizeAgentQuestion).filter((q): q is AgentQuestionPrompt => q !== null)
}

export function normalizeHerdrTerminalProjection(raw: unknown): HerdrTerminalProjection {
  const obj = asRecord(raw)
  const resume = String(obj.resume_capability ?? 'unknown')
  return {
    schema: 'assistant.herdr_terminal_projection.v1',
    pane_ref: String(obj.pane_ref ?? ''),
    workspace_ref: String(obj.workspace_ref ?? ''),
    state: String(obj.state ?? 'unknown'),
    resume_capability: (['available', 'unavailable', 'blocked'].includes(resume) ? resume : 'unknown') as HerdrTerminalProjection['resume_capability'],
    lines: Array.isArray(obj.lines) ? obj.lines.filter((l): l is string => typeof l === 'string') : [],
    cursor_line: typeof obj.cursor_line === 'number' ? obj.cursor_line : 0,
    ...(typeof obj.note === 'string' && obj.note ? { note: obj.note } : {}),
  }
}

export function normalizeHerdrKeyResult(raw: unknown): HerdrKeyResult {
  const obj = asRecord(raw)
  return {
    pane_ref: String(obj.pane_ref ?? ''),
    accepted: obj.accepted === true,
    projection_revision: typeof obj.projection_revision === 'number' ? obj.projection_revision : 0,
  }
}

export { normalizeWritebackPreview, normalizeRealtimeVoiceSession, normalizePromptApp, normalizePlugin }
