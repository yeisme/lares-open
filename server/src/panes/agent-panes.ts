import { randomUUID } from 'node:crypto';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { normalizeWorkspacePath } from './workspace.js';
import { AGENT_PANE_KINDS, validateChart, validateMarkdown, validateTable, type AgentPaneKind } from './agent-content.js';

export { AGENT_PANE_KINDS };
export type { AgentPaneKind };

export const MAX_AGENT_PANES_PER_THREAD = 12;
export const MAX_AGENT_PANES_PER_OWNER = 200;

export interface AgentPaneRecord {
  schema: 'assistant.agent_pane.v1';
  pane_id: string;
  owner_ref: string;
  thread_key: string;
  kind: AgentPaneKind;
  title: string;
  /** 已校验/清洗后的内容；file_tree 与 webapp 只存引用，内容在读取时由服务端生成 */
  content: Record<string, unknown>;
  pinned: boolean;
  order: number;
  state: 'active' | 'archived';
  set_by: { kind: 'agent' | 'user'; ref?: string };
  sanitized: { stripped_html: boolean; redacted_secrets: boolean };
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface SetPaneInput {
  thread_kind: 'bot' | 'team';
  thread_ref: string;
  pane_id?: string;
  kind: string;
  title?: string;
  content?: unknown;
  pinned?: boolean;
  set_by?: { kind: 'agent' | 'user'; ref?: string };
}

const bad = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);
const iso = () => new Date().toISOString();

export class AgentPaneStore {
  constructor(private readonly control: ControlPlane) {}

  private get map() {
    return this.control.store.agentPanes;
  }

  threadKey(owner: string, kind: 'bot' | 'team', ref: string): string {
    const store = this.control.store;
    const found = kind === 'bot' ? store.bots.get(ref)?.owner_ref === owner : store.agentTeams.get(ref)?.owner_ref === owner;
    if (!found) throw new ControlPlaneApiError(404, 'not_found', `${kind} ${ref} not found.`);
    return `${kind}:${ref}`;
  }

  private assertWritable(owner: string) {
    if (this.control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before changing panes.');
  }

  list(owner: string, threadKey: string, includeArchived = false): AgentPaneRecord[] {
    return [...this.map.values()]
      .filter((p) => p.owner_ref === owner && p.thread_key === threadKey && (includeArchived || p.state === 'active'))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order || a.created_at.localeCompare(b.created_at));
  }

  private normalize(kind: string, content: unknown): { content: Record<string, unknown>; stripped_html: boolean; redacted: boolean } {
    switch (kind) {
      case 'agent_markdown': {
        const v = validateMarkdown(content);
        return { content: { markdown: v.markdown }, stripped_html: v.stripped_html, redacted: v.redacted };
      }
      case 'agent_table': {
        const v = validateTable(content);
        return { content: { columns: v.columns, rows: v.rows }, stripped_html: v.stripped_html, redacted: v.redacted };
      }
      case 'agent_chart': {
        const v = validateChart(content);
        return { content: { spec: v.spec }, stripped_html: v.stripped_html, redacted: false };
      }
      case 'agent_file_tree': {
        const path = typeof (content as { path?: unknown } | null)?.path === 'string' ? (content as { path: string }).path.slice(0, 200) : '';
        return { content: { path }, stripped_html: false, redacted: false };
      }
      case 'agent_webapp': {
        const ref = (content as { site_ref?: unknown } | null)?.site_ref;
        if (typeof ref !== 'string' || !ref) throw bad('agent_webapp pane needs content.site_ref.');
        return { content: { site_ref: ref }, stripped_html: false, redacted: false };
      }
      default:
        throw bad(`kind must be one of ${AGENT_PANE_KINDS.join(', ')}.`);
    }
  }

  /** 写入前的容量与归属检查；setAgentPane 在发布 webapp 之前调用，避免拒绝后留下孤儿站点 */
  assertCapacity(owner: string, threadKind: 'bot' | 'team', threadRef: string, paneId?: string): void {
    this.assertWritable(owner);
    const threadKey = this.threadKey(owner, threadKind, threadRef);
    const existing = paneId ? this.map.get(paneId) : undefined;
    if (paneId && (!existing || existing.owner_ref !== owner || existing.thread_key !== threadKey)) {
      throw new ControlPlaneApiError(404, 'not_found', `Pane ${paneId} not found.`);
    }
    if (existing) return;
    if (this.list(owner, threadKey, true).filter((p) => p.state === 'active').length >= MAX_AGENT_PANES_PER_THREAD) {
      throw new ControlPlaneApiError(409, 'pane_limit', `At most ${MAX_AGENT_PANES_PER_THREAD} active agent panes per thread.`, false, 'archive_a_pane');
    }
    if ([...this.map.values()].filter((p) => p.owner_ref === owner).length >= MAX_AGENT_PANES_PER_OWNER) {
      throw new ControlPlaneApiError(409, 'pane_limit', 'Agent pane storage limit reached.', false, 'archive_a_pane');
    }
  }

  set(owner: string, input: SetPaneInput): AgentPaneRecord {
    this.assertCapacity(owner, input.thread_kind, input.thread_ref, input.pane_id);
    const threadKey = this.threadKey(owner, input.thread_kind, input.thread_ref);
    const norm = this.normalize(input.kind, input.content);
    if (input.kind === 'agent_file_tree') {
      const bot = input.thread_kind === 'bot' ? this.control.store.bots.get(input.thread_ref) : undefined;
      if (!bot || bot.owner_ref !== owner) throw bad('agent_file_tree pane needs an owned bot thread.');
      normalizeWorkspacePath(String(norm.content.path ?? ''));
    }
    const existing = input.pane_id ? this.map.get(input.pane_id) : undefined;
    const siblings = this.list(owner, threadKey, true);
    const now = iso();
    const title = (input.title ?? existing?.title ?? '').toString().replace(/<[^>]*>/g, '').trim().slice(0, 80) || '未命名面板';
    const record: AgentPaneRecord = {
      schema: 'assistant.agent_pane.v1',
      pane_id: existing?.pane_id ?? `apane_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      owner_ref: owner,
      thread_key: threadKey,
      kind: input.kind as AgentPaneKind,
      title,
      content: norm.content,
      pinned: input.pinned ?? existing?.pinned ?? false,
      order: existing?.order ?? siblings.reduce((m, p) => Math.max(m, p.order), -1) + 1,
      state: 'active',
      set_by: input.set_by ?? existing?.set_by ?? { kind: 'agent' },
      sanitized: { stripped_html: norm.stripped_html, redacted_secrets: norm.redacted },
      revision: (existing?.revision ?? 0) + 1,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    this.map.set(record.pane_id, record);
    this.control.store.emit('pane.agent.set', record.pane_id, { owner_ref: owner, thread_key: threadKey }, { pane_id: record.pane_id, kind: record.kind, thread_key: threadKey, set_by: record.set_by.kind }, record.revision);
    return record;
  }

  layout(owner: string, threadKey: string, opts: { order?: string[]; pinned?: string[]; unpinned?: string[]; archive?: string[] }): AgentPaneRecord[] {
    this.assertWritable(owner);
    const mine = new Map(this.list(owner, threadKey, true).map((p) => [p.pane_id, p]));
    for (const id of [...(opts.order ?? []), ...(opts.pinned ?? []), ...(opts.unpinned ?? []), ...(opts.archive ?? [])]) {
      if (!mine.has(id)) throw new ControlPlaneApiError(404, 'not_found', `Pane ${id} not found in this thread.`);
    }
    const touch = (p: AgentPaneRecord) => { p.revision += 1; p.updated_at = iso(); };
    (opts.order ?? []).forEach((id, i) => { const p = mine.get(id)!; p.order = i; touch(p); });
    for (const id of opts.pinned ?? []) { const p = mine.get(id)!; p.pinned = true; touch(p); }
    for (const id of opts.unpinned ?? []) { const p = mine.get(id)!; p.pinned = false; touch(p); }
    for (const id of opts.archive ?? []) { const p = mine.get(id)!; p.state = 'archived'; p.pinned = false; touch(p); }
    this.control.store.emit('pane.agent.layout', threadKey, { owner_ref: owner, thread_key: threadKey }, { thread_key: threadKey, order: opts.order ?? [], archived: opts.archive ?? [] });
    return this.list(owner, threadKey);
  }
}
