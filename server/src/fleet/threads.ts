import { basename } from 'node:path';
import type { FleetThread, NodeAgent, NodeStatus, ThreadStatus } from './types.js';

export const threadRef = (machineRef: string, terminalId: string): string => `thr_${machineRef}_${terminalId}`;
export const PRIORITY: Record<ThreadStatus, number> = { needs_you: 300, running: 200, reported: 100, settled: 0, idle: 0, stopped: 0, moved: 0, unknown: 0 };
/** A running thread with no observed output/revision advance for 3 minutes is surfaced as stalled. */
export const STALLED_AFTER_MS = 180_000;

/** Sticky statuses are decided by Hub actions, not by raw agent status. */
const STICKY: ThreadStatus[] = ['moved', 'stopped'];

export function mapStatus(raw: NodeStatus, prev?: ThreadStatus): ThreadStatus {
  switch (raw) {
    case 'working': return 'running';
    case 'blocked': return 'needs_you';
    case 'idle': return 'idle';
    case 'done': return prev === 'settled' ? 'settled' : 'reported';
    default: return 'unknown';
  }
}

export function projectName(cwd?: string, toplevel?: string): string | undefined {
  const p = toplevel || cwd;
  return p ? basename(p.replace(/\/+$/, '')) || undefined : undefined;
}

/** NodeAgent -> FleetThread (contract mapping). `prev` carries Hub-owned fields (bot_ref, settled, moved_to, ...). */
export function projectAgent(machineRef: string, agent: NodeAgent, prev: FleetThread | undefined, observability: FleetThread['observability']): FleetThread {
  const raw = agent.status;
  let status = mapStatus(raw, prev?.status);
  // stopped/moved stay until the agent actually starts working again (moved never revives)
  if (prev && STICKY.includes(prev.status) && (prev.status === 'moved' || raw !== 'working')) status = prev.status;
  const now = new Date().toISOString();
  const revision = agent.revision ?? agent.state_change_seq ?? prev?.revision;
  const completionSeq = agent.completion_seq ?? prev?.completion_seq;
  const stateSince = agent.state_since ?? (prev && prev.status === status && prev.state_since ? prev.state_since : now);
  const revAdvanced = revision !== undefined && prev?.revision !== undefined && revision !== prev.revision;
  const outputAt = agent.output_at ?? (revAdvanced ? now : prev?.output_at ?? (status === 'running' ? now : undefined));
  const outputMs = outputAt ? Date.parse(outputAt) : NaN;
  const stalled = status === 'running' && Number.isFinite(outputMs) && Date.now() - outputMs > STALLED_AFTER_MS;
  return {
    thread_ref: threadRef(machineRef, agent.terminal_id),
    machine_ref: machineRef,
    terminal_id: agent.terminal_id,
    title: prev?.title && !agent.title ? prev.title : agent.title || agent.name || prev?.title || agent.agent,
    runtime: agent.agent,
    project: prev?.project ?? projectName(agent.cwd),
    cwd: agent.cwd ?? prev?.cwd,
    ...(prev?.branch ? { branch: prev.branch } : {}),
    ...(prev?.dirty !== undefined ? { dirty: prev.dirty } : {}),
    ...(prev?.bot_ref ? { bot_ref: prev.bot_ref } : {}),
    ...(prev?.binding_source ? { binding_source: prev.binding_source } : {}),
    ...(prev?.bound_at ? { bound_at: prev.bound_at } : {}),
    ...(agent.session_path || prev?.has_transcript ? { has_transcript: true } : {}),
    ...(agent.pty_passthrough || prev?.pty_passthrough ? { pty_passthrough: true } : {}),
    status,
    raw_status: raw,
    priority: PRIORITY[status],
    ...(revision !== undefined ? { revision } : {}),
    ...(completionSeq !== undefined ? { completion_seq: completionSeq } : {}),
    state_since: stateSince,
    ...(outputAt ? { output_at: outputAt } : {}),
    ...(stalled ? { stalled: true } : {}),
    observability,
    dispatched_by: prev?.dispatched_by ?? 'external',
    ...(prev?.moved_to ? { moved_to: prev.moved_to } : {}),
    created_at: prev?.created_at ?? now,
    updated_at: agent.updated_at || prev?.updated_at || now,
  };
}

export function sortThreads(list: FleetThread[]): FleetThread[] {
  return [...list].sort((a, b) => b.priority - a.priority || b.updated_at.localeCompare(a.updated_at));
}
