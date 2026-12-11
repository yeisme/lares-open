/**
 * 执行器原生事件 → assistant.run_event.v1（execution-spine design §4.3）。
 *
 * 每个 driver 一张纯函数映射表，用录制的原生事件流做回放测试（tests/fixtures/runtime-event-map/）。
 * 未知 / 畸形消息返回 []：绝不臆造事件，更不把未知当作完成。正文（命令、diff、工具输入输出）只进 body，
 * 由 RunEventService.slim() 剥离到本机 blob。
 */
import type { RunEventInput, RunEventStatus } from '../spine/run-events.js';
import type { RuntimeStepEvent } from './registry.js';
import { isCodexApprovalMethod } from './approval-bridge.js';

export type EventMapContext = { run_id: string; worktree_path?: string; at?: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const cmdText = (v: unknown) => (Array.isArray(v) ? v.map(String).join(' ') : str(v));

function base(ctx: EventMapContext, kind: RunEventInput['kind'], extra: Partial<RunEventInput>): RunEventInput {
  return {
    run_id: ctx.run_id,
    kind,
    source: 'native',
    ...(ctx.worktree_path ? { worktree_path: ctx.worktree_path } : {}),
    ...(ctx.at ? { started_at: ctx.at } : {}),
    ...extra,
  };
}

// ---------- Codex app-server（0.169 schema） ----------

const CODEX_ITEM_SKIP = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'hookPrompt', 'contextCompaction', 'enteredReviewMode', 'exitedReviewMode', 'sleep']);

function codexItemStatus(item: Obj): RunEventStatus {
  const status = str(item.status);
  if (status === 'declined') return 'denied';
  if (status === 'failed') return 'error';
  const exit = num(item.exitCode);
  if (exit !== undefined) return exit === 0 ? 'ok' : 'error';
  if (item.success === false || item.error) return 'error';
  return 'ok';
}

function codexToolName(item: Obj): string {
  const type = String(item.type);
  if (type === 'mcpToolCall') return `mcp:${str(item.server) ?? ''}/${str(item.tool) ?? ''}`;
  if (type === 'dynamicToolCall') return `tool:${str(item.tool) ?? ''}`;
  if (type === 'fileChange') return 'apply_patch';
  if (type === 'commandExecution') return 'shell';
  return type;
}

export function mapCodexMessage(msg: Obj, ctx: EventMapContext): RunEventInput[] {
  const method = str(msg.method);
  const params = obj(msg.params) ?? {};
  if (!method) return [];
  const turn_id = str(params.turnId) ?? str(obj(params.turn)?.id);
  const t = turn_id ? { turn_id } : {};
  if (method === 'thread/started') {
    const id = str(obj(params.thread)?.id);
    return id ? [base(ctx, 'session.started', { source_call_id: `thread:${id}`, status: 'ok' })] : [];
  }
  if (method === 'turn/started') return turn_id ? [base(ctx, 'turn.started', { ...t, source_call_id: `turn:${turn_id}` })] : [];
  if (method === 'turn/completed') {
    const status = str(obj(params.turn)?.status);
    const mapped: RunEventStatus = status === 'completed' ? 'ok' : status === 'interrupted' ? 'cancelled' : status === 'failed' ? 'error' : 'unknown';
    return turn_id ? [base(ctx, 'turn.finished', { ...t, source_call_id: `turn:${turn_id}`, status: mapped })] : [];
  }
  if (method === 'item/started' || method === 'item/completed') {
    const item = obj(params.item);
    const id = item ? str(item.id) : undefined;
    if (!item || !id || CODEX_ITEM_SKIP.has(String(item.type))) return [];
    if (method === 'item/started') {
      if (item.type === 'commandExecution') {
        const command = cmdText(item.command) ?? '';
        return [base(ctx, 'command.exec', { ...t, tool: 'shell', target: command.slice(0, 200), ...(str(item.cwd) ? { cwd: str(item.cwd) } : {}), source_call_id: id, body: { command } })];
      }
      return [base(ctx, 'tool.started', { ...t, tool: codexToolName(item), source_call_id: id, ...(item.arguments !== undefined ? { body: { arguments: item.arguments } } : {}) })];
    }
    return [base(ctx, 'tool.finished', {
      ...t,
      tool: codexToolName(item),
      source_call_id: id,
      status: codexItemStatus(item),
      ...(num(item.durationMs) !== undefined && ctx.at ? { ended_at: new Date(Date.parse(ctx.at) + num(item.durationMs)!).toISOString() } : {}),
      ...(item.aggregatedOutput !== undefined || item.changes !== undefined ? { body: { result: item.aggregatedOutput ?? item.changes } } : {}),
    })];
  }
  if (method === 'turn/diff/updated') {
    const diff = str(params.diff);
    if (!diff || !turn_id) return [];
    const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]!);
    return [base(ctx, 'file.changed', { ...t, tool: 'apply_patch', ...(files[0] ? { target: files.join(',').slice(0, 200) } : {}), source_call_id: `diff:${turn_id}`, body: { patch: diff } })];
  }
  if (method === 'thread/tokenUsage/updated') {
    const last = obj(obj(params.tokenUsage)?.last);
    if (!last) return [];
    return [base(ctx, 'usage.reported', {
      ...t,
      source_call_id: `usage:${turn_id ?? ''}`,
      tokens: {
        ...(num(last.inputTokens) !== undefined ? { input: num(last.inputTokens) } : {}),
        ...(num(last.outputTokens) !== undefined ? { output: num(last.outputTokens) } : {}),
        ...(num(last.cachedInputTokens) !== undefined ? { cache_read: num(last.cachedInputTokens) } : {}),
        ...(num(last.cacheWriteInputTokens) !== undefined ? { cache_write: num(last.cacheWriteInputTokens) } : {}),
        ...(num(last.reasoningOutputTokens) !== undefined ? { reasoning: num(last.reasoningOutputTokens) } : {}),
        state: 'actual',
      },
    })];
  }
  if (isCodexApprovalMethod(method)) {
    const callId = str(params.approvalId) ?? str(params.itemId) ?? (msg.id !== undefined ? `req:${String(msg.id)}` : undefined);
    if (!callId) return [];
    const command = cmdText(params.command);
    return [base(ctx, 'approval.requested', { ...t, tool: method.includes('fileChange') || method === 'applyPatchApproval' ? 'apply_patch' : method.includes('permissions') ? 'permissions' : 'shell', ...(command ? { target: command.slice(0, 200) } : {}), ...(str(params.cwd) ? { cwd: str(params.cwd) } : {}), source_call_id: `approval:${callId}`, status: 'unknown' })];
  }
  return [];
}

// ---------- Claude Code stream-json ----------

export function mapClaudeStreamJson(line: Obj, ctx: EventMapContext): RunEventInput[] {
  const type = str(line.type);
  if (type === 'system' && line.subtype === 'init') {
    const sid = str(line.session_id);
    return sid ? [base(ctx, 'session.started', { source_call_id: `session:${sid}`, ...(str(line.cwd) ? { cwd: str(line.cwd) } : {}), status: 'ok' })] : [];
  }
  const content = Array.isArray(obj(line.message)?.content) ? (obj(line.message)!.content as unknown[]) : [];
  if (type === 'assistant') {
    return content.map(obj).filter((c): c is Obj => Boolean(c && c.type === 'tool_use' && str(c.id))).map((c) => {
      const input = obj(c.input) ?? {};
      const name = str(c.name) ?? 'tool';
      const target = str(input.command) ?? str(input.file_path) ?? str(input.path) ?? str(input.pattern);
      return base(ctx, 'tool.started', { tool: name, ...(target ? { target: target.slice(0, 200) } : {}), source_call_id: String(c.id), body: { input } });
    });
  }
  if (type === 'user') {
    return content.map(obj).filter((c): c is Obj => Boolean(c && c.type === 'tool_result' && str(c.tool_use_id))).map((c) =>
      base(ctx, 'tool.finished', { source_call_id: String(c.tool_use_id), status: c.is_error === true ? 'error' : 'ok', body: { result: c.content } }));
  }
  if (type === 'result') {
    const out: RunEventInput[] = [];
    const usage = obj(line.usage);
    const sid = str(line.session_id) ?? '';
    if (usage) {
      out.push(base(ctx, 'usage.reported', {
        source_call_id: `usage:${sid}`,
        tokens: {
          ...(num(usage.input_tokens) !== undefined ? { input: num(usage.input_tokens) } : {}),
          ...(num(usage.output_tokens) !== undefined ? { output: num(usage.output_tokens) } : {}),
          ...(num(usage.cache_read_input_tokens) !== undefined ? { cache_read: num(usage.cache_read_input_tokens) } : {}),
          ...(num(usage.cache_creation_input_tokens) !== undefined ? { cache_write: num(usage.cache_creation_input_tokens) } : {}),
          state: 'actual',
        },
      }));
    }
    out.push(base(ctx, 'turn.finished', { source_call_id: `result:${sid}`, status: line.is_error === true || (str(line.subtype) ?? 'success') !== 'success' ? 'error' : 'ok' }));
    return out;
  }
  return [];
}

// ---------- ACP session/update + session/request_permission ----------

function acpStatus(s: string | undefined): RunEventStatus | undefined {
  if (s === 'completed') return 'ok';
  if (s === 'failed') return 'error';
  return undefined;
}

/** msg 可以是 JSON-RPC 消息（session/update 通知或 session/request_permission 请求），也可以是裸 update */
export function mapAcpMessage(msg: Obj, ctx: EventMapContext): RunEventInput[] {
  if (msg.method === 'session/request_permission') {
    const params = obj(msg.params) ?? {};
    const tc = obj(params.toolCall) ?? {};
    const callId = str(tc.toolCallId) ?? (msg.id !== undefined ? `req:${String(msg.id)}` : undefined);
    return callId ? [base(ctx, 'approval.requested', { tool: str(tc.kind) ?? 'acp_tool', ...(str(tc.title) ? { target: str(tc.title)!.slice(0, 200) } : {}), source_call_id: `approval:${callId}`, status: 'unknown' })] : [];
  }
  const update = obj(obj(msg.params)?.update) ?? (msg.method ? undefined : msg);
  if (!update) return [];
  const kind = str(update.sessionUpdate);
  const callId = str(update.toolCallId);
  if ((kind !== 'tool_call' && kind !== 'tool_call_update') || !callId) return [];
  const tool = str(update.kind) ?? 'acp_tool';
  const target = str(update.title);
  const status = acpStatus(str(update.status));
  const out: RunEventInput[] = [];
  if (kind === 'tool_call') {
    out.push(base(ctx, tool === 'execute' ? 'command.exec' : 'tool.started', { tool, ...(target ? { target: target.slice(0, 200) } : {}), source_call_id: callId, ...(update.rawInput !== undefined ? { body: { input: update.rawInput } } : {}) }));
  }
  if (status) {
    out.push(base(ctx, 'tool.finished', { tool, source_call_id: callId, status, ...(update.content !== undefined ? { body: { result: update.content } } : {}) }));
    const diffs = Array.isArray(update.content) ? (update.content as unknown[]).map(obj).filter((c): c is Obj => Boolean(c && c.type === 'diff' && str(c.path))) : [];
    for (const d of diffs) out.push(base(ctx, 'file.changed', { tool, target: String(d.path), source_call_id: `${callId}:${String(d.path)}`, status: 'ok', body: { oldString: d.oldText, newString: d.newText } }));
  }
  return out;
}

// ---------- RuntimeDriver callback projection ----------

export type AcpStepMeta = {
  runtime_ref: string;
  tool_kind?: string;
  locations?: string[];
  diff?: Extract<RuntimeStepEvent, { toolCallId: string }>['diff'];
};

export type AcpStepEvent = RuntimeStepEvent & { acp_meta: AcpStepMeta };

/**
 * RuntimeDriver 的结构化回调也必须经过同一张 event map 再进入脊柱。
 * 该映射故意只使用 callback 的稳定引用，不把 driver 的原始 payload 变成控制面事实。
 */
export function mapRuntimeStep(step: RuntimeStepEvent & { acp_meta?: AcpStepMeta }, ctx: EventMapContext): RunEventInput[] {
  if (step.type === 'thought' || step.type === 'plan') return [];
  const callId = step.toolCallId;
  const tool = step.kind ?? step.acp_meta?.tool_kind ?? 'runtime_tool';
  const metadata = step.acp_meta ? { acp_meta: step.acp_meta } : {};
  const target = step.title;
  const baseEvent = { tool, ...(target ? { target: target.slice(0, 200) } : {}), source_call_id: callId };
  const out: RunEventInput[] = [];
  if (step.type === 'tool_call') {
    out.push(base(ctx, tool === 'execute' ? 'command.exec' : 'tool.started', {
      ...baseEvent,
      ...(step.detail || step.acp_meta ? { body: { ...metadata, ...(step.detail ? { input: step.detail } : {}) } } : {}),
    }));
  }
  if ((step.type === 'tool_call' || step.type === 'tool_call_update') && (step.status === 'completed' || step.status === 'failed')) {
    out.push(base(ctx, 'tool.finished', {
      ...baseEvent,
      status: step.status === 'completed' ? 'ok' : 'error',
      ...(step.acp_meta || step.detail || step.diff?.length ? { body: { ...metadata, ...(step.detail ? { result: step.detail } : {}), ...(step.diff?.length ? { diff: step.diff } : {}) } } : {}),
    }));
    for (const diff of step.diff ?? []) {
      out.push(base(ctx, 'file.changed', {
        tool,
        target: diff.path,
        source_call_id: `${callId}:${diff.path}`,
        status: 'ok',
        body: { oldString: diff.old_text, newString: diff.new_text },
      }));
    }
  }
  return out;
}

// ---------- rt_pa_native（SDK 步骤 1:1） ----------

export type PaNativeStep = { kind: string; status: 'running' | 'done' | 'failed'; text?: string; tool?: string; step_ref: string };

export function mapPaNativeStep(step: PaNativeStep, ctx: EventMapContext): RunEventInput[] {
  const tool = step.tool ? { tool: step.tool } : {};
  const status: RunEventStatus = step.status === 'failed' ? 'error' : 'ok';
  switch (step.kind) {
    case 'plan':
      return [base(ctx, 'turn.started', { ...tool, source_call_id: step.step_ref })];
    case 'read':
    case 'tool':
      return [base(ctx, step.status === 'running' ? 'tool.started' : 'tool.finished', { ...tool, source_call_id: step.step_ref, ...(step.status === 'running' ? {} : { status }) })];
    case 'write':
      return [base(ctx, 'tool.finished', { ...tool, source_call_id: step.step_ref, status })];
    case 'approval_wait':
      return [base(ctx, step.status === 'running' ? 'approval.requested' : 'approval.resolved', { ...tool, source_call_id: `approval:${step.tool ?? step.step_ref}`, status: step.status === 'running' ? 'unknown' : step.status === 'failed' ? 'denied' : 'ok' })];
    case 'output':
      return [base(ctx, 'turn.finished', { source_call_id: step.step_ref, status })];
    default:
      return [];
  }
}
