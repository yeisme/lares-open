import {
  type ChatMessageItem,
  type CommandStatus,
  type TodoItem,
  type AsyncAdmissionResponse,
  normalizeChatMessage,
  normalizeTodo,
  parseCommandStatus,
} from '@pa/contracts'
import type { ChatThreadRef } from './bot-hub'
import type { TodoDraft, TodoProjectDraft } from './todo-types'

/** POST /v1/bot-chats/{thread}/commands 的结果；危险命令先拿到确认摘要，不执行 */
export type ChatCommandResult =
  | { status: 'needs_confirmation'; confirmDigest: string; notice: string }
  | { status: CommandStatus; text: string; runRef?: string; message?: ChatMessageItem; replayed: boolean }

export function normalizeChatCommandResult(raw: unknown): ChatCommandResult {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  if (r.status === 'needs_confirmation') {
    return { status: 'needs_confirmation', confirmDigest: String(r.confirm_digest ?? ''), notice: String(r.notice ?? '') }
  }
  const o = (typeof r.outcome === 'object' && r.outcome !== null ? r.outcome : {}) as Record<string, unknown>
  return {
    status: parseCommandStatus(o.status),
    text: String(o.message ?? ''),
    runRef: typeof o.run_ref === 'string' ? o.run_ref : undefined,
    message: r.message ? normalizeChatMessage(r.message) : undefined,
    replayed: r.replayed === true,
  }
}

export const threadParam = (t: ChatThreadRef) => `${t.kind}:${t.ref}`

export interface ConnectorInboundResult {
  message: ChatMessageItem
  todo?: TodoItem
  replayed: boolean
}

export function normalizeInbound(raw: unknown): ConnectorInboundResult {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  return { message: normalizeChatMessage(r.message), todo: r.todo ? normalizeTodo(r.todo) : undefined, replayed: r.replayed === true }
}

/** 运行时 / 待办 / 连接器的传输接口：写入只返回实体，调用方随后重拉快照，不做乐观更新 */
export interface RuntimeTodoTransport {
  listRuntimes(): Promise<import('@pa/contracts').RuntimeItem[]>
  listThreadCommands(thread: ChatThreadRef): Promise<import('@pa/contracts').ThreadCommandsItem>
  runChatCommand(input: { thread: ChatThreadRef; name: string; args?: string; confirmDigest?: string; idempotencyKey: string }): Promise<ChatCommandResult>
  listTodos(query?: { status?: string; assignee?: string; tag?: string }): Promise<TodoItem[]>
  createTodo(input: { draft: TodoDraft; idempotencyKey: string }): Promise<TodoItem>
  updateTodo(input: { todoRef: string; expectedRevision: number; patch: TodoDraft }): Promise<TodoItem>
  deleteTodo(input: { todoRef: string; expectedRevision: number }): Promise<void>
  actOnTodo(input: { todoRef: string; action: import('@pa/contracts').TodoAction; expectedRevision?: number }): Promise<TodoItem>
  dispatchTodo(input: { todoRef: string; idempotencyKey: string }): Promise<{ todo: TodoItem; runRef: string; admission?: AsyncAdmissionResponse; replayed: boolean }>
  /** assistant.todo_project.v1（todo_projects） */
  listTodoProjects(): Promise<import('@pa/contracts').TodoProject[]>
  createTodoProject(input: { draft: TodoProjectDraft; idempotencyKey: string }): Promise<import('@pa/contracts').TodoProject>
  updateTodoProject(input: { projectRef: string; expectedRevision: number; patch: TodoProjectDraft }): Promise<import('@pa/contracts').TodoProject>
  deleteTodoProject(input: { projectRef: string; expectedRevision: number }): Promise<void>
  /** todo_breakdown：只返回提案，不落库 */
  breakdownTodo(input: { todoRef: string; hint?: string }): Promise<import('@pa/contracts').TodoBreakdownProposal>
  /** todo_view_describe：一句话 → 视图规则提案（筛选语法 + 布局 / 分组 / 排序），不落库 */
  describeTaskView(input: { text: string }): Promise<import('@pa/contracts').TodoViewProposal>
  listConnectors(): Promise<import('@pa/contracts').ConnectorItem[]>
  probeConnector(connectorRef: string): Promise<import('@pa/contracts').ConnectorItem>
  connectorTestMessage(input: { connectorRef: string; body: string; idempotencyKey: string }): Promise<ChatMessageItem>
  simulateConnectorInbound(input: { connectorRef: string; body: string; author?: string; idempotencyKey: string }): Promise<ConnectorInboundResult>
  listConnectorMessages(connectorRef: string, afterSeq?: number): Promise<{ messages: ChatMessageItem[]; nextAfterSeq: number }>
}
export type { TodoDraft } from './todo-types'

export type { TodoProjectDraft } from './todo-types'
