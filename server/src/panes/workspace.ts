import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { cleanText } from './agent-content.js';

const MAX_ENTRIES = 100;
const MAX_READ_BYTES = 64 * 1024;
const TEXT_KINDS = new Set(['markdown', 'code', 'document', 'table']);
const UNCOLLECTED = '_unsorted';

export interface WorkspaceEntry {
  name: string;
  type: 'dir' | 'file';
  path: string;
  size_bytes?: number;
  kind?: string;
  artifact_ref?: string;
  count?: number;
  updated_at?: string;
}

/** 目录路径规则：空或单级集合名；供 listWorkspace 与 pane 写入共用 */
export function normalizeWorkspacePath(path: string): string {
  const dir = path.replace(/^\/+|\/+$/g, '');
  if (dir.includes('..') || dir.split('/').length > 1) throw new ControlPlaneApiError(400, 'invalid_argument', 'path must be empty or a single collection name.');
  return dir;
}

/** 按 Bot 的成果（artifacts）虚拟出只读目录：根目录=集合，文件=成果。不触碰真实文件系统。 */
export function listWorkspace(control: ControlPlane, owner: string, botRef: string, path = ''): { schema: 'assistant.agent_workspace.v1'; bot_ref: string; path: string; entries: WorkspaceEntry[]; truncated: boolean } {
  const bot = control.store.bots.get(botRef);
  if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
  const dir = normalizeWorkspacePath(path);
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const all = control.artifacts.list(owner, locked, { bot_ref: botRef, limit: '100' }).artifacts;
  const arts = [...all];
  let next = control.artifacts.list(owner, locked, { bot_ref: botRef, limit: '100' }).next_cursor;
  while (next && arts.length < 1000) {
    const page = control.artifacts.list(owner, locked, { bot_ref: botRef, limit: '100', cursor: next });
    arts.push(...page.artifacts);
    next = page.next_cursor;
  }
  const coll = (a: { collection?: string }) => a.collection || UNCOLLECTED;
  const entries: WorkspaceEntry[] = [];
  if (!dir) {
    const groups = new Map<string, { count: number; updated_at: string }>();
    for (const a of arts) {
      const g = groups.get(coll(a)) ?? { count: 0, updated_at: a.created_at };
      g.count += 1;
      if (a.created_at > g.updated_at) g.updated_at = a.created_at;
      groups.set(coll(a), g);
    }
    for (const [name, g] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      entries.push({ name, type: 'dir', path: name, count: g.count, updated_at: g.updated_at });
    }
  } else {
    for (const a of arts.filter((x) => coll(x) === dir)) {
      entries.push({ name: a.title, type: 'file', path: `${dir}/${a.artifact_ref}`, size_bytes: a.size_bytes, kind: a.kind, artifact_ref: a.artifact_ref, updated_at: a.created_at });
    }
  }
  return { schema: 'assistant.agent_workspace.v1', bot_ref: botRef, path: dir, entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES };
}

export async function readWorkspaceFile(control: ControlPlane, owner: string, botRef: string, path: string): Promise<Record<string, unknown>> {
  const bot = control.store.bots.get(botRef);
  if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
  const ref = path.split('/').pop() ?? '';
  const art = control.artifacts.require(owner, ref);
  if (art.bot_ref !== botRef) throw new ControlPlaneApiError(404, 'not_found', 'File not found in this workspace.');
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const meta = control.artifacts.project(art, locked);
  if (!TEXT_KINDS.has(art.kind)) return { schema: 'assistant.agent_workspace_file.v1', bot_ref: botRef, path, readable: false, artifact: meta };
  const res = control.artifacts.content(owner, ref, locked, `bytes=0-${MAX_READ_BYTES - 1}`);
  const text = await res.text();
  const clean = cleanText(text.slice(0, MAX_READ_BYTES));
  return { schema: 'assistant.agent_workspace_file.v1', bot_ref: botRef, path, readable: true, truncated: art.size_bytes > MAX_READ_BYTES, text: clean.text, artifact: meta };
}
