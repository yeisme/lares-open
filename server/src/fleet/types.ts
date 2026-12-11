/** lares.fleet.v1 / lares.node.v1 types (docs/fleet/contract.md). */
export type NodeStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';
export type Sample = { at: string; cpu_pct: number; mem_pct: number; load1: number; ncpu: number; disk_pct?: number; uptime_s: number };
export type NodeAgent = {
  terminal_id: string; pane_id?: string; workspace_id?: string; name?: string; agent: string; status: NodeStatus;
  cwd?: string; title?: string; session_path?: string; session_kind?: string; pty_passthrough?: boolean;
  state_change_seq?: number; completion_seq?: number; revision?: number; state_since?: string; output_at?: string;
  updated_at: string;
};
export type QuotaWindow = { kind: 'burst_5h' | 'daily' | 'weekly' | 'monthly' | 'credits'; used_pct?: number; resets_at?: string; source: 'measured' | 'header' | 'estimated' };
export type QuotaAccount = { provider: 'openai' | 'anthropic' | 'google' | 'xai' | 'other'; measured_provider?: 'pi'; account_label: string; windows: QuotaWindow[] };
export type Hello = {
  protocol: 'lares.node.v1'; node_version: string; machine_id: string; hostname: string;
  os: 'linux' | 'darwin' | 'windows'; arch: 'amd64' | 'arm64';
  kind_hint: 'server' | 'desktop' | 'laptop' | 'vm' | 'container' | 'unknown';
  executor: 'herdr' | 'native' | 'hybrid'; herdr: { available: boolean; version?: string; protocol?: number; socket?: string };
  runtimes: { kind: string; path: string; version?: string }[]; capabilities: string[];
};
export type MachineState = 'connecting' | 'installing' | 'connected' | 'degraded' | 'offline' | 'updating' | 'drain_timeout' | 'error';
export type MachineKind = Hello['kind_hint'];
export type Machine = {
  machine_ref: string; label: string; hostname?: string; kind: MachineKind; is_local: boolean; is_hub: boolean;
  ssh_target?: string; host_key_fingerprint?: string; os?: string; arch?: string; node_version?: string;
  executor: 'herdr' | 'native' | 'hybrid'; herdr?: { available: boolean; version?: string }; runtimes: string[];
  state: MachineState; state_reason?: string;
  install?: { step: 'probe' | 'upload' | 'verify' | 'start' | 'done' | 'failed'; message?: string };
  heat: 'cool' | 'warm' | 'burning'; last_sample?: Sample;
  counts: { running: number; needs_you: number; reported: number; total: number };
  connected_at?: string; last_seen_at?: string;
};
export type ThreadStatus = 'running' | 'needs_you' | 'reported' | 'settled' | 'idle' | 'stopped' | 'moved' | 'unknown';
export type ThreadBindingSource = 'dispatched' | 'manual' | 'unassigned';
export type FleetThread = {
  thread_ref: string; machine_ref: string; terminal_id: string; title: string; runtime: string;
  project?: string; cwd?: string; branch?: string; dirty?: number; bot_ref?: string;
  binding_source?: ThreadBindingSource; bound_at?: string;
  has_transcript?: boolean;
  pty_passthrough?: boolean;
  execution_ref?: string; reconcile_required?: boolean;
  status: ThreadStatus; raw_status: NodeStatus; priority: number;
  revision?: number; completion_seq?: number; state_since?: string; output_at?: string; stalled?: boolean;
  observability: 'connected' | 'observability_disconnected';
  dispatched_by?: 'user' | 'bot' | 'external'; moved_to?: string; created_at: string; updated_at: string;
};
export type TranscriptUsage = { input_tokens?: number; output_tokens?: number; total_tokens?: number };
export type TranscriptItem = {
  id: string; seq: number; timestamp?: string;
  kind: 'user' | 'assistant' | 'thinking' | 'tool_call' | 'tool_result' | 'meta';
  role?: string; text?: string; model?: string;
  tool_name?: string; tool_call_id?: string; arguments?: string;
  is_error?: boolean; duration_ms?: number;
  diff_path?: string; diff_text?: string; usage?: TranscriptUsage;
};
export type TranscriptSnapshot = {
  runtime: string; session_id?: string; model?: string;
  items: TranscriptItem[]; cursor: number; truncated?: boolean;
};
export type Placement = { machine_ref: string; score: number; reasons: string[]; blocked?: string };
export type FleetEvent = {
  cursor: number; at: string; type: string; machine?: Machine; machine_ref?: string; sample?: Sample; thread?: FleetThread; thread_ref?: string;
  quota?: unknown; forward?: FleetForward; forward_ref?: string;
};
/** Persisted machine record (runtime-only fields such as counts/heat are recomputed on read). */
export type MachineDoc = Omit<Machine, 'counts' | 'heat' | 'last_sample'> & { machine_id?: string; remote_bin?: string; known_hosts_host?: string };
export type ProbeDoc = { probe_ref: string; ssh_target: string; label?: string; host_key_fingerprint: string; host_key_type: string; known_hosts_line: string; created_at: string };

export type ForwardProtocol = 'http' | 'ws' | 'tcp';
export type ForwardExposure = 'preview_origin' | 'path_proxy' | 'desktop_local';
export type ForwardState = 'active' | 'stopped' | 'error';

export type FleetForwardDoc = {
  forward_ref: string;
  machine_ref: string;
  thread_ref?: string;
  label: string;
  remote_host: string;
  remote_port: number;
  protocol: ForwardProtocol;
  exposure: ForwardExposure;
  preview_port?: number;
  local_port_hint?: number;
  state: ForwardState;
  error_reason?: string;
  created_at: string;
  updated_at: string;
};

export type FleetForward = FleetForwardDoc & {
  preview_url?: string;
  path_proxy_url: string;
  tcp_ws_path: string;
  active_conns: number;
  bytes_tx: number;
  bytes_rx: number;
};

export type ListeningPort = {
  port: number;
  bind_addr: string;
  pid?: number;
  process_name?: string;
  cwd?: string;
  protocol_hint: 'http' | 'postgres' | 'redis' | 'mysql' | 'tcp';
  thread_ref?: string;
  forward_ref?: string;
};
